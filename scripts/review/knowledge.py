#!/usr/bin/env python3
"""지식 DB(knowledge/) 관리 — 재귀적 개선 고리의 결정적 부분.

  knowledge.py propose   로그에서 반복되는 문제를 찾아 knowledge/proposals/에 제안을 쌓는다 (자동)
  knowledge.py decide P-001 approved|rejected --by "사용자" [--note ...]   사용자 결정 기록 (승인 없이 실행 금지)
  knowledge.py applied P-001 --note "반영한 곳"   승인된 제안을 반영한 뒤 기록
  knowledge.py index     knowledge/INDEX.md 다시 만들기
  knowledge.py check     형식 검사 (pytest가 부른다)

제안 규칙 (순수 함수 find_proposals):
- 지식 항목이 없는 키가 로그에 2번 이상 나오면 → "새 항목" 제안
- 지식 항목이 있는데 그 뒤로 같은 키가 2번 이상 또 나오면 → "강화" 제안 (문서 → hook · 테스트로 올리기)
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import core  # noqa: E402

KDIR = core.ROOT / "knowledge"
COUNTED = ("deviation", "error", "review-missing", "guard-block", "check")
IGNORED_KEYS = ("check-pass", "review", "risk-touch", "")
THRESHOLD = 2
ITEM_REQUIRED = ("id", "title", "status", "keys", "audience", "enforced_by", "created")
PROPOSAL_REQUIRED = ("id", "title", "status", "kind", "key", "created")


def parse_doc(text: str) -> tuple[dict, str]:
    """`---` 사이의 `키: 값` 머리말과 본문. 목록은 쉼표로 구분한다."""
    m = re.match(r"^---\n(.*?)\n---\n?(.*)$", text, re.S)
    if not m:
        return {}, text
    meta = {}
    for ln in m.group(1).splitlines():
        if ":" in ln:
            k, v = ln.split(":", 1)
            meta[k.strip()] = v.strip()
    return meta, m.group(2)


def load_docs(sub: str, kdir: Path = KDIR) -> list[dict]:
    out = []
    for p in sorted((kdir / sub).glob("*.md")):
        meta, body = parse_doc(p.read_text(encoding="utf-8"))
        out.append({**meta, "_path": p, "_body": body})
    return out


def keys_of(item: dict) -> list[str]:
    return [k.strip() for k in item.get("keys", "").split(",") if k.strip()]


def find_proposals(events: list[dict], items: list[dict], proposals: list[dict], today: str) -> list[dict]:
    covered = {}
    for it in items:
        if it.get("status") == "active":
            for k in keys_of(it):
                covered[k] = it
    open_keys = {(p.get("key"), p.get("kind")) for p in proposals if p.get("status") in ("proposed", "approved")}
    closed: dict[tuple, str] = {}  # (키, 종류) → 마지막으로 결정된 제안의 날짜. 그 제안의 근거였던 사건은 다시 세지 않는다
    for p in proposals:
        if p.get("status") in ("applied", "rejected"):
            k = (p.get("key"), p.get("kind"))
            closed[k] = max(closed.get(k, ""), p.get("created", ""))
    by_key: dict[str, list[dict]] = {}
    for e in events:
        k = e.get("key", "")
        if e.get("type") in COUNTED and k not in IGNORED_KEYS:
            by_key.setdefault(k, []).append(e)
    out = []
    for key, evs in sorted(by_key.items()):
        item = covered.get(key)
        if item:
            evs = [e for e in evs if e.get("ts", "")[:10] > item.get("created", "") and not e.get("backfill")]
            kind = "강화"
        else:
            kind = "새 항목"
        since = closed.get((key, kind))
        if since:
            evs = [e for e in evs if e.get("ts", "")[:10] > since]
        if len(evs) >= THRESHOLD and (key, kind) not in open_keys:
            out.append({"kind": kind, "key": key, "count": len(evs), "item": item.get("id") if item else "", "created": today,
                        "evidence": [f"{e.get('ts', '')[:16]} [{e.get('type')}] {e.get('summary', '')}" for e in evs[-5:]]})
    return out


def next_id(docs: list[dict], prefix: str) -> str:
    nums = [int(m.group(1)) for d in docs if (m := re.match(rf"{prefix}-(\d+)", d.get("id", "")))]
    return f"{prefix}-{max(nums, default=0) + 1:03d}"


def write_proposal(p: dict, pid: str, kdir: Path = KDIR) -> Path:
    title = (f"반복되는 문제 `{p['key']}`를 지식 항목으로 만들기" if p["kind"] == "새 항목"
             else f"{p['item']} `{p['key']}`가 항목을 만든 뒤에도 반복 — 장치로 강화")
    body = "\n".join([
        "---", f"id: {pid}", f"title: {title}", "status: proposed", f"kind: {p['kind']}", f"key: {p['key']}",
        f"item: {p['item']}", f"created: {p['created']}", "decided_by:", "---", "",
        f"## 근거 (로그에서 {p['count']}번)", *[f"- {e}" for e in p["evidence"]], "",
        "## 제안", ("- 상황 · 규칙 · 근거를 적은 지식 항목을 만들고, 읽어야 할 대상(audience)을 정한다."
                  if p["kind"] == "새 항목" else
                  "- 문서 규칙만으로는 막지 못했다. hook · 커밋 검사 · 테스트 중 하나로 올린다 (어디에 둘지는 review/README.md의 '장치별 담당' 표를 따른다)."),
        "", "## 결정", "- (사용자 승인 대기)", ""])
    path = kdir / "proposals" / f"{pid}-{re.sub(r'[^a-z0-9-]', '-', p['key'])}.md"
    path.write_text(body, encoding="utf-8")
    return path


def set_meta(path: Path, updates: dict) -> None:
    text = path.read_text(encoding="utf-8")
    for k, v in updates.items():
        text, n = re.subn(rf"^{k}:.*$", f"{k}: {v}", text, count=1, flags=re.M)
        if n == 0:
            text = text.replace("\n---\n", f"\n{k}: {v}\n---\n", 1)
    path.write_text(text, encoding="utf-8")


def build_index(items: list[dict], proposals: list[dict]) -> str:
    lines = ["# 지식 목록", "", "자동 생성 파일이다 (`python3 scripts/review/knowledge.py index`). 직접 고치지 않는다.",
             "", "## 지금 지켜야 하는 항목", "", "| ID | 제목 | 대상 | 지키는 장치 | 키 |", "|---|---|---|---|---|"]
    for it in items:
        if it.get("status") == "active":
            lines.append(f"| [{it['id']}](items/{it['_path'].name}) | {it.get('title', '')} | {it.get('audience', '')} | {it.get('enforced_by', '')} | {it.get('keys', '')} |")
    lines += ["", "## 관찰 중 · 폐기", ""]
    rest = [it for it in items if it.get("status") != "active"]
    lines += [f"- [{it['id']}](items/{it['_path'].name}) {it.get('title', '')} — {it.get('status')}" for it in rest] or ["- 없음"]
    lines += ["", "## 제안 (승인 대기)", ""]
    waiting = [p for p in proposals if p.get("status") == "proposed"]
    lines += [f"- [{p['id']}](proposals/{p['_path'].name}) {p.get('title', '')}" for p in waiting] or ["- 없음"]
    lines += ["", "## 제안 (결정됨)", ""]
    done = [p for p in proposals if p.get("status") != "proposed"]
    lines += [f"- [{p['id']}](proposals/{p['_path'].name}) {p.get('title', '')} — {p.get('status')}" for p in done] or ["- 없음"]
    return "\n".join(lines) + "\n"


def check(items: list[dict], proposals: list[dict]) -> list[str]:
    errs = []
    for docs, req, statuses in ((items, ITEM_REQUIRED, ("active", "observing", "retired")),
                                (proposals, PROPOSAL_REQUIRED, ("proposed", "approved", "rejected", "applied"))):
        seen = set()
        for d in docs:
            name = d["_path"].name
            errs += [f"{name}: 머리말에 {k} 없음" for k in req if not d.get(k)]
            if d.get("status") not in statuses:
                errs.append(f"{name}: status가 {statuses} 중 하나가 아님")
            if d.get("id") in seen:
                errs.append(f"{name}: id 중복 {d.get('id')}")
            seen.add(d.get("id"))
            if d.get("id") and not name.startswith(d["id"]):
                errs.append(f"{name}: 파일 이름이 id로 시작하지 않음")
    return errs


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("propose")
    sub.add_parser("index")
    sub.add_parser("check")
    d = sub.add_parser("decide")
    d.add_argument("id")
    d.add_argument("decision", choices=("approved", "rejected"))
    d.add_argument("--by", required=True)
    d.add_argument("--note", default="")
    a = sub.add_parser("applied")
    a.add_argument("id")
    a.add_argument("--note", required=True)
    args = ap.parse_args(argv)
    items, proposals = load_docs("items"), load_docs("proposals")

    if args.cmd == "propose":
        found = find_proposals(core.read_events(), items, proposals, core.now_iso()[:10])
        for p in found:
            pid = next_id(proposals, "P")
            path = write_proposal(p, pid)
            proposals.append({"id": pid, "_path": path})
            core.append_event(core.make_event("knowledge", f"제안 {pid}: {p['kind']} `{p['key']}` ({p['count']}번)", key=p["key"], proposal=pid))
            print(f"제안 {pid}: {p['kind']} {p['key']} ({p['count']}번)")
        if not found:
            print("새 제안 없음")
        args.cmd = "index"
    if args.cmd in ("decide", "applied"):
        p = next((x for x in proposals if x.get("id") == args.id), None)
        if not p:
            print(f"제안 없음: {args.id}", file=sys.stderr)
            return 1
        if args.cmd == "decide":
            set_meta(p["_path"], {"status": args.decision, "decided_by": f"{args.by} ({core.now_iso()[:10]}) {args.note}".strip()})
            core.append_event(core.make_event("knowledge", f"{args.id} {args.decision} — {args.by}", key=p.get("key", ""), proposal=args.id))
        else:
            if p.get("status") != "approved":
                print(f"승인된 제안만 반영 기록을 남길 수 있다 (현재: {p.get('status')})", file=sys.stderr)
                return 1
            set_meta(p["_path"], {"status": "applied", "applied": f"{core.now_iso()[:10]} {args.note}"})
            core.append_event(core.make_event("knowledge", f"{args.id} 반영: {args.note}", key=p.get("key", ""), proposal=args.id))
        args.cmd = "index"
    if args.cmd == "index":
        (KDIR / "INDEX.md").write_text(build_index(load_docs("items"), load_docs("proposals")), encoding="utf-8")
        return 0
    errs = check(items, proposals)
    print("\n".join(errs) or "지식 DB 형식 이상 없음")
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main())
