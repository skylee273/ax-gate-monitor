"""실행기: 에이전트 6개를 `agents/pipeline.json`의 순서대로 한 바퀴 돌린다 (표준 라이브러리만).

- stage는 앞에서부터 순서대로, 한 stage 안의 에이전트는 동시에 실행한다.
- ① ② ③은 `export_inputs`로 한 번에 처리한다 (서버 호출 1회).
- skill 에이전트는 실행 전 `workdir.prepare_inputs`, 실행 후 `check_output`. 형식 검사에 걸리면 문제 목록을
  `in/feedback.json`에 넣고 같은 에이전트를 다시 실행한다 (최대 2번).
- ⑥은 수치 대조(스크립트) → 문구 검증(skill) → 보고 문장(skill) → 수치 재확인 순. 수치 대조나 문구 검증에서
  걸리면 문제 목록을 ⑤의 `in/feedback.json`에 넣고 ⑤부터 다시 돈다 (합쳐서 최대 2번).
- 모든 stage가 끝나면 `workdir.audit`으로 접근 점검을 하고, 문제가 없을 때만 발행한다.

로그는 `runs/{run-id}/pipeline.log`(사람용)와 `pipeline.jsonl`(같은 내용)에 한 줄에 사건 하나씩 남긴다.
로그에는 건수 · 자리 이름 · 숫자 조각만 적는다. VOC 본문, 에이전트가 쓴 문장, 에이전트의 표준 출력은 적지 않는다.

명령줄:
    python3 scripts/agents/run_pipeline.py --server http://localhost:4000 [--no-publish] [--stub <폴더>]
성공하면 0, 실패하면(발행하지 않음) 1.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Mapping, Protocol

if __package__ in (None, ""):   # 파일을 직접 실행할 때: scripts/를 가져오기 경로에 넣는다
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agents import check_output, export_inputs, verify_numbers, workdir  # noqa: E402
from agents import publish as publish_mod  # noqa: E402  (run_once의 인자 이름 publish와 겹치지 않게)
from agents.pipeline import Pipeline, load_pipeline, stage_of, validate_pipeline  # noqa: E402

KST = timezone(timedelta(hours=9))
DEFAULT_TIMEOUT = 300       # skill 한 번의 제한 시간(초)
MAX_RERUNS = 2              # 형식 검사 실패로 같은 에이전트를 다시 실행하는 횟수
MAX_RETURNS = 2             # ⑥에서 ⑤로 되돌리는 횟수 (수치 대조 + 문구 검증 합쳐서)
EXPORT_SCRIPT = "export_inputs.py"
PIPELINE_TAG = "pipeline"
LOG_FILE = "pipeline.log"
JSONL_FILE = "pipeline.jsonl"
CIRCLED = "①②③④⑤⑥⑦⑧⑨"
# skill이 정해 둔 고정 문장 (.claude/skills/report-write/SKILL.md의 "출력" 절)
GATE_STALE = "수집 지연으로 판단 보류"
GATE_FACTS_PENDING = "수치 확인 전이라 판단 보류"
FACTS_WHERE = "facts.json"   # claim-verify의 '사실표 미통과' 출력이 쓰는 where
FEEDBACK_FILE = workdir.FEEDBACK
SHARED_DIR = workdir.SHARED_DIR


# ── 에이전트 실행 ─────────────────────────────────────────


@dataclass
class RunResult:
    ok: bool
    seconds: float
    detail: str
    denied: list[str] = field(default_factory=list)   # 거절된 접근: "도구 안|밖" (작업 폴더 안 · 밖). 경로 · 내용은 없다


class AgentRunner(Protocol):
    def run_skill(self, skill_path: Path, guide_path: Path, workdir: Path, timeout: int) -> RunResult: ...


def _denied(stdout: Any, workdir_path: Path) -> list[str]:
    """claude의 JSON 출력(`--output-format json`)에서 권한 거절을 뽑는다: 도구 이름과 작업 폴더 안 · 밖만.

    경로와 쓰려던 내용은 옮기지 않는다. 출력을 읽을 수 없으면 빈 목록.
    """
    try:
        items = json.loads(stdout).get("permission_denials") or []
    except (TypeError, ValueError, AttributeError):
        return []
    base = Path(workdir_path).resolve()
    out: list[str] = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        tool = re.sub(r"[^A-Za-z0-9_]", "", str(item.get("tool_name", "")))[:24] or "?"
        args = item.get("tool_input")
        target = args.get("file_path") if isinstance(args, dict) else None
        inside = False
        if isinstance(target, str) and target:
            try:
                inside = (base / target).resolve().is_relative_to(base)   # 상대 경로는 작업 폴더 기준
            except (OSError, ValueError):
                inside = False
        out.append(f"{tool} {'안' if inside else '밖'}")
    return out


def _denied_counts(denied: list[str]) -> dict[str, int]:
    return {key: denied.count(key) for key in sorted(set(denied))}


def _denied_note(denied: list[str]) -> str:
    counts = _denied_counts(denied)
    return f"권한 거절 {len(denied)}건 (" + " · ".join(f"{k} {n}" for k, n in counts.items()) + ")"


def _skill_body(text: str) -> str:
    """SKILL.md에서 머리말(--- … ---)을 뗀 본문."""
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end != -1:
            return text[end + 4:].lstrip("\n")
    return text


class ClaudeRunner:
    """실제 실행: `claude -p`를 그 에이전트의 작업 폴더를 현재 폴더로 실행한다.

    허용 도구는 파일 읽기 · 쓰기뿐이다 (옵션 이름은 `claude --help`, 2.1.346 기준):
    - `--tools Read,Write`: 쓸 수 있는 내장 도구를 이 둘로 줄인다 (명령 실행 · 네트워크 도구는 아예 없다).
    - `--restricted`: 명령 · 코드 실행 도구와 WebFetch를 빼고, 파일 도구를 현재 폴더 안으로 가두고,
      사용자 · 프로젝트 설정 파일을 읽지 않고, 권한 검사 끄기(bypassPermissions)를 거절한다.
    - `--strict-mcp-config`(MCP 서버 없음), `--disable-slash-commands`(다른 skill · 명령 없음).
    - `--allowedTools`: 읽기는 작업 폴더 안(`Read(경로)`), 쓰기는 `out/` 안(`Edit(경로)`)만 미리 허용한다.
      쓰기 규칙은 `Edit(경로)`로 적는다 — 파일을 고치는 도구(Write 포함)의 경로 규칙 이름이다. `Write(경로)`로 적으면
      실제 CLI가 맞는 규칙으로 쳐 주지 않아 `out/`에 쓰는 것까지 거절된다 (실기 점검에서 확인).
    - `--permission-prompts none`: 그 밖에 허락을 물어야 하는 일은 모두 자동으로 거절된다.
    권한 검사를 끄는 옵션은 쓰지 않는다. 프롬프트는 표준 입력으로 넘긴다.
    실기 확인(작업 폴더 안 읽기 · `out/` 쓰기는 되고, `in/` 쓰기 · 작업 폴더 밖 읽기 · 쓰기는 거절): `agents/README.md`.
    """

    def __init__(self, claude_bin: str = "claude", *, model: str | None = None,
                 run: Callable[..., Any] = subprocess.run, clock: Callable[[], float] = time.time) -> None:
        self.claude_bin = claude_bin
        self.model = model
        self._run = run
        self._clock = clock

    def command(self, workdir_path: Path) -> list[str]:
        base = "//" + str(Path(workdir_path).resolve()).lstrip("/")   # 권한 규칙의 절대 경로 표기
        cmd = [
            self.claude_bin, "-p",
            "--restricted",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--no-session-persistence",
            "--permission-prompts", "none",
            "--output-format", "json",
        ]
        if self.model:
            cmd += ["--model", self.model]
        cmd += ["--tools", "Read,Write", "--allowedTools", f"Read({base}/**)", f"Edit({base}/out/**)"]
        return cmd

    @staticmethod
    def prompt(skill_path: Path, guide_path: Path) -> str:
        guide = Path(guide_path).read_text(encoding="utf-8")
        skill = _skill_body(Path(skill_path).read_text(encoding="utf-8"))
        return (
            "아래 지침서와 작업 절차에 따라 이번 실행의 일을 한다.\n\n"
            "# 지침서 (GUIDE.md)\n\n" + guide.strip() + "\n\n"
            "# 작업 절차 (skill)\n\n" + skill.strip() + "\n\n"
            "# 실행 규칙\n\n"
            "- 현재 폴더가 작업 폴더다. 입력은 in/, 출력은 out/에만 쓴다.\n"
            "- in/feedback.json이 있으면 앞서 쓴 출력이 검사에서 걸려 되돌아온 문제 목록이다. 목록의 문제를 모두 고쳐 출력을 다시 쓴다.\n"
            "- 현재 폴더 밖의 파일은 읽지도 쓰지도 않는다. 명령 실행과 네트워크는 쓸 수 없다.\n"
        )

    def run_skill(self, skill_path: Path, guide_path: Path, workdir: Path, timeout: int) -> RunResult:
        start = self._clock()
        workdir = Path(workdir)
        if not (workdir / "in").is_dir() or not (workdir / "out").is_dir():
            return RunResult(False, 0.0, "작업 폴더가 아니다 (in/ · out/ 이 없다)")
        try:
            done = self._run(
                self.command(workdir), input=self.prompt(skill_path, guide_path),
                cwd=str(workdir), capture_output=True, text=True, timeout=timeout,
            )
        except subprocess.TimeoutExpired:
            return RunResult(False, self._clock() - start, f"시간 초과 ({timeout}초)")
        except OSError as e:
            return RunResult(False, self._clock() - start, f"claude를 실행할 수 없다 ({e.strerror or type(e).__name__})")
        # 표준 출력 · 오류는 로그로 옮기지 않는다 (에이전트가 읽은 내용이 섞여 있을 수 있다).
        # 권한 거절만 건수로 센다 (도구 이름, 작업 폴더 안 · 밖).
        code = getattr(done, "returncode", 1)
        denied = _denied(getattr(done, "stdout", None), workdir)
        detail = f"claude 종료 코드 {code}" + (f" · {_denied_note(denied)}" if denied else "")
        return RunResult(code == 0, self._clock() - start, detail, denied)


@dataclass
class StubCall:
    skill: str                  # skill 이름 (SKILL.md가 든 폴더 이름)
    agent: str                  # 작업 폴더 이름 (에이전트 id)
    index: int                  # 이 skill의 몇 번째 호출인가 (0부터)
    start: float
    end: float
    inputs: list[str]           # 호출 시점에 in/에 있던 파일 (in/ 기준 경로)
    feedback: Any               # 호출 시점의 in/feedback.json 내용 (없으면 None)


class StubRunner:
    """테스트용: 미리 정해 둔 출력 파일을 `workdir/out`에 써 준다. 호출 순서 · 시각 · 받은 입력을 `calls`에 기록한다.

    `outputs[skill 이름]`은 응답 하나 또는 응답 목록(호출 순서대로 쓰고, 모자라면 마지막 것을 되풀이한다).
    응답은 `{파일 이름: 내용}`, `workdir`를 받아 그것을 돌려주는 함수, 또는 실패를 흉내 내는 `RunResult` 중 하나다.
    내용이 글자면 그대로, 아니면 JSON으로 쓴다. 내용 안의 `{{runId}}`는 `in/shared/context.json`의 runId로 바꾼다.
    """

    def __init__(self, outputs: Mapping[str, Any], *, delay: float | Mapping[str, float] = 0.0,
                 clock: Callable[[], float] = time.time, sleep: Callable[[float], None] = time.sleep) -> None:
        self.outputs = dict(outputs)
        self.delay = delay
        self.calls: list[StubCall] = []
        self._clock = clock
        self._sleep = sleep
        self._lock = threading.Lock()
        self._count: dict[str, int] = {}

    @classmethod
    def from_dir(cls, folder: Path, **kwargs: Any) -> "StubRunner":
        """`{folder}/{skill}/*.json`(응답 하나) 또는 `{folder}/{skill}/{1,2,…}/*.json`(호출 순서대로)에서 읽는다."""
        outputs: dict[str, Any] = {}
        for skill_dir in sorted(p for p in Path(folder).iterdir() if p.is_dir()):
            numbered = sorted((d for d in skill_dir.iterdir() if d.is_dir() and d.name.isdigit()), key=lambda d: int(d.name))
            sources = numbered or [skill_dir]
            outputs[skill_dir.name] = [
                {f.name: f.read_text(encoding="utf-8") for f in sorted(src.iterdir()) if f.is_file()} for src in sources
            ]
        return cls(outputs, **kwargs)

    def run_skill(self, skill_path: Path, guide_path: Path, workdir: Path, timeout: int) -> RunResult:
        skill = Path(skill_path).parent.name
        workdir = Path(workdir)
        start = self._clock()
        with self._lock:
            index = self._count.get(skill, 0)
            self._count[skill] = index + 1
        in_dir = workdir / "in"
        inputs = sorted(p.relative_to(in_dir).as_posix() for p in in_dir.rglob("*") if p.is_file()) if in_dir.is_dir() else []
        feedback = None
        if (in_dir / FEEDBACK_FILE).is_file():
            feedback = json.loads((in_dir / FEEDBACK_FILE).read_text(encoding="utf-8"))

        delay = self.delay.get(skill, 0.0) if isinstance(self.delay, Mapping) else self.delay
        if delay:
            self._sleep(delay)

        result = RunResult(True, 0.0, "stub")
        if skill not in self.outputs:
            result = RunResult(False, 0.0, f"stub에 '{skill}'의 출력이 없다")
        else:
            responses = self.outputs[skill]
            if not isinstance(responses, (list, tuple)):
                responses = [responses]
            response = responses[min(index, len(responses) - 1)]
            if callable(response):
                response = response(workdir)
            if isinstance(response, RunResult):
                result = response
            else:
                run_id = ""
                context = in_dir / SHARED_DIR / "context.json"
                if context.is_file():
                    run_id = str(json.loads(context.read_text(encoding="utf-8")).get("runId", ""))
                (workdir / "out").mkdir(parents=True, exist_ok=True)
                for name, content in response.items():
                    text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False, indent=2) + "\n"
                    (workdir / "out" / Path(name).name).write_text(text.replace("{{runId}}", run_id), encoding="utf-8")

        end = self._clock()
        result.seconds = end - start
        with self._lock:
            self.calls.append(StubCall(skill, workdir.name, index, start, end, inputs, feedback))
        return result


# ── 결과와 로그 ───────────────────────────────────────────


@dataclass
class Span:
    agent: str
    start: float
    end: float
    ok: bool


@dataclass
class RunSummary:
    ok: bool                            # 한 바퀴가 통과했는가 (publish=False면 발행 없이도 True)
    published: bool
    run_id: str | None
    run_dir: Path | None                # 로그가 있는 폴더. 내보내기에서 실패했으면 로그만 남아 있다
    seconds: float
    reason: str                         # 실패 사유 (성공이면 빈 문자열)
    returns: int                        # ⑥에서 ⑤로 되돌린 횟수
    audit: list[str] = field(default_factory=list)
    spans: list[Span] = field(default_factory=list)   # 에이전트별 실행 구간 (되돌리면 같은 에이전트가 여러 번)


_VALUE_NOTE = re.compile(r"\s*\(지금 값: .*?\)(?=$|\n)", re.S)


def _safe(message: Any, limit: int = 240) -> str:
    """로그에 적어도 되는 꼴로 줄인다: 검사 문제에 붙은 '지금 값'(출력의 내용)을 떼고 한 줄로 만든다."""
    text = _VALUE_NOTE.sub("", str(message))
    text = " / ".join(part.strip() for part in text.splitlines() if part.strip())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _where(problem: str) -> str:
    """형식 검사 문제 문장에서 자리와 규칙만 남긴다 (내용은 `_safe`가 뗀다)."""
    return _safe(problem, 120)


def _summarize(parts: list[str], limit: int = 2) -> str:
    shown = " · ".join(parts[:limit])
    return shown + (f" 외 {len(parts) - limit}건" if len(parts) > limit else "")


def _circled(agent_id: str) -> str:
    m = re.match(r"(\d+)", agent_id)
    n = int(m.group(1)) if m else 0
    return CIRCLED[n - 1] if 1 <= n <= len(CIRCLED) else agent_id


class _Log:
    """사건을 한 줄씩 남긴다. 실행 폴더가 정해지기 전의 줄은 모아 두었다가 폴더가 생기면 쓴다."""

    def __init__(self, clock: Callable[[], float]) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._pending: list[tuple[str, str]] = []
        self._dir: Path | None = None
        self.lines: list[str] = []

    def attach(self, run_dir: Path) -> None:
        with self._lock:
            self._dir = Path(run_dir)
            pending, self._pending = self._pending, []
            for line, record in pending:
                self._write(line, record)

    def _write(self, line: str, record: str) -> None:
        assert self._dir is not None
        with (self._dir / LOG_FILE).open("a", encoding="utf-8") as f:
            f.write(line + "\n")
        with (self._dir / JSONL_FILE).open("a", encoding="utf-8") as f:
            f.write(record + "\n")

    def add(self, agent: str, event: str, message: str, **extra: Any) -> None:
        now = datetime.fromtimestamp(self._clock(), KST)
        message = _safe(message)
        line = f"{now:%H:%M:%S} {'[' + agent + ']':<19}{message}"
        record = json.dumps({"t": now.isoformat(timespec="seconds"), "agent": agent, "event": event, "message": message, **extra},
                            ensure_ascii=False)
        with self._lock:
            self.lines.append(line)
            if self._dir is None:
                self._pending.append((line, record))
            else:
                self._write(line, record)


# ── 한 바퀴 ───────────────────────────────────────────────


@dataclass
class _Outcome:
    ok: bool
    reason: str = ""                    # 실패 사유
    note: str = ""                      # 완료 줄에 덧붙일 말
    feedback: list | None = None        # 있으면 앞 에이전트로 되돌린다 (ok는 False)
    why: str = ""                       # 되돌리는 까닭 (로그용)


class _Failed(Exception):
    """이번 바퀴를 실패로 끝낸다."""


def _read_json(path: Path) -> Any:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _claim_run_dir(runs_dir: Path, base_id: str) -> tuple[str, Path]:
    """실행 폴더를 새로 만든다. 같은 기준 시각(초)의 폴더가 이미 있으면 `-2`, `-3` …을 붙인다.

    이미 있는 폴더는 예전 실행(끝났거나 실패한 것)의 것이므로 다시 쓰지 않는다.
    """
    runs_dir.mkdir(parents=True, exist_ok=True)
    for n in range(1, 100):
        run_id = base_id if n == 1 else f"{base_id}-{n}"
        try:
            os.mkdir(runs_dir / run_id)
        except FileExistsError:
            continue
        return run_id, runs_dir / run_id
    raise _Failed(f"실행 폴더를 만들 수 없다: {base_id}로 시작하는 폴더가 너무 많다")


def _discard_data(run_dir: Path) -> None:
    """내보내기에 실패한 실행 폴더의 자료를 지운다. 로그만 남긴다 (반쯤 쓴 자료로 뒤 단계가 돌지 않게)."""
    for item in Path(run_dir).iterdir():
        if item.name in (LOG_FILE, JSONL_FILE):
            continue
        if item.is_dir() and not item.is_symlink():
            shutil.rmtree(item)
        else:
            item.unlink()


def _check_exported(run_dir: Path, agent_id: str, p: Pipeline) -> list[str]:
    """① ② ③의 출력 파일이 실행 폴더에 있는지 (내용 검사는 `export_inputs.split_feed`가 이미 했다)."""
    missing = []
    for name in p.agents[agent_id].writes:
        if not (run_dir / agent_id / "out" / name).is_file() and not (run_dir / workdir.SHARED_DIR / name).is_file():
            missing.append(name)
    return missing


class _Run:
    def __init__(self, root: Path, runs_dir: Path, server: str, runner: AgentRunner, publish: bool,
                 timeout: int, clock: Callable[[], float]) -> None:
        self.root = Path(root)
        self.runs_dir = Path(runs_dir)
        self.server = server
        self.runner = runner
        self.publish = publish
        self.timeout = timeout
        self.clock = clock
        self.log = _Log(clock)
        self.p: Pipeline | None = None
        self.run_id: str | None = None
        self.run_dir: Path | None = None       # 자료가 있는 실행 폴더 (내보내기가 끝나야 정해진다)
        self.log_dir: Path | None = None
        self.returns = 0
        self.pending: dict[str, list] = {}     # 되돌림 입력: 에이전트 id → 문제 목록
        self.spans: list[Span] = []
        self._lock = threading.Lock()

    # ── 전체 흐름 ──

    def execute(self) -> RunSummary:
        started = self.clock()
        reason = ""
        try:
            self.p = load_pipeline(self.root / "agents" / "pipeline.json")
            problems = validate_pipeline(self.p, self.root)
            if problems:
                raise _Failed("파이프라인 정의 오류: " + _summarize(problems))
            self._stages()
        except _Failed as e:
            reason = str(e)
        except Exception as e:   # noqa: BLE001 — 한 바퀴의 실패는 로그에 남기고 끝낸다 (감시는 계속 돌아야 한다)
            reason = f"예기치 못한 오류 ({type(e).__name__}: {_safe(e, 120)})"

        audit: list[str] = []
        if self.run_dir is not None and self.p is not None:
            audit = workdir.audit(self.run_dir, self.p)
            if audit:
                self.log.add(PIPELINE_TAG, "audit", f"접근 점검 문제 {len(audit)}건: {_summarize(audit)}", problems=audit)
                reason = reason or f"접근 점검 문제 {len(audit)}건"
            else:
                self.log.add(PIPELINE_TAG, "audit", "접근 점검 이상 없음")

        published = False
        if not reason:
            try:
                published = self._publish()
            except publish_mod.PublishError as e:
                reason = f"발행 실패: {_safe(e)}"
                self.log.add("06-verify-report", "fail", reason)

        seconds = self.clock() - started
        if reason:
            self.log.add(PIPELINE_TAG, "fail", f"실패 {seconds:.0f}초 · 발행하지 않음 · {reason}", seconds=round(seconds, 1))
        else:
            sent = "발행함" if published else "발행 건너뜀"
            self.log.add(PIPELINE_TAG, "done", f"완료 {seconds:.0f}초 · {sent} · 접근 점검 이상 없음", seconds=round(seconds, 1))
        return RunSummary(
            ok=not reason, published=published, run_id=self.run_id, run_dir=self.log_dir, seconds=seconds,
            reason=_safe(reason), returns=self.returns, audit=audit, spans=list(self.spans),
        )

    def _publish(self) -> bool:
        assert self.run_dir is not None and self.p is not None
        agent = "06-verify-report"
        if not self.publish:
            publish_mod.load_payload(self.run_dir, self.p)   # 보내지는 않지만 발행 전 확인은 한다
            self.log.add(agent, "publish", "발행 건너뜀 (publish=False) · 발행 전 확인 통과")
            return False
        self.log.add(agent, "publish", "발행 시작 (스크립트 publish)")
        publish_mod.publish(self.server, self.run_dir, self.p, token=os.environ.get(publish_mod.TOKEN_ENV) or None)
        self.log.add(agent, "publish", "발행 완료")
        return True

    def _stages(self) -> None:
        p = self.p
        assert p is not None
        i = 0
        while i < len(p.stages):
            stage = p.stages[i]
            starts: dict[str, float] = {}
            for agent in stage:   # 시작 줄은 stage에 적힌 순서대로 남긴다
                starts[agent] = self.clock()
                self.log.add(agent, "start", f"시작 ({self._label(agent)})" + (" ← 병렬" if len(stage) > 1 else ""))
            with ThreadPoolExecutor(max_workers=len(stage)) as pool:
                futures = {agent: pool.submit(self._agent, agent, starts[agent]) for agent in stage}
                outcomes = {agent: f.result() for agent, f in futures.items()}   # stage의 모든 에이전트가 끝나야 넘어간다

            failed = [(a, o) for a, o in outcomes.items() if not o.ok and o.feedback is None]
            if failed:
                raise _Failed(" / ".join(f"{a}: {o.reason}" for a, o in failed))
            back = [(a, o) for a, o in outcomes.items() if o.feedback is not None]
            if back:
                agent, outcome = back[0]
                target = self._return_target(agent)
                mark = _circled(target)
                if self.returns >= MAX_RETURNS:
                    self.log.add(agent, "fail", f"{outcome.why} → 되돌림 {MAX_RETURNS}번을 다 썼다. 발행하지 않는다")
                    raise _Failed(f"{agent}: {mark}로 {MAX_RETURNS}번 되돌린 뒤에도 통과하지 못했다")
                self.returns += 1
                self.pending[target] = outcome.feedback
                self.log.add(agent, "return", f"{outcome.why} → {mark}로 되돌림 {self.returns}/{MAX_RETURNS}",
                             target=target, round=self.returns)
                i = stage_of(p, target)
                continue
            i += 1

    def _label(self, agent: str) -> str:
        assert self.p is not None
        impl = self.p.agents[agent].impl
        skills = [Path(x.path).parent.name for x in impl if x.type == "skill"]
        scripts = [x for x in impl if x.type == "script" and Path(x.path).name != "check_output.py"]
        if skills and scripts:
            return "스크립트 + skill " + " · ".join(skills)
        if skills:
            return "skill " + " · ".join(skills)
        return "스크립트"

    def _return_target(self, agent: str) -> str:
        """되돌릴 곳: 이 에이전트가 읽는 analysis.json을 만든 에이전트."""
        assert self.p is not None
        for item in self.p.agents[agent].reads:
            src, _, name = item.partition("/")
            if name == workdir.ANALYSIS:
                return src
        raise _Failed(f"{agent}: 되돌릴 에이전트를 찾을 수 없다 (reads에 {workdir.ANALYSIS}이 없다)")

    def _agent(self, agent: str, started: float) -> _Outcome:
        """에이전트 하나 (스레드에서 돈다). 예외는 결과로 바꿔 돌려준다."""
        try:
            outcome = self._dispatch(agent)
        except _Failed as e:
            outcome = _Outcome(False, reason=str(e))
        except (export_inputs.ExportError, workdir.WorkdirError, verify_numbers.InputError) as e:
            outcome = _Outcome(False, reason=_safe(e))
        except Exception as e:   # noqa: BLE001
            outcome = _Outcome(False, reason=f"예기치 못한 오류 ({type(e).__name__}: {_safe(e, 120)})")
        end = self.clock()
        with self._lock:
            self.spans.append(Span(agent, started, end, outcome.ok))
        if outcome.ok:
            self.log.add(agent, "done", f"완료 {end - started:.1f}초" + (f" · {outcome.note}" if outcome.note else ""),
                         seconds=round(end - started, 1))
        elif outcome.feedback is None:
            self.log.add(agent, "fail", f"실패 {end - started:.1f}초 · {outcome.reason}", seconds=round(end - started, 1))
        return outcome

    def _dispatch(self, agent: str) -> _Outcome:
        assert self.p is not None
        impl = self.p.agents[agent].impl
        if impl and all(Path(x.path).name == EXPORT_SCRIPT for x in impl):
            return self._export(agent)
        if self.run_dir is None:
            raise _Failed("실행 폴더가 없다 (앞 단계의 내보내기가 끝나지 않았다)")
        if agent in workdir.PARTS:
            return self._verify_report(agent)
        ok, reason, reruns = self._skill(agent, None, self.pending.pop(agent, None))
        if not ok:
            return _Outcome(False, reason=reason)
        return _Outcome(True, note="형식 검사 통과" + (f" (재실행 {reruns}번)" if reruns else ""))

    # ── ① ② ③ ──

    def _export(self, agent: str) -> _Outcome:
        assert self.p is not None
        if self.run_dir is None:
            feed = export_inputs.fetch_feed(self.server)   # 서버 호출은 한 바퀴에 이 한 번뿐이다
            base_id = export_inputs.new_run_id(feed.get("asOf"))
            run_id, run_dir = _claim_run_dir(self.runs_dir, base_id)
            self.run_id, self.log_dir = run_id, run_dir
            self.log.attach(run_dir)
            if run_id != base_id:
                self.log.add(agent, "note", f"같은 기준 시각의 실행 폴더가 이미 있어 {run_id}로 만든다")
            try:
                export_inputs.split_feed(feed, run_dir, run_id, shared_src=self.root / "agents" / "shared")
            except export_inputs.ExportError:
                _discard_data(run_dir)   # 형식 검사에 걸린 자료는 쓰지 않는다. 로그만 남긴다
                raise
            self.run_dir = run_dir
        missing = _check_exported(self.run_dir, agent, self.p)
        if missing:
            raise _Failed("출력 파일이 없다: " + ", ".join(missing))
        return _Outcome(True, note=self._export_note(agent))

    def _export_note(self, agent: str) -> str:
        """완료 줄에 붙일 건수 (내용은 적지 않는다)."""
        assert self.run_dir is not None
        out = self.run_dir / agent / "out"
        try:
            if (out / "voc.masked.json").is_file():
                bills = _read_json(out / "bills.summary.json")
                return f"VOC {len(_read_json(out / 'voc.masked.json'))}건 · 빌 요약 {len(bills.get('clusters', []))}구간"
            if (out / "congestion.json").is_file():
                levels = [c.get("level") for c in _read_json(out / "congestion.json").get("clusters", []) if isinstance(c, dict)]
                return f"구간 {len(levels)}곳 · 정체 {levels.count('jam')} · 주의 {levels.count('warn')}"
            if (out / "forecast.json").is_file():
                forecast = _read_json(out / "forecast.json")
                if forecast.get("available") is False:
                    return "예측 없음"
                return f"인도장 {len(forecast.get('gates', []))}곳 예측 (추정)"
        except (OSError, ValueError, AttributeError):
            pass
        return ""

    # ── skill 한 번 (형식 검사 실패면 다시) ──

    def _skill_path(self, agent: str, part: str | None) -> Path:
        assert self.p is not None
        skills = [x.path for x in self.p.agents[agent].impl if x.type == "skill"]
        if part is not None:
            skills = [s for s in skills if Path(s).parent.name == part]
        if len(skills) != 1:
            raise _Failed(f"{agent}{'/' + part if part else ''}: skill 구현을 하나로 정할 수 없다")
        path = self.root / skills[0]
        if not path.is_file():
            raise _Failed(f"skill 파일이 없다: {skills[0]}")
        return path

    def _skill(self, agent: str, part: str | None, base_feedback: list | None) -> tuple[bool, str, int]:
        """`prepare_inputs` → (되돌림 · 형식 문제가 있으면 `in/feedback.json`) → 실행 → 검사. (통과, 실패 사유, 재실행 횟수)."""
        assert self.p is not None and self.run_dir is not None
        skill_path = self._skill_path(agent, part)
        guide_path = self.root / "agents" / agent / "GUIDE.md"
        agent_dir = self.run_dir / agent
        writes = workdir.part_writes(self.p, agent, part)
        name = part or agent
        tag = f"[{part}] " if part else ""
        problems: list[str] = []
        reruns = 0
        try:
            while True:
                workdir.prepare_inputs(self.run_dir, agent, self.p, part)
                items = list(base_feedback or []) + problems
                if items:
                    workdir.write_feedback(self.run_dir, agent, self.p, items)   # prepare_inputs 뒤에 넣는다
                for out_name in writes:   # 앞선 시도의 출력을 이번 것으로 잘못 읽지 않게 지운다
                    (agent_dir / "out" / out_name).unlink(missing_ok=True)
                result = self.runner.run_skill(skill_path, guide_path, agent_dir, self.timeout)
                denied = list(getattr(result, "denied", None) or [])
                if denied:   # 막힌 접근 시도. 실패는 아니지만 누가 무엇을 건드리려 했는지 남긴다 (건수만)
                    self.log.add(agent, "denied", f"{tag}{_denied_note(denied)}", denied=_denied_counts(denied))
                if not result.ok:
                    problems = [f"앞선 실행이 끝나지 못했다 ({_safe(result.detail, 80)})"]
                    what = f"실행 실패 {result.seconds:.1f}초: {_safe(result.detail, 80)}"
                else:
                    problems = self._check(agent, part, writes)
                    what = f"형식 검사 실패: {_summarize([_where(m) for m in problems])}"
                if not problems:
                    return True, "", reruns
                if reruns >= MAX_RERUNS:
                    self.log.add(agent, "fail", f"{tag}{what} → 재실행 {MAX_RERUNS}번을 다 썼다")
                    return False, f"{name}: 재실행 {MAX_RERUNS}번 뒤에도 형식 검사를 통과하지 못했다", reruns
                reruns += 1
                self.log.add(agent, "retry", f"{tag}{what} → 재실행 {reruns}/{MAX_RERUNS}", attempt=reruns)
        finally:
            if agent not in workdir.FEEDBACK_FOR:
                workdir.clear_feedback(self.run_dir, agent)   # 되돌림을 받는 ⑤ 말고는 in/에 남기지 않는다

    def _check(self, agent: str, part: str | None, writes: tuple[str, ...]) -> list[str]:
        """이 에이전트(부분)가 쓴 파일의 형식 검사 + 스크립트로 가릴 수 있는 규칙."""
        assert self.p is not None and self.run_dir is not None
        context_path = self.run_dir / workdir.SHARED_DIR / "context.json"
        out = self.run_dir / agent / "out"
        problems: list[str] = []
        for name in writes:
            kind = check_output.kind_of(name)
            refs: list[Path] = []
            if kind == "voc.classified":   # 입력 VOC를 빠뜨리거나 만들어 내지 않았는지
                refs.append(self.run_dir / workdir.VOC_MASKED[0] / "out" / workdir.VOC_MASKED[1])
            found = check_output.check_file(kind, out / name, context=context_path, refs=refs)
            # 파일을 못 읽은 문제에는 절대 경로가 붙는다. 에이전트에게는 파일 이름만 알려 준다.
            problems += [m.replace(str(out) + os.sep, "out/") for m in found]
        if problems:
            return problems

        if workdir.VERDICT in writes:
            verdict = _read_json(out / workdir.VERDICT)
            # 여기까지 왔으면 수치 대조는 통과한 것이다 (facts.ok true). '사실표 미통과' 출력은 맞지 않는다.
            if any(isinstance(i, dict) and i.get("where") == FACTS_WHERE for i in verdict.get("issues") or []):
                problems.append(f"issues: where가 '{FACTS_WHERE}'인 지적은 쓸 수 없다 (facts.json의 ok는 true다. 문구를 판단해 다시 쓴다)")
        if workdir.REPORT in writes:
            report = _read_json(out / workdir.REPORT)
            gate = report.get("gate")
            if _read_json(context_path).get("stale") is True and gate != [GATE_STALE]:
                problems.append(f"gate: context.json이 stale: true면 \"{GATE_STALE}\" 한 줄만 쓴다")
            if any(isinstance(line, str) and GATE_FACTS_PENDING in line for line in gate or []):
                problems.append(f"gate: \"{GATE_FACTS_PENDING}\"는 쓸 수 없다 (facts.json의 ok는 true다)")
            recheck = verify_numbers.run_report(self.run_dir, self.p)   # 발행 직전 재확인 (verify-numbers --report)
            problems += [f"{u['where']}: 입력에 없는 숫자 '{u['token']}' (사실표에 있는 숫자만 쓴다)" for u in recheck["unknownNumbers"]]
        return problems

    # ── ⑥ 검증·보고 ──

    def _verify_report(self, agent: str) -> _Outcome:
        assert self.p is not None and self.run_dir is not None
        out = self.run_dir / agent / "out"
        for name in (workdir.VERDICT, workdir.REPORT):   # 앞선 바퀴(되돌리기 전)의 출력을 남기지 않는다
            (out / name).unlink(missing_ok=True)

        # 6-1 수치 대조 (스크립트)
        self.log.add(agent, "part", "[verify-numbers] 시작 (스크립트)")
        facts = verify_numbers.run(self.run_dir, self.p)
        bad = check_output.check_file("facts", out / workdir.FACTS, context=self.run_dir / workdir.SHARED_DIR / "context.json")
        if bad:
            raise _Failed("facts.json 형식 오류: " + _summarize([_where(m) for m in bad]))
        if facts.get("ok") is not True:
            # 6-2로 넘어가지 않는다. 불일치 목록만 ⑤에 돌려준다.
            items = workdir.feedback_from_facts(facts)
            parts = [f"{u['where']} '{u['token']}' 출처 없음" for u in facts.get("unknownNumbers", [])]
            parts += [f"{m['where']} 근거 값 불일치" for m in facts.get("evidenceMismatch", [])]
            return _Outcome(False, feedback=items, why="수치 대조 실패: " + _summarize(parts))
        self.log.add(agent, "part", f"[verify-numbers] 통과 · 확인된 사실 {len(facts.get('facts', []))}건")

        # 수집 지연이면 ⑤는 판단 보류만 써야 한다 (정답이 정해진 규칙이므로 여기서 가린다)
        context = _read_json(self.run_dir / workdir.SHARED_DIR / "context.json")
        if context.get("stale") is True:
            target = self._return_target(agent)
            analysis = _read_json(self.run_dir / target / "out" / workdir.ANALYSIS)
            filled = [k for k in ("findings", "actions", "requests") if analysis.get(k)]
            if filled:
                items = [{"where": k, "problem": "context.json이 stale: true인데 원인 · 조치 · 요청을 적었다",
                          "fix": "수집 지연으로 판단을 보류하는 출력만 쓴다"} for k in filled]
                return _Outcome(False, feedback=items, why="수집 지연(stale)인데 판단 보류가 아니다: " + " · ".join(filled))
            self.log.add(agent, "part", "수집 지연(stale) — 판단 보류로 진행")

        # 6-2 문구 검증 (skill)
        self.log.add(agent, "part", "[claim-verify] 시작 (skill)")
        ok, reason, _ = self._skill(agent, "claim-verify", None)
        if not ok:
            return _Outcome(False, reason=reason)
        verdict = _read_json(out / workdir.VERDICT)
        if verdict.get("pass") is not True:
            items = workdir.feedback_from_verdict(verdict)
            if not items:
                raise _Failed("문구 검증이 통과하지 못했는데 돌려줄 지적이 없다")
            return _Outcome(False, feedback=items, why="문구 검증 실패: " + _summarize([i["where"] for i in items], 3))
        self.log.add(agent, "part", "[claim-verify] 통과")

        # 6-3 보고 문장 (skill) + 수치 재확인
        self.log.add(agent, "part", "[report-write] 시작 (skill)")
        ok, reason, _ = self._skill(agent, "report-write", None)
        if not ok:
            return _Outcome(False, reason=reason)
        self.log.add(agent, "part", "[report-write] 형식 검사 · 수치 재확인 통과")
        return _Outcome(True, note="검증 통과")


def run_once(root: Path, runs_dir: Path, server: str, runner: AgentRunner, *, publish: bool = True,
             timeout: int = DEFAULT_TIMEOUT, clock: Callable[[], float] = time.time) -> RunSummary:
    """파이프라인 한 바퀴. `root`는 저장소 루트, `runs_dir`은 실행 폴더들을 두는 곳.

    실패해도 예외를 던지지 않고 `RunSummary(ok=False, reason=…)`를 돌려준다 (발행하지 않는다).
    `clock`은 현재 시각(epoch 초)을 주는 함수 — 로그의 시각과 걸린 시간에 쓴다.
    """
    return _Run(Path(root), Path(runs_dir), server, runner, publish, timeout, clock).execute()


def main(argv: list[str] | None = None) -> int:
    root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description="에이전트 파이프라인을 한 바퀴 돌린다")
    parser.add_argument("--server", default="http://localhost:4000", help="분석 서버 주소")
    parser.add_argument("--runs", default=str(root / "runs"), help="실행 폴더들을 두는 곳")
    parser.add_argument("--no-publish", action="store_true", help="서버로 보내지 않는다 (발행 전 확인까지만)")
    parser.add_argument("--stub", metavar="폴더", help="claude 대신 이 폴더의 출력 파일을 쓴다 ({skill}/*.json)")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT, help="skill 한 번의 제한 시간(초)")
    args = parser.parse_args(argv)   # 사용법 오류는 종료 코드 2
    if args.stub:
        if not Path(args.stub).is_dir():
            print(f"--stub 폴더가 없다: {args.stub}", file=sys.stderr)
            return 2
        runner: AgentRunner = StubRunner.from_dir(Path(args.stub))
    else:
        runner = ClaudeRunner()
    summary = run_once(root, Path(args.runs), args.server, runner, publish=not args.no_publish, timeout=args.timeout)
    where = f" · 로그 {summary.run_dir / LOG_FILE}" if summary.run_dir else ""
    if summary.ok:
        print(f"완료 {summary.seconds:.0f}초 · {'발행함' if summary.published else '발행 건너뜀'}{where}")
        return 0
    print(f"실패 · 발행하지 않음 · {summary.reason}{where}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
