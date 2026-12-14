"""run_pipeline: 순서 · 병렬 · 재실행 · 되돌림 · 발행 · 로그.

`StubRunner`와 가짜 서버 응답(표본 `fixtures/feed.json`)을 쓴다. 실제 `claude`와 실제 서버는 부르지 않는다.
"""

import copy
import json
import subprocess
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from agents import export_inputs, publish, run_pipeline, workdir
from agents.pipeline import load_pipeline
from agents.run_pipeline import ClaudeRunner, RunResult, StubRunner, run_once

FIXTURE = Path(__file__).parent / "fixtures" / "feed.json"
RUN_ID = "20261214-152000"
SERVER = "http://server.test:4000"
# 표본 응답에 일부러 넣어 둔 값과 VOC 본문 조각. 로그 어디에도 나오면 안 된다.
FORBIDDEN_IN_LOG = (
    "BL7770012345678", "BL7770099999999", "BL7770055555555", "VOC-99000171", "홍길동가짜", "010-9999-0000",
    "40분째 기다리는", "한 시간째 소식이", "대기 번호가 60번대",
)

# ── skill 출력 표본 (표본 feed 값에 맞춤: t2g1 배차 간격 최근 42 · 평시 20, T1E 16:00 대기 22 · 창구 5) ──

_MAPPED = {
    "v001": ("wait", "gT1E", "mid", "줄이 너무 길어요"),
    "v006": ("wait", "gT1E", "mid", "30분 넘게 기다렸습니다"),
    "v012": ("wait", "gT1E", "low", "아직 20번대입니다"),
    "v002": ("not_arrived", "t2g1", "mid", "아직 인도장에 안 왔다"),
    "v010": ("not_arrived", "t2g1", "high", "한 시간째 소식이 없습니다"),
}
VOC_CLASSIFIED = {
    "items": [
        {"id": f"v{n:03d}", "type": _MAPPED.get(f"v{n:03d}", ("other", None, "low", ""))[0],
         "clusterId": _MAPPED.get(f"v{n:03d}", ("other", None, "low", ""))[1],
         "severity": _MAPPED.get(f"v{n:03d}", ("other", None, "low", ""))[2], "confidence": 0.8,
         "evidence": _MAPPED.get(f"v{n:03d}", ("other", None, "low", ""))[3]}
        for n in range(1, 13)
    ],
    "byCluster": [
        {"clusterId": "gT1E", "count": 3, "high": 0, "types": {"wait": 3}, "samples": ["v001", "v006"]},
        {"clusterId": "t2g1", "count": 2, "high": 1, "types": {"not_arrived": 2}, "samples": ["v002"]},
    ],
    "unmapped": 7,
}
ANALYSIS = {
    "headline": "통물→T1 배차 간격 확대(추정), T1 인도장 동 16:00 대기 예고",
    "findings": [
        {
            "clusterId": "t2g1", "kind": "current", "cause": "보세운송 배차 간격 확대(추정)", "confidence": 0.7,
            "evidence": [
                {"source": "signals", "path": "dispatch.t2g1.recentMedianIntervalMin", "value": 42, "text": "배차 간격 최근 42분 (추정)"},
                {"source": "voc.classified", "path": "byCluster[clusterId=t2g1].count", "value": 2, "text": "미도착 VOC 2건"},
            ],
            "alternatives": ["앞 단계가 몰아서 내보냄"],
        },
        {
            "clusterId": "gT1E", "kind": "forecast", "cause": "도착 물량 집중(추정)", "confidence": 0.5,
            "evidence": [{"source": "forecast", "path": "gates.T1E.peak.waitMin", "value": 22, "text": "16:00 예상 대기 22분 (추정)"}],
            "alternatives": [],
        },
    ],
    "actions": [{"owner": "gate", "gate": "T1E", "text": "16:00부터 창구 5개 운영 (추정 기준)", "basis": "forecast.gates.T1E.peak"}],
    "requests": [{"to": "물류센터", "text": "통물→T1 배차 간격 확인 요청"}],
    "caveats": ["예측은 추정값이다"],
}
VERDICT_PASS = {"pass": True, "issues": []}
REPORT = {
    "gate": ["T1 인도장 동 16:00부터 창구 5개 운영 (예상 대기 22분, 추정)"],
    "hq": ["통물→T1 배차 간격 확대(추정)로 정체", "요청: 물류센터에 배차 간격 확인"],
    "source": "agents",
    "runId": "{{runId}}",
}
ANALYSIS_HOLD = {
    "headline": "수집 지연으로 판단 보류", "findings": [], "actions": [], "requests": [],
    "caveats": ["수집이 지연되어 최신 자료가 아니므로 원인 판단과 조치 권고를 보류한다"],
}
REPORT_HOLD = {
    "gate": ["수집 지연으로 판단 보류"],
    "hq": ["주의: 수집 지연으로 최신 자료가 아니어서 원인 판단과 조치 권고 보류"],
    "source": "agents", "runId": "{{runId}}",
}
ANALYSIS_CLEAR = {"headline": "특이사항 없음, 전 구간 원활", "findings": [], "actions": [], "requests": [], "caveats": []}
REPORT_CLEAR = {"gate": ["앞으로 3시간 특이사항 없음"], "hq": ["전 구간 원활, 예고 없음"], "source": "agents", "runId": "{{runId}}"}


def outputs(**changes) -> dict:
    """skill 이름 → 응답. 기본은 모두 한 번에 통과하는 출력."""
    base = {
        "voc-classify": {"voc.classified.json": VOC_CLASSIFIED},
        "root-cause": {"analysis.json": ANALYSIS},
        "claim-verify": {"verdict.json": VERDICT_PASS},
        "report-write": {"report.json": REPORT},
    }
    base.update({k.replace("_", "-"): v for k, v in changes.items()})
    return base


def changed(data: dict, **changes) -> dict:
    out = copy.deepcopy(data)
    out.update(changes)
    return out


def read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


class FakeServer:
    """서버 호출 둘(feed 받기, 결과 보내기)을 가짜로 바꾼 것. 불린 횟수와 보낸 내용을 기록한다."""

    def __init__(self, monkeypatch, feed: dict) -> None:
        self.feed = feed
        self.fetches: list[str] = []
        self.posts: list[dict] = []
        self.post_error: Exception | None = None
        monkeypatch.setattr(export_inputs, "fetch_feed", self._fetch)
        monkeypatch.setattr(publish, "post_result", self._post)
        monkeypatch.delenv(publish.TOKEN_ENV, raising=False)

    def _fetch(self, base_url, window_min=120, timeout=10.0):
        self.fetches.append(base_url)
        return copy.deepcopy(self.feed)

    def _post(self, server, payload, *, token=None, timeout=10.0):
        if self.post_error:
            raise self.post_error
        self.posts.append({"server": server, "payload": payload, "token": token})


@pytest.fixture()
def feed() -> dict:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


@pytest.fixture()
def server(monkeypatch, feed) -> FakeServer:
    return FakeServer(monkeypatch, feed)


@pytest.fixture()
def runs(tmp_path: Path) -> Path:
    return tmp_path / "runs"


def log_text(summary) -> str:
    return (summary.run_dir / "pipeline.log").read_text(encoding="utf-8")


def skills(runner: StubRunner) -> list[str]:
    return [c.skill for c in runner.calls]


# ── 순서 · 발행 · 로그 ─────────────────────────────────────


def test_happy_path_runs_in_stage_order_and_publishes(repo_root, runs, server):
    runner = StubRunner(outputs())
    summary = run_once(repo_root, runs, SERVER, runner)

    assert summary.ok and summary.published and summary.reason == ""
    assert summary.run_id == RUN_ID and summary.run_dir == runs / RUN_ID
    assert summary.returns == 0 and summary.audit == []
    assert server.fetches == [SERVER]   # ①②③은 서버 호출 한 번
    assert skills(runner) == ["voc-classify", "root-cause", "claim-verify", "report-write"]

    # 에이전트가 끝난 순서가 stage 순서와 같다 (③ ④는 같은 stage)
    p = load_pipeline(repo_root / "agents" / "pipeline.json")
    stage_order = [run_pipeline.stage_of(p, s.agent) for s in sorted(summary.spans, key=lambda s: s.end)]
    assert stage_order == sorted(stage_order)
    assert {s.agent for s in summary.spans} == set(p.agents)

    # 발행: step9의 형식 { runId, asOf, report: { gate, hq }, analysis }
    assert len(server.posts) == 1
    payload = server.posts[0]["payload"]
    assert server.posts[0]["server"] == SERVER and server.posts[0]["token"] is None
    assert set(payload) == {"runId", "asOf", "report", "analysis"}
    assert payload["runId"] == RUN_ID and payload["asOf"] == "2026-12-14T15:20:00+09:00"
    assert payload["report"] == {"gate": REPORT["gate"], "hq": REPORT["hq"]}   # 문장은 고치지 않는다
    assert payload["analysis"] == ANALYSIS


def test_log_has_start_and_done_line_per_agent(repo_root, runs, server):
    summary = run_once(repo_root, runs, SERVER, StubRunner(outputs()))
    lines = log_text(summary).splitlines()
    for agent in ("01-collect", "02-congestion", "03-forecast", "04-voc-classify", "05-root-cause", "06-verify-report"):
        mine = [line for line in lines if f"[{agent}]" in line]
        assert any("시작" in line for line in mine), agent
        assert any("완료" in line for line in mine), agent
    assert any("[01-collect]" in line and "VOC 12건" in line and "빌 요약 10구간" in line for line in lines)
    assert any("[03-forecast]" in line and "시작 (스크립트)" in line and "병렬" in line for line in lines)
    assert any("[04-voc-classify]" in line and "시작 (skill voc-classify)" in line and "병렬" in line for line in lines)
    assert "[pipeline]" in lines[-1] and "완료" in lines[-1] and "발행함" in lines[-1] and "접근 점검 이상 없음" in lines[-1]
    assert all(line[2] == ":" and line[5] == ":" for line in lines)   # HH:MM:SS로 시작

    # 같은 내용이 pipeline.jsonl에도 한 줄에 사건 하나씩
    records = [json.loads(line) for line in (summary.run_dir / "pipeline.jsonl").read_text(encoding="utf-8").splitlines()]
    assert len(records) == len(lines)
    assert [r["message"] for r in records] == [line[9 + 19:] for line in lines]
    assert {"t", "agent", "event", "message"} <= set(records[0])


def test_log_time_comes_from_clock(repo_root, runs, server):
    """로그의 시각은 인자로 받은 clock의 것이다 (KST)."""
    now = datetime(2026, 12, 14, 15, 20, 3, tzinfo=timezone(timedelta(hours=9))).timestamp()
    summary = run_once(repo_root, runs, SERVER, StubRunner(outputs()), clock=lambda: now)
    assert log_text(summary).splitlines()[0].startswith("15:20:03 [01-collect]")


# ── 병렬 ─────────────────────────────────────────────────


def test_stage_agents_run_concurrently_and_05_waits_for_both(repo_root, runs, server, monkeypatch):
    """③과 ④의 실행 구간이 겹친다. ⑤는 둘 다 끝난 뒤 시작한다."""
    voc_started = threading.Event()
    forecast_saw_voc_running: list[bool] = []
    original = run_pipeline._check_exported

    def slow_check(run_dir, agent_id, p):
        if agent_id == "03-forecast":   # ③은 ④가 시작할 때까지 끝나지 않는다. 차례로 돌리면 여기서 시간만 보내고 실패한다
            forecast_saw_voc_running.append(voc_started.wait(timeout=5))
        return original(run_dir, agent_id, p)

    def classify(workdir_path):
        voc_started.set()
        return {"voc.classified.json": VOC_CLASSIFIED}

    monkeypatch.setattr(run_pipeline, "_check_exported", slow_check)
    runner = StubRunner(outputs(voc_classify=classify), delay={"voc-classify": 0.05})
    summary = run_once(repo_root, runs, SERVER, runner)

    assert summary.ok
    assert forecast_saw_voc_running == [True]
    spans = {s.agent: s for s in summary.spans}
    s3, s4, s5 = spans["03-forecast"], spans["04-voc-classify"], spans["05-root-cause"]
    assert s3.start < s4.end and s4.start < s3.end      # 겹친다
    assert s5.start >= max(s3.end, s4.end)              # ⑤는 둘 다 끝난 뒤
    root_cause = next(c for c in runner.calls if c.skill == "root-cause")
    assert root_cause.start >= max(s3.end, s4.end)


# ── 형식 검사 실패 → 재실행 ─────────────────────────────────


def bad_classified() -> dict:
    bad = copy.deepcopy(VOC_CLASSIFIED)
    bad["byCluster"][0]["count"] = 9   # items는 3건
    return bad


def test_format_failure_reruns_same_agent_with_feedback(repo_root, runs, server):
    runner = StubRunner(outputs(voc_classify=[{"voc.classified.json": bad_classified()}, {"voc.classified.json": VOC_CLASSIFIED}]))
    summary = run_once(repo_root, runs, SERVER, runner)

    assert summary.ok and summary.published
    calls = [c for c in runner.calls if c.skill == "voc-classify"]
    assert len(calls) == 2
    assert calls[0].feedback is None
    assert calls[1].feedback == ["byCluster[0](gT1E).count: count 9 ≠ items 3"]
    assert "feedback.json" in calls[1].inputs
    assert any("[04-voc-classify]" in line and "형식 검사 실패" in line and "count 9 ≠ items 3" in line and "재실행 1/2" in line
               for line in log_text(summary).splitlines())
    # 다시 받은 문제 목록은 ④의 in/에 남지 않는다 (feedback.json이 남아도 되는 곳은 ⑤뿐)
    assert not (summary.run_dir / "04-voc-classify" / "in" / "feedback.json").exists()
    assert skills(runner).count("root-cause") == 1


def test_format_failure_three_times_fails_without_publish(repo_root, runs, server):
    runner = StubRunner(outputs(voc_classify={"voc.classified.json": bad_classified()}))
    summary = run_once(repo_root, runs, SERVER, runner)

    assert not summary.ok and not summary.published
    assert skills(runner) == ["voc-classify"] * 3   # 처음 1번 + 재실행 2번, ⑤로 넘어가지 않는다
    assert server.posts == []
    assert "재실행 2번" in summary.reason
    lines = log_text(summary).splitlines()
    assert any("재실행 2/2" in line for line in lines)
    assert "[pipeline]" in lines[-1] and "실패" in lines[-1] and "발행하지 않음" in lines[-1]


def test_missing_output_file_is_a_format_failure(repo_root, runs, server):
    runner = StubRunner(outputs(voc_classify=[{}, {"voc.classified.json": VOC_CLASSIFIED}]))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok
    feedback = [c for c in runner.calls if c.skill == "voc-classify"][1].feedback
    assert len(feedback) == 1 and "out/voc.classified.json" in feedback[0]
    assert str(runs) not in feedback[0]   # 에이전트에게 작업 폴더 밖의 경로를 알려 주지 않는다


def test_runner_failure_is_retried(repo_root, runs, server):
    runner = StubRunner(outputs(root_cause=[RunResult(False, 0.0, "시간 초과 (300초)"), {"analysis.json": ANALYSIS}]))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok
    assert skills(runner).count("root-cause") == 2
    assert any("실행 실패" in line and "시간 초과" in line and "재실행 1/2" in line for line in log_text(summary).splitlines())


def test_stale_output_of_previous_attempt_is_not_reused(repo_root, runs, server):
    """다시 실행했는데 출력을 쓰지 않으면, 앞선 시도의 파일로 통과시키지 않는다."""
    runner = StubRunner(outputs(root_cause=[{"analysis.json": changed(ANALYSIS, headline="")}, {}]))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert not summary.ok
    assert skills(runner).count("root-cause") == 3


# ── ⑥에서 ⑤로 되돌림 ──────────────────────────────────────


def test_number_mismatch_returns_to_05_with_feedback(repo_root, runs, server):
    bad = changed(ANALYSIS, headline="T1 인도장 동 16:00 대기 57분 예고")   # 57은 입력에 없다
    runner = StubRunner(outputs(root_cause=[{"analysis.json": bad}, {"analysis.json": ANALYSIS}]))
    summary = run_once(repo_root, runs, SERVER, runner)

    assert summary.ok and summary.published and summary.returns == 1
    assert skills(runner) == ["voc-classify", "root-cause", "root-cause", "claim-verify", "report-write"]   # ④는 다시 돌지 않는다
    second = [c for c in runner.calls if c.skill == "root-cause"][1]
    assert second.feedback == [{"where": "headline", "token": "57분", "value": 57}]
    # ⑤는 되돌림을 받아도 ⑥의 다른 출력이나 VOC 본문 전체를 보지 못한다
    assert set(second.inputs) == {
        "shared/context.json", "shared/glossary.md", "shared/clusters.json",
        "congestion.json", "signals.json", "forecast.json", "voc.classified.json", "voc.samples.json", "feedback.json",
    }
    assert any("[06-verify-report]" in line and "수치 대조 실패" in line and "headline '57분' 출처 없음" in line and "⑤로 되돌림 1/2" in line
               for line in log_text(summary).splitlines())
    assert server.posts[0]["payload"]["analysis"] == ANALYSIS
    assert summary.audit == []   # ⑤의 in/feedback.json은 접근 점검에 걸리지 않는다


def test_evidence_mismatch_feedback_is_a_summary_of_facts(repo_root, runs, server):
    bad = copy.deepcopy(ANALYSIS)
    bad["findings"][0]["evidence"][0]["value"] = 47   # 입력은 42
    runner = StubRunner(outputs(root_cause=[{"analysis.json": bad}, {"analysis.json": ANALYSIS}]))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok
    second = [c for c in runner.calls if c.skill == "root-cause"][1]
    assert second.feedback == [{"where": "findings[0].evidence[0]", "claimed": 47, "actual": 42}]
    assert "claim-verify" in skills(runner) and skills(runner).count("claim-verify") == 1   # 수치 대조에 걸리면 6-2로 넘어가지 않는다


def test_verdict_fail_returns_to_05_with_issues_only(repo_root, runs, server):
    verdict = {
        "pass": False,
        "issues": [{"where": "findings[0].cause", "problem": "추정값인데 단정", "fix": "'추정'을 붙인다", "note": "⑥ 안에서만 쓰는 메모"}],
        "reasoning": "여기는 ⑤에 넘어가면 안 된다",
    }
    runner = StubRunner(outputs(claim_verify=[{"verdict.json": verdict}, {"verdict.json": VERDICT_PASS}]))
    summary = run_once(repo_root, runs, SERVER, runner)

    assert summary.ok and summary.returns == 1
    assert skills(runner) == ["voc-classify", "root-cause", "claim-verify", "root-cause", "claim-verify", "report-write"]
    second = [c for c in runner.calls if c.skill == "root-cause"][1]
    assert second.feedback == [{"where": "findings[0].cause", "problem": "추정값인데 단정", "fix": "'추정'을 붙인다"}]
    assert not {"verdict.json", "facts.json", "report.json", "voc.masked.json", "analysis.claims.json"} & set(second.inputs)
    lines = log_text(summary).splitlines()
    assert any("문구 검증 실패" in line and "findings[0].cause" in line and "⑤로 되돌림 1/2" in line for line in lines)
    assert "추정값인데 단정" not in "\n".join(lines)   # 에이전트가 쓴 문장은 로그에 옮기지 않는다
    # 문구 검증은 되돌린 뒤에도 문제 목록을 받지 않는다
    assert all(c.feedback is None for c in runner.calls if c.skill == "claim-verify")


def test_returns_are_capped_at_two_and_nothing_is_published(repo_root, runs, server):
    bad = changed(ANALYSIS, headline="T1 인도장 동 16:00 대기 57분 예고")
    runner = StubRunner(outputs(root_cause={"analysis.json": bad}))
    summary = run_once(repo_root, runs, SERVER, runner)

    assert not summary.ok and not summary.published and summary.returns == 2
    assert skills(runner).count("root-cause") == 3   # 처음 1번 + 되돌림 2번
    assert "claim-verify" not in skills(runner) and "report-write" not in skills(runner)
    assert server.posts == []
    assert not (summary.run_dir / "06-verify-report" / "out" / "report.json").exists()
    lines = log_text(summary).splitlines()
    assert any("⑤로 되돌림 2/2" in line for line in lines)
    assert "발행하지 않음" in lines[-1]


def test_number_and_verdict_returns_share_one_budget(repo_root, runs, server):
    """수치 대조와 문구 검증의 되돌림은 합쳐서 2번이다."""
    bad_number = changed(ANALYSIS, headline="T1 인도장 동 16:00 대기 57분 예고")
    fail = {"pass": False, "issues": [{"where": "headline", "problem": "과장", "fix": "완화"}]}
    runner = StubRunner(outputs(
        root_cause=[{"analysis.json": bad_number}, {"analysis.json": ANALYSIS}],
        claim_verify={"verdict.json": fail},
    ))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert not summary.ok and summary.returns == 2
    assert skills(runner).count("root-cause") == 3 and skills(runner).count("claim-verify") == 2
    assert server.posts == []


def test_verdict_about_facts_json_is_not_sent_back_to_05(repo_root, runs, server):
    """수치 대조를 통과했는데 문구 검증이 '사실표 미통과' 출력을 쓰면 ⑤가 아니라 문구 검증을 다시 실행한다."""
    odd = {"pass": False, "issues": [{"where": "facts.json", "problem": "수치 대조 미통과", "fix": "수치 대조부터"}]}
    runner = StubRunner(outputs(claim_verify=[{"verdict.json": odd}, {"verdict.json": VERDICT_PASS}]))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok and summary.returns == 0
    assert skills(runner).count("root-cause") == 1 and skills(runner).count("claim-verify") == 2


# ── 보고 문장 ─────────────────────────────────────────────


def test_report_with_new_number_reruns_report_write_then_blocks_publish(repo_root, runs, server):
    bad = changed(REPORT, gate=["T1 인도장 동 창구 37개 운영"])   # 37은 입력에 없다
    runner = StubRunner(outputs(report_write=[{"report.json": bad}, {"report.json": REPORT}]))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok and summary.returns == 0
    calls = [c for c in runner.calls if c.skill == "report-write"]
    assert len(calls) == 2 and "gate[0]" in calls[1].feedback[0] and "37개" in calls[1].feedback[0]
    assert skills(runner).count("root-cause") == 1   # 보고 문장의 잘못으로 ⑤를 다시 돌리지 않는다

    runner = StubRunner(outputs(report_write={"report.json": bad}))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert not summary.ok and not summary.published
    assert len(server.posts) == 1   # 앞의 실행 한 번뿐


def test_report_run_id_must_match_this_run(repo_root, runs, server):
    runner = StubRunner(outputs(report_write=[{"report.json": changed(REPORT, runId="20200101-000000")}, {"report.json": REPORT}]))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok and skills(runner).count("report-write") == 2


def test_fixed_sentence_three_hours_is_published(repo_root, runs, server):
    """막힌 곳이 없을 때의 고정 문장 '앞으로 3시간 특이사항 없음'이 수치 재확인에 걸리지 않는다 (horizonMin 180)."""
    runner = StubRunner(outputs(root_cause={"analysis.json": ANALYSIS_CLEAR}, report_write={"report.json": REPORT_CLEAR}))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok and summary.published
    assert server.posts[0]["payload"]["report"]["gate"] == ["앞으로 3시간 특이사항 없음"]
    assert skills(runner).count("report-write") == 1


# ── 수집 지연 (stale) ──────────────────────────────────────


def test_stale_feed_flows_as_hold(repo_root, runs, server):
    server.feed["stale"] = True
    runner = StubRunner(outputs(root_cause={"analysis.json": ANALYSIS_HOLD}, report_write={"report.json": REPORT_HOLD}))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok and summary.published
    assert server.posts[0]["payload"]["report"]["gate"] == ["수집 지연으로 판단 보류"]
    assert any("수집 지연(stale)" in line for line in log_text(summary).splitlines())


def test_stale_feed_with_findings_is_returned_to_05(repo_root, runs, server):
    server.feed["stale"] = True
    runner = StubRunner(outputs(
        root_cause=[{"analysis.json": ANALYSIS}, {"analysis.json": ANALYSIS_HOLD}], report_write={"report.json": REPORT_HOLD},
    ))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok and summary.returns == 1
    second = [c for c in runner.calls if c.skill == "root-cause"][1]
    assert [i["where"] for i in second.feedback] == ["findings", "actions", "requests"]
    assert skills(runner).count("claim-verify") == 1   # 낡은 자료의 원인 주장은 문구 검증까지 가지 않는다


def test_stale_feed_report_must_be_the_hold_sentence(repo_root, runs, server):
    server.feed["stale"] = True
    runner = StubRunner(outputs(
        root_cause={"analysis.json": ANALYSIS_HOLD},
        report_write=[{"report.json": REPORT_CLEAR}, {"report.json": REPORT_HOLD}],   # 보류를 '특이사항 없음'으로 쓰면 안 된다
    ))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok and skills(runner).count("report-write") == 2
    assert server.posts[0]["payload"]["report"]["gate"] == ["수집 지연으로 판단 보류"]


def test_report_saying_facts_pending_is_not_published(repo_root, runs, server):
    """facts.ok가 true인데 보고 문장이 '수치 확인 전' 보류를 쓰면 발행하지 않는다."""
    pending = changed(REPORT, gate=["수치 확인 전이라 판단 보류"], hq=[])
    summary = run_once(repo_root, runs, SERVER, StubRunner(outputs(report_write={"report.json": pending})))
    assert not summary.ok and server.posts == []


# ── 발행 ─────────────────────────────────────────────────


def test_no_publish_skips_post_but_still_passes(repo_root, runs, server):
    summary = run_once(repo_root, runs, SERVER, StubRunner(outputs()), publish=False)
    assert summary.ok and not summary.published
    assert server.posts == []
    assert "발행 건너뜀" in log_text(summary).splitlines()[-1]


def test_publish_failure_fails_the_run(repo_root, runs, server):
    server.post_error = publish.PublishError("분석 서버가 400으로 거절했다")
    summary = run_once(repo_root, runs, SERVER, StubRunner(outputs()))
    assert not summary.ok and not summary.published
    assert "발행 실패" in summary.reason and "400" in summary.reason


def test_admin_token_is_sent_but_never_logged(repo_root, runs, server, monkeypatch):
    monkeypatch.setenv(publish.TOKEN_ENV, "secret-token-123")
    summary = run_once(repo_root, runs, SERVER, StubRunner(outputs()))
    assert server.posts[0]["token"] == "secret-token-123"
    assert "secret-token-123" not in log_text(summary)
    assert "secret-token-123" not in (summary.run_dir / "pipeline.jsonl").read_text(encoding="utf-8")


def test_audit_problem_blocks_publish(repo_root, runs, server):
    """접근 점검에 걸리면(⑤의 in/에 VOC 본문 전체) 발행하지 않는다."""

    def leak(workdir_path: Path):
        run_dir = workdir_path.parent
        (workdir_path / "in" / "voc.masked.json").write_text(
            (run_dir / "01-collect" / "out" / "voc.masked.json").read_text(encoding="utf-8"), encoding="utf-8")
        return {"analysis.json": ANALYSIS}

    summary = run_once(repo_root, runs, SERVER, StubRunner(outputs(root_cause=leak)))
    assert not summary.ok and not summary.published and server.posts == []
    assert len(summary.audit) == 1 and "05-root-cause" in summary.audit[0] and "voc.masked.json" in summary.audit[0]
    lines = log_text(summary).splitlines()
    assert any("[pipeline]" in line and "접근 점검 문제 1건" in line for line in lines)
    assert "발행하지 않음" in lines[-1]


# ── 실행 폴더 ─────────────────────────────────────────────


def test_same_as_of_second_gets_a_new_run_dir(repo_root, runs, server):
    first = run_once(repo_root, runs, SERVER, StubRunner(outputs()))
    second = run_once(repo_root, runs, SERVER, StubRunner(outputs()))
    assert first.ok and second.ok
    assert first.run_id == RUN_ID and second.run_id == RUN_ID + "-2"
    assert second.run_dir == runs / (RUN_ID + "-2")
    assert read(second.run_dir / "shared" / "context.json")["runId"] == RUN_ID + "-2"
    assert server.posts[1]["payload"]["runId"] == RUN_ID + "-2"
    assert "이미 있어" in log_text(second)


def test_export_format_failure_leaves_only_the_log(repo_root, runs, server):
    """내보내기의 형식 검사에 걸린 실행 폴더는 쓰지 않는다: 자료를 지우고 로그만 남기며, 뒤 단계는 돌지 않는다."""
    server.feed["congestion"]["clusters"][0]["level"] = "매우 혼잡"
    runner = StubRunner(outputs())
    summary = run_once(repo_root, runs, SERVER, runner)

    assert not summary.ok and not summary.published and server.posts == []
    assert runner.calls == []
    assert sorted(p.name for p in summary.run_dir.iterdir()) == ["pipeline.jsonl", "pipeline.log"]
    lines = log_text(summary).splitlines()
    assert any("[01-collect]" in line and "실패" in line and "출력 형식 검사 실패" in line for line in lines)
    assert not any("[02-congestion]" in line for line in lines)

    # 서버 응답이 고쳐지면 같은 기준 시각이어도 새 폴더에서 돈다 (실패한 폴더를 다시 쓰지 않는다)
    server.feed["congestion"]["clusters"][0]["level"] = "ok"
    again = run_once(repo_root, runs, SERVER, runner)
    assert again.ok and again.run_id == RUN_ID + "-2"
    assert sorted(p.name for p in summary.run_dir.iterdir()) == ["pipeline.jsonl", "pipeline.log"]


def test_server_down_fails_without_run_dir(repo_root, runs, monkeypatch, server):
    def down(*args, **kwargs):
        raise export_inputs.ExportError("분석 서버에 연결하지 못했다")

    monkeypatch.setattr(export_inputs, "fetch_feed", down)
    runner = StubRunner(outputs())
    summary = run_once(repo_root, runs, SERVER, runner)
    assert not summary.ok and summary.run_dir is None and summary.run_id is None
    assert "연결하지 못했다" in summary.reason and runner.calls == []


def test_missing_forecast_still_runs(repo_root, runs, server):
    server.feed["forecast"] = None
    analysis = changed(ANALYSIS, findings=[ANALYSIS["findings"][0]], actions=[], headline="통물→T1 배차 간격 확대(추정)")
    report = changed(REPORT, gate=["통물→T1 배차 간격 확대(추정), 예측 없음"])
    summary = run_once(repo_root, runs, SERVER, StubRunner(outputs(root_cause={"analysis.json": analysis}, report_write={"report.json": report})))
    assert summary.ok
    assert any("[03-forecast]" in line and "예측 없음" in line for line in log_text(summary).splitlines())


# ── 로그에 남기지 않는 것 ───────────────────────────────────


def test_log_has_no_voc_text_or_bill_numbers(repo_root, runs, server):
    """형식 검사 문제에 VOC 본문이 딸려 와도(evidence가 너무 긴 경우) 로그에는 옮기지 않는다."""
    bad = copy.deepcopy(VOC_CLASSIFIED)
    bad["items"][9]["evidence"] = "통합물류센터에서 출발했다는데 한 시간째 소식이 없습니다."   # 20자 초과 → 문제 문장에 값이 붙는다
    bad_report = changed(REPORT, hq=["BL7770012345678 건 확인"])
    runner = StubRunner(outputs(
        voc_classify=[{"voc.classified.json": bad}, {"voc.classified.json": VOC_CLASSIFIED}],
        report_write=[{"report.json": bad_report}, {"report.json": REPORT}],
    ))
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok
    # ④ 자신은 문제의 값까지 돌려받는다 (자기가 볼 수 있는 자료다)
    assert "한 시간째 소식이" in [c for c in runner.calls if c.skill == "voc-classify"][1].feedback[0]
    for name in ("pipeline.log", "pipeline.jsonl"):
        text = (summary.run_dir / name).read_text(encoding="utf-8")
        assert "items[9].evidence" in text
        for word in FORBIDDEN_IN_LOG:
            assert word not in text, (name, word)


# ── StubRunner · 명령줄 ────────────────────────────────────


def write_stub_dir(folder: Path) -> Path:
    for skill, files in outputs().items():
        for name, data in files.items():
            path = folder / skill / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return folder


def test_stub_runner_from_dir(repo_root, runs, server, tmp_path):
    stub = write_stub_dir(tmp_path / "stub")
    # 번호 폴더는 호출 순서대로 쓴다
    (stub / "root-cause" / "analysis.json").unlink()
    for n, data in (("1", changed(ANALYSIS, headline="")), ("2", ANALYSIS)):
        (stub / "root-cause" / n).mkdir()
        (stub / "root-cause" / n / "analysis.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    runner = StubRunner.from_dir(stub)
    summary = run_once(repo_root, runs, SERVER, runner)
    assert summary.ok and skills(runner).count("root-cause") == 2
    assert read(summary.run_dir / "06-verify-report" / "out" / "report.json")["runId"] == RUN_ID   # {{runId}}를 채운다


def test_stub_runner_without_output_for_skill_fails():
    runner = StubRunner({})
    result = runner.run_skill(Path("x/voc-classify/SKILL.md"), Path("GUIDE.md"), Path("nowhere"), 300)
    assert not result.ok and "voc-classify" in result.detail


def test_main_with_stub_and_no_publish(repo_root, runs, server, tmp_path, capsys):
    stub = write_stub_dir(tmp_path / "stub")
    code = run_pipeline.main(["--server", SERVER, "--runs", str(runs), "--stub", str(stub), "--no-publish"])
    out = capsys.readouterr().out
    assert code == 0 and "발행 건너뜀" in out and "pipeline.log" in out
    assert server.posts == [] and (runs / RUN_ID / "pipeline.log").is_file()


def test_main_returns_1_on_failure_and_2_on_bad_stub(repo_root, runs, server, tmp_path, capsys):
    stub = write_stub_dir(tmp_path / "stub")
    (stub / "report-write" / "report.json").write_text("{}", encoding="utf-8")
    assert run_pipeline.main(["--server", SERVER, "--runs", str(runs), "--stub", str(stub)]) == 1
    assert "발행하지 않음" in capsys.readouterr().err
    assert run_pipeline.main(["--runs", str(runs), "--stub", str(tmp_path / "없는 폴더")]) == 2


# ── ClaudeRunner (claude를 실행하지 않는다. subprocess.run을 가짜로 바꾼다) ──


class FakeProcess:
    def __init__(self, returncode: int = 0) -> None:
        self.returncode, self.stdout, self.stderr = returncode, "VOC 본문이 섞였을 수 있는 출력", ""


def make_workdir(tmp_path: Path) -> Path:
    w = tmp_path / "runs" / RUN_ID / "04-voc-classify"
    (w / "in").mkdir(parents=True)
    (w / "out").mkdir()
    return w


def test_claude_runner_runs_in_agent_workdir_with_read_write_only(repo_root, tmp_path):
    seen: dict = {}

    def fake_run(cmd, **kwargs):
        seen.update(cmd=cmd, **kwargs)
        return FakeProcess(0)

    w = make_workdir(tmp_path)
    skill = repo_root / ".claude" / "skills" / "voc-classify" / "SKILL.md"
    guide = repo_root / "agents" / "04-voc-classify" / "GUIDE.md"
    result = ClaudeRunner(run=fake_run).run_skill(skill, guide, w, 300)

    assert result.ok and "본문" not in result.detail   # 표준 출력은 결과로 옮기지 않는다
    cmd = seen["cmd"]
    assert cmd[:2] == ["claude", "-p"]
    assert seen["cwd"] == str(w) and seen["cwd"] != str(repo_root)   # 현재 폴더는 그 에이전트의 작업 폴더
    assert seen["timeout"] == 300
    # 허용 도구는 파일 읽기 · 쓰기뿐
    assert cmd[cmd.index("--tools") + 1] == "Read,Write"
    allowed = cmd[cmd.index("--allowedTools") + 1:]
    # 쓰기 허용은 `Edit(경로)` 규칙으로 적는다. `Write(경로)`는 실제 CLI(2.1.346)에서 맞는 규칙으로 쳐 주지 않아
    # out/에 쓰는 것까지 거절됐다 (step 12 실기 점검에서 확인).
    assert allowed == [f"Read(/{w.resolve()}/**)", f"Edit(/{w.resolve()}/out/**)"]
    assert not any(rule.startswith("Write(") for rule in allowed)
    assert "--restricted" in cmd and "--strict-mcp-config" in cmd
    assert cmd[cmd.index("--permission-prompts") + 1] == "none"
    # 권한 검사를 끄는 옵션은 어떤 형태로도 없다
    joined = " ".join(cmd).lower()
    for word in ("skip-permissions", "bypass", "permission-mode", "bash"):
        assert word not in joined
    # 프롬프트: 지침서 + skill 본문(머리말 제외) + 입출력 규칙. 표준 입력으로 넘긴다
    prompt = seen["input"]
    assert guide.read_text(encoding="utf-8").strip() in prompt
    assert "# ④ VOC 분류" in prompt or "VOC 분류" in prompt
    assert "\nname: voc-classify" not in prompt and not prompt.startswith("---")
    assert "입력은 in/, 출력은 out/에만 쓴다" in prompt
    assert prompt not in cmd


def test_claude_runner_counts_permission_denials_without_copying_content(repo_root, tmp_path):
    """claude의 JSON 출력에서 권한 거절을 센다: 도구 이름과 작업 폴더 안 · 밖만. 경로와 내용은 옮기지 않는다."""
    w = make_workdir(tmp_path)
    skill = repo_root / ".claude" / "skills" / "voc-classify" / "SKILL.md"
    guide = repo_root / "agents" / "04-voc-classify" / "GUIDE.md"
    stdout = json.dumps({
        "result": "쓰지 못했습니다. 40분째 기다리는 …",
        "permission_denials": [
            {"tool_name": "Write", "tool_input": {"file_path": str(w.resolve() / "in" / "b.json"), "content": "홍길동가짜"}},
            {"tool_name": "Read", "tool_input": {"file_path": "/etc/hostname"}},
            {"tool_name": "Read", "tool_input": {"file_path": str(w.resolve().parent / "05-root-cause" / "out" / "analysis.json")}},
            {"tool_name": "Read", "tool_input": {"file_path": "../02-congestion/out/congestion.json"}},
            {"tool_name": "Write", "tool_input": {}},
        ],
    }, ensure_ascii=False)

    def fake_run(cmd, **kwargs):
        done = FakeProcess(0)
        done.stdout = stdout
        return done

    result = ClaudeRunner(run=fake_run).run_skill(skill, guide, w, 300)
    assert result.ok   # 종료 코드가 0이면 실행은 끝난 것이다. 출력이 없으면 형식 검사가 가린다
    assert result.denied == ["Write 안", "Read 밖", "Read 밖", "Read 밖", "Write 밖"]
    assert result.detail == "claude 종료 코드 0 · 권한 거절 5건 (Read 밖 3 · Write 밖 1 · Write 안 1)"
    for word in ("홍길동", "40분째", "hostname", "analysis.json", "b.json"):
        assert word not in result.detail and word not in " ".join(result.denied)

    # 출력이 JSON이 아니거나 거절 목록이 없으면 빈 목록
    assert ClaudeRunner(run=lambda cmd, **kw: FakeProcess(0)).run_skill(skill, guide, w, 300).denied == []
    plain = FakeProcess(0)
    plain.stdout = json.dumps({"result": "ok", "permission_denials": []})
    done = ClaudeRunner(run=lambda cmd, **kw: plain).run_skill(skill, guide, w, 300)
    assert done.denied == [] and done.detail == "claude 종료 코드 0"


class DeniedRunner(StubRunner):
    """StubRunner에 권한 거절 기록을 붙인 것 (skill 이름 → 거절 목록)."""

    def __init__(self, outputs_, denied: dict) -> None:
        super().__init__(outputs_)
        self.denied = denied

    def run_skill(self, skill_path, guide_path, workdir, timeout):
        result = super().run_skill(skill_path, guide_path, workdir, timeout)
        result.denied = list(self.denied.get(Path(skill_path).parent.name, []))
        return result


def test_permission_denials_are_logged_as_counts(repo_root, tmp_path, monkeypatch, feed):
    """에이전트가 거절당한 접근은 로그에 건수로 남는다 (어느 에이전트가 작업 폴더 밖을 건드리려 했는지 보인다)."""
    FakeServer(monkeypatch, feed)
    runner = DeniedRunner(outputs(), {"root-cause": ["Read 밖", "Read 밖", "Write 안"]})
    summary = run_once(repo_root, tmp_path / "runs", SERVER, runner, publish=False)
    assert summary.ok   # 거절 자체는 실패가 아니다 (막혔다는 뜻이다)
    records = [json.loads(line) for line in (summary.run_dir / "pipeline.jsonl").read_text(encoding="utf-8").splitlines()]
    denied = [r for r in records if r["event"] == "denied"]
    assert [(r["agent"], r["denied"]) for r in denied] == [("05-root-cause", {"Read 밖": 2, "Write 안": 1})]
    assert "권한 거절 3건 (Read 밖 2 · Write 안 1)" in denied[0]["message"]
    log = (summary.run_dir / "pipeline.log").read_text(encoding="utf-8")
    assert log.count("권한 거절") == 1


def test_claude_runner_failure_modes(repo_root, tmp_path):
    w = make_workdir(tmp_path)
    skill = repo_root / ".claude" / "skills" / "voc-classify" / "SKILL.md"
    guide = repo_root / "agents" / "04-voc-classify" / "GUIDE.md"

    assert not ClaudeRunner(run=lambda cmd, **kw: FakeProcess(1)).run_skill(skill, guide, w, 300).ok

    def timeout(cmd, **kw):
        raise subprocess.TimeoutExpired(cmd, kw["timeout"])

    result = ClaudeRunner(run=timeout).run_skill(skill, guide, w, 7)
    assert not result.ok and "시간 초과 (7초)" in result.detail

    def missing(cmd, **kw):
        raise FileNotFoundError(2, "No such file or directory")

    assert not ClaudeRunner(run=missing).run_skill(skill, guide, w, 300).ok


def test_claude_runner_refuses_folder_that_is_not_a_workdir(repo_root):
    """저장소 루트처럼 in/ · out/ 이 없는 곳에서는 실행하지 않는다."""
    called: list = []
    runner = ClaudeRunner(run=lambda cmd, **kw: called.append(cmd) or FakeProcess(0))
    skill = repo_root / ".claude" / "skills" / "voc-classify" / "SKILL.md"
    result = runner.run_skill(skill, repo_root / "agents" / "04-voc-classify" / "GUIDE.md", repo_root, 300)
    assert not result.ok and called == []


def test_default_timeout_is_300():
    assert run_pipeline.DEFAULT_TIMEOUT == 300
    assert run_pipeline.MAX_RERUNS == 2 and run_pipeline.MAX_RETURNS == 2


def test_feedback_is_allowed_only_for_05(repo_root):
    assert workdir.FEEDBACK_FOR == ("05-root-cause",)
