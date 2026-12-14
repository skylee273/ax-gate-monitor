"""publish: 발행 전 확인(형식 · 수치 재확인)과 전송. 실제 서버에는 접속하지 않는다 (urlopen을 가짜로 바꾼다)."""

import json
import urllib.error
from pathlib import Path

import pytest

from agents import export_inputs, publish
from agents.pipeline import load_pipeline

FIXTURE = Path(__file__).parent / "fixtures" / "feed.json"
RUN_ID = "20261214-152000"
SERVER = "http://server.test:4000/"

ANALYSIS = {
    "headline": "통물→T1 배차 간격 확대(추정)",
    "findings": [{
        "clusterId": "t2g1", "kind": "current", "cause": "보세운송 배차 간격 확대(추정)", "confidence": 0.7,
        "evidence": [{"source": "signals", "path": "dispatch.t2g1.recentMedianIntervalMin", "value": 42, "text": "배차 간격 최근 42분 (추정)"}],
        "alternatives": [],
    }],
    "actions": [],
    "requests": [{"to": "물류센터", "text": "통물→T1 배차 간격 확인 요청"}],
    "caveats": [],
}
REPORT = {"gate": ["통물→T1 배차 간격 42분(추정), 창구 조정 없음"], "hq": ["요청: 물류센터에 배차 간격 확인"], "source": "agents", "runId": RUN_ID}


def write(path: Path, data) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return path


@pytest.fixture(scope="module")
def p(repo_root):
    return load_pipeline(repo_root / "agents" / "pipeline.json")


@pytest.fixture()
def run_dir(tmp_path: Path) -> Path:
    d = tmp_path / "runs" / RUN_ID
    export_inputs.split_feed(json.loads(FIXTURE.read_text(encoding="utf-8")), d, RUN_ID)
    write(d / "04-voc-classify" / "out" / "voc.classified.json", {"items": [], "byCluster": [], "unmapped": 0})
    write(d / "05-root-cause" / "out" / "analysis.json", ANALYSIS)
    write(d / "06-verify-report" / "out" / "report.json", REPORT)
    return d


class FakeResponse:
    def __init__(self, status: int = 200) -> None:
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *exc) -> bool:
        return False


def test_load_payload_shape(run_dir, p):
    payload = publish.load_payload(run_dir, p)
    assert payload == {
        "runId": RUN_ID,
        "asOf": "2026-12-14T15:20:00+09:00",
        "report": {"gate": REPORT["gate"], "hq": REPORT["hq"]},   # source · runId는 report 안에 넣지 않는다
        "analysis": ANALYSIS,
    }


def test_load_payload_blocks_new_number_in_report(run_dir, p):
    write(run_dir / "06-verify-report" / "out" / "report.json", {**REPORT, "gate": ["창구 37개 운영"]})
    with pytest.raises(publish.PublishError) as e:
        publish.load_payload(run_dir, p)
    assert "gate[0]" in str(e.value) and "37개" in str(e.value)


@pytest.mark.parametrize(
    "report",
    [
        {**REPORT, "gate": ["하나", "둘", "셋", "넷"]},     # 줄 수 초과
        {**REPORT, "runId": "20200101-000000"},             # 다른 실행의 보고
        {"gate": ["특이사항 없음"]},                        # 항목 누락
    ],
)
def test_load_payload_blocks_bad_format(run_dir, p, report):
    write(run_dir / "06-verify-report" / "out" / "report.json", report)
    with pytest.raises(publish.PublishError):
        publish.load_payload(run_dir, p)


def test_load_payload_needs_report_file(run_dir, p):
    (run_dir / "06-verify-report" / "out" / "report.json").unlink()
    with pytest.raises(publish.PublishError):
        publish.load_payload(run_dir, p)


def test_publish_posts_json_with_token_header(run_dir, p, monkeypatch):
    seen = {}

    def fake_urlopen(req, timeout=None):
        seen.update(url=req.full_url, method=req.get_method(), headers={k.lower(): v for k, v in req.header_items()},
                    body=json.loads(req.data.decode("utf-8")), timeout=timeout)
        return FakeResponse(200)

    monkeypatch.setattr(publish.urllib.request, "urlopen", fake_urlopen)
    payload = publish.publish(SERVER, run_dir, p, token="tok", timeout=3.0)

    assert seen["url"] == "http://server.test:4000/api/agents/result" and seen["method"] == "POST"
    assert seen["headers"]["x-admin-token"] == "tok" and seen["headers"]["content-type"].startswith("application/json")
    assert seen["body"] == payload and seen["timeout"] == 3.0
    assert seen["body"]["report"]["gate"] == REPORT["gate"]

    publish.publish(SERVER, run_dir, p)   # 토큰이 없으면 머리말도 없다
    assert "x-admin-token" not in seen["headers"]


def test_publish_does_not_post_when_check_fails(run_dir, p, monkeypatch):
    calls = []
    monkeypatch.setattr(publish.urllib.request, "urlopen", lambda *a, **k: calls.append(a) or FakeResponse(200))
    write(run_dir / "06-verify-report" / "out" / "report.json", {**REPORT, "gate": ["창구 37개 운영"]})
    with pytest.raises(publish.PublishError):
        publish.publish(SERVER, run_dir, p)
    assert calls == []


def test_post_result_errors(monkeypatch):
    def rejected(req, timeout=None):
        raise urllib.error.HTTPError(req.full_url, 400, "Bad Request", None, None)

    monkeypatch.setattr(publish.urllib.request, "urlopen", rejected)
    with pytest.raises(publish.PublishError) as e:
        publish.post_result(SERVER, {})
    assert "400" in str(e.value)

    def down(req, timeout=None):
        raise urllib.error.URLError("connection refused")

    monkeypatch.setattr(publish.urllib.request, "urlopen", down)
    with pytest.raises(publish.PublishError):
        publish.post_result(SERVER, {})


def test_cli(run_dir, monkeypatch, capsys):
    seen = {}
    monkeypatch.setattr(publish.urllib.request, "urlopen",
                        lambda req, timeout=None: seen.update(headers={k.lower(): v for k, v in req.header_items()}) or FakeResponse(200))
    monkeypatch.setenv(publish.TOKEN_ENV, "env-token")
    assert publish.main([str(run_dir), "--server", SERVER]) == 0
    assert seen["headers"]["x-admin-token"] == "env-token"
    captured = capsys.readouterr()
    assert "env-token" not in captured.out + captured.err

    (run_dir / "06-verify-report" / "out" / "report.json").unlink()
    assert publish.main([str(run_dir), "--server", SERVER]) == 1
    assert "발행하지 않음" in capsys.readouterr().err
