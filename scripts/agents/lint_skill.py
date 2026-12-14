"""skill 파일(`.claude/skills/{이름}/SKILL.md`)의 형식 검사 (정답이 정해진 검사).

확인하는 것:
1. 머리말(YAML frontmatter)에 `name` · `description`이 있고 `name`이 폴더 이름과 같다
2. 본문이 그 에이전트의 `writes` 파일 이름을 모두 언급한다
3. 그 에이전트가 볼 수 없는 파일 이름(`pipeline.json`의 `reads`에 없는 다른 에이전트 출력)을 "읽어라"는
   문맥으로 언급하지 않는다. 단순화: 금지 파일 이름이 나오는 줄에 "않는다" · "없다" · "말" 중 하나가 없으면 오류
4. "하지 말 것" 절(제목)이 있다

부분이 나뉜 에이전트(⑥)는 `--part`를 주면 그 부분의 규칙(`workdir.PARTS`)으로 더 좁게 본다:
2는 그 부분이 쓰는 파일만 요구하고, 3은 그 부분의 `in/`에 들어가지 않는 파일(같은 에이전트의 `reads`와
다른 부분의 출력 포함)을 볼 수 없는 파일로 본다. `--part`가 없으면 에이전트 전체의 `reads` · `writes`가 기준이다.

skill의 내용이 옳은지, 실제로 잘 실행되는지는 보지 않는다. 표준 라이브러리만 쓴다.

사용: python3 scripts/agents/lint_skill.py <skill 폴더> --agent <에이전트 id> [--part <부분>] [--pipeline agents/pipeline.json]
종료 코드: 0 정상 · 1 문제 있음 · 2 사용법 오류
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

if __package__ in (None, ""):   # 스크립트로 직접 실행할 때: scripts/를 가져오기 경로에 넣는다
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agents import workdir  # noqa: E402
from agents.pipeline import Pipeline, load_pipeline  # noqa: E402

SKILL_FILE = "SKILL.md"
REQUIRED_KEYS = ("name", "description")
NEGATIONS = ("않는다", "없다", "말")       # 금지 파일 이름이 나오는 줄에 이 중 하나가 있어야 한다
DONT_SECTION = "하지 말 것"
DEFAULT_PIPELINE = Path(__file__).resolve().parents[2] / "agents" / "pipeline.json"

_HEADING = re.compile(r"^#{1,6}\s+(.*)$")
_NAME_CHARS = r"[\w.\-]"   # 파일 이름을 이루는 글자 — 앞뒤에 이런 글자가 붙어 있으면 다른 이름이다


def split_frontmatter(text: str) -> tuple[dict[str, str] | None, list[tuple[int, str]]]:
    """(머리말, 본문 줄 목록)을 돌려준다. 본문 줄은 (파일 기준 줄 번호, 내용).

    머리말이 없거나 닫히지 않았으면 머리말은 None이고 전체가 본문이다.
    머리말은 `키: 값` 한 줄짜리만 읽는다 (값의 따옴표는 벗긴다).
    """
    lines = text.splitlines()
    numbered = list(enumerate(lines, start=1))
    if not lines or lines[0].strip() != "---":
        return None, numbered
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            meta: dict[str, str] = {}
            for line in lines[1:i]:
                key, sep, value = line.partition(":")
                if sep and key.strip() and not line[:1].isspace():
                    value = value.strip()
                    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                        value = value[1:-1].strip()
                    meta[key.strip()] = value
            return meta, numbered[i + 1:]
    return None, numbered


def forbidden_names(p: Pipeline, agent_id: str, part: str | None = None) -> list[str]:
    """이 에이전트가 볼 수 없는 파일 이름: 다른 에이전트의 출력 중 reads · shared · 자기 writes에 없는 것.

    part를 주면 그 부분 기준이다: 그 부분의 `in/`에 들어가는 파일 · shared · 그 부분이 쓰는 파일만 허용하고,
    같은 에이전트의 다른 부분이 쓰는 파일도 볼 수 없는 파일로 본다. 모르는 부분이면 WorkdirError.
    """
    agent = p.agents[agent_id]
    if part is None:
        allowed = {item.rpartition("/")[2] for item in agent.reads} | set(agent.writes)
    else:
        allowed = workdir.part_inputs(p, agent_id, part) | set(workdir.part_writes(p, agent_id, part))
    allowed |= {Path(s).name for s in p.shared}
    out: list[str] = []
    for other_id, other in p.agents.items():
        if other_id == agent_id and part is None:
            continue
        for name in other.writes:
            if name not in allowed and name not in out:
                out.append(name)
    return out


def _mentions(line: str, name: str) -> bool:
    return re.search(rf"(?<!{_NAME_CHARS}){re.escape(name)}(?!{_NAME_CHARS})", line) is not None


def lint(skill_dir: Path, agent_id: str, p: Pipeline, part: str | None = None) -> list[str]:
    """skill 폴더의 문제 목록을 돌려준다. 비어 있으면 정상. part는 부분이 나뉜 에이전트의 부분 이름."""
    skill_dir = Path(skill_dir)
    path = skill_dir / SKILL_FILE
    where = f"{skill_dir.name}/{SKILL_FILE}"
    if agent_id not in p.agents:
        return [f"정의되지 않은 에이전트 '{agent_id}' (가능: {', '.join(p.agents)})"]
    who = agent_id if part is None else f"{agent_id}/{part}"
    try:
        if part is None:
            writes = tuple(p.agents[agent_id].writes)
        else:
            writes = workdir.part_writes(p, agent_id, part)
        forbidden = forbidden_names(p, agent_id, part)
    except workdir.WorkdirError as e:
        return [str(e)]
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as e:
        return [f"{path}: {SKILL_FILE}을 읽을 수 없다 ({getattr(e, 'strerror', None) or e})"]

    problems: list[str] = []
    meta, body = split_frontmatter(text)

    # 1) 머리말
    if meta is None:
        problems.append(f"{where}: 머리말(--- 로 감싼 YAML frontmatter)이 없거나 닫히지 않았다")
    else:
        for key in REQUIRED_KEYS:
            if not meta.get(key):
                problems.append(f"{where}: 머리말에 {key}가 없거나 비어 있다")
        folder = skill_dir.resolve().name
        if meta.get("name") and meta["name"] != folder:
            problems.append(f"{where}: 머리말 name '{meta['name']}'이 폴더 이름 '{folder}'과 다르다")

    # 2) writes 파일 이름
    for name in writes:
        if not any(_mentions(line, name) for _, line in body):
            problems.append(f"{where}: 본문이 출력 파일 '{name}'을 언급하지 않는다 ({who}의 writes)")

    # 3) 볼 수 없는 파일 이름
    for name in forbidden:
        for no, line in body:
            if _mentions(line, name) and not any(word in line for word in NEGATIONS):
                problems.append(
                    f"{where}:{no}: '{name}'은 {who}가 볼 수 없는 파일인데 금지 표현({' · '.join(NEGATIONS)}) 없이 언급한다"
                )

    # 4) "하지 말 것" 절
    if not any((m := _HEADING.match(line)) and DONT_SECTION in m.group(1) for _, line in body):
        problems.append(f"{where}: '{DONT_SECTION}' 절(제목)이 없다")

    return problems


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="skill 파일의 형식 검사")
    parser.add_argument("skill_dir", metavar="skill폴더", help="예: .claude/skills/voc-classify")
    parser.add_argument("--agent", required=True, help="에이전트 id (예: 04-voc-classify)")
    parser.add_argument("--part", default=None, help="부분이 나뉜 에이전트의 부분 (예: claim-verify)")
    parser.add_argument("--pipeline", default=str(DEFAULT_PIPELINE), help="파이프라인 정의 파일")
    args = parser.parse_args(argv)   # 사용법 오류는 종료 코드 2
    try:
        p = load_pipeline(Path(args.pipeline))
    except (OSError, ValueError) as e:
        print(f"파이프라인 정의를 읽을 수 없다: {e}")
        return 1
    problems = lint(Path(args.skill_dir), args.agent, p, args.part)
    for line in problems:
        print(line)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
