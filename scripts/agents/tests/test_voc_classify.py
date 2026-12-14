"""④ VOC 분류: skill 파일의 형식 검사(`lint_skill`)와, 표본 VOC 12건에 대한 출력의 형식 · 정합성 검사.

분류의 정답을 맞히는 테스트가 아니다. skill이 실제로 실행되는지도 여기서 보지 않는다.
"""

import copy
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

from agents import check_output, export_inputs, lint_skill
from agents.pipeline import load_pipeline

FIXTURE = Path(__file__).parent / "fixtures" / "feed.json"
AGENT = "04-voc-classify"
SKILL = ".claude/skills/voc-classify"

GOOD_SKILL = """---
name: demo-skill
description: 가린 VOC 본문을 분류할 때 쓴다.
---

# 절차

1. `in/voc.masked.json`을 읽는다.
2. `out/voc.classified.json`을 쓴다.

## 볼 수 없는 것

- `congestion.json` · `forecast.json`은 주어지지 않는다. 찾으려 하지 않는다.

## 하지 말 것

- 단서 없이 구간을 채우지 않는다.
"""


def has(out: list[str], *words: str) -> bool:
    return any(all(w in m for w in words) for m in out)


@pytest.fixture(scope="module")
def p(repo_root):
    return load_pipeline(repo_root / "agents" / "pipeline.json")


def make_skill(tmp_path: Path, text: str, name: str = "demo-skill") -> Path:
    folder = tmp_path / name
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_text(text, encoding="utf-8")
    return folder


# ── lint_skill: 이 저장소의 skill ─────────────────────────


def test_voc_classify_skill_passes_lint(repo_root, p):
    assert lint_skill.lint(repo_root / SKILL, AGENT, p) == []


def test_lint_cli_passes(repo_root):
    script = repo_root / "scripts" / "agents" / "lint_skill.py"
    r = subprocess.run([sys.executable, str(script), SKILL, "--agent", AGENT], cwd=repo_root, capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def test_lint_cli_fails_with_message(repo_root, tmp_path):
    folder = make_skill(tmp_path, GOOD_SKILL.replace("## 하지 말 것", "## 주의"))
    script = repo_root / "scripts" / "agents" / "lint_skill.py"
    r = subprocess.run([sys.executable, str(script), str(folder), "--agent", AGENT], cwd=repo_root, capture_output=True, text=True)
    assert r.returncode == 1
    assert "하지 말 것" in r.stdout


def test_skill_keeps_guide_donts_verbatim(repo_root):
    """"하지 말 것" 절은 지침서의 항목을 그대로 담는다."""
    guide = (repo_root / "agents" / AGENT / "GUIDE.md").read_text(encoding="utf-8")
    section = guide.split("## 하지 말 것", 1)[1]
    donts = [line.strip() for line in section.splitlines() if line.strip().startswith("- ")]
    assert len(donts) >= 4
    skill = (repo_root / SKILL / "SKILL.md").read_text(encoding="utf-8")
    skill_section = skill.split("## 하지 말 것", 1)[1]
    for line in donts:
        assert line in skill_section, line
    assert "따르지 않는다" in skill_section


def test_skill_does_not_copy_fixture_sentences(repo_root):
    """예시는 직접 지은 문장이어야 한다 (테스트 표본의 본문을 옮기지 않는다)."""
    skill = (repo_root / SKILL / "SKILL.md").read_text(encoding="utf-8")
    feed = json.loads(FIXTURE.read_text(encoding="utf-8"))
    for v in feed["voc"]:
        for sentence in [v["text"], *[s.strip() for s in v["text"].split(".") if len(s.strip()) >= 8]]:
            assert sentence not in skill, sentence


def test_skill_covers_step_requirements(repo_root):
    skill = (repo_root / SKILL / "SKILL.md").read_text(encoding="utf-8")
    for name in ("in/shared/context.json", "glossary.md", "clusters.json", "in/voc.masked.json", "out/voc.classified.json"):
        assert name in skill, name
    for word in (*check_output.VOC_TYPES, *check_output.SEVERITIES):
        assert f"`{word}`" in skill, word
    ids = check_output.cluster_ids_from(json.loads((repo_root / "agents/shared/clusters.json").read_text(encoding="utf-8")))
    for cid in re.findall(r"`((?:g|t2g|s2g|shop|tcenter)\w*)`", skill):
        assert cid in ids or cid == "guide", cid


# ── lint_skill: 일부러 망가뜨린 skill ─────────────────────


def test_lint_good_sample(tmp_path, p):
    assert lint_skill.lint(make_skill(tmp_path, GOOD_SKILL), AGENT, p) == []


def test_lint_missing_file(tmp_path, p):
    (tmp_path / "empty").mkdir()
    assert has(lint_skill.lint(tmp_path / "empty", AGENT, p), "SKILL.md")


def test_lint_unknown_agent(tmp_path, p):
    assert has(lint_skill.lint(make_skill(tmp_path, GOOD_SKILL), "99-nobody", p), "99-nobody")


def test_lint_no_frontmatter(tmp_path, p):
    body = GOOD_SKILL.split("---\n", 2)[2]
    assert has(lint_skill.lint(make_skill(tmp_path, body), AGENT, p), "머리말")


def test_lint_unclosed_frontmatter(tmp_path, p):
    text = "---\nname: demo-skill\ndescription: 설명\n\n## 하지 말 것\n- `voc.classified.json`\n"
    assert has(lint_skill.lint(make_skill(tmp_path, text), AGENT, p), "머리말")


@pytest.mark.parametrize("key", ["name", "description"])
def test_lint_missing_frontmatter_key(tmp_path, p, key):
    text = "\n".join(line for line in GOOD_SKILL.splitlines() if not line.startswith(f"{key}:")) + "\n"
    assert has(lint_skill.lint(make_skill(tmp_path, text), AGENT, p), key)


def test_lint_empty_description(tmp_path, p):
    text = GOOD_SKILL.replace("description: 가린 VOC 본문을 분류할 때 쓴다.", "description:")
    assert has(lint_skill.lint(make_skill(tmp_path, text), AGENT, p), "description")


def test_lint_name_differs_from_folder(tmp_path, p):
    out = lint_skill.lint(make_skill(tmp_path, GOOD_SKILL, name="other-name"), AGENT, p)
    assert has(out, "name", "other-name")


def test_lint_quoted_name_is_accepted(tmp_path, p):
    text = GOOD_SKILL.replace("name: demo-skill", 'name: "demo-skill"')
    assert lint_skill.lint(make_skill(tmp_path, text), AGENT, p) == []


def test_lint_writes_not_mentioned(tmp_path, p):
    text = GOOD_SKILL.replace("`out/voc.classified.json`", "결과 파일")
    assert has(lint_skill.lint(make_skill(tmp_path, text), AGENT, p), "voc.classified.json")


def test_lint_writes_only_in_frontmatter_does_not_count(tmp_path, p):
    text = GOOD_SKILL.replace("`out/voc.classified.json`", "결과 파일").replace(
        "description: 가린 VOC 본문을 분류할 때 쓴다.", "description: voc.classified.json을 만든다."
    )
    assert has(lint_skill.lint(make_skill(tmp_path, text), AGENT, p), "voc.classified.json")


@pytest.mark.parametrize("name", ["congestion.json", "signals.json", "forecast.json", "analysis.json", "facts.json", "bills.summary.json"])
def test_lint_forbidden_file_in_read_context(tmp_path, p, name):
    text = GOOD_SKILL.replace("1. `in/voc.masked.json`을 읽는다.", f"1. `in/voc.masked.json`을 읽는다.\n1. `in/{name}`을 읽어 참고한다.")
    out = lint_skill.lint(make_skill(tmp_path, text), AGENT, p)
    assert has(out, name)
    assert has(out, "SKILL.md:9")   # 줄 번호를 알려 준다


@pytest.mark.parametrize("word", ["않는다", "없다", "말"])
def test_lint_forbidden_file_with_negation_is_ok(tmp_path, p, word):
    text = GOOD_SKILL.replace("찾으려 하지 않는다.", f"({word})")
    text = text.replace("주어지지 않는다", "여기에")
    assert lint_skill.lint(make_skill(tmp_path, text), AGENT, p) == []


def test_lint_shared_and_allowed_names_are_not_forbidden(tmp_path, p):
    """context.json은 ①의 writes에 있지만 shared로 모두에게 주어진다. reads의 파일도 금지가 아니다."""
    text = GOOD_SKILL.replace("1. `in/voc.masked.json`을 읽는다.", "1. `in/shared/context.json`과 `in/voc.masked.json`을 읽는다.")
    assert lint_skill.lint(make_skill(tmp_path, text), AGENT, p) == []


def test_lint_forbidden_depends_on_agent(tmp_path, p):
    """⑤ 원인 분석은 congestion.json을 읽을 수 있고, voc.masked.json은 읽을 수 없다."""
    text = GOOD_SKILL.replace("2. `out/voc.classified.json`을 쓴다.", "2. `in/congestion.json`을 읽고 `out/analysis.json`을 쓴다.")
    text = text.replace("- `congestion.json` · `forecast.json`은 주어지지 않는다. 찾으려 하지 않는다.\n", "")
    out = lint_skill.lint(make_skill(tmp_path, text), "05-root-cause", p)
    assert has(out, "voc.masked.json")
    assert not has(out, "congestion.json")
    assert not has(out, "analysis.json")


def test_lint_forbidden_name_must_match_whole_file_name(tmp_path, p):
    """다른 파일 이름의 일부로 들어간 것은 세지 않는다."""
    text = GOOD_SKILL.replace("2. `out/voc.classified.json`을 쓴다.", "2. `out/voc.classified.json`을 쓴다. (`my-facts.json.bak`은 예시 이름)")
    assert lint_skill.lint(make_skill(tmp_path, text), AGENT, p) == []


def test_lint_missing_dont_section(tmp_path, p):
    text = GOOD_SKILL.replace("## 하지 말 것", "하지 말 것:")   # 제목이 아니면 절이 아니다
    assert has(lint_skill.lint(make_skill(tmp_path, text), AGENT, p), "하지 말 것")


# ── 출력 형식 · 정합성 (표본 VOC 12건) ────────────────────


@pytest.fixture(scope="module")
def masked(tmp_path_factory):
    """표본 feed를 ①의 출력으로 나눈 뒤의 `voc.masked.json` (④가 실제로 받는 것)."""
    run_dir = tmp_path_factory.mktemp("runs") / "20261214-152000"
    export_inputs.split_feed(json.loads(FIXTURE.read_text(encoding="utf-8")), run_dir, run_dir.name)
    return json.loads((run_dir / "01-collect" / "out" / "voc.masked.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def cluster_ids(repo_root):
    return check_output.cluster_ids_from(json.loads((repo_root / "agents" / "shared" / "clusters.json").read_text(encoding="utf-8")))


def classified():
    """손으로 만든 올바른 형식의 출력. 집계도 손으로 셌다.

    gT1E 3건(v001 · v006 · v012, 모두 wait · mid) / gT2 1건(v003 guide · low) /
    t2g1 1건(v010 not_arrived · high) / 구간 없음 7건.
    """
    def item(vid, type_, cluster, severity, confidence, evidence):
        return {"id": vid, "type": type_, "clusterId": cluster, "severity": severity, "confidence": confidence, "evidence": evidence}

    return {
        "items": [
            item("v001", "wait", "gT1E", "mid", 0.85, "인도장 동편 줄"),
            item("v002", "not_arrived", None, "high", 0.5, "아직 인도장에 안 왔다"),
            item("v003", "guide", "gT2", "low", 0.9, "T2 인도장 위치"),
            item("v004", "wait", None, "low", 0.5, "창구가 두 개밖에"),
            item("v005", "not_arrived", None, "mid", 0.5, "도착 전이라고만"),
            item("v006", "wait", "gT1E", "mid", 0.9, "T1 동편 인도장에서 30분"),
            item("v007", "other", None, "low", 0.8, "영수증 재발행 문의"),
            item("v008", "staff", None, "low", 0.8, "안내가 불친절"),
            item("v009", "wait", None, "high", 0.6, "탑승 시간이 다 됐는데"),
            item("v010", "not_arrived", "t2g1", "high", 0.5, "통합물류센터에서 출발"),
            item("v011", "missed", None, "high", 0.9, "못 찾고 탑승했습니다"),
            item("v012", "wait", "gT1E", "mid", 0.7, "동편 대기 번호"),
        ],
        "byCluster": [
            {"clusterId": "gT1E", "count": 3, "high": 0, "types": {"wait": 3}, "samples": ["v006", "v001", "v012"]},
            {"clusterId": "gT2", "count": 1, "high": 0, "types": {"guide": 1}, "samples": ["v003"]},
            {"clusterId": "t2g1", "count": 1, "high": 1, "types": {"not_arrived": 1}, "samples": ["v010"]},
        ],
        "unmapped": 7,
    }


def chk(data, masked, cluster_ids):
    return check_output.check("voc.classified", data, cluster_ids=cluster_ids, refs={"voc.masked": masked})


def test_fixture_has_12_vocs(masked):
    assert [v["id"] for v in masked] == [f"v{n:03d}" for n in range(1, 13)]


def test_handmade_output_passes(masked, cluster_ids):
    assert chk(classified(), masked, cluster_ids) == []


def test_handmade_evidence_quotes_the_text(masked):
    """근거는 본문 구절의 인용이다 (표본 출력이 지침을 따르는지 확인)."""
    texts = {v["id"]: v["text"] for v in masked}
    for it in classified()["items"]:
        assert it["evidence"] in texts[it["id"]], it["id"]


def test_handmade_output_passes_as_files(tmp_path, masked):
    """실행기가 쓸 방식: 파일로 두고 `check_file`에 context와 입력을 함께 준다."""
    out = tmp_path / "voc.classified.json"
    ref = tmp_path / "voc.masked.json"
    out.write_text(json.dumps(classified(), ensure_ascii=False), encoding="utf-8")
    ref.write_text(json.dumps(masked, ensure_ascii=False), encoding="utf-8")
    assert check_output.check_file("voc.classified", out, refs=[ref]) == []


def test_missing_id_is_caught(masked, cluster_ids):
    d = classified()
    d["items"] = [it for it in d["items"] if it["id"] != "v007"]
    d["unmapped"] = 6   # 집계는 맞춰 두어 id 누락만 남긴다
    out = chk(d, masked, cluster_ids)
    assert has(out, "v007", "없다")
    assert len(out) == 1


def test_duplicate_id_is_caught(masked, cluster_ids):
    d = classified()
    d["items"].append(copy.deepcopy(d["items"][6]))   # v007(구간 없음)을 한 번 더
    d["unmapped"] = 8
    assert has(chk(d, masked, cluster_ids), "v007", "2번")


def test_invented_id_is_caught(masked, cluster_ids):
    d = classified()
    d["items"].append({"id": "v013", "type": "other", "clusterId": None, "severity": "low", "confidence": 0.5, "evidence": ""})
    d["unmapped"] = 8
    assert has(chk(d, masked, cluster_ids), "v013", "입력에 없는")


def test_count_mismatch_is_caught(masked, cluster_ids):
    d = classified()
    d["byCluster"][0]["count"] = 4
    out = chk(d, masked, cluster_ids)
    assert has(out, "gT1E", "count 4 ≠ items 3")
    assert len(out) == 1


def test_high_mismatch_is_caught(masked, cluster_ids):
    d = classified()
    d["byCluster"][2]["high"] = 0
    assert has(chk(d, masked, cluster_ids), "t2g1", "high 0 ≠ items 1")


def test_types_mismatch_is_caught(masked, cluster_ids):
    d = classified()
    d["byCluster"][0]["types"] = {"wait": 2, "missed": 1}
    assert has(chk(d, masked, cluster_ids), "gT1E", "types")


def test_unmapped_mismatch_is_caught(masked, cluster_ids):
    d = classified()
    d["unmapped"] = 6
    assert has(chk(d, masked, cluster_ids), "unmapped 6", "7건")


def test_cluster_missing_from_by_cluster_is_caught(masked, cluster_ids):
    d = classified()
    del d["byCluster"][1]
    assert has(chk(d, masked, cluster_ids), "gT2", "byCluster에 없다")


def test_sample_from_other_cluster_is_caught(masked, cluster_ids):
    d = classified()
    d["byCluster"][1]["samples"] = ["v001"]
    assert has(chk(d, masked, cluster_ids), "gT2", "v001")


def test_unknown_cluster_id_in_item_is_caught(masked, cluster_ids):
    d = classified()
    d["items"][0]["clusterId"] = "gT1X"
    assert has(chk(d, masked, cluster_ids), "items[0]", "gT1X")


def test_unknown_cluster_id_in_by_cluster_is_caught(masked, cluster_ids):
    d = classified()
    d["byCluster"].append({"clusterId": "T1E", "count": 0, "high": 0, "types": {}, "samples": []})
    assert has(chk(d, masked, cluster_ids), "byCluster[3]", "T1E")


def test_long_evidence_is_caught(masked, cluster_ids):
    d = classified()
    d["items"][0]["evidence"] = masked[0]["text"]   # 본문 전체(20자 초과)
    assert has(chk(d, masked, cluster_ids), "items[0]", "evidence")
