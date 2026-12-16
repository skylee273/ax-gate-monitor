#!/usr/bin/env python3
"""Claude Code hook 진입점. `.claude/settings.json`이 부른다 (stdin: hook 입력 JSON).

  pre-bash       위험 명령 차단 (이 장치만 Bash 명령을 막는다)
  pre-edit       기준값·합격선 구역을 바꾸는 편집이면 사람에게 묻는다 (유일한 멈춤 지점)
  post-edit      위험 경로 편집 기록 + 승인된 gate 변경 기록 (멈추지 않는다)
  session-start  git pre-commit hook 연결
  stop-failure   한도 도달 등으로 턴이 끊긴 사실 기록

hook 자체의 오류는 작업을 막지 않는다 (fail-open). 막는 판단은 순수 함수(decide_*)가 한다.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import core  # noqa: E402

# (정규식, 이유, 지식 키)
BASH_DENY = [
    (r"\bgit\s+push\b[^|;&]*(--force(?!-with-lease)|\s-f\b)", "강제 push는 막혀 있다.", "danger-force-push"),
    (r"\bgit\s+reset\s+--hard", "git reset --hard는 막혀 있다.", "danger-reset"),
    (r"DROP\s+TABLE", "DROP TABLE은 막혀 있다.", "danger-sql"),
    (r"--no-verify|\bgit\b[^|;&]*\bcommit\b[^|;&\"']*\s-[a-mo-zA-Z]*n[a-zA-Z]*(\s|$)|\bgit\s+-c\s+core\.hooksPath|\bgit\s+config\b(?![^|;&]*--get)[^|;&]*core\.hooksPath", "커밋 검사를 건너뛰거나 hook 경로를 바꾸는 것은 막혀 있다. 검사가 틀렸다면 검사를 고쳐라.", "bypass-precommit"),
    (r"log\.py\s+approve-gate", "기준값·합격선 승인은 사람만 한다. 사용자에게 승인을 요청하라.", "bypass-gate"),
    (r">>?\s*\S*review/log/events\.jsonl|\b(tee|sed|cp|mv)\b[^|;&]*review/log/events\.jsonl", "실행 로그는 scripts/review/log.py로만 쓴다 (승인 기록 위조 방지).", "bypass-gate"),
    (r"\b(cat|head|tail|less|more|sed|awk|grep|rg|cp|strings|xxd)\b[^|;&]*harness-tests/hidden", "숨긴 정답(harness-tests/hidden)은 읽지 않는다. 실행 결과만 본다.", "hidden-answers"),
]


def strip_heredocs(command: str) -> str:
    """heredoc 본문은 실행되는 명령이 아니라 파일에 쓰는 글이다. 본문을 빼고 검사한다 (문서에 적힌 'rm -rf'에 걸리지 않게)."""
    out, end = [], None
    for ln in command.splitlines():
        if end is not None:
            if ln.strip() == end:
                end = None
            continue
        out.append(ln)
        m = re.search(r"(?<!<)<<(?!<)-?\s*(['\"]?)([A-Za-z_][A-Za-z0-9_]*)\1", ln)
        if m and not re.search(r"\b(bash|sh|zsh|ssh|eval|xargs)\b", ln):  # 셸로 흘러갈 수 있는 heredoc은 그대로 검사한다
            end = m.group(2)
    return "\n".join(out)


def decide_bash(command: str) -> tuple[str, str] | None:
    """막아야 하면 (이유, 키), 아니면 None."""
    command = strip_heredocs(command)
    for seg in re.split(r"[|;&\n]", command):  # rm: 플래그가 나뉘어 있어도(-r -f, -Rf) 재귀+강제면 막는다
        words = seg.split()
        if "rm" in words:
            flags = "".join(w[1:] for w in words[words.index("rm") + 1:] if re.fullmatch(r"-[a-zA-Z]+", w)).lower()
            if ("r" in flags and "f" in flags) or "--recursive" in seg and "--force" in seg:
                return "재귀 강제 삭제(rm -rf)는 막혀 있다. 지울 대상을 지정해 rm -r 또는 git clean을 써라.", "danger-rm"
    for pattern, reason, key in BASH_DENY:
        if re.search(pattern, command, re.IGNORECASE if "DROP" in pattern else 0):
            return reason, key
    return None


def decide_edit(rel: str, old_text: str | None, tool_name: str, tool_input: dict, config: dict) -> list[dict]:
    """이 편집이 바꾸는 gate 목록 (비어 있으면 그대로 진행)."""
    new_text = core.apply_edit(old_text, tool_name, tool_input)
    return core.changed_gates(rel, old_text, new_text, config)


def _read(rel: str) -> str | None:
    try:
        return (core.ROOT / rel).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def _out(obj: dict) -> None:
    print(json.dumps(obj, ensure_ascii=False))


def pre_bash(inp: dict) -> None:
    hit = decide_bash(inp.get("tool_input", {}).get("command", ""))
    if not hit:
        return
    reason, key = hit
    core.append_event(core.make_event("guard-block", reason, key=key, session=inp.get("session_id", "")))
    _out({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                 "permissionDecisionReason": f"[검토 장치] {reason}"}})


def pre_edit(inp: dict) -> None:
    ti = inp.get("tool_input", {})
    rel = core.rel_path(ti.get("file_path", ""))
    if not rel:
        return
    config = core.load_config()
    gates = decide_edit(rel, _read(rel), inp.get("tool_name", ""), ti, config)
    # 이 파일에 남아 있던 승인 대기는 항상 버린다 — 거절된 요청이 나중의 다른 편집으로 승인 기록이 되지 않게
    state = core.load_state()
    had = state.get("pendingGates", {}).pop(rel, None)
    if not gates:
        if had:
            core.save_state(state)
        return
    new_text = core.apply_edit(_read(rel), inp.get("tool_name", ""), ti)
    state.setdefault("pendingGates", {})[rel] = {"_tool": inp.get("tool_use_id", ""), **{g["id"]: core.region_hash(new_text, g) for g in gates}}
    core.save_state(state)
    names = ", ".join(f"{g['id']}({g.get('설명', '')})" for g in gates)
    core.append_event(core.make_event("gate-ask", f"{rel}: {names}", key="gate-change", session=inp.get("session_id", ""), file=rel,
                                      gates=[g["id"] for g in gates]))
    _out({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask",
                                 "permissionDecisionReason": f"[검토 장치] 기준값·합격선 변경: {names}. 사람의 판단이 필요하다. 거절되면 값을 바꾸지 말고 결과를 그대로 기록하라."}})


def post_edit(inp: dict) -> None:
    ti = inp.get("tool_input", {})
    rel = core.rel_path(ti.get("file_path", ""))
    if not rel:
        return
    config = core.load_config()
    session = inp.get("session_id", "")
    state = core.load_state()
    text = _read(rel)

    pending = state.get("pendingGates", {}).pop(rel, None)
    if pending and pending.get("_tool", "") == inp.get("tool_use_id", ""):  # 물어본 바로 그 편집일 때만
        for g in core.gates_for(rel, config):
            if pending.get(g["id"]) == core.region_hash(text, g):
                core.append_event(core.make_event("gate-approved", f"{rel}: {g['id']} 변경을 사람이 승인", key="gate-change", session=session,
                                                  file=rel, gate=g["id"], hash=pending[g["id"]], via="편집 승인"))

    context = None
    if core.is_risk(rel, config):
        touched = state.setdefault("touched", [])
        if rel not in touched:
            first = not touched
            touched.append(rel)
            core.append_event(core.make_event("risk-touch", rel, key="risk-touch", session=session, file=rel))
            if first:
                context = ("[검토 장치] 위험 경로를 건드렸다. 이 작업은 커밋 전에 step-reviewer 검토 대상이다 "
                           "(python3 scripts/review/prepare.py → step-reviewer 에이전트 → 1회 수정 → python3 scripts/review/log.py review). 지금 멈출 필요는 없다.")
    core.save_state(state)
    if context:
        _out({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": context}})


def session_start(_inp: dict) -> None:
    if not (core.ROOT / ".git").exists():
        return
    cur = subprocess.run(["git", "config", "--get", "core.hooksPath"], cwd=core.ROOT, capture_output=True, text=True).stdout.strip()
    if cur != "scripts/githooks":
        subprocess.run(["git", "config", "core.hooksPath", "scripts/githooks"], cwd=core.ROOT, check=False)


def stop_failure(inp: dict) -> None:
    """한도 도달 · API 오류로 턴이 끊긴 사실을 남긴다 (재개는 autoContinueAtUsageLimit 설정이 맡는다)."""
    reason = str(inp.get("error") or inp.get("reason") or inp.get("stop_reason") or "알 수 없음")[:200]
    key = "usage-limit" if re.search(r"limit|rate|usage|429", reason, re.I) else "turn-failed"
    core.append_event(core.make_event("error", f"턴이 끊김: {reason}", key=key, session=inp.get("session_id", "")))


HANDLERS = {"stop-failure": stop_failure, "pre-bash": pre_bash, "pre-edit": pre_edit, "post-edit": post_edit, "session-start": session_start}

if __name__ == "__main__":
    try:
        raw = sys.stdin.read()
        HANDLERS[sys.argv[1]](json.loads(raw) if raw.strip() else {})
    except Exception as e:  # hook 오류로 작업을 막지 않는다
        print(f"[검토 장치] hook 오류(무시하고 진행): {e}", file=sys.stderr)
    sys.exit(0)
