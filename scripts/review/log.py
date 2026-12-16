#!/usr/bin/env python3
"""실행 로그(review/log/events.jsonl) 기록 · 조회.

  log.py add --type deviation --key spec-gap --summary "..." [--phase P --step N --file F]
  log.py review --verdict pass|issues --files a,b --summary "..." [--key k ...] [--fixed N] [--remaining N]
  log.py approve-gate <gate-id>      # 사람만 실행한다 (기준값·합격선 변경 승인)
  log.py summary [--last 20]
"""
from __future__ import annotations

import argparse
import hashlib
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import core  # noqa: E402


def file_hash(rel: str) -> str | None:
    try:
        return hashlib.sha256((core.ROOT / rel).read_bytes()).hexdigest()[:16]
    except OSError:
        return None


def summarize(events: list[dict], last: int = 20) -> str:
    by_type = Counter(e.get("type", "?") for e in events)
    by_key = Counter(e["key"] for e in events if e.get("key") and e.get("type") not in ("risk-touch", "knowledge", "note"))
    lines = [f"이벤트 {len(events)}건", "종류별: " + ", ".join(f"{k} {v}" for k, v in by_type.most_common()),
             "반복 키: " + (", ".join(f"{k} {v}" for k, v in by_key.most_common(10)) or "없음"), "", f"최근 {last}건:"]
    lines += [f"  {e.get('ts', '')[:16]} [{e.get('type')}] {e.get('key', '')} — {e.get('summary', '')}" for e in events[-last:]]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("add")
    a.add_argument("--type", required=True, choices=core.EVENT_TYPES)
    a.add_argument("--key", default="")
    a.add_argument("--summary", required=True)
    for opt in ("phase", "step", "file", "detail"):
        a.add_argument(f"--{opt}")
    r = sub.add_parser("review")
    r.add_argument("--verdict", required=True, choices=("pass", "issues"))
    r.add_argument("--files", required=True, help="쉼표로 구분한 검토 대상 파일")
    r.add_argument("--summary", required=True)
    r.add_argument("--key", action="append", default=[], help="발견된 문제의 지식 키 (여러 번 가능)")
    r.add_argument("--fixed", type=int, default=0)
    r.add_argument("--remaining", type=int, default=0)
    r.add_argument("--phase")
    r.add_argument("--step")
    g = sub.add_parser("approve-gate")
    g.add_argument("gate")
    g.add_argument("--file", help="glob gate(숨긴 정답 등)는 승인할 파일을 지정한다")
    s = sub.add_parser("summary")
    s.add_argument("--last", type=int, default=20)
    args = ap.parse_args(argv)

    if args.cmd == "add":
        core.append_event(core.make_event(args.type, args.summary, key=args.key, phase=args.phase, step=args.step, file=args.file, detail=args.detail))
    elif args.cmd == "review":
        files = [f.strip() for f in args.files.split(",") if f.strip()]
        hashes = {f: h for f in files if (h := file_hash(f))}
        core.append_event(core.make_event("review", args.summary, key="review", verdict=args.verdict, files=files, hashes=hashes,
                                          fixed=args.fixed, remaining=args.remaining, phase=args.phase, step=args.step))
        for k in args.key:  # 문제 하나당 한 줄 — 반복 집계의 단위
            core.append_event(core.make_event("deviation", f"검토에서 발견: {k}", key=k, phase=args.phase, step=args.step, source="review"))
        state = core.load_state()
        state["touched"] = [t for t in state.get("touched", []) if t not in files]
        core.save_state(state)
    elif args.cmd == "approve-gate":
        config = core.load_config()
        gate = next((x for x in config["gates"] if x["id"] == args.gate), None)
        target = gate.get("file") or args.file if gate else None
        if not target or (gate.get("glob") and not core.match_glob(target, gate["glob"])):
            print(f"gate가 없거나 --file이 필요하다: {args.gate}", file=sys.stderr)
            return 1
        gate = {**gate, "file": target}
        text = (core.ROOT / target).read_text(encoding="utf-8")
        h = core.region_hash(text, gate)
        core.append_event(core.make_event("gate-approved", f"{gate['file']}: {gate['id']} 현재 값을 사람이 승인", key="gate-change",
                                          file=gate["file"], gate=gate["id"], hash=h, via="approve-gate"))
        print(f"승인 기록: {gate['id']} {h}")
    else:
        print(summarize(core.read_events(), args.last))
    return 0


if __name__ == "__main__":
    sys.exit(main())
