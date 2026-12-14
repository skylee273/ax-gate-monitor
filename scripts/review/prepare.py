#!/usr/bin/env python3
"""step-reviewer에게 넘길 검토 자료를 만든다 (review/.work/ — git에 올리지 않음).

검토 에이전트는 읽기 도구만 가지므로 diff를 직접 만들 수 없다. 이 스크립트가 대신 만든다.
  prepare.py [--base HEAD]   → review/.work/diff.patch, review/.work/brief.md
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import core  # noqa: E402

WORK = core.ROOT / "review" / ".work"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="HEAD")
    args = ap.parse_args()
    run = lambda *a: subprocess.run(["git", *a], cwd=core.ROOT, capture_output=True, text=True).stdout  # noqa: E731
    changed = [f for f in run("diff", "--name-only", args.base).splitlines() if f]
    changed += [f for f in run("ls-files", "--others", "--exclude-standard").splitlines() if f]
    config = core.load_config()
    risk = sorted({f for f in changed if core.is_risk(f, config) and not f.startswith("harness-tests/hidden")})
    if not risk:
        print("위험 경로 변경 없음 — 검토 불필요")
        return 0
    WORK.mkdir(parents=True, exist_ok=True)
    tracked = [f for f in risk if run("ls-files", "--", f).strip()]
    (WORK / "diff.patch").write_text(run("diff", args.base, "--", *tracked) if tracked else "", encoding="utf-8")
    new = [f for f in risk if f not in tracked]
    gates = sorted({g["id"] for f in risk for g in core.gates_for(f, config)})
    brief = ["# 검토 자료", "", f"기준: {args.base}", "", "## 위험 경로 변경 파일", *[f"- {f}" for f in tracked],
             "", "## 새 파일 (diff 없음 — 파일 전체를 읽어라)", *([f"- {f}" for f in new] or ["- 없음"]),
             "", "## 이 파일들에 걸린 기준값·합격선 구역", *([f"- {g}" for g in gates] or ["- 없음"]),
             "", "diff: review/.work/diff.patch", "지식 목록: knowledge/INDEX.md"]
    (WORK / "brief.md").write_text("\n".join(brief) + "\n", encoding="utf-8")
    print(f"검토 대상 {len(risk)}개 → review/.work/brief.md, review/.work/diff.patch")
    print(",".join(risk))
    return 0


if __name__ == "__main__":
    sys.exit(main())
