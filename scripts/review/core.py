"""검토 체계 공통 함수 (표준 라이브러리만).

- 설정(review/config.json) 읽기, 위험 경로 · gate 구역 판정
- 실행 로그(review/log/events.jsonl) 추가 · 읽기
- 세션 상태(review/.state.json, git에 올리지 않음)

판정 함수는 파일 내용과 설정을 인자로 받는 순수 함수다. 파일 · 시각 접근은 얇은 래퍼에서만 한다.
"""
from __future__ import annotations

import fnmatch
import hashlib
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONFIG_PATH = ROOT / "review" / "config.json"
LOG_PATH = ROOT / "review" / "log" / "events.jsonl"
STATE_PATH = ROOT / "review" / ".state.json"
KST = timezone(timedelta(hours=9))

EVENT_TYPES = (
    "risk-touch", "guard-block", "gate-ask", "gate-approved",
    "check", "review", "review-missing", "step", "deviation", "error", "note", "knowledge",
)


def load_config(path: Path = CONFIG_PATH) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def parse_config(text: str | None) -> dict | None:
    try:
        return json.loads(text) if text else None
    except json.JSONDecodeError:
        return None


def rel_path(file_path: str, root: Path = ROOT) -> str | None:
    """저장소 기준 상대 경로. 저장소 밖이면 None."""
    p = Path(file_path)
    if not p.is_absolute():
        p = root / p
    try:
        return p.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return None


def match_glob(rel: str, pattern: str) -> bool:
    if pattern.endswith("/**"):
        return rel.startswith(pattern[:-2])
    return fnmatch.fnmatchcase(rel, pattern)


def is_risk(rel: str, config: dict) -> bool:
    return any(match_glob(rel, p) for p in config.get("riskPaths", []))


def gates_for(rel: str, config: dict) -> list[dict]:
    out = []
    for g in config.get("gates", []):
        if g.get("file") == rel or ("glob" in g and match_glob(rel, g["glob"])):
            out.append(g)
    return out


def gate_region(text: str | None, gate: dict) -> str:
    """gate가 지키는 구역의 내용. start만 있으면 일치하는 줄 전부, end가 있으면 start~end 구간, 둘 다 없으면 파일 전체."""
    if text is None:
        return ""
    lines = [ln.rstrip() for ln in text.splitlines()]
    start = gate.get("start")
    if not start:
        return "\n".join(lines).strip()
    s_re = re.compile(start)
    end = gate.get("end")
    if not end:
        hit = [ln for ln in lines if s_re.search(ln)]
        pick = gate.get("pick")  # 줄에서 기준값만 뽑는다 (같은 줄의 좌표 · 이름 변경에 묻지 않게)
        if pick:
            p_re = re.compile(pick)
            hit = [" ".join(m.group(0) for m in p_re.finditer(ln)) for ln in hit]
        return "\n".join(hit)
    e_re = re.compile(end)
    out: list[str] = []
    inside = False
    for ln in lines:
        if not inside and s_re.search(ln):
            inside = True
            out.append(ln)
            continue
        if inside:
            out.append(ln)
            if e_re.search(ln):
                inside = False
    return "\n".join(out)


def region_hash(text: str | None, gate: dict) -> str:
    return hashlib.sha256(gate_region(text, gate).encode("utf-8")).hexdigest()[:16]


def apply_edit(old_text: str | None, tool_name: str, tool_input: dict) -> str | None:
    """Edit · Write가 끝난 뒤의 파일 내용을 미리 계산한다. 알 수 없으면 None."""
    if tool_name == "Write":
        return tool_input.get("content", "")
    if tool_name == "Edit":
        if old_text is None:
            return None
        old, new = tool_input.get("old_string", ""), tool_input.get("new_string", "")
        if old == "" or old not in old_text:
            return None
        return old_text.replace(old, new) if tool_input.get("replace_all") else old_text.replace(old, new, 1)
    return None


def changed_gates(rel: str, old_text: str | None, new_text: str | None, config: dict) -> list[dict]:
    """편집 전후로 gate 구역이 달라지는 gate 목록. 새로 만드는 파일(old_text None)의 glob gate도 변경으로 본다."""
    if new_text is None:
        return []
    return [g for g in gates_for(rel, config) if gate_region(old_text, g) != gate_region(new_text, g)]


# ── 로그 ─────────────────────────────────────────────────────────────

def now_iso(now: datetime | None = None) -> str:
    return (now or datetime.now(KST)).astimezone(KST).isoformat(timespec="seconds")


def make_event(type_: str, summary: str, *, key: str = "", session: str = "", now: datetime | None = None, **data) -> dict:
    if type_ not in EVENT_TYPES:
        raise ValueError(f"알 수 없는 이벤트 종류: {type_}")
    ev = {"ts": now_iso(now), "type": type_, "key": key, "summary": summary}
    if session:
        ev["session"] = session[:12]
    ev.update({k: v for k, v in data.items() if v not in (None, "", [], {})})
    return ev


def append_event(ev: dict, path: Path = LOG_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(ev, ensure_ascii=False) + "\n")


def read_events(path: Path = LOG_PATH) -> list[dict]:
    if not path.exists():
        return []
    out = []
    for ln in path.read_text(encoding="utf-8").splitlines():
        ln = ln.strip()
        if not ln:
            continue
        try:
            out.append(json.loads(ln))
        except json.JSONDecodeError:
            continue  # 깨진 줄은 건너뛴다 (병합 충돌 흔적 등)
    return out


def gate_approved(events: list[dict], gate_id: str, hash_: str) -> bool:
    return any(e.get("type") == "gate-approved" and e.get("gate") == gate_id and e.get("hash") == hash_ for e in events)


# ── 세션 상태 ────────────────────────────────────────────────────────

def load_state(path: Path = STATE_PATH) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def save_state(state: dict, path: Path = STATE_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
