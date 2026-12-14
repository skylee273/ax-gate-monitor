"""workdir: 에이전트별 작업 폴더(`in/`)에 허용된 파일만 넣는지, `audit`이 금지 파일을 잡는지."""

import copy
import json
from pathlib import Path

import pytest

from agents import export_inputs, workdir
from agents.pipeline import load_pipeline

FIXTURE = Path(__file__).parent / "fixtures" / "feed.json"
RUN_ID = "20261214-152000"
SHARED = {"shared/context.json", "shared/glossary.md", "shared/clusters.json"}

# ④의 출력 표본. 대표(samples)는 v001 · v003 · v002 세 건뿐이다 (v005는 분류만 되고 대표가 아니다).
VOC_CLASSIFIED = {
    "items": [
        {"id": "v001", "type": "wait", "clusterId": "gT1E", "severity": "mid", "confidence": 0.85, "evidence": "동편 줄이 너무 길어요"},
        {"id": "v002", "type": "not_arrived", "clusterId": "t2g1", "severity": "high", "confidence": 0.6, "evidence": "아직 인도장에 안 왔다"},
        {"id": "v003", "type": "wait", "clusterId": "gT1E", "severity": "mid", "confidence": 0.8, "evidence": "줄"},
        {"id": "v005", "type": "wait", "clusterId": "gT1E", "severity": "low", "confidence": 0.8, "evidence": "줄"},
    ],
    "byCluster": [
        {"clusterId": "gT1E", "count": 3, "high": 0, "types": {"wait": 3}, "samples": ["v001", "v003"]},
        {"clusterId": "t2g1", "count": 1, "high": 1, "types": {"not_arrived": 1}, "samples": ["v002"]},
    ],
    "unmapped": 8,
}
ANALYSIS = {
    "headline": "통물→T1 배차 간격 확대(추정)로 T1 동편 대기 증가 예고",
    "findings": [
        {
            "clusterId": "t2g1",
            "kind": "current",
            "cause": "보세운송 배차 간격 확대(추정)",
            "confidence": 0.7,
            "evidence": [
                {"source": "signals", "path": "dispatch.t2g1.recentMedianIntervalMin", "value": 47, "text": "배차 간격 평시 21분 → 최근 47분"},
                {"source": "voc.classified", "path": "byCluster.1.count", "value": 1, "text": "미도착 VOC 1건"},
            ],
            "alternatives": ["원패킹 일괄 처리로 한꺼번에 유입"],
        },
        {
            "clusterId": "gT1E",
            "kind": "forecast",
            "cause": "도착 물량 집중",
            "confidence": 0.5,
            "evidence": [],
            "alternatives": [],
        },
    ],
    "actions": [{"owner": "gate", "gate": "T1E", "text": "15:30~16:30 창구 6개 운영", "basis": "forecast.gates.T1E.peak"}],
    "requests": [{"to": "물류센터", "text": "통물→T1 배차 간격 확인 요청"}],
    "caveats": ["선행시간은 기본값 기준"],
}
FACTS = {"ok": True, "confirmed": [{"where": "findings[0].evidence[0]", "value": 47}], "evidenceMismatch": [], "unknownNumbers": []}


def read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def write(path: Path, data) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def files_in(folder: Path) -> set[str]:
    return {p.relative_to(folder).as_posix() for p in folder.rglob("*") if not p.is_dir()}


@pytest.fixture(scope="module")
def p(repo_root):
    return load_pipeline(repo_root / "agents" / "pipeline.json")


@pytest.fixture()
def run_dir(tmp_path: Path) -> Path:
    """①②③이 끝난 실행 폴더 (export_inputs가 만든 그대로)."""
    d = tmp_path / "runs" / RUN_ID
    export_inputs.split_feed(json.loads(FIXTURE.read_text(encoding="utf-8")), d, RUN_ID)
    return d


@pytest.fixture()
def run_after_04(run_dir: Path) -> Path:
    write(run_dir / "04-voc-classify" / "out" / "voc.classified.json", VOC_CLASSIFIED)
    return run_dir


@pytest.fixture()
def run_after_05(run_after_04: Path) -> Path:
    write(run_after_04 / "05-root-cause" / "out" / "analysis.json", ANALYSIS)
    return run_after_04


@pytest.fixture()
def run_after_facts(run_after_05: Path) -> Path:
    write(run_after_05 / "06-verify-report" / "out" / "facts.json", FACTS)
    return run_after_05


# ── 줄여서 넣는 규칙 (순수 함수) ─────────────────────────────


def test_voc_samples_picks_only_sample_ids():
    masked = [
        {"id": "v001", "receivedAt": "2026-12-14T14:02:00+09:00", "channel": "앱 리뷰", "type": "대기", "text": "동편 줄이 길어요"},
        {"id": "v002", "receivedAt": "2026-12-14T14:09:00+09:00", "channel": "콜센터", "type": "미도착", "text": "[이름] 고객입니다"},
        {"id": "v003", "receivedAt": "2026-12-14T14:11:00+09:00", "channel": "앱 리뷰", "type": "대기", "text": "줄이 길다"},
        {"id": "v004", "receivedAt": "2026-12-14T14:12:00+09:00", "channel": "앱 리뷰", "type": "칭찬", "text": "친절했어요"},
        {"id": "v005", "receivedAt": "2026-12-14T14:13:00+09:00", "channel": "앱 리뷰", "type": "대기", "text": "대표가 아닌 본문"},
    ]
    assert workdir.voc_samples(VOC_CLASSIFIED, masked) == [
        {"id": "v001", "clusterId": "gT1E", "text": "동편 줄이 길어요"},
        {"id": "v003", "clusterId": "gT1E", "text": "줄이 길다"},
        {"id": "v002", "clusterId": "t2g1", "text": "[이름] 고객입니다"},
    ]


def test_voc_samples_empty_when_no_samples():
    assert workdir.voc_samples({"items": [], "byCluster": [], "unmapped": 0}, [{"id": "v001", "text": "본문"}]) == []


def test_voc_samples_rejects_unknown_id():
    classified = {"byCluster": [{"clusterId": "gT1E", "samples": ["v999"]}]}
    with pytest.raises(workdir.WorkdirError, match="v999"):
        workdir.voc_samples(classified, [{"id": "v001", "text": "본문"}])


@pytest.mark.parametrize("classified", [[], {"items": []}, {"byCluster": {}}, {"byCluster": [{"clusterId": "gT1E"}]}, {"byCluster": ["gT1E"]}])
def test_voc_samples_rejects_bad_classified(classified):
    with pytest.raises(workdir.WorkdirError):
        workdir.voc_samples(classified, [])


def test_claims_drops_alternatives_and_evidence_path():
    before = copy.deepcopy(ANALYSIS)
    claims = workdir.claims_of(ANALYSIS)
    assert ANALYSIS == before   # 입력은 바꾸지 않는다
    assert [set(f) for f in claims["findings"]] == [{"clusterId", "kind", "cause", "confidence", "evidence"}] * 2
    assert claims["findings"][0]["evidence"] == [
        {"source": "signals", "value": 47, "text": "배차 간격 평시 21분 → 최근 47분"},
        {"source": "voc.classified", "value": 1, "text": "미도착 VOC 1건"},
    ]
    # 최종 문구는 그대로 남는다
    assert claims["findings"][0]["cause"] == "보세운송 배차 간격 확대(추정)"
    assert claims["findings"][0]["confidence"] == 0.7
    for key in ("headline", "actions", "requests", "caveats"):
        assert claims[key] == ANALYSIS[key]


def test_claims_of_no_findings():
    analysis = {"headline": "특이사항 없음", "findings": [], "actions": [], "requests": [], "caveats": []}
    assert workdir.claims_of(analysis) == analysis


@pytest.mark.parametrize("analysis", [[], {"headline": "x"}, {"findings": {}}, {"findings": ["x"]}, {"findings": [{"evidence": "x"}]}])
def test_claims_rejects_bad_analysis(analysis):
    with pytest.raises(workdir.WorkdirError):
        workdir.claims_of(analysis)


# ── prepare_inputs ───────────────────────────────────────


def test_04_gets_only_masked_voc(run_dir, p):
    in_dir = workdir.prepare_inputs(run_dir, "04-voc-classify", p)
    assert in_dir == run_dir / "04-voc-classify" / "in"
    assert files_in(in_dir) == SHARED | {"voc.masked.json"}
    for name in ("congestion.json", "signals.json", "forecast.json", "bills.summary.json"):
        assert not list(in_dir.rglob(name))
    assert (run_dir / "04-voc-classify" / "out").is_dir()
    assert read(in_dir / "voc.masked.json") == read(run_dir / "01-collect" / "out" / "voc.masked.json")


def test_shared_is_copied_whole(run_dir, p):
    in_dir = workdir.prepare_inputs(run_dir, "04-voc-classify", p)
    for name in ("context.json", "glossary.md", "clusters.json"):
        assert (in_dir / "shared" / name).read_bytes() == (run_dir / "shared" / name).read_bytes()


def test_05_gets_samples_not_masked_voc(run_after_04, p):
    in_dir = workdir.prepare_inputs(run_after_04, "05-root-cause", p)
    assert files_in(in_dir) == SHARED | {"congestion.json", "signals.json", "forecast.json", "voc.classified.json", "voc.samples.json"}
    assert not list(in_dir.rglob("voc.masked.json"))
    masked = {v["id"]: v["text"] for v in read(run_after_04 / "01-collect" / "out" / "voc.masked.json")}
    assert read(in_dir / "voc.samples.json") == [
        {"id": "v001", "clusterId": "gT1E", "text": masked["v001"]},
        {"id": "v003", "clusterId": "gT1E", "text": masked["v003"]},
        {"id": "v002", "clusterId": "t2g1", "text": masked["v002"]},
    ]
    # 대표가 아닌 VOC의 본문은 in/ 어디에도 없다
    everything = "".join(f.read_text(encoding="utf-8") for f in in_dir.rglob("*") if f.is_file())
    for voc_id, text in masked.items():
        if voc_id not in ("v001", "v002", "v003"):
            assert text not in everything, voc_id
    assert read(in_dir / "voc.classified.json") == VOC_CLASSIFIED


def test_verify_numbers_gets_all_reads(run_after_05, p):
    in_dir = workdir.prepare_inputs(run_after_05, "06-verify-report", p, part="verify-numbers")
    reads = {r.split("/")[1] for r in p.agents["06-verify-report"].reads}
    assert reads == {"analysis.json", "congestion.json", "signals.json", "forecast.json", "voc.classified.json"}
    assert files_in(in_dir) == SHARED | reads
    assert read(in_dir / "analysis.json") == ANALYSIS


def test_claim_verify_gets_claims_and_facts_only(run_after_facts, p):
    in_dir = workdir.prepare_inputs(run_after_facts, "06-verify-report", p, part="claim-verify")
    assert files_in(in_dir) == SHARED | {"analysis.claims.json", "facts.json"}
    claims = read(in_dir / "analysis.claims.json")
    assert claims == workdir.claims_of(ANALYSIS)
    text = (in_dir / "analysis.claims.json").read_text(encoding="utf-8")
    assert "alternatives" not in text
    assert '"path"' not in text
    assert "원패킹 일괄 처리" not in text
    assert read(in_dir / "facts.json") == FACTS
    # 자기 출력(out/)은 건드리지 않는다
    assert read(run_after_facts / "06-verify-report" / "out" / "facts.json") == FACTS


def test_report_write_gets_analysis_and_facts_only(run_after_facts, p):
    in_dir = workdir.prepare_inputs(run_after_facts, "06-verify-report", p, part="report-write")
    assert files_in(in_dir) == SHARED | {"analysis.json", "facts.json"}
    assert read(in_dir / "analysis.json") == ANALYSIS


def test_prepare_again_leaves_nothing_behind(run_after_facts, p):
    in_dir = workdir.prepare_inputs(run_after_facts, "06-verify-report", p, part="verify-numbers")
    (in_dir / "memo.txt").write_text("이전 실행의 흔적", encoding="utf-8")
    (in_dir / "shared" / "extra.json").write_text("{}", encoding="utf-8")
    assert (in_dir / "congestion.json").is_file()
    again = workdir.prepare_inputs(run_after_facts, "06-verify-report", p, part="claim-verify")
    assert again == in_dir
    assert files_in(in_dir) == SHARED | {"analysis.claims.json", "facts.json"}


def test_prepare_keeps_out_folder(run_after_04, p):
    out = run_after_04 / "04-voc-classify" / "out" / "voc.classified.json"
    workdir.prepare_inputs(run_after_04, "04-voc-classify", p)
    assert read(out) == VOC_CLASSIFIED


def test_inputs_are_copies_not_links(run_after_facts, p):
    for agent_id, part in (("04-voc-classify", None), ("05-root-cause", None), ("06-verify-report", "verify-numbers")):
        in_dir = workdir.prepare_inputs(run_after_facts, agent_id, p, part=part)
        assert not in_dir.is_symlink()
        for f in in_dir.rglob("*"):
            assert not f.is_symlink(), f


def test_prepare_replaces_linked_in_folder(run_dir, p):
    """in/ 이 실행 폴더를 가리키는 링크로 바뀌어 있어도 링크만 지우고 진짜 폴더로 다시 만든다."""
    agent_dir = run_dir / "04-voc-classify"
    agent_dir.mkdir()
    (agent_dir / "in").symlink_to(run_dir / "02-congestion" / "out", target_is_directory=True)
    in_dir = workdir.prepare_inputs(run_dir, "04-voc-classify", p)
    assert not in_dir.is_symlink()
    assert files_in(in_dir) == SHARED | {"voc.masked.json"}
    assert (run_dir / "02-congestion" / "out" / "congestion.json").is_file()   # 링크 대상은 지우지 않는다


def test_missing_source_fails(run_dir, p):
    """앞 단계 출력이 없으면 빼고 진행하지 않고 실패한다."""
    with pytest.raises(workdir.WorkdirError, match="voc.classified.json"):
        workdir.prepare_inputs(run_dir, "05-root-cause", p)


def test_missing_facts_fails(run_after_05, p):
    with pytest.raises(workdir.WorkdirError, match="facts.json"):
        workdir.prepare_inputs(run_after_05, "06-verify-report", p, part="claim-verify")


def test_missing_shared_fails(tmp_path, p):
    with pytest.raises(workdir.WorkdirError, match="shared"):
        workdir.prepare_inputs(tmp_path / "runs" / "none", "04-voc-classify", p)


def test_unknown_agent_fails(run_dir, p):
    with pytest.raises(workdir.WorkdirError, match="07-nobody"):
        workdir.prepare_inputs(run_dir, "07-nobody", p)
    with pytest.raises(workdir.WorkdirError):
        workdir.prepare_inputs(run_dir, "../01-collect", p)


@pytest.mark.parametrize(
    "agent_id, part",
    [
        ("06-verify-report", None),          # ⑥은 부분을 정해야 한다 (부분마다 볼 수 있는 것이 다르다)
        ("06-verify-report", "publish"),     # 정해지지 않은 부분
        ("04-voc-classify", "claim-verify"), # 부분이 없는 에이전트
        ("05-root-cause", "verify-numbers"),
    ],
)
def test_bad_part_fails(run_after_facts, p, agent_id, part):
    with pytest.raises(workdir.WorkdirError):
        workdir.prepare_inputs(run_after_facts, agent_id, p, part=part)


def test_reads_come_from_pipeline(run_after_04, p):
    """접근 규칙은 pipeline.json의 reads를 따른다: reads를 줄인 정의를 주면 넣는 파일도 줄어든다."""
    from dataclasses import replace

    agent = p.agents["05-root-cause"]
    narrowed = replace(p, agents={**p.agents, "05-root-cause": replace(agent, reads=["02-congestion/congestion.json"])})
    in_dir = workdir.prepare_inputs(run_after_04, "05-root-cause", narrowed)
    # voc.classified.json을 읽지 않으면 대표 본문(voc.samples.json)도 넣지 않는다
    assert files_in(in_dir) == SHARED | {"congestion.json"}


# ── audit ────────────────────────────────────────────────


def prepare_all(run: Path, p, part: str = "verify-numbers") -> None:
    workdir.prepare_inputs(run, "04-voc-classify", p)
    workdir.prepare_inputs(run, "05-root-cause", p)
    workdir.prepare_inputs(run, "06-verify-report", p, part=part)


@pytest.mark.parametrize("part", ["verify-numbers", "claim-verify", "report-write"])
def test_audit_clean(run_after_facts, p, part):
    prepare_all(run_after_facts, p, part)
    assert workdir.audit(run_after_facts, p) == []


def test_audit_clean_before_any_prepare(run_dir, p):
    assert workdir.audit(run_dir, p) == []


@pytest.mark.parametrize(
    "agent_id, name",
    [
        ("04-voc-classify", "congestion.json"),
        ("04-voc-classify", "signals.json"),
        ("04-voc-classify", "forecast.json"),
        ("04-voc-classify", "shared/congestion.json"),   # shared 안에 숨겨도 잡는다
        ("05-root-cause", "voc.masked.json"),
        ("05-root-cause", "bills.summary.json"),
        ("05-root-cause", "sub/voc.masked.json"),
    ],
)
def test_audit_catches_forbidden_file(run_after_facts, p, agent_id, name):
    prepare_all(run_after_facts, p)
    planted = run_after_facts / agent_id / "in" / name
    planted.parent.mkdir(parents=True, exist_ok=True)
    planted.write_text("{}", encoding="utf-8")
    problems = workdir.audit(run_after_facts, p)
    assert len(problems) == 1
    assert agent_id in problems[0] and name in problems[0]


@pytest.mark.parametrize(
    "part, name",
    [
        ("claim-verify", "congestion.json"),
        ("claim-verify", "forecast.json"),
        ("claim-verify", "analysis.json"),        # 추론 과정이 들어 있는 원본
        ("claim-verify", "voc.classified.json"),
        ("report-write", "congestion.json"),
        ("verify-numbers", "voc.masked.json"),
        ("verify-numbers", "facts.json"),
    ],
)
def test_audit_catches_forbidden_file_per_part(run_after_facts, p, part, name):
    prepare_all(run_after_facts, p, part)
    (run_after_facts / "06-verify-report" / "in" / name).write_text("{}", encoding="utf-8")
    problems = workdir.audit(run_after_facts, p)
    assert len(problems) == 1
    assert "06-verify-report" in problems[0] and name in problems[0]


def test_audit_catches_mixed_parts(run_after_facts, p):
    """두 부분의 파일이 섞여 있으면(원본과 줄인 것이 함께) 어느 부분의 허용 목록에도 맞지 않는다."""
    prepare_all(run_after_facts, p, "report-write")
    (run_after_facts / "06-verify-report" / "in" / "analysis.claims.json").write_text("{}", encoding="utf-8")
    problems = workdir.audit(run_after_facts, p)
    assert len(problems) == 1 and "06-verify-report" in problems[0]
    assert "analysis.json" in problems[0] or "analysis.claims.json" in problems[0]


def test_audit_catches_symlink(run_after_facts, p):
    prepare_all(run_after_facts, p)
    in_dir = run_after_facts / "04-voc-classify" / "in"
    # 이름은 허용된 파일이지만 링크다
    (in_dir / "voc.masked.json").unlink()
    (in_dir / "voc.masked.json").symlink_to(run_after_facts / "01-collect" / "out" / "voc.masked.json")
    (in_dir / "all").symlink_to(run_after_facts, target_is_directory=True)
    problems = workdir.audit(run_after_facts, p)
    assert len(problems) == 2
    assert all("04-voc-classify" in x and "링크" in x for x in problems)


def test_audit_catches_in_for_script_agents(run_dir, p):
    """①②③은 in/을 쓰지 않는다. 있더라도 shared 말고는 허용되지 않는다."""
    planted = run_dir / "02-congestion" / "in" / "voc.masked.json"
    planted.parent.mkdir(parents=True)
    planted.write_text("[]", encoding="utf-8")
    problems = workdir.audit(run_dir, p)
    assert len(problems) == 1 and "02-congestion" in problems[0]


def test_audit_reports_every_problem(run_after_facts, p):
    prepare_all(run_after_facts, p)
    (run_after_facts / "04-voc-classify" / "in" / "forecast.json").write_text("{}", encoding="utf-8")
    (run_after_facts / "04-voc-classify" / "in" / "congestion.json").write_text("{}", encoding="utf-8")
    (run_after_facts / "05-root-cause" / "in" / "voc.masked.json").write_text("[]", encoding="utf-8")
    assert len(workdir.audit(run_after_facts, p)) == 3


# ── 되돌림 입력 (feedback.json) ─────────────────────────────


def test_feedback_from_facts_keeps_only_mismatch_summary():
    facts = {
        "facts": [{"source": "signals", "path": "dispatch.t2g1.recentMedianIntervalMin", "value": 47, "text": "확인된 사실"}],
        "evidenceMismatch": [
            {"where": "findings[0].evidence[1]", "claimed": 47, "actual": 41},
            {"where": "findings[1].evidence[0]", "claimed": 5, "actual": None, "reason": "'gates' 항목이 없다"},
        ],
        "unknownNumbers": [{"where": "headline", "token": "50분", "value": 50}],
        "ok": False,
    }
    assert workdir.feedback_from_facts(facts) == [
        {"where": "findings[0].evidence[1]", "claimed": 47, "actual": 41},
        {"where": "findings[1].evidence[0]", "claimed": 5, "actual": None, "reason": "'gates' 항목이 없다"},
        {"where": "headline", "token": "50분", "value": 50},
    ]
    assert workdir.feedback_from_facts({"facts": [], "evidenceMismatch": [], "unknownNumbers": [], "ok": True}) == []


def test_feedback_from_facts_flattens_nested_values():
    """근거 값 자리에 객체가 있었어도(경로가 값이 아닌 곳을 가리킴) 통째로 옮기지 않고 글자로 줄인다."""
    facts = {"evidenceMismatch": [{"where": "findings[0].evidence[0]", "claimed": 5, "actual": {"start": "x", "waitMin": 22}}], "unknownNumbers": []}
    (item,) = workdir.feedback_from_facts(facts)
    assert isinstance(item["actual"], str) and "waitMin" in item["actual"]


def test_feedback_from_verdict_keeps_where_problem_fix_only():
    verdict = {
        "pass": False,
        "issues": [
            {"where": "findings[0].cause", "problem": "추정값인데 단정", "fix": "'추정'을 붙인다", "reasoning": "넘기면 안 되는 것"},
            {"problem": "where가 없는 지적은 버린다"},
        ],
        "notes": "넘기면 안 되는 것",
    }
    assert workdir.feedback_from_verdict(verdict) == [{"where": "findings[0].cause", "problem": "추정값인데 단정", "fix": "'추정'을 붙인다"}]


def test_write_feedback_goes_in_after_prepare_inputs(run_after_04, p):
    workdir.prepare_inputs(run_after_04, "05-root-cause", p)
    items = ["headline: 63자 — 60자 이내여야 한다", {"where": "headline", "token": "50분", "value": 50}]
    path = workdir.write_feedback(run_after_04, "05-root-cause", p, items)
    assert path == run_after_04 / "05-root-cause" / "in" / "feedback.json"
    assert read(path) == items
    # in/을 다시 만들면 지워진다 (그래서 prepare_inputs 뒤에 넣는다)
    workdir.prepare_inputs(run_after_04, "05-root-cause", p)
    assert not path.exists()


@pytest.mark.parametrize(
    "items",
    [
        [],
        "문제 하나",
        [""],
        [{"problem": "where 없음"}],
        [{"where": "headline", "verdict": {"pass": False}}],          # 허용되지 않은 키
        [{"where": "headline", "problem": {"facts": [1, 2]}}],        # 값에 객체 (다른 출력을 통째로)
        [{"where": "headline", "actual": [1, 2]}],
    ],
)
def test_write_feedback_rejects_wrong_shape(run_after_04, p, items):
    workdir.prepare_inputs(run_after_04, "05-root-cause", p)
    with pytest.raises(workdir.WorkdirError):
        workdir.write_feedback(run_after_04, "05-root-cause", p, items)
    assert not (run_after_04 / "05-root-cause" / "in" / "feedback.json").exists()


def test_write_feedback_needs_prepared_in_dir(run_after_04, p):
    with pytest.raises(workdir.WorkdirError):
        workdir.write_feedback(run_after_04, "05-root-cause", p, ["문제"])
    with pytest.raises(workdir.WorkdirError):
        workdir.write_feedback(run_after_04, "07-없는-에이전트", p, ["문제"])


def test_audit_allows_feedback_only_for_05(run_after_facts, p):
    prepare_all(run_after_facts, p)
    workdir.write_feedback(run_after_facts, "05-root-cause", p, [{"where": "headline", "problem": "과장", "fix": "완화"}])
    assert workdir.audit(run_after_facts, p) == []

    for agent_id in ("04-voc-classify", "06-verify-report"):
        workdir.write_feedback(run_after_facts, agent_id, p, ["형식 문제"])
        problems = workdir.audit(run_after_facts, p)
        assert len(problems) == 1 and agent_id in problems[0] and "feedback.json" in problems[0]
        workdir.clear_feedback(run_after_facts, agent_id)
        assert workdir.audit(run_after_facts, p) == []


def test_audit_with_feedback_still_catches_other_files_in_05(run_after_facts, p):
    """feedback.json을 허용해도 ⑥의 다른 출력 · VOC 본문 전체는 여전히 ⑤에 둘 수 없다."""
    prepare_all(run_after_facts, p)
    workdir.write_feedback(run_after_facts, "05-root-cause", p, ["문제"])
    for name in ("verdict.json", "facts.json", "report.json", "voc.masked.json"):
        planted = run_after_facts / "05-root-cause" / "in" / name
        planted.write_text("{}", encoding="utf-8")
        problems = workdir.audit(run_after_facts, p)
        assert len(problems) == 1 and name in problems[0]
        planted.unlink()
