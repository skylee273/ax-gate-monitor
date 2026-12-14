"""에이전트별 작업 폴더: 실행 폴더에서 **허용된 파일만** 각 에이전트의 `in/`에 복사한다.

에이전트는 자기 작업 폴더(`runs/{run-id}/{에이전트}/{in,out}`)만 본다. 무엇을 볼 수 있는지는
`agents/pipeline.json`의 `reads`가 기준이고(이 모듈에 따로 적어 두지 않는다), 이 모듈에는
`agents/README.md` 접근 표의 "그대로 주지 않고 줄여서 주는" 규칙만 둔다:

- ⑤ 원인 분석은 VOC 본문 전체 대신 구간별 대표 문장만 받는다 (`voc.samples.json`).
- ⑥ 문구 검증은 ⑤의 추론 과정 대신 최종 문구만 받는다 (`analysis.claims.json`).
- ⑥은 부분(수치 대조 · 문구 검증 · 보고 문장)마다 `reads` 가운데 받는 것이 다르다.
- 되돌릴 때 ⑤가 받는 `in/feedback.json`에는 ⑥의 출력 전체가 아니라 **문제 목록만** 들어간다
  (`facts.json`의 불일치 요약, `verdict.json`의 `where` · `problem` · `fix`). 끝난 뒤 `in/`에 남아도 되는 곳은 ⑤뿐이다.

파일은 링크가 아니라 복사한다 (링크를 따라가면 실행 폴더 전체가 보인다). 표준 라이브러리만 쓴다.
"""

from __future__ import annotations

import copy
import json
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from agents.pipeline import Pipeline

SHARED_DIR = "shared"
VOC_MASKED = ("01-collect", "voc.masked.json")   # 대표 본문을 뽑는 곳. 파일 자체는 ④ 말고는 넣지 않는다
VOC_CLASSIFIED = "voc.classified.json"
VOC_SAMPLES = "voc.samples.json"
ANALYSIS = "analysis.json"
ANALYSIS_CLAIMS = "analysis.claims.json"
FACTS = "facts.json"
VERDICT = "verdict.json"
REPORT = "report.json"
FEEDBACK = "feedback.json"
# `in/feedback.json`이 남아 있어도 되는 에이전트 (되돌림을 받는 ⑤뿐). 다른 skill 에이전트는 형식 검사 재실행 때만
# 잠깐 받고, 실행기가 끝나면 지운다 (`clear_feedback`). `audit`은 이 목록 밖의 feedback.json을 문제로 본다.
FEEDBACK_FOR: tuple[str, ...] = ("05-root-cause",)
# feedback.json 항목(객체)에 쓸 수 있는 키. 값은 글자 · 수 · 참거짓 · null만 (다른 출력을 통째로 넣지 못하게 한다).
FEEDBACK_KEYS = ("where", "problem", "fix", "token", "value", "claimed", "actual", "reason")


class WorkdirError(Exception):
    """작업 폴더를 만들 수 없는 문제 (모르는 에이전트 · 부분, 앞 단계 출력 없음, 형식 오류)."""


@dataclass(frozen=True)
class _Part:
    """⑥의 한 부분이 받는 것. `reads`에 적힌 파일을 **줄이기만** 한다."""

    keep: tuple[str, ...] | None = None   # reads 가운데 그대로 받는 파일 이름. None이면 전부
    claims: bool = False                  # analysis.json을 analysis.claims.json으로 줄여서 받는다
    own: tuple[str, ...] = ()             # 같은 에이전트의 앞 부분이 out/에 만든 파일
    writes: tuple[str, ...] = ()          # 이 부분이 out/에 쓰는 파일 (에이전트의 writes 가운데)


# 부분이 나뉜 에이전트. 여기 없는 에이전트는 part 없이 reads 전부를 받는다.
PARTS: dict[str, dict[str, _Part]] = {
    "06-verify-report": {
        "verify-numbers": _Part(writes=(FACTS,)),
        "claim-verify": _Part(keep=(), claims=True, own=(FACTS,), writes=(VERDICT,)),
        "report-write": _Part(keep=(ANALYSIS,), own=(FACTS,), writes=(REPORT,)),
    },
}
# reads에 이 파일이 있으면 함께 만들어 넣는 파일 (에이전트 → 조건 파일).
SAMPLES_FOR: dict[str, str] = {"05-root-cause": VOC_CLASSIFIED}


# ── 줄여서 넣는 규칙 (순수 함수) ─────────────────────────────


def voc_samples(classified: Any, masked: Any) -> list[dict]:
    """구간별 대표(`byCluster[].samples`) id의 가린 본문만 뽑는다: `[{ id, clusterId, text }]`.

    대표가 아닌 VOC의 본문과 접수 시각 · 채널 같은 나머지 항목은 옮기지 않는다.
    대표 id가 가린 VOC 목록에 없으면 WorkdirError (빼고 진행하지 않는다).
    """
    if not isinstance(classified, dict) or not isinstance(classified.get("byCluster"), list):
        raise WorkdirError(f"{VOC_CLASSIFIED}: 'byCluster' 목록이 없다")
    if not isinstance(masked, list):
        raise WorkdirError(f"{VOC_MASKED[1]}: 목록이 아니다")
    texts = {v["id"]: v.get("text") for v in masked if isinstance(v, dict) and isinstance(v.get("id"), str)}
    out: list[dict] = []
    for i, b in enumerate(classified["byCluster"]):
        if not isinstance(b, dict) or not isinstance(b.get("samples"), list):
            raise WorkdirError(f"{VOC_CLASSIFIED}: byCluster[{i}].samples 목록이 없다")
        for voc_id in b["samples"]:
            if not isinstance(voc_id, str) or not isinstance(texts.get(voc_id), str):
                raise WorkdirError(f"{VOC_CLASSIFIED}: byCluster[{i}].samples의 {voc_id!r}가 {VOC_MASKED[1]}에 없다")
            out.append({"id": voc_id, "clusterId": b.get("clusterId"), "text": texts[voc_id]})
    return out


def claims_of(analysis: Any) -> dict:
    """⑤의 출력에서 추론 과정을 뺀 최종 문구: `findings[].alternatives`와 `findings[].evidence[].path`를 뺀다.

    입력은 바꾸지 않고 새 값을 돌려준다.
    """
    if not isinstance(analysis, dict) or not isinstance(analysis.get("findings"), list):
        raise WorkdirError(f"{ANALYSIS}: 'findings' 목록이 없다")
    out = copy.deepcopy(analysis)
    for i, f in enumerate(out["findings"]):
        if not isinstance(f, dict):
            raise WorkdirError(f"{ANALYSIS}: findings[{i}]가 객체가 아니다")
        f.pop("alternatives", None)
        evidence = f.get("evidence", [])
        if not isinstance(evidence, list) or not all(isinstance(e, dict) for e in evidence):
            raise WorkdirError(f"{ANALYSIS}: findings[{i}].evidence가 객체 목록이 아니다")
        for e in evidence:
            e.pop("path", None)
    return out


# ── 되돌림 입력 (순수 함수) ──────────────────────────────────
#
# `in/feedback.json`의 형식: **문제 목록**(JSON 목록). 항목은 아래 넷 중 하나다.
#   "headline: 63자 — 60자 이내여야 한다"                              형식 검사(check_output)의 문제 문장
#   { "where", "token", "value" }                                      수치 대조: 입력에 없는 숫자
#   { "where", "claimed", "actual"[, "reason"] }                       수치 대조: 근거 값 불일치
#   { "where", "problem", "fix" }                                      문구 검증의 지적
# `where`는 ⑤ 출력(analysis.json) 안의 자리다.


def _scalar(x: Any) -> bool:
    return x is None or isinstance(x, (str, int, float, bool))


def feedback_from_facts(facts: Any) -> list[dict]:
    """수치 대조 결과(`facts.json`)에서 ⑤에 돌려줄 불일치 목록만 뽑는다. 확인된 사실(`facts[]`)은 옮기지 않는다."""
    if not isinstance(facts, dict):
        raise WorkdirError(f"{FACTS}: 객체가 아니다")
    out: list[dict] = []
    for m in facts.get("evidenceMismatch") or []:
        if isinstance(m, dict) and isinstance(m.get("where"), str):
            item = {"where": m["where"], "claimed": m.get("claimed"), "actual": m.get("actual")}
            if isinstance(m.get("reason"), str):
                item["reason"] = m["reason"]
            out.append({k: (v if _scalar(v) else json.dumps(v, ensure_ascii=False)) for k, v in item.items()})
    for u in facts.get("unknownNumbers") or []:
        if isinstance(u, dict) and isinstance(u.get("where"), str):
            out.append({"where": u["where"], "token": str(u.get("token", "")), "value": u.get("value") if _scalar(u.get("value")) else None})
    return out


def feedback_from_verdict(verdict: Any) -> list[dict]:
    """문구 검증 결과(`verdict.json`)의 `issues`에서 `where` · `problem` · `fix`만 뽑는다. 다른 키는 버린다."""
    if not isinstance(verdict, dict):
        raise WorkdirError(f"{VERDICT}: 객체가 아니다")
    out: list[dict] = []
    for issue in verdict.get("issues") or []:
        if not isinstance(issue, dict) or not isinstance(issue.get("where"), str):
            continue
        item = {"where": issue["where"]}
        for key in ("problem", "fix"):
            if isinstance(issue.get(key), str):
                item[key] = issue[key]
        out.append(item)
    return out


def _check_feedback(items: Any) -> None:
    if not isinstance(items, list) or not items:
        raise WorkdirError(f"{FEEDBACK}: 비어 있지 않은 문제 목록이어야 한다")
    for i, item in enumerate(items):
        if isinstance(item, str):
            if not item.strip():
                raise WorkdirError(f"{FEEDBACK}[{i}]: 빈 문장")
            continue
        if not isinstance(item, dict) or not isinstance(item.get("where"), str) or not item["where"].strip():
            raise WorkdirError(f"{FEEDBACK}[{i}]: 문장이거나 'where'가 있는 객체여야 한다")
        extra = sorted(k for k in item if k not in FEEDBACK_KEYS)
        if extra:
            raise WorkdirError(f"{FEEDBACK}[{i}]: 허용되지 않은 키 {', '.join(extra)} ({' · '.join(FEEDBACK_KEYS)}만 쓴다)")
        if not all(_scalar(v) for v in item.values()):
            raise WorkdirError(f"{FEEDBACK}[{i}]: 값은 글자 · 수 · 참거짓 · null만 쓴다 (다른 출력을 통째로 넣지 않는다)")


# ── 무엇을 넣는가 ─────────────────────────────────────────


@dataclass(frozen=True)
class _Plan:
    copies: dict[str, tuple[str, str]]   # in/ 파일 이름 → (만든 에이전트, 파일 이름). 그대로 복사
    claims: tuple[str, str] | None       # analysis.claims.json의 원본
    samples: tuple[str, str] | None      # voc.samples.json을 만들 때 쓰는 voc.classified.json

    def names(self) -> set[str]:
        made = ([ANALYSIS_CLAIMS] if self.claims else []) + ([VOC_SAMPLES] if self.samples else [])
        return set(self.copies) | set(made)


def _reads(p: Pipeline, agent_id: str) -> dict[str, tuple[str, str]]:
    """`reads`를 in/ 파일 이름 → (만든 에이전트, 파일 이름)으로 바꾼다."""
    out: dict[str, tuple[str, str]] = {}
    for item in p.agents[agent_id].reads:
        src, sep, name = item.partition("/")
        if not sep or not name or "/" in name or src not in p.agents or name in (".", ".."):
            raise WorkdirError(f"{agent_id}: reads '{item}'를 읽을 수 없다 ('{{에이전트}}/{{파일}}' 형식이어야 한다)")
        if name in out:
            raise WorkdirError(f"{agent_id}: reads에 같은 이름의 파일이 둘 있다 ('{name}')")
        out[name] = (src, name)
    return out


def _part_names(p: Pipeline, agent_id: str) -> list[str | None]:
    return list(PARTS[agent_id]) if agent_id in PARTS else [None]


def _plan(p: Pipeline, agent_id: str, part: str | None) -> _Plan:
    if agent_id not in p.agents:
        raise WorkdirError(f"정의되지 않은 에이전트 '{agent_id}'")
    parts = PARTS.get(agent_id)
    if parts is None and part is not None:
        raise WorkdirError(f"{agent_id}: 부분(part)이 나뉘지 않은 에이전트다 (받은 값 '{part}')")
    if parts is not None and part not in parts:
        raise WorkdirError(f"{agent_id}: part는 {' · '.join(parts)} 중 하나여야 한다 (받은 값 {part!r})")

    reads = _reads(p, agent_id)
    rule = parts[part] if parts is not None else _Part()
    for name in (rule.keep or ()) + ((ANALYSIS,) if rule.claims else ()):
        if name not in reads:
            raise WorkdirError(f"{agent_id}/{part}: '{name}'이 pipeline.json의 reads에 없다")
    for name in rule.writes:
        if name not in p.agents[agent_id].writes:
            raise WorkdirError(f"{agent_id}/{part}: '{name}'이 pipeline.json의 writes에 없다")
    copies = {n: src for n, src in reads.items() if rule.keep is None or n in rule.keep}
    for name in rule.own:
        copies[name] = (agent_id, name)
    samples_key = SAMPLES_FOR.get(agent_id)
    return _Plan(
        copies=copies,
        claims=reads[ANALYSIS] if rule.claims else None,
        samples=reads[samples_key] if samples_key in copies and samples_key in reads else None,
    )


def part_inputs(p: Pipeline, agent_id: str, part: str | None = None) -> set[str]:
    """이 에이전트(의 부분)가 `in/`에 받는 파일 이름 (`shared/`는 빼고). 규칙에 어긋나면 WorkdirError."""
    return _plan(p, agent_id, part).names()


def part_writes(p: Pipeline, agent_id: str, part: str | None = None) -> tuple[str, ...]:
    """이 에이전트(의 부분)가 `out/`에 쓰는 파일 이름. 부분이 나뉘지 않았으면 `writes` 전부."""
    _plan(p, agent_id, part)   # 에이전트 · 부분 이름 확인
    if agent_id in PARTS:
        return PARTS[agent_id][part].writes
    return tuple(p.agents[agent_id].writes)


# ── 파일 다루기 ──────────────────────────────────────────


def _out_file(run_dir: Path, src: tuple[str, str]) -> Path:
    path = run_dir / src[0] / "out" / src[1]
    if path.is_symlink() or not path.is_file():
        raise WorkdirError(f"앞 단계 출력이 없다: {src[0]}/out/{src[1]}")
    return path


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise WorkdirError(f"{path.parent.parent.name}/out/{path.name}: JSON으로 읽을 수 없다 ({e})") from e


def _write_json(path: Path, data: Any) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _remove(path: Path) -> None:
    """폴더를 지운다. 링크면 링크만 지우고 가리키는 곳은 건드리지 않는다."""
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.exists():
        shutil.rmtree(path)


def _copy_shared(src: Path, dst: Path) -> None:
    """shared/ 전체를 복사한다. 링크는 옮기지 않는다 (실행 폴더 밖을 가리킬 수 있다)."""
    dst.mkdir()
    for item in sorted(src.iterdir()):
        if item.is_symlink():
            raise WorkdirError(f"{SHARED_DIR}/{item.name}: 링크는 작업 폴더에 넣지 않는다")
        if item.is_dir():
            _copy_shared(item, dst / item.name)
        else:
            shutil.copyfile(item, dst / item.name)


def _shared_names(src: Path, prefix: str = SHARED_DIR) -> set[str]:
    out: set[str] = set()
    if not src.is_dir() or src.is_symlink():
        return out
    for item in src.iterdir():
        if item.is_symlink():
            continue
        if item.is_dir():
            out |= _shared_names(item, f"{prefix}/{item.name}")
        else:
            out.add(f"{prefix}/{item.name}")
    return out


# ── 공개 함수 ────────────────────────────────────────────


def prepare_inputs(run_dir: Path, agent_id: str, p: Pipeline, part: str | None = None) -> Path:
    """`{run_dir}/{agent_id}/in/`을 비우고 다시 만든 뒤 허용된 파일만 넣는다. `out/`도 만든다 (있으면 그대로 둔다).

    `run_dir`은 `runs/{run-id}` 자체. `part`는 부분이 나뉜 에이전트(⑥: 'verify-numbers' ·
    'claim-verify' · 'report-write')에만 주고, 그 에이전트에는 반드시 준다.
    in 폴더 경로를 돌려준다. 넣을 파일이 없거나 형식이 틀리면 WorkdirError — 이때 in/은 비어 있다.
    """
    run_dir = Path(run_dir)
    plan = _plan(p, agent_id, part)
    shared = run_dir / SHARED_DIR
    if shared.is_symlink() or not shared.is_dir():
        raise WorkdirError(f"공용 폴더가 없다: {shared}")

    agent_dir = run_dir / agent_id
    in_dir = agent_dir / "in"
    _remove(in_dir)
    (agent_dir / "out").mkdir(parents=True, exist_ok=True)
    in_dir.mkdir()
    try:
        _copy_shared(shared, in_dir / SHARED_DIR)
        for name, src in plan.copies.items():
            shutil.copyfile(_out_file(run_dir, src), in_dir / name)
        if plan.claims:
            _write_json(in_dir / ANALYSIS_CLAIMS, claims_of(_read_json(_out_file(run_dir, plan.claims))))
        if plan.samples:
            classified = _read_json(_out_file(run_dir, plan.samples))
            masked = _read_json(_out_file(run_dir, VOC_MASKED))
            _write_json(in_dir / VOC_SAMPLES, voc_samples(classified, masked))
    except WorkdirError:
        _remove(in_dir)   # 반쯤 채운 폴더를 남기지 않는다
        in_dir.mkdir()
        raise
    return in_dir


def write_feedback(run_dir: Path, agent_id: str, p: Pipeline, items: list) -> Path:
    """문제 목록을 `{agent_id}/in/feedback.json`에 쓴다. 반드시 `prepare_inputs` **뒤에** 부른다 (in/을 다시 만들면 지워진다).

    형식이 틀리면(빈 목록, 허용되지 않은 키, 값에 객체 · 목록) WorkdirError이고 파일을 쓰지 않는다.
    ⑤ 말고 다른 에이전트에 쓴 것은 실행이 끝나면 `clear_feedback`으로 지워야 `audit`을 통과한다.
    """
    if agent_id not in p.agents:
        raise WorkdirError(f"정의되지 않은 에이전트 '{agent_id}'")
    _check_feedback(items)
    in_dir = Path(run_dir) / agent_id / "in"
    if in_dir.is_symlink() or not in_dir.is_dir():
        raise WorkdirError(f"{agent_id}: in/ 이 없다 (prepare_inputs를 먼저 부른다)")
    path = in_dir / FEEDBACK
    _remove(path)
    _write_json(path, items)
    return path


def clear_feedback(run_dir: Path, agent_id: str) -> None:
    """`{agent_id}/in/feedback.json`을 지운다 (없으면 아무 일도 하지 않는다)."""
    _remove(Path(run_dir) / agent_id / "in" / FEEDBACK)


def audit(run_dir: Path, p: Pipeline) -> list[str]:
    """각 에이전트 `in/`에 허용되지 않은 파일이 있으면 문제 목록으로 돌려준다. 비어 있으면 정상.

    허용 목록은 `prepare_inputs`가 넣는 것과 같다 (pipeline.json의 `reads` + 이 모듈의 줄이는 규칙).
    부분이 나뉜 에이전트(⑥)는 어느 한 부분의 허용 목록 안에 모두 들어야 한다. 링크는 이름과 상관없이 문제다.
    `feedback.json`은 되돌림을 받는 에이전트(`FEEDBACK_FOR` = ⑤)에만 허용한다.
    파일 이름만 본다 (내용은 보지 않는다). in/이 없는 에이전트는 건너뛴다.
    """
    run_dir = Path(run_dir)
    problems: list[str] = []
    shared_ok = _shared_names(run_dir / SHARED_DIR)
    for agent_id in p.agents:
        in_dir = run_dir / agent_id / "in"
        if in_dir.is_symlink():
            problems.append(f"{agent_id}: in/ 이 링크다 (복사한 폴더여야 한다)")
            continue
        if not in_dir.is_dir():
            continue

        found: set[str] = set()
        for path in sorted(in_dir.rglob("*")):
            rel = path.relative_to(in_dir).as_posix()
            if path.is_symlink():
                problems.append(f"{agent_id}: in/{rel} — 링크는 허용되지 않는다 (복사해야 한다)")
            elif not path.is_dir():
                found.add(rel)

        try:
            extra_ok = {FEEDBACK} if agent_id in FEEDBACK_FOR else set()
            allowed = {part: _plan(p, agent_id, part).names() | shared_ok | extra_ok for part in _part_names(p, agent_id)}
        except WorkdirError as e:
            problems.append(f"{agent_id}: 허용 목록을 만들 수 없다 ({e})")
            continue
        # 남는 파일이 가장 적은 부분을 기준으로 알린다 (정상이면 남는 파일이 없는 부분이 있다).
        # 같으면 허용 목록이 더 좁은 부분을 기준으로 삼는다.
        part, names = min(allowed.items(), key=lambda x: (len(found - x[1]), len(x[1])))
        extras = found - names
        where = f"{agent_id}({part})" if part else agent_id
        for rel in sorted(extras):
            problems.append(f"{where}: in/{rel} — 허용되지 않은 파일")
    return problems
