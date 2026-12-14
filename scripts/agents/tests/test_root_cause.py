"""⑤ 원인 분석: skill 파일의 형식 검사(`lint_skill`)와, 표본 입력에 대한 손으로 만든 `analysis.json`의 형식 검사.

원인 판단의 정답을 맞히는 테스트가 아니다. skill이 실제로 실행되는지도 여기서 보지 않는다.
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
AGENT = "05-root-cause"
SKILL = ".claude/skills/root-cause"


def has(out: list[str], *words: str) -> bool:
    return any(all(w in m for w in words) for m in out)


@pytest.fixture(scope="module")
def p(repo_root):
    return load_pipeline(repo_root / "agents" / "pipeline.json")


@pytest.fixture(scope="module")
def skill(repo_root) -> str:
    return (repo_root / SKILL / "SKILL.md").read_text(encoding="utf-8")


def section(text: str, title: str) -> str:
    """`## 제목`부터 다음 `## ` 앞까지."""
    rest = text.split(f"## {title}", 1)[1]
    return rest.split("\n## ", 1)[0]


# ── skill 파일 ────────────────────────────────────────────


def test_root_cause_skill_passes_lint(repo_root, p):
    assert lint_skill.lint(repo_root / SKILL, AGENT, p) == []


def test_lint_cli_passes(repo_root):
    script = repo_root / "scripts" / "agents" / "lint_skill.py"
    r = subprocess.run([sys.executable, str(script), SKILL, "--agent", AGENT], cwd=repo_root, capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def test_frontmatter(skill):
    meta, _ = lint_skill.split_frontmatter(skill)
    assert meta is not None
    assert meta["name"] == "root-cause"
    assert set(meta) == {"name", "description"}


def test_skill_names_every_input_and_the_output(skill):
    for name in (
        "in/shared/context.json", "glossary.md", "clusters.json",
        "in/congestion.json", "in/signals.json", "in/forecast.json", "in/voc.classified.json", "in/voc.samples.json",
        "in/feedback.json", "out/analysis.json",
    ):
        assert name in skill, name


def test_skill_does_not_read_forbidden_files(skill, p):
    """⑤가 볼 수 없는 파일은 '주어지지 않는다'는 문맥으로만 나온다 (lint와 같은 규칙을 한 번 더 분명히)."""
    names = lint_skill.forbidden_names(p, AGENT)
    assert "voc.masked.json" in names and "bills.summary.json" in names
    for line in skill.splitlines():
        for name in names:
            if name in line:
                assert any(w in line for w in lint_skill.NEGATIONS), line


def test_skill_handles_stale_before_reading_the_rest(skill):
    """stale이면 판단을 보류하는 출력만 쓰고 끝낸다 — 나머지 입력을 읽는 단계보다 앞에 있다."""
    assert "`stale: true`" in skill
    assert "보류" in skill
    assert skill.index("`stale: true`") < skill.index("in/congestion.json`")


def test_skill_has_cause_table(skill):
    table = section(skill, "원인 판별 기준표")
    rows = [line for line in table.splitlines() if line.startswith("|")]
    assert len(rows) >= 2 + 5   # 제목 · 구분 줄 + 원인 5가지 이상
    for cause in ("배차 지연", "앞 단계 일괄 처리", "인도장 창구 부족", "도착 몰림", "세관 처리 지연"):
        assert any(cause in r for r in rows), cause
    assert "인도장 자체 문제" in table


def test_skill_keeps_insight_criteria(skill):
    """기존 insight.ts(프롬프트 · 규칙 기반 분석)의 판단 기준을 빠뜨리지 않는다."""
    for word in (
        "recentMedianIntervalMin", "baselineMedianIntervalMin",   # 배차 간격 확대
        "recentAvgLoad", "baselineAvgLoad", "waitingNow",
        "processTime", "`ratio`", "`completed`",                  # 처리시간 배수
        "byCluster", "`not_arrived`", "`wait`",                   # VOC 연계
        "증상",                                                    # 근본 원인과 증상을 구분
        "고객 방문",                                               # 인도장 체류는 고객 방문 시각에 좌우된다
        "requiredCounters", "counters", "targetWaitMin",
    ):
        assert word in skill, word


def test_skill_confidence_rule(skill):
    part = section(skill, "확신 정도")
    for word in ("0.7 이상", "0.4~0.6", "0.4 미만", "`alternatives`"):
        assert word in part, word


def test_skill_evidence_rule_and_example(skill):
    part = section(skill, "근거 `evidence`")
    assert "그대로" in part
    for word in ('"source"', '"path"', '"value"', "clusters[id=", "dispatch."):
        assert word in part, word


def test_skill_separates_actions_and_requests(skill):
    part = section(skill, "조치 `actions`와 요청 `requests`")
    for word in ("창구", "인력", "`actions`", "`requests`", '"owner": "gate"'):
        assert word in part, word


def test_skill_never_tells_to_calculate(skill):
    """skill이 비율 · 차이를 직접 계산하게 하지 않는다: '계산'이 나오는 줄은 모두 금지하는 문장이다."""
    lines = [line for line in skill.splitlines() if "계산" in line]
    assert lines
    for line in lines:
        assert any(w in line for w in ("않는다", "없다", "말")), line


def test_skill_keeps_guide_donts_verbatim(repo_root, skill):
    guide = (repo_root / "agents" / AGENT / "GUIDE.md").read_text(encoding="utf-8")
    donts = [line.strip() for line in guide.split("## 하지 말 것", 1)[1].splitlines() if line.strip().startswith("- ")]
    assert len(donts) >= 4
    part = skill.split("## 하지 말 것", 1)[1]
    for line in donts:
        assert line in part, line


def test_skill_uses_only_known_ids(repo_root, skill):
    ids = check_output.cluster_ids_from(json.loads((repo_root / "agents/shared/clusters.json").read_text(encoding="utf-8")))
    for cid in re.findall(r"`((?:g[A-Z]|t2g|s2g|shop|tcenter)\w*)`", skill):
        assert cid in ids, cid
    for kind in check_output.FINDING_KINDS:
        assert f"`{kind}`" in skill, kind
    for source in check_output.EVIDENCE_SOURCES:
        assert f"`{source}`" in skill, source


def test_skill_json_examples_pass_format_check(skill, cluster_ids):
    """skill에 실은 출력 예시(headline이 있는 JSON 블록)는 그대로 형식 검사를 통과한다."""
    blocks = [json.loads(b) for b in re.findall(r"```json\n(.*?)```", skill, flags=re.S)]
    outputs = [b for b in blocks if isinstance(b, dict) and "headline" in b]
    assert len(outputs) >= 3   # 보통의 출력 · 판단 보류 · 특이사항 없음
    for b in outputs:
        assert check_output.check("analysis", b, cluster_ids=cluster_ids) == [], b["headline"]


def test_skill_does_not_copy_fixture_sentences(skill):
    """대표 문장 예시는 직접 지은 문장이어야 한다 (테스트 표본의 VOC 본문을 옮기지 않는다)."""
    feed = json.loads(FIXTURE.read_text(encoding="utf-8"))
    for v in feed["voc"]:
        for sentence in [v["text"], *[s.strip() for s in v["text"].split(".") if len(s.strip()) >= 8]]:
            assert sentence not in skill, sentence


# ── 출력 형식 (표본 입력) ─────────────────────────────────


@pytest.fixture(scope="module")
def cluster_ids(repo_root):
    return check_output.cluster_ids_from(json.loads((repo_root / "agents" / "shared" / "clusters.json").read_text(encoding="utf-8")))


@pytest.fixture(scope="module")
def sources(tmp_path_factory):
    """표본 feed를 ② · ③의 출력으로 나눈 것 (⑤가 실제로 받는 파일)과, 손으로 만든 ④의 집계."""
    run_dir = tmp_path_factory.mktemp("runs") / "20261214-152000"
    export_inputs.split_feed(json.loads(FIXTURE.read_text(encoding="utf-8")), run_dir, run_dir.name)

    def read(rel):
        return json.loads((run_dir / rel).read_text(encoding="utf-8"))

    return {
        "congestion": read("02-congestion/out/congestion.json"),
        "signals": read("02-congestion/out/signals.json"),
        "forecast": read("03-forecast/out/forecast.json"),
        "voc.classified": {"byCluster": [{"clusterId": "gT1E", "count": 3, "high": 0, "types": {"wait": 3}, "samples": ["v006", "v001", "v012"]}]},
    }


def ev(source, path, value, text):
    return {"source": source, "path": path, "value": value, "text": text}


def analysis():
    """손으로 만든 올바른 형식의 출력. 수치는 모두 표본 입력(fixtures/feed.json)에서 그대로 옮겼다.

    통물→T1(t2g1) 정체: 배차 간격 20 → 42분, 1회 적재 18.2 → 31.5건, 대기 96건 → 배차 지연 (신호 2개가 같은 방향).
    T1 동(gT1E) 주의: 직전 보세운송에서 묶음이 커져 도착 → 도착 몰림 (신호 1개).
    T1 동 예고: 16:00 대기 22분, 필요 창구 5개 > 현재 3개.
    """
    return {
        "headline": "통물→T1 배차 간격 확대(추정)로 T1 인도장 동 16:00 대기 22분 예상",
        "findings": [
            {
                "clusterId": "t2g1", "kind": "current",
                "cause": "보세운송 배차 지연 (추정)",
                "confidence": 0.75,
                "evidence": [
                    ev("congestion", "clusters[id=t2g1].level", "jam", "통물→T1 정체"),
                    ev("signals", "dispatch.t2g1.baselineMedianIntervalMin", 20, "배차 간격 평시 20분 (추정)"),
                    ev("signals", "dispatch.t2g1.recentMedianIntervalMin", 42, "배차 간격 최근 42분 (추정)"),
                    ev("signals", "dispatch.t2g1.waitingNow", 96, "현재 대기 96건"),
                ],
                "alternatives": ["앞 단계 일괄 처리로 한꺼번에 유입"],
            },
            {
                "clusterId": "gT1E", "kind": "current",
                "cause": "보세운송에서 한꺼번에 도착한 것으로 추정 (인도장 자체 문제 아님)",
                "confidence": 0.5,
                "evidence": [
                    ev("congestion", "clusters[id=gT1E].avgDwellMin", 25.0, "T1 인도장 동 평균 체류 25분"),
                    ev("signals", "dispatch.t2g1.recentAvgLoad", 31.5, "1회 적재 최근 31.5건 (추정)"),
                    ev("voc.classified", "byCluster[clusterId=gT1E].count", 3, "T1 인도장 동 VOC 3건"),
                ],
                "alternatives": ["인도장 창구 부족"],
            },
            {
                "clusterId": "gT1E", "kind": "forecast",
                "cause": "도착 몰림이 이어져 창구가 모자랄 것으로 예상",
                "confidence": 0.6,
                "evidence": [
                    ev("forecast", "gates.T1E.peak.waitMin", 22, "16:00 예상 대기 22분"),
                    ev("forecast", "gates.T1E.peak.requiredCounters", 5, "필요 창구 5개"),
                    ev("forecast", "gates.T1E.counters", 3, "현재 창구 3개"),
                ],
            },
        ],
        "actions": [{"owner": "gate", "gate": "T1E", "text": "16:00부터 창구 5개 운영 (현재 3개)", "basis": "forecast.gates.T1E.peak"}],
        "requests": [{"to": "물류센터", "text": "통물→T1 배차 간격 확인 요청"}],
        "caveats": ["배차 간격과 1회 적재량은 인도장 도착 묶음에서 추정한 값"],
    }


def chk(data, cluster_ids):
    return check_output.check("analysis", data, cluster_ids=cluster_ids)


def resolve(data, path):
    """테스트용 경로 조회: `a.b`, `목록.키값`(clusterId · gate로 찾기), `목록[키=값]`."""
    cur = data
    for part in re.findall(r"[^.\[\]]+(?:\[[^\]]+\])?", path):
        name, _, cond = part.partition("[")
        if isinstance(cur, list):
            cur = next(x for x in cur if name in (x.get("clusterId"), x.get("gate")))
        else:
            cur = cur[name]
        if cond:
            key, _, want = cond.rstrip("]").partition("=")
            cur = next(x for x in cur if str(x.get(key)) == want)
    return cur


def test_handmade_analysis_passes(cluster_ids):
    assert chk(analysis(), cluster_ids) == []


def test_handmade_analysis_passes_as_file(tmp_path):
    """실행기가 쓸 방식: 파일로 두고 `check_file`로 검사한다."""
    out = tmp_path / "analysis.json"
    out.write_text(json.dumps(analysis(), ensure_ascii=False), encoding="utf-8")
    assert check_output.kind_of(out) == "analysis"
    assert check_output.check_file("analysis", out) == []


def test_handmade_evidence_copies_input_values(sources):
    """근거의 value는 입력 파일의 path 위치 값 그대로다 (표본 출력이 skill의 규칙을 따르는지 확인)."""
    n = 0
    for f in analysis()["findings"]:
        for e in f["evidence"]:
            assert resolve(sources[e["source"]], e["path"]) == e["value"], e["path"]
            n += 1
    assert n == 10


def test_handmade_analysis_follows_confidence_rule():
    """확신이 0.7 미만이면 다른 설명을 적거나 예고(추정)여야 한다."""
    for f in analysis()["findings"]:
        if f["confidence"] < 0.7 and f["kind"] == "current":
            assert f.get("alternatives"), f["cause"]


def test_headline_60_chars_is_ok(cluster_ids):
    d = analysis()
    d["headline"] = "가" * 60
    assert chk(d, cluster_ids) == []


def test_headline_61_chars_is_caught(cluster_ids):
    d = analysis()
    d["headline"] = "가" * 61
    out = chk(d, cluster_ids)
    assert has(out, "headline", "61자")
    assert len(out) == 1


def test_unknown_cluster_id_is_caught(cluster_ids):
    d = analysis()
    d["findings"][0]["clusterId"] = "t2g9"
    out = chk(d, cluster_ids)
    assert has(out, "findings[0]", "t2g9")
    assert len(out) == 1


@pytest.mark.parametrize("value", [1.2, -0.1, "0.7", None, True])
def test_confidence_out_of_range_is_caught(cluster_ids, value):
    d = analysis()
    d["findings"][1]["confidence"] = value
    out = chk(d, cluster_ids)
    assert has(out, "findings[1]", "confidence")
    assert len(out) == 1


def test_evidence_without_path_is_caught(cluster_ids):
    d = analysis()
    del d["findings"][0]["evidence"][1]["path"]
    out = chk(d, cluster_ids)
    assert has(out, "findings[0].evidence[1]", "path")
    assert len(out) == 1


def test_evidence_with_empty_path_is_caught(cluster_ids):
    d = analysis()
    d["findings"][0]["evidence"][1]["path"] = " "
    assert has(chk(d, cluster_ids), "findings[0].evidence[1]", "path")


def test_evidence_without_value_is_caught(cluster_ids):
    d = analysis()
    del d["findings"][2]["evidence"][0]["value"]
    assert has(chk(d, cluster_ids), "findings[2].evidence[0]", "value")


def test_evidence_from_unreadable_source_is_caught(cluster_ids):
    """⑤가 읽을 수 없는 자료를 근거로 댈 수 없다."""
    d = analysis()
    d["findings"][0]["evidence"][0]["source"] = "voc.masked"
    assert has(chk(d, cluster_ids), "findings[0].evidence[0]", "source")


def test_action_outside_gate_authority_is_caught(cluster_ids):
    d = analysis()
    d["actions"].append({"owner": "logistics", "text": "통물→T1 추가 배차"})
    assert has(chk(d, cluster_ids), "actions[1]", "requests")


def test_missing_top_level_key_is_caught(cluster_ids):
    for key in ("headline", "findings", "actions", "requests", "caveats"):
        d = copy.deepcopy(analysis())
        del d[key]
        assert has(chk(d, cluster_ids), key), key
