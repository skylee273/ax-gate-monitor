"""에이전트 파이프라인 정의(`agents/pipeline.json`) 읽기 · 검사.

순서 · 병렬 · 입출력의 기준은 `agents/pipeline.json`이고, 접근 규칙의 기준은 `agents/README.md`의
"누가 무엇을 보는가" 표다. 이 모듈은 정의가 그 규칙을 어기지 않는지 확인한다 (정답이 정해진 검사).
표준 라이브러리만 쓴다.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

IMPL_TYPES = ("script", "skill")

# agents/README.md 접근 표에서 온 규칙 ─ pipeline.json의 reads가 이를 어기면 오류다.
# ④ VOC 분류는 정체 판정 · 원인 신호 · 예측을 보지 않는다 (VOC는 정체의 독립된 증거여야 한다).
FORBIDDEN_READS: dict[str, tuple[str, ...]] = {
    "04-voc-classify": ("02-congestion/", "03-forecast/"),
}
# 가린 VOC 본문은 ④ VOC 분류만 읽는다 (본문이 퍼지는 범위를 줄인다).
EXCLUSIVE_READS: dict[str, tuple[str, ...]] = {
    "01-collect/voc.masked.json": ("04-voc-classify",),
}


@dataclass(frozen=True)
class Impl:
    type: str   # 'script' | 'skill'
    path: str   # 저장소 루트 기준 경로


@dataclass(frozen=True)
class Agent:
    id: str
    name: str
    impl: list[Impl]
    reads: list[str]    # '{에이전트 id}/{파일}' — 앞 stage 에이전트의 출력
    writes: list[str]   # 이 에이전트가 만드는 파일 이름


@dataclass(frozen=True)
class Pipeline:
    stages: list[list[str]]     # 앞에서부터 순서대로. 한 stage 안의 에이전트는 동시에 실행
    agents: dict[str, Agent]
    shared: list[str]
    trigger: dict


def load_pipeline(path: Path) -> Pipeline:
    """정의 파일을 읽는다. 구조 자체가 틀려 읽을 수 없으면 ValueError."""
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise ValueError(f"{path}: JSON으로 읽을 수 없다 ({e})") from e
    if not isinstance(raw, dict):
        raise ValueError(f"{path}: 최상위가 객체가 아니다")
    for key, kind in (("stages", list), ("agents", dict)):
        if not isinstance(raw.get(key), kind):
            raise ValueError(f"{path}: '{key}' 항목이 없거나 형식이 틀리다")

    stages: list[list[str]] = []
    for i, stage in enumerate(raw["stages"]):
        if not isinstance(stage, list) or not all(isinstance(a, str) for a in stage):
            raise ValueError(f"{path}: stages[{i}]는 에이전트 id 목록이어야 한다")
        stages.append(list(stage))

    agents: dict[str, Agent] = {}
    for agent_id, a in raw["agents"].items():
        if not isinstance(a, dict):
            raise ValueError(f"{path}: agents.{agent_id}가 객체가 아니다")
        impl_raw, reads, writes = a.get("impl", []), a.get("reads", []), a.get("writes", [])
        if not isinstance(impl_raw, list) or not all(isinstance(i, dict) for i in impl_raw):
            raise ValueError(f"{path}: agents.{agent_id}.impl은 객체 목록이어야 한다")
        for key, value in (("reads", reads), ("writes", writes)):
            if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
                raise ValueError(f"{path}: agents.{agent_id}.{key}는 문자열 목록이어야 한다")
        agents[agent_id] = Agent(
            id=agent_id,
            name=str(a.get("name", "")),
            impl=[Impl(type=str(i.get("type", "")), path=str(i.get("path", ""))) for i in impl_raw],
            reads=list(reads),
            writes=list(writes),
        )

    shared = raw.get("shared", [])
    trigger = raw.get("trigger", {})
    if not isinstance(shared, list) or not isinstance(trigger, dict):
        raise ValueError(f"{path}: 'shared'는 목록, 'trigger'는 객체여야 한다")
    return Pipeline(stages=stages, agents=agents, shared=[str(s) for s in shared], trigger=dict(trigger))


def stage_of(p: Pipeline, agent_id: str) -> int:
    """에이전트가 속한 stage 번호(0부터). stages에 없으면 KeyError."""
    for i, stage in enumerate(p.stages):
        if agent_id in stage:
            return i
    raise KeyError(agent_id)


def validate_pipeline(p: Pipeline, root: Path) -> list[str]:
    """정의의 문제 목록을 돌려준다. 비어 있으면 정상. `root`는 저장소 루트."""
    problems: list[str] = []

    # 1) 모든 에이전트가 stages에 정확히 한 번, 정의되지 않은 id는 없다
    seen: dict[str, int] = {}
    for stage in p.stages:
        for agent_id in stage:
            seen[agent_id] = seen.get(agent_id, 0) + 1
    for agent_id, n in seen.items():
        if agent_id not in p.agents:
            problems.append(f"stages: 정의되지 않은 에이전트 '{agent_id}'")
        elif n > 1:
            problems.append(f"stages: '{agent_id}'가 {n}번 나온다 (정확히 한 번이어야 한다)")
    for agent_id in p.agents:
        if agent_id not in seen:
            problems.append(f"stages: '{agent_id}'가 stages에 없다")

    stage_index = {a: i for i, stage in enumerate(p.stages) for a in stage if seen.get(a) == 1}

    for agent_id, agent in p.agents.items():
        # 2) reads는 더 앞 stage 에이전트의 writes에 있어야 한다
        for item in agent.reads:
            src, sep, name = item.partition("/")
            if not sep or not src or not name or "/" in name:
                problems.append(f"{agent_id}: reads '{item}'의 형식이 '{{에이전트}}/{{파일}}'이 아니다")
                continue
            if src not in p.agents:
                problems.append(f"{agent_id}: reads '{item}' — 정의되지 않은 에이전트 '{src}'")
                continue
            if name not in p.agents[src].writes:
                problems.append(f"{agent_id}: reads '{item}' — '{src}'의 writes에 '{name}'이 없다")
            if agent_id in stage_index and src in stage_index:
                if stage_index[src] == stage_index[agent_id]:
                    problems.append(f"{agent_id}: reads '{item}' — 같은 stage(동시 실행) 에이전트의 출력은 읽을 수 없다")
                elif stage_index[src] > stage_index[agent_id]:
                    problems.append(f"{agent_id}: reads '{item}' — 뒤 stage 에이전트의 출력은 읽을 수 없다")

            # 3) agents/README.md 접근 표
            for prefix in FORBIDDEN_READS.get(agent_id, ()):
                if item.startswith(prefix):
                    problems.append(f"{agent_id}: reads '{item}' — 접근 규칙 위반 ('{prefix}'의 출력을 볼 수 없다)")
            allowed = EXCLUSIVE_READS.get(item)
            if allowed is not None and agent_id not in allowed:
                problems.append(f"{agent_id}: reads '{item}' — 접근 규칙 위반 ({' · '.join(allowed)}만 읽을 수 있다)")

        # 4) 구현 종류와 지침서
        if not agent.impl:
            problems.append(f"{agent_id}: impl이 비어 있다")
        for i, impl in enumerate(agent.impl):
            if impl.type not in IMPL_TYPES:
                problems.append(f"{agent_id}: impl[{i}].type '{impl.type}' — script 또는 skill이어야 한다")
            if not impl.path:
                problems.append(f"{agent_id}: impl[{i}].path가 없다")
        if not (Path(root) / "agents" / agent_id / "GUIDE.md").is_file():
            problems.append(f"{agent_id}: 지침서 agents/{agent_id}/GUIDE.md가 없다")

    return problems


def missing_impls(p: Pipeline, root: Path) -> list[str]:
    """아직 없는 구현 파일(impl.path) 목록. 오류가 아니라 경고용이다 (뒤 step에서 만들어진다)."""
    out: list[str] = []
    seen: set[str] = set()
    for agent_id, agent in p.agents.items():
        for impl in agent.impl:
            if not impl.path or impl.path in seen:
                continue
            if not (Path(root) / impl.path).is_file():
                seen.add(impl.path)
                out.append(f"{impl.path} ({impl.type}, {agent_id}) 없음")
    return out
