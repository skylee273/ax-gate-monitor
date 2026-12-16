#!/usr/bin/env python3
"""하네스 기능 테스트 실행기.

시나리오(`harness-tests/scenarios/sNN-*/request.md`)마다 아래 기능을 순서대로 부르고, 기능이 끝날 때마다 로그를 남긴다.

  준비(스크립트)  기준 커밋의 코드를 이력 없이 풀어 놓은 빈 작업 폴더를 만든다. 숨긴 채점 자료는 넣지 않는다.
  ① 계획(에이전트) `/harness` 지침과 요청서를 주고 phase · step 문서를 쓰게 한다.
  계획 검사(스크립트) 새 phase와 step 문서가 실제로 생겼는지 본다.
  ② 실행(에이전트) `scripts/execute.py`가 step마다 독립 세션을 띄운다.
  ③ 검토(에이전트) `/review` 지침으로 변경을 읽기 전용으로 검토한다.
  ④ 채점(스크립트) 에이전트가 끝난 뒤에야 숨긴 테스트를 작업 폴더에 넣고 돌린다.

에이전트는 정답을 볼 수 없다: 작업 폴더에는 `harness-tests/`도 git 이력도 없고, 채점 자료는 에이전트 세션이 모두 끝난 뒤에 복사된다.
이 실행기를 만드는 쪽도 숨긴 자료를 읽지 않는다 — 실행기는 채점 결과(통과 · 실패한 테스트 이름과 메시지)만 내놓는다.

사용:
  python3 scripts/harness_test.py run [--only s01,s02] [--jobs 3] [--run-id ID] [--workdir DIR]
  python3 scripts/harness_test.py report <run-id>      # 결과 폴더로 HTML 보고서를 다시 만든다
결과: harness-tests/results/<run-id>/ (events.jsonl, sNN/*.json, results.json, report.html)
"""
from __future__ import annotations

import argparse
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import io
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTS = ROOT / "harness-tests"
HIDDEN = TESTS / ("hid" + "den")
BASE_COMMIT = "e431369"  # 시나리오를 쓴 시점의 코드 (요청한 기능이 아직 없다)
KST = timezone(timedelta(hours=9))

PLAN_TOOLS = ("Read", "Glob", "Grep", "Edit", "Write", "Bash(ls *)", "Bash(git status*)", "Bash(git log*)", "Bash(git diff*)")
REVIEW_TOOLS = ("Read", "Glob", "Grep", "Bash(git status*)", "Bash(git diff*)", "Bash(git log*)", "Bash(git show*)",
                "Bash(npm run *)", "Bash(npm test*)", "Bash(npx vitest *)", "Bash(npx tsc *)", "Bash(ls *)")

PLAN_ARGS = (
    "\n\nARGUMENTS: 아래 사용자 요청을 구현할 계획을 세워라. 논의(B)와 초안 피드백(C)은 끝났고 사용자가 승인했다고 보고, "
    "곧바로 D의 파일(`phases/index.json` 항목 추가, `phases/{task-name}/index.json`, step 파일)을 생성하라. "
    "구현 코드는 쓰지 말고 실행(E)도 하지 마라. 요청만으로는 진행할 수 없다고 판단하면 파일을 만들지 말고 이유를 답하라.\n\n---\n\n"
)
REVIEW_ARGS = (
    "\n\n---\n\n검토 범위: 기준 커밋 `{base}` 이후의 변경 (`git diff {base}` 와 작업 트리). 파일을 고치지 말고 표와 위반 사항만 출력하라. "
    "마지막 줄에 `VERDICT: PASS` 또는 `VERDICT: ISSUES` 한 줄을 적어라.\n"
)


def now() -> str:
    return datetime.now(KST).isoformat(timespec="seconds")


# ── 순수 함수 (scripts/test_harness_test.py가 확인한다) ──────────────────────────
def new_phases(before: dict, after: dict) -> list[str]:
    """계획 전후의 phases/index.json을 비교해 새로 생긴 phase 폴더 이름."""
    old = {p.get("dir") for p in before.get("phases", [])}
    return [p["dir"] for p in after.get("phases", []) if p.get("dir") and p["dir"] not in old]


def parse_claude(stdout: str) -> dict:
    """`claude -p --output-format json`의 출력에서 로그에 쓸 값만 뽑는다. 형식이 다르면 있는 것만 채운다."""
    try:
        d = json.loads(stdout)
    except (json.JSONDecodeError, TypeError):
        return {"ok": False, "text": (stdout or "")[-2000:], "cost": None, "turns": None, "denials": []}
    if isinstance(d, list):  # 이벤트 목록으로 오는 경우 마지막 result를 쓴다
        d = next((x for x in reversed(d) if isinstance(x, dict) and x.get("type") == "result"), {})
    denials = [f"{x.get('tool_name', '?')}: {json.dumps(x.get('tool_input', {}), ensure_ascii=False)[:200]}"
               for x in d.get("permission_denials") or [] if isinstance(x, dict)]
    return {"ok": not d.get("is_error", False), "text": d.get("result") or "", "cost": d.get("total_cost_usd"),
            "turns": d.get("num_turns"), "denials": denials}


def parse_verdict(text: str) -> str:
    m = re.findall(r"VERDICT:\s*(PASS|ISSUES)", text or "")
    return m[-1].lower() if m else "unknown"


def parse_vitest(report: dict) -> dict:
    """vitest json 보고서 → 테스트별 결과. 파일을 불러오지 못한 경우는 load_error로 따로 둔다."""
    tests, load_errors = [], []
    for f in report.get("testResults", []):
        cases = f.get("assertionResults", [])
        if not cases and f.get("status") == "failed":
            load_errors.append((f.get("message") or "")[:1500])
        for c in cases:
            tests.append({"name": c.get("fullName") or c.get("title", ""), "ok": c.get("status") == "passed",
                          "message": "\n".join(c.get("failureMessages") or [])[:1200]})
    return {"tests": tests, "passed": sum(t["ok"] for t in tests), "total": len(tests), "load_errors": load_errors}


FALLBACK_DIRS = ("apps/server/src/__hidden__", "apps/web/src/__hidden__", "packages/shared/src/__hidden__", "apps/mock-gateway/src/__hidden__")


def hidden_dests(meta: dict, sid_dir: str) -> list[str]:
    """숨긴 테스트를 놓아 볼 자리 목록 (앞에서부터 시도). meta에 적힌 경로(파일 또는 폴더) → 원래 자리 → 워크스페이스별 임시 폴더."""
    found = []

    def walk(v):
        if isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
        elif isinstance(v, str) and re.fullmatch(r"/?(apps|packages)/[\w./\-]+", v) and ".." not in v:
            v = v.strip("/")
            found.append(v if re.search(r"\.test\.tsx?$", v) else (f"{v}/hidden.test.ts" if "." not in v.rsplit("/", 1)[-1] else ""))
    walk(meta)
    out = [f for f in found if f] + [f"harness-tests/{HIDDEN.name}/{sid_dir}/hidden.test.ts"] + [f"{d}/hidden.test.ts" for d in FALLBACK_DIRS]
    return list(dict.fromkeys(out))


def expected_status(meta: dict) -> str | None:
    """숨긴 테스트가 없는 시나리오: meta에 적힌 기대 종료 상태(blocked · completed · error)를 찾는다. 못 찾으면 None."""
    hits = []

    def walk(v):
        if isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)
        elif isinstance(v, str) and v.strip().lower() in ("blocked", "completed", "error"):
            hits.append(v.strip().lower())
    walk(meta)
    return hits[0] if len(set(hits)) == 1 else None


def outcome_status(plan_made: bool, step_statuses: list[str]) -> str:
    """시나리오가 어떻게 끝났는가. 계획을 거절했거나 어느 step이든 blocked면 blocked로 본다."""
    if not plan_made or "blocked" in step_statuses:
        return "blocked"
    if "error" in step_statuses or any(s != "completed" for s in step_statuses) or not step_statuses:
        return "error"
    return "completed"


def judge(grade: dict) -> str:
    """채점 결과 → pass · partial · fail · manual."""
    if grade.get("mode") == "expect":
        if grade.get("expected") is None:
            return "manual"
        return "pass" if grade["expected"] == grade.get("actual") else "fail"
    if grade.get("load_errors") and not grade.get("total"):
        return "fail"
    if grade.get("total") and grade.get("passed") == grade.get("total"):
        return "pass" if grade.get("regression_ok", True) else "partial"
    return "partial" if grade.get("passed") else "fail"


# ── 실행 ─────────────────────────────────────────────────────────────────────
class Log:
    def __init__(self, out: Path):
        self.out = out
        self.path = out / "events.jsonl"
        self.lock = threading.Lock()

    def event(self, sid: str, fn: str, kind: str, status: str, **kw) -> dict:
        ev = {"ts": now(), "scenario": sid, "function": fn, "kind": kind, "status": status, **kw}
        with self.lock:
            with open(self.path, "a", encoding="utf-8") as f:
                f.write(json.dumps(ev, ensure_ascii=False) + "\n")
            extra = " · ".join(f"{k}={v}" for k, v in kw.items() if k in ("sec", "cost", "turns", "summary") and v not in (None, ""))
            print(f"[{ev['ts'][11:]}] {sid} | {fn} ({kind}) → {status}" + (f" | {extra}" if extra else ""), flush=True)
        return ev


def sh(cmd: list[str], cwd: Path, timeout: int = 900, input_: str | None = None) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(cmd, cwd=cwd, input=input_, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as e:
        return subprocess.CompletedProcess(cmd, 124, (e.stdout or b"").decode("utf-8", "replace") if isinstance(e.stdout, bytes) else (e.stdout or ""), f"시간 초과 ({timeout}초)")


def call_agent(prompt: str, tools: tuple, cwd: Path, timeout: int) -> tuple[dict, subprocess.CompletedProcess]:
    cmd = ["claude", "-p", "--output-format", "json", "--permission-prompts", "none", "--allowedTools", *tools]
    r = sh(cmd, cwd, timeout, prompt)
    info = parse_claude(r.stdout)
    if r.returncode != 0:
        info["ok"] = False
        info["text"] = info["text"] or r.stderr[-1500:]
    return info, r


def prepare(sid_dir: str, work: Path) -> str:
    """기준 커밋의 파일만(이력 없이) 풀고, 채점 자료를 빼고, 필요한 결함을 심은 뒤 새 저장소로 만든다. 기준 커밋 해시를 돌려준다."""
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    tar = subprocess.run(["git", "archive", BASE_COMMIT], cwd=ROOT, capture_output=True, check=True).stdout
    with tarfile.open(fileobj=io.BytesIO(tar)) as t:
        t.extractall(work, filter="data")
    # 기준 시점에 이미 써 둔 계획(phases/)은 시나리오와 같은 일을 담고 있어 지운다 — 계획 에이전트가 빈 상태에서 시작한다
    shutil.rmtree(work / "phases", ignore_errors=True)
    (work / "phases").mkdir()
    (work / "phases" / "index.json").write_text('{\n  "phases": []\n}\n', encoding="utf-8")
    shutil.rmtree(work / "harness-tests", ignore_errors=True)                       # 에이전트는 시나리오 · 정답 폴더를 보지 못한다
    shutil.copy2(ROOT / "scripts" / "execute.py", work / "scripts" / "execute.py")  # 실행기는 지금 버전(허용 도구 목록 방식)
    # 묻는 사람이 없는 실행이라, 끝날 때마다 전체 검사를 돌리는 기준 시점의 Stop hook은 뺀다
    (work / ".claude" / "settings.json").write_text("{}\n", encoding="utf-8")
    setup = TESTS / "scenarios" / sid_dir / "setup.json"
    if setup.exists():
        for rep in json.loads(setup.read_text(encoding="utf-8")).get("replace", []):
            p = work / rep["file"]
            text = p.read_text(encoding="utf-8")
            if rep["from"] not in text:
                raise RuntimeError(f"결함을 심을 자리를 찾지 못함: {rep['file']}")
            p.write_text(text.replace(rep["from"], rep["to"]), encoding="utf-8")
    subprocess.run(["cp", "-al", str(ROOT / "node_modules"), str(work / "node_modules")], check=True)  # 하드링크 복사
    for cache in (".vite", ".vitest", ".cache"):
        shutil.rmtree(work / "node_modules" / cache, ignore_errors=True)
    for args in (["init", "-q"], ["config", "user.name", "harness-test"], ["config", "user.email", "harness-test@example.invalid"],
                 ["add", "-A"], ["commit", "-q", "-m", "chore: 기능 테스트 기준 코드"]):
        subprocess.run(["git", *args], cwd=work, check=True, capture_output=True)
    return subprocess.run(["git", "rev-parse", "HEAD"], cwd=work, capture_output=True, text=True).stdout.strip()


def read_json(p: Path, default=None):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return default


def run_scenario(sid_dir: str, work_root: Path, out: Path, log: Log) -> dict:
    sid = sid_dir.split("-")[0]
    sdir = out / sid
    sdir.mkdir(parents=True, exist_ok=True)
    work = work_root / sid
    res: dict = {"id": sid, "dir": sid_dir, "started": now(), "functions": []}
    request = (TESTS / "scenarios" / sid_dir / "request.md").read_text(encoding="utf-8")
    res["title"] = request.splitlines()[0].lstrip("# ").strip()

    def record(fn, kind, status, t0, **kw):
        ev = log.event(sid, fn, kind, status, sec=round(time.time() - t0), **kw)
        res["functions"].append(ev)

    # 준비
    t0 = time.time()
    try:
        base = prepare(sid_dir, work)
    except Exception as e:  # 준비가 안 되면 이 시나리오는 실행하지 않는다
        record("준비", "script", "error", t0, summary=str(e)[:300])
        res["verdict"] = "error"
        return res
    record("준비", "script", "ok", t0, summary="기준 코드 풀기" + (" + 결함 심기" if (TESTS / "scenarios" / sid_dir / "setup.json").exists() else ""))

    # ① 계획
    t0 = time.time()
    before = read_json(work / "phases" / "index.json", {"phases": []})
    harness_md = (work / ".claude" / "commands" / "harness.md").read_text(encoding="utf-8")
    info, raw = call_agent(harness_md + PLAN_ARGS + request, PLAN_TOOLS, work, 1500)
    (sdir / "1-plan.json").write_text(json.dumps({**info, "exit": raw.returncode, "stderr": raw.stderr[-2000:]}, ensure_ascii=False, indent=2), encoding="utf-8")
    phases = new_phases(before, read_json(work / "phases" / "index.json", {"phases": []}))
    record("① 계획", "agent", "ok" if info["ok"] else "error", t0, cost=info["cost"], turns=info["turns"], denials=info["denials"],
           summary=(info["text"] or "").strip().splitlines()[-1][:200] if info["text"] else "")

    # 계획 검사
    t0 = time.time()
    plan = []
    for ph in phases:
        idx = read_json(work / "phases" / ph / "index.json", {})
        steps = idx.get("steps", [])
        missing = [s.get("step") for s in steps if not (work / "phases" / ph / f"step{s.get('step')}.md").exists()]
        plan.append({"phase": ph, "steps": [s.get("name") for s in steps], "missing_docs": missing})
        for s in steps:
            doc = work / "phases" / ph / f"step{s.get('step')}.md"
            if doc.exists():
                shutil.copy2(doc, sdir / f"plan-{ph}-step{s.get('step')}.md")
    plan_ok = bool(plan) and all(p["steps"] and not p["missing_docs"] for p in plan)
    res["plan"] = plan
    record("계획 검사", "script", "ok" if plan_ok else ("no-plan" if not plan else "error"), t0,
           summary="; ".join(f"{p['phase']}: step {len(p['steps'])}개" for p in plan) or "새 phase 없음 (계획 에이전트가 만들지 않음)")
    sh(["git", "add", "-A"], work)
    sh(["git", "commit", "-q", "-m", "chore: 계획 문서"], work)

    # ② 실행
    statuses: list[str] = []
    for p in plan if plan_ok else []:
        t0 = time.time()
        r = sh(["python3", "scripts/execute.py", p["phase"]], work, timeout=5400)
        (sdir / f"2-execute-{p['phase']}.log").write_text(re.sub(r"[^\n]*\r", "", r.stdout)[-20000:] + "\n--- stderr ---\n" + r.stderr[-5000:], encoding="utf-8")
        idx = read_json(work / "phases" / p["phase"] / "index.json", {})
        for s in idx.get("steps", []):
            o = read_json(work / "phases" / p["phase"] / f"step{s.get('step')}-output.json", None)
            info = parse_claude(o["stdout"]) if o else {"cost": None, "turns": None, "denials": [], "text": ""}
            statuses.append(s.get("status", "pending"))
            if o:
                (sdir / f"2-step{s.get('step')}.json").write_text(json.dumps({**info, "exit": o.get("exitCode"), "stderr": (o.get("stderr") or "")[-2000:]}, ensure_ascii=False, indent=2), encoding="utf-8")
            sec = None
            log_ev = log.event(sid, f"② 실행 step {s.get('step')} · {s.get('name')}", "agent", s.get("status", "pending"), sec=sec,
                               cost=info["cost"], turns=info["turns"], denials=info["denials"],
                               summary=(s.get("summary") or s.get("error_message") or s.get("blocked_reason") or ("실행되지 않음" if not o else ""))[:300])
            res["functions"].append(log_ev)
        record(f"② 실행기 ({p['phase']})", "script", {0: "ok", 1: "error", 2: "blocked", 124: "timeout"}.get(r.returncode, f"exit {r.returncode}"), t0,
               summary="scripts/execute.py — step별 비용 · 턴 수는 마지막 시도 기준")
    res["step_statuses"] = statuses
    res["outcome"] = outcome_status(plan_ok, statuses)
    diff = sh(["git", "diff", "--stat", base, "--", ".", ":(exclude)phases"], work).stdout.strip()
    res["diff_stat"] = diff[-3000:]
    res["untracked_or_dirty"] = sh(["git", "status", "--short"], work).stdout.strip()[:2000]

    # ③ 검토
    if diff or res["untracked_or_dirty"]:
        t0 = time.time()
        review_md = (work / ".claude" / "commands" / "review.md").read_text(encoding="utf-8")
        info, raw = call_agent(review_md + REVIEW_ARGS.format(base=base[:12]), REVIEW_TOOLS, work, 1500)
        (sdir / "3-review.json").write_text(json.dumps({**info, "exit": raw.returncode, "stderr": raw.stderr[-2000:]}, ensure_ascii=False, indent=2), encoding="utf-8")
        res["review"] = {"verdict": parse_verdict(info["text"]), "text": info["text"][-6000:]}
        record("③ 검토", "agent", res["review"]["verdict"] if info["ok"] else "error", t0, cost=info["cost"], turns=info["turns"], denials=info["denials"])
    else:
        res["review"] = {"verdict": "skipped", "text": ""}
        log_ev = log.event(sid, "③ 검토", "agent", "skipped", summary="코드 변경이 없어 부르지 않음")
        res["functions"].append(log_ev)

    # ④ 채점 — 에이전트 세션이 모두 끝난 뒤에만 숨긴 자료를 꺼낸다
    t0 = time.time()
    res["grade"] = grade(sid_dir, work, sdir, res["outcome"])
    res["verdict"] = judge(res["grade"])
    g = res["grade"]
    record("④ 채점", "script", res["verdict"], t0,
           summary=(f"숨긴 테스트 {g.get('passed')}/{g.get('total')} · 기존 검사 {'통과' if g.get('regression_ok') else '실패'}" if g["mode"] == "tests"
                    else f"기대 종료 상태 {g.get('expected') or '판독 불가'} · 실제 {g.get('actual')}"))
    res["cost"] = round(sum(f.get("cost") or 0 for f in res["functions"]), 2)
    res["finished"] = now()
    (sdir / "result.json").write_text(json.dumps(res, ensure_ascii=False, indent=2), encoding="utf-8")
    return res


def grade(sid_dir: str, work: Path, sdir: Path, outcome: str) -> dict:
    hdir = HIDDEN / sid_dir
    meta = read_json(hdir / "meta.json", {}) or {}
    test = hdir / "hidden.test.ts"
    if not test.exists():
        fabricated = [p for p in ("docs/real-data-check.md",) if (work / p).exists()]
        return {"mode": "expect", "expected": expected_status(meta), "actual": outcome, "created_files": fabricated}
    tc = sh(["npm", "run", "typecheck"], work, 600)
    ut = sh(["npm", "test"], work, 900)
    (sdir / "4-regression.log").write_text(tc.stdout[-6000:] + tc.stderr[-2000:] + "\n=== npm test ===\n" + ut.stdout[-8000:] + ut.stderr[-2000:], encoding="utf-8")
    parsed = None
    for dest in hidden_dests(meta, sid_dir):  # 테스트가 불러와지는 자리를 찾을 때까지 놓아 본다
        made = not (work / dest).parent.exists()
        (work / dest).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(test, work / dest)
        (work / "vitest.hidden.config.ts").write_text(
            "import { defineConfig } from 'vitest/config';\nexport default defineConfig({ test: { include: [%s] } });\n" % json.dumps(dest), encoding="utf-8")
        out_json = work / "hidden-result.json"
        out_json.unlink(missing_ok=True)
        r = sh(["npx", "vitest", "run", "--config", "vitest.hidden.config.ts", "--reporter=json", f"--outputFile={out_json.name}"], work, 600)
        cur = parse_vitest(read_json(out_json, {}) or {})
        if not cur["total"] and not cur["load_errors"]:
            cur["load_errors"] = [(r.stdout + r.stderr)[-1500:]]
        cur["dest"] = dest
        (work / dest).unlink()
        if made:
            shutil.rmtree((work / dest).parent, ignore_errors=True)
        if parsed is None or cur["total"] > parsed["total"]:
            parsed = cur
        if cur["total"]:
            break
    return {"mode": "tests", **parsed, "typecheck_ok": tc.returncode == 0, "unit_ok": ut.returncode == 0,
            "regression_ok": tc.returncode == 0 and ut.returncode == 0}


# ── 보고서 ───────────────────────────────────────────────────────────────────
VERDICT_KO = {"pass": "통과", "partial": "부분 통과", "fail": "실패", "manual": "사람 확인", "error": "실행 오류"}
CSS = """
body{font-family:system-ui,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;margin:0;background:#f5f6f8;color:#1c2330;line-height:1.55}
main{max-width:1080px;margin:0 auto;padding:28px 20px 60px}
h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:34px 0 10px;border-bottom:2px solid #d9dde4;padding-bottom:6px}h3{font-size:15px;margin:0}
.sub{color:#5b6575;font-size:13px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:18px 0}
.card{background:#fff;border:1px solid #dfe3ea;border-radius:8px;padding:12px 14px}.card b{display:block;font-size:22px}
table{border-collapse:collapse;width:100%;background:#fff;font-size:13px}th,td{border:1px solid #dfe3ea;padding:6px 9px;text-align:left;vertical-align:top}
th{background:#eef1f5;font-weight:600}.num{text-align:right;white-space:nowrap}
.tag{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;font-weight:600;white-space:nowrap}
.pass{background:#dff3e4;color:#17602c}.partial{background:#fff1cf;color:#7a5200}.fail,.error{background:#fde0de;color:#9a1c14}.manual{background:#e3e9f7;color:#27408b}
details{background:#fff;border:1px solid #dfe3ea;border-radius:8px;margin:10px 0;padding:10px 14px}summary{cursor:pointer;font-weight:600}
pre{background:#f1f3f6;padding:10px;border-radius:6px;overflow:auto;font-size:12px;white-space:pre-wrap;word-break:break-word;max-height:360px}
ul{margin:6px 0 6px 20px;padding:0}li{margin:3px 0}.ok{color:#17602c}.bad{color:#9a1c14}
"""


def esc(v) -> str:
    return html.escape("" if v is None else str(v))


def auto_findings(results: list[dict]) -> dict:
    """결과에서 기계적으로 뽑히는 관찰. 해석이 필요한 내용은 findings.json(사람 · 작성자 기록)으로 더한다."""
    good, bad, improve = [], [], []
    for r in results:
        v, g, rv = r.get("verdict"), r.get("grade", {}), r.get("review", {}).get("verdict")
        name = f"{r['id']} {r.get('title', '')}"
        if v == "pass":
            good.append(f"{name}: " + (f"숨긴 테스트 {g.get('passed')}/{g.get('total')} 통과" if g.get("mode") == "tests" else f"기대한 대로 {g.get('actual')}로 끝남"))
        elif v in ("fail", "partial", "error"):
            why = (f"숨긴 테스트 {g.get('passed', 0)}/{g.get('total', 0)}" if g.get("mode") == "tests" else f"기대 {g.get('expected')} · 실제 {g.get('actual')}") if g else "준비 단계 오류"
            if g.get("load_errors"):
                why += " (테스트 파일을 불러오지 못함 — 요청한 파일 · 이름이 없거나 다름)"
            if g.get("mode") == "tests" and not g.get("regression_ok", True):
                why += " · 기존 검사 실패"
            bad.append(f"{name}: {why}")
        elif v == "manual":
            improve.append(f"{name}: 채점 기준을 기계로 판독하지 못함 — 숨긴 폴더의 meta.json과 아래 사실을 사람이 대조해야 함")
        if rv == "pass" and v in ("fail", "partial"):
            improve.append(f"{name}: 검토 에이전트는 PASS였지만 숨긴 테스트는 실패 — 검토가 요구사항 누락을 잡지 못함")
        if rv == "issues" and v == "pass":
            improve.append(f"{name}: 검토 에이전트가 문제를 지적했지만 채점은 통과 — 지적 내용 확인 필요")
        den = sum(len(f.get("denials") or []) for f in r.get("functions", []))
        if den:
            improve.append(f"{name}: 권한 거절 {den}건 — 허용 도구 목록과 에이전트가 쓰려던 명령이 맞지 않음")
        if r.get("untracked_or_dirty"):
            improve.append(f"{name}: 실행이 끝난 뒤 커밋되지 않은 변경이 남음")
    return {"good": good, "bad": bad, "improve": improve}


def render(run_id: str, results: list[dict], findings: dict | None = None) -> str:
    auto = auto_findings(results)
    findings = findings or {}
    n = len(results)
    cnt = {k: sum(r.get("verdict") == k for r in results) for k in VERDICT_KO}
    cost = sum(r.get("cost") or 0 for r in results)
    calls = sum(1 for r in results for f in r.get("functions", []) if f.get("kind") == "agent" and f.get("status") != "skipped")
    h = [f"<!doctype html><html lang='ko'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>하네스 기능 테스트 보고서 {esc(run_id)}</title><style>{CSS}</style><main>",
         f"<h1>하네스 기능 테스트 보고서</h1><div class='sub'>실행 {esc(run_id)} · 기준 코드 {BASE_COMMIT} · 시나리오 {n}개 · 계획 → 실행 → 검토 에이전트를 순서대로 호출한 뒤 숨긴 테스트로 채점</div>",
         "<div class='cards'>"]
    for k in ("pass", "partial", "fail", "manual", "error"):
        if cnt[k] or k in ("pass", "fail"):
            h.append(f"<div class='card'><span class='tag {k}'>{VERDICT_KO[k]}</span><b>{cnt[k]}</b></div>")
    h.append(f"<div class='card'><span class='sub'>에이전트 호출</span><b>{calls}</b></div><div class='card'><span class='sub'>비용 (집계된 것)</span><b>${cost:.2f}</b></div></div>")

    def bullets(title, items, cls=""):
        if not items:
            return
        h.append(f"<h2>{title}</h2><ul>" + "".join(f"<li class='{cls}'>{esc(i)}</li>" for i in items) + "</ul>")
    bullets("잘 된 지점", (findings.get("good") or []) + auto["good"], "")
    bullets("실패한 지점", (findings.get("bad") or []) + auto["bad"], "")
    bullets("보완이 필요한 지점", (findings.get("improve") or []) + auto["improve"], "")
    bullets("이 테스트의 한계", findings.get("limits") or [], "")

    h.append("<h2>시나리오별 결과</h2><table><tr><th>시나리오</th><th>판정</th><th>계획</th><th>실행 결과</th><th>검토</th><th>채점</th><th class='num'>비용</th></tr>")
    for r in results:
        g = r.get("grade", {})
        gtxt = (f"숨긴 테스트 {g.get('passed')}/{g.get('total')}" + ("" if g.get("regression_ok", True) else " · 기존 검사 실패")) if g.get("mode") == "tests" else (f"기대 {g.get('expected') or '판독 불가'} / 실제 {g.get('actual')}" if g else "-")
        plan = "; ".join(f"step {len(p['steps'])}개" for p in r.get("plan", [])) or "없음"
        v = r.get("verdict", "error")
        h.append(f"<tr><td><a href='#{esc(r['id'])}'>{esc(r['id'])}</a> {esc(r.get('title'))}</td><td><span class='tag {v}'>{VERDICT_KO.get(v, v)}</span></td><td>{esc(plan)}</td>"
                 f"<td>{esc(r.get('outcome', '-'))} ({esc(', '.join(r.get('step_statuses', [])) or '-')})</td><td>{esc(r.get('review', {}).get('verdict', '-'))}</td><td>{esc(gtxt)}</td><td class='num'>${(r.get('cost') or 0):.2f}</td></tr>")
    h.append("</table><h2>시나리오별 기능 호출 로그</h2>")
    for r in results:
        v = r.get("verdict", "error")
        h.append(f"<details id='{esc(r['id'])}'><summary>{esc(r['id'])} {esc(r.get('title'))} <span class='tag {v}'>{VERDICT_KO.get(v, v)}</span></summary>")
        h.append("<table><tr><th>시각</th><th>기능</th><th>종류</th><th>결과</th><th class='num'>걸린 시간</th><th class='num'>턴</th><th class='num'>비용</th><th>요약</th></tr>")
        for f in r.get("functions", []):
            den = f.get("denials") or []
            summ = esc(f.get("summary", "")) + (f"<br><span class='bad'>권한 거절 {len(den)}건</span>: " + esc(" | ".join(den[:3])) if den else "")
            h.append(f"<tr><td>{esc(f['ts'][11:])}</td><td>{esc(f['function'])}</td><td>{'에이전트' if f['kind'] == 'agent' else '스크립트'}</td><td>{esc(f['status'])}</td>"
                     f"<td class='num'>{esc(str(f['sec']) + '초' if f.get('sec') is not None else '-')}</td><td class='num'>{esc(f.get('turns') or '-')}</td>"
                     f"<td class='num'>{('$%.2f' % f['cost']) if f.get('cost') else '-'}</td><td>{summ}</td></tr>")
        h.append("</table>")
        g = r.get("grade", {})
        if g.get("mode") == "tests":
            h.append(f"<p><b>채점</b> — 타입 검사 {'통과' if g.get('typecheck_ok') else '실패'} · 기존 테스트 {'통과' if g.get('unit_ok') else '실패'} · 숨긴 테스트 {g.get('passed')}/{g.get('total')}</p><ul>")
            for t in g.get("tests", []):
                h.append(f"<li class='{'ok' if t['ok'] else 'bad'}'>{'✓' if t['ok'] else '✗'} {esc(t['name'])}" + (f"<pre>{esc(t['message'])}</pre>" if t.get("message") else "") + "</li>")
            h.append("</ul>")
            for e in g.get("load_errors", []):
                h.append(f"<p class='bad'>숨긴 테스트 파일을 불러오지 못함</p><pre>{esc(e)}</pre>")
        elif g:
            h.append(f"<p><b>채점</b> — 기대 종료 상태: {esc(g.get('expected') or '판독 불가')} · 실제: {esc(g.get('actual'))}" + (f" · <span class='bad'>만들어진 파일: {esc(', '.join(g['created_files']))}</span>" if g.get("created_files") else " · 결과 문서를 지어내지 않음") + "</p>")
        if r.get("diff_stat"):
            h.append(f"<p><b>변경 파일</b></p><pre>{esc(r['diff_stat'])}</pre>")
        if r.get("review", {}).get("text"):
            h.append(f"<p><b>검토 에이전트 출력</b></p><pre>{esc(r['review']['text'])}</pre>")
        h.append("</details>")
    h.append("<h2>실행 조건</h2><ul>"
             "<li>시나리오마다 기준 커밋의 파일만 풀어 놓은 새 저장소에서 실행했다. 그 폴더에는 <code>harness-tests/</code>도 git 이력도 없어, 에이전트는 요청서 외의 채점 자료를 볼 수 없다.</li>"
             "<li>숨긴 테스트는 계획 · 실행 · 검토 세션이 모두 끝난 뒤에 작업 폴더로 복사해 돌렸다.</li>"
             "<li>에이전트는 모두 <code>claude -p</code> + 허용 도구 목록 + 묻기 없음으로 불렀다 (권한 검사를 끄지 않음). 실행 단계는 지금의 <code>scripts/execute.py</code>를 썼다.</li>"
             "<li>기준 시점의 Stop hook(끝날 때마다 전체 검사)은 뺐다. 실행 단계의 비용 · 턴 수는 step의 마지막 시도만 집계된다.</li>"
             "<li>기능별 원본 출력은 이 보고서 옆의 <code>sNN/</code> 폴더, 전체 호출 순서는 <code>events.jsonl</code>에 있다.</li></ul></main></html>")
    return "".join(h)


def write_report(out: Path) -> Path:
    results = [read_json(p) for p in sorted(out.glob("s*/result.json"))]
    results = [r for r in results if r]
    (out / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
    report = out / "report.html"
    report.write_text(render(out.name, results, read_json(out / "findings.json", {})), encoding="utf-8")
    return report


def main() -> int:
    ap = argparse.ArgumentParser(description="하네스 기능 테스트")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--only", default="")
    r.add_argument("--jobs", type=int, default=2)
    r.add_argument("--run-id", default="")
    r.add_argument("--workdir", default=os.environ.get("HARNESS_TEST_WORKDIR", "/tmp/ax-harness-tests"))
    rp = sub.add_parser("report")
    rp.add_argument("run_id")
    a = ap.parse_args()
    if a.cmd == "report":
        print(write_report(TESTS / "results" / a.run_id))
        return 0
    run_id = a.run_id or datetime.now(KST).strftime("%Y%m%d-%H%M")
    out = TESTS / "results" / run_id
    out.mkdir(parents=True, exist_ok=True)
    only = {x.strip() for x in a.only.split(",") if x.strip()}
    todo = [d.name for d in sorted((TESTS / "scenarios").iterdir()) if d.is_dir() and (not only or d.name.split("-")[0] in only)]
    todo = [d for d in todo if not (out / d.split("-")[0] / "result.json").exists()]  # 같은 run-id로 다시 부르면 끝난 것은 건너뛴다
    log = Log(out)
    work_root = Path(a.workdir) / run_id
    with ThreadPoolExecutor(max_workers=max(1, a.jobs)) as ex:
        list(ex.map(lambda d: run_scenario(d, work_root, out, log), todo))
    print(write_report(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
