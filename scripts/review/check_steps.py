#!/usr/bin/env python3
"""아직 실행하지 않은 step 문서가 없는 파일에 기대고 있지 않은지 확인한다 (K-001, 제안 P-003).

실행할(pending · error · blocked) step의 "읽어야 할 파일"에 적힌 경로는 다음 중 하나여야 한다.
  - 저장소에 이미 있다
  - 같은 phase의 앞 step 문서, 또는 phases/index.json에서 앞에 있는 phase의 step 문서에 나온다 (앞에서 만든다)
  - 그 step의 "## 작업" 아래에 나온다 (이 step이 만든다)
어느 것도 아니면 문서가 가정한 입력이 없는 것이다 — step이 blocked로 끝나기 전에 문서 작성 시점에 잡는다.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PATH_RE = re.compile(r"`/?([\w.\-]+(?:/[\w.\-{}\[\]*]+)+)`")


def read_list(text: str) -> list[str]:
    """"## 읽어야 할 파일" 구역의 목록 줄에 적힌 경로."""
    m = re.search(r"^## 읽어야 할 파일\s*$(.*?)(?=^## |\Z)", text, re.S | re.M)
    if not m:
        return []
    out = []
    for ln in m.group(1).splitlines():
        if ln.lstrip().startswith("-"):
            out += [p for p in PATH_RE.findall(ln) if not re.search(r"[{}*\[\]]", p)]
    return out


def work_section(text: str) -> str:
    m = re.search(r"^## 작업\s*$(.*?)(?=^## |\Z)", text, re.S | re.M)
    return m.group(1) if m else ""


TO_RUN = ("pending", "error", "blocked")  # 아직 실행하지 않았거나 다시 실행할 step


def missing_inputs(steps: list[tuple[int, str, str]], exists, earlier: str = "") -> list[tuple[int, str]]:
    """steps: (번호, 상태, 문서 내용) 목록. earlier: 앞 phase들의 step 문서. 돌려주는 값: (step 번호, 없는 경로)."""
    out = []
    for num, status, text in sorted(steps):
        if status in TO_RUN:
            own = work_section(text)
            for p in read_list(text):
                if not exists(p) and p not in earlier and p not in own:
                    out.append((num, p))
        earlier += text
    return out


def phase_order(top: dict, found: list[str]) -> list[str]:
    """phases/index.json에 적힌 순서. 거기에 없는 phase는 이름순으로 뒤에 둔다."""
    listed = [p["dir"] for p in top.get("phases", []) if p.get("dir") in found]
    return listed + sorted(d for d in found if d not in listed)


def phase_indexes() -> list[Path]:
    base = ROOT / "phases"
    found = [p.parent.name for p in base.glob("*/index.json")]
    top = json.loads((base / "index.json").read_text(encoding="utf-8")) if (base / "index.json").exists() else {}
    return [base / d / "index.json" for d in phase_order(top, found)]


def main() -> int:
    bad = []
    earlier = ""  # phases/index.json에서 앞에 있는 phase의 step 문서
    for idx in phase_indexes():
        data = json.loads(idx.read_text(encoding="utf-8"))
        steps = []
        for s in data.get("steps", []):
            doc = idx.parent / f"step{s['step']}.md"
            if doc.exists():
                steps.append((s["step"], s.get("status", ""), doc.read_text(encoding="utf-8")))
        bad += [(idx.parent.name, n, p) for n, p in missing_inputs(steps, lambda p: (ROOT / p).exists(), earlier)]
        earlier += "".join(t for _, _, t in steps)
    for phase, n, p in bad:
        print(f"{phase} step {n}: 읽어야 할 파일이 없고, 앞 step이나 이 step이 만든다는 말도 없다 — {p}", file=sys.stderr)
    if not bad:
        print("step 문서 입력 확인: 이상 없음")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
