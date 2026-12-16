#!/usr/bin/env python3
"""git pre-commit 검사 (scripts/githooks/pre-commit이 부른다). 산출물이 만들어지는 시점의 자동 검사.

1. 기준값·합격선 구역이 사람 승인 없이 바뀌었으면 커밋을 막는다 (hook을 우회한 변경의 마지막 방어선).
2. 스테이징된 파일 종류에 맞는 검사만 돌린다 (타입 검사 · 테스트 · 빌드 · pytest). 실패하면 커밋을 막는다.
3. 위험 경로 파일이 검토 기록 없이 올라오면 경고하고 로그에 남긴다 (막지 않는다).
"""
from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import core  # noqa: E402

LOG_REL = "review/log/events.jsonl"


def git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=core.ROOT, capture_output=True, text=True)


def show(ref: str, rel: str) -> str | None:
    r = git("show", f"{ref}:{rel}")
    return r.stdout if r.returncode == 0 else None


def plan_checks(staged: list[str]) -> list[list[str]]:
    """스테이징된 파일 목록 → 돌릴 명령 목록 (순수 함수)."""
    def any_(pred) -> bool:
        return any(pred(f) for f in staged)

    cmds: list[list[str]] = []
    ts = any_(lambda f: (f.startswith(("apps/", "packages/")) and f.endswith((".ts", ".tsx", ".json", ".css", ".html")))
              or (f.startswith("scripts/") and f.endswith(".ts"))
              or f in ("package.json", "package-lock.json", "tsconfig.base.json", "vitest.config.ts"))
    if ts:
        cmds += [["npm", "run", "typecheck"], ["npm", "test"]]
    if any_(lambda f: f.startswith("apps/web/")):
        cmds.append(["npm", "run", "build"])
    if any_(lambda f: f.startswith(("scripts/agents/", "agents/", ".claude/skills/"))):
        cmds.append(["python3", "-m", "pytest", "scripts/agents", "-q"])
    if any_(lambda f: f.startswith(("scripts/review/", "scripts/githooks/", "knowledge/")) or f == "review/config.json"):
        cmds.append(["python3", "-m", "pytest", "scripts/review", "-q"])
    if any_(lambda f: f.startswith("phases/") and f.endswith(".md")):
        cmds.append(["python3", "scripts/review/check_steps.py"])
    if any_(lambda f: f in ("scripts/execute.py", "scripts/test_execute.py")):
        cmds.append(["python3", "-m", "pytest", "scripts/test_execute.py", "-q"])
    return cmds


def unapproved_gates(staged: list[str], config: dict, events: list[dict], head, index) -> list[str]:
    """승인 없이 바뀐 gate 설명 목록. head/index는 (rel) → 내용|None 함수."""
    out = []
    for rel in staged:
        for g in core.gates_for(rel, config):
            before, after = head(rel), index(rel)
            if before is None and "file" in g:  # 파일 gate의 새 파일은 gate를 새로 만드는 것. glob gate(숨긴 정답)는 새 파일도 승인 대상
                continue
            if core.gate_region(before, g) == core.gate_region(after, g):
                continue
            if not core.gate_approved(events, g["id"], core.region_hash(after, g)):
                out.append(f"{rel} — {g['id']} ({g.get('설명', '')})")
    return out


def unreviewed(staged: list[str], config: dict, events: list[dict], index) -> list[str]:
    reviewed = set()
    for e in events:
        if e.get("type") == "review":
            reviewed.update((f, h) for f, h in (e.get("hashes") or {}).items())
    out = []
    for rel in staged:
        if not core.is_risk(rel, config) or rel == LOG_REL:
            continue
        text = index(rel)
        if text is None:
            continue
        if (rel, hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]) not in reviewed:
            out.append(rel)
    return out


def main() -> int:
    staged = [f for f in git("diff", "--cached", "--name-only", "--diff-filter=ACMRD").stdout.splitlines() if f]
    if not staged:
        return 0
    work_config = core.load_config()
    # gate · 위험 경로 목록은 HEAD 기준이다 — 작업 폴더의 설정을 고쳐서 검사를 피하지 못하게
    config = core.parse_config(show("HEAD", "review/config.json")) or work_config
    events = core.read_events()

    bad = unapproved_gates(staged, config, events, lambda r: show("HEAD", r), lambda r: show("", r))
    if bad:
        print("[검토 장치] 기준값·합격선이 사람 승인 없이 바뀌었다. 커밋을 막는다:", file=sys.stderr)
        for b in bad:
            print(f"  - {b}", file=sys.stderr)
        print("  값을 되돌리거나, 사용자가 직접 `python3 scripts/review/log.py approve-gate <gate-id>`를 실행해야 한다.", file=sys.stderr)
        return 1

    if ".claude/settings.json" in staged:
        try:
            json.loads(show("", ".claude/settings.json") or "")
        except json.JSONDecodeError as e:
            print(f"[검토 장치] .claude/settings.json이 올바른 JSON이 아니다: {e}", file=sys.stderr)
            return 1

    results = []
    for cmd in plan_checks(staged):
        r = subprocess.run(cmd, cwd=core.ROOT, capture_output=True, text=True)
        results.append((" ".join(cmd), r.returncode))
        if r.returncode != 0:
            print(f"[검토 장치] 검사 실패: {' '.join(cmd)}\n{(r.stdout + r.stderr)[-3000:]}", file=sys.stderr)
            core.append_event(core.make_event("check", f"커밋 검사 실패: {' '.join(cmd)}", key="check-fail", files=len(staged)))
            return 1

    missing = unreviewed(staged, config, events, lambda r: show("", r))
    wrote = False
    if results:
        core.append_event(core.make_event("check", "커밋 검사 통과: " + ", ".join(c for c, _ in results), key="check-pass", files=len(staged)))
        wrote = True
    if missing:
        print("[검토 장치] 경고: 검토 기록 없이 올라온 위험 경로 파일 (커밋은 진행):", file=sys.stderr)
        for m in missing:
            print(f"  - {m}", file=sys.stderr)
        core.append_event(core.make_event("review-missing", f"검토 기록 없는 위험 경로 {len(missing)}개", key="review-missing", files=missing))
        wrote = True
    if wrote:
        git("add", "--", LOG_REL)  # 이번 커밋에 로그를 함께 싣는다
    return 0


if __name__ == "__main__":
    sys.exit(main())
