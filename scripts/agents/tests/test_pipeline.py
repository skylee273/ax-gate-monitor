"""pipeline.json 읽기 · 검사 테스트."""

import copy
import json
from pathlib import Path

import pytest

from agents import pipeline as pl


@pytest.fixture()
def raw(repo_root: Path) -> dict:
    return json.loads((repo_root / "agents" / "pipeline.json").read_text(encoding="utf-8"))


def build(raw: dict, tmp_path: Path) -> pl.Pipeline:
    """고친 정의를 임시 파일에 쓰고 다시 읽는다."""
    f = tmp_path / "pipeline.json"
    f.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
    return pl.load_pipeline(f)


def problems(raw: dict, tmp_path: Path, repo_root: Path) -> list[str]:
    return pl.validate_pipeline(build(raw, tmp_path), repo_root)


# ── 실제 정의 ─────────────────────────────────────────────


def test_실제_정의를_읽는다(repo_root: Path):
    p = pl.load_pipeline(repo_root / "agents" / "pipeline.json")
    assert p.stages == [
        ["01-collect"],
        ["02-congestion"],
        ["03-forecast", "04-voc-classify"],
        ["05-root-cause"],
        ["06-verify-report"],
    ]
    assert set(p.agents) == {s for stage in p.stages for s in stage}
    a = p.agents["04-voc-classify"]
    assert a.id == "04-voc-classify"
    assert a.name == "VOC 분류"
    assert a.impl[0] == pl.Impl(type="skill", path=".claude/skills/voc-classify/SKILL.md")
    assert a.reads == ["01-collect/voc.masked.json"]
    assert a.writes == ["voc.classified.json"]
    assert "context.json" in p.shared
    assert p.trigger == {"everyMin": 30, "onChange": ["cluster_level_changed", "voc_spike"], "minGapMin": 5}


def test_실제_정의가_검사를_통과한다(repo_root: Path):
    p = pl.load_pipeline(repo_root / "agents" / "pipeline.json")
    assert pl.validate_pipeline(p, repo_root) == []


def test_stage_of(repo_root: Path):
    p = pl.load_pipeline(repo_root / "agents" / "pipeline.json")
    assert pl.stage_of(p, "01-collect") == 0
    assert pl.stage_of(p, "03-forecast") == 2
    assert pl.stage_of(p, "04-voc-classify") == 2   # ③과 같은 stage (동시 실행)
    assert pl.stage_of(p, "06-verify-report") == 4
    with pytest.raises(KeyError):
        pl.stage_of(p, "99-none")


def test_missing_impls는_없는_구현_파일만_알린다(repo_root: Path, tmp_path: Path):
    p = pl.load_pipeline(repo_root / "agents" / "pipeline.json")
    # 빈 폴더 기준: 전부 없음 (같은 경로는 한 번만)
    all_missing = pl.missing_impls(p, tmp_path)
    assert any("scripts/agents/check_output.py" in m for m in all_missing)
    assert any(".claude/skills/voc-classify/SKILL.md" in m for m in all_missing)
    assert len(all_missing) == len(set(all_missing))
    # 저장소 기준: 이 step에서 만든 check_output.py는 있다
    assert not any("scripts/agents/check_output.py" in m for m in pl.missing_impls(p, repo_root))
    # 구현 파일이 없다는 것은 validate_pipeline의 오류가 아니다
    (tmp_path / "agents").mkdir()
    for aid in p.agents:
        (tmp_path / "agents" / aid).mkdir()
        (tmp_path / "agents" / aid / "GUIDE.md").write_text("# 지침서\n", encoding="utf-8")
    assert pl.validate_pipeline(p, tmp_path) == []


def test_읽을_수_없는_정의는_ValueError(tmp_path: Path):
    f = tmp_path / "pipeline.json"
    f.write_text(json.dumps({"stages": []}), encoding="utf-8")
    with pytest.raises(ValueError):
        pl.load_pipeline(f)


# ── stage 구성 ────────────────────────────────────────────


def test_stages에_빠진_에이전트(raw, tmp_path, repo_root):
    raw["stages"][2] = ["03-forecast"]
    raw["agents"]["05-root-cause"]["reads"].remove("04-voc-classify/voc.classified.json")
    out = problems(raw, tmp_path, repo_root)
    assert any("04-voc-classify" in m and "stages" in m for m in out)


def test_stages에_두_번_나오는_에이전트(raw, tmp_path, repo_root):
    raw["stages"].append(["03-forecast"])
    out = problems(raw, tmp_path, repo_root)
    assert any("03-forecast" in m and "2번" in m for m in out)


def test_stages에_정의되지_않은_id(raw, tmp_path, repo_root):
    raw["stages"].append(["07-ghost"])
    out = problems(raw, tmp_path, repo_root)
    assert any("07-ghost" in m for m in out)


# ── reads 순서 ────────────────────────────────────────────


def test_같은_stage의_출력을_읽으면_오류(raw, tmp_path, repo_root):
    # ③ 예측과 ④ VOC 분류는 동시에 돈다. ③이 ④의 출력을 읽을 수 없다.
    raw["agents"]["03-forecast"]["reads"] = ["04-voc-classify/voc.classified.json"]
    out = problems(raw, tmp_path, repo_root)
    assert any("03-forecast" in m and "04-voc-classify/voc.classified.json" in m and "같은 stage" in m for m in out)


def test_뒤_stage의_출력을_읽으면_오류(raw, tmp_path, repo_root):
    raw["agents"]["02-congestion"]["reads"] = ["05-root-cause/analysis.json"]
    out = problems(raw, tmp_path, repo_root)
    assert any("02-congestion" in m and "05-root-cause/analysis.json" in m and "뒤 stage" in m for m in out)


def test_writes에_없는_파일을_읽으면_오류(raw, tmp_path, repo_root):
    raw["agents"]["05-root-cause"]["reads"].append("02-congestion/nothing.json")
    out = problems(raw, tmp_path, repo_root)
    assert any("02-congestion/nothing.json" in m and "writes" in m for m in out)


def test_없는_에이전트의_출력을_읽으면_오류(raw, tmp_path, repo_root):
    raw["agents"]["05-root-cause"]["reads"].append("09-none/x.json")
    out = problems(raw, tmp_path, repo_root)
    assert any("09-none/x.json" in m for m in out)


def test_reads_형식이_에이전트_슬래시_파일이_아니면_오류(raw, tmp_path, repo_root):
    raw["agents"]["05-root-cause"]["reads"].append("congestion.json")
    out = problems(raw, tmp_path, repo_root)
    assert any("congestion.json" in m and "형식" in m for m in out)


# ── 접근 규칙 (agents/README.md의 표) ─────────────────────


@pytest.mark.parametrize("item", ["02-congestion/congestion.json", "02-congestion/signals.json"])
def test_VOC_분류가_정체_판정을_읽으면_오류(raw, tmp_path, repo_root, item):
    raw["agents"]["04-voc-classify"]["reads"].append(item)
    out = problems(raw, tmp_path, repo_root)
    assert any("04-voc-classify" in m and item in m and "접근" in m for m in out)


def test_VOC_분류가_예측을_읽으면_오류(raw, tmp_path, repo_root):
    # 순서를 바꿔 ③을 앞 stage로 옮겨도 접근 규칙에 걸려야 한다
    raw["stages"] = [["01-collect"], ["02-congestion"], ["03-forecast"], ["04-voc-classify"], ["05-root-cause"], ["06-verify-report"]]
    raw["agents"]["04-voc-classify"]["reads"].append("03-forecast/forecast.json")
    out = problems(raw, tmp_path, repo_root)
    assert any("04-voc-classify" in m and "03-forecast/forecast.json" in m and "접근" in m for m in out)


@pytest.mark.parametrize("reader", ["02-congestion", "03-forecast", "05-root-cause", "06-verify-report"])
def test_가린_VOC_본문은_VOC_분류만_읽는다(raw, tmp_path, repo_root, reader):
    raw["agents"][reader]["reads"].append("01-collect/voc.masked.json")
    out = problems(raw, tmp_path, repo_root)
    assert any(reader in m and "voc.masked.json" in m and "접근" in m for m in out)


# ── 구현 · 지침서 ─────────────────────────────────────────


def test_impl_type이_script나_skill이_아니면_오류(raw, tmp_path, repo_root):
    raw["agents"]["05-root-cause"]["impl"][0]["type"] = "prompt"
    out = problems(raw, tmp_path, repo_root)
    assert any("05-root-cause" in m and "prompt" in m for m in out)


def test_impl이_비어_있으면_오류(raw, tmp_path, repo_root):
    raw["agents"]["03-forecast"]["impl"] = []
    out = problems(raw, tmp_path, repo_root)
    assert any("03-forecast" in m and "impl" in m for m in out)


def test_GUIDE가_없으면_오류(raw, tmp_path):
    root = tmp_path / "repo"
    for aid in raw["agents"]:
        (root / "agents" / aid).mkdir(parents=True)
        if aid != "05-root-cause":
            (root / "agents" / aid / "GUIDE.md").write_text("# 지침서\n", encoding="utf-8")
    out = pl.validate_pipeline(build(raw, tmp_path), root)
    assert len(out) == 1
    assert "05-root-cause" in out[0] and "GUIDE.md" in out[0]
