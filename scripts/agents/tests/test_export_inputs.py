"""export_inputs: 서버 feed를 에이전트별 파일로 나누기. 실제 서버에는 접속하지 않는다 (urlopen을 가짜로 바꾼다)."""

import copy
import io
import json
import urllib.error
from pathlib import Path

import pytest

from agents import check_output, export_inputs

FIXTURE = Path(__file__).parent / "fixtures" / "feed.json"
RUN_ID = "20261214-152000"
# 표본 응답에 일부러 넣어 둔 값. 어떤 출력 파일에도 나오면 안 된다.
FORBIDDEN_STRINGS = ("BL7770012345678", "BL7770099999999", "BL7770055555555", "VOC-99000171", "홍길동가짜", "010-9999-0000")
EXPECTED_FILES = {
    "shared": ["shared/context.json", "shared/glossary.md", "shared/clusters.json"],
    "01-collect": ["01-collect/out/bills.summary.json", "01-collect/out/voc.masked.json"],
    "02-congestion": ["02-congestion/out/congestion.json", "02-congestion/out/signals.json"],
    "03-forecast": ["03-forecast/out/forecast.json"],
}


@pytest.fixture()
def feed() -> dict:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


@pytest.fixture()
def run_dir(tmp_path: Path) -> Path:
    return tmp_path / "runs" / RUN_ID


def read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


class FakeResponse:
    def __init__(self, body: bytes, status: int = 200) -> None:
        self._body, self.status = body, status

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc) -> bool:
        return False


# ── 표본 응답 자체 ─────────────────────────────────────────


def test_fixture_shape(feed):
    assert len(feed["context"]["clusters"]) == 10
    assert len(feed["congestion"]["clusters"]) == 10
    assert len(feed["voc"]) == 12
    assert feed["forecast"] is not None
    raw = FIXTURE.read_text(encoding="utf-8")
    for s in FORBIDDEN_STRINGS:   # 금지 문자열이 표본에 실제로 들어 있어야 아래 검사가 의미가 있다
        assert s in raw


# ── new_run_id ───────────────────────────────────────────


@pytest.mark.parametrize(
    "as_of, expected",
    [
        ("2026-12-14T15:20:00+09:00", "20261214-152000"),
        ("2026-12-14T06:20:00Z", "20261214-152000"),            # UTC → KST
        ("2026-12-14T06:20:00.000Z", "20261214-152000"),
        ("2026-12-14T23:30:05+00:00", "20261215-083005"),       # 날짜가 넘어간다
        ("2026-12-14T15:20:00", "20261214-152000"),             # 시간대가 없으면 KST
    ],
)
def test_new_run_id(as_of, expected):
    assert export_inputs.new_run_id(as_of) == expected


@pytest.mark.parametrize("bad", ["", "어제", None, 1765693200000])
def test_new_run_id_rejects_bad_input(bad):
    with pytest.raises(export_inputs.ExportError):
        export_inputs.new_run_id(bad)


# ── split_feed ───────────────────────────────────────────


def test_split_writes_expected_files(feed, run_dir):
    written = export_inputs.split_feed(feed, run_dir, RUN_ID)
    assert {k: [p.relative_to(run_dir).as_posix() for p in v] for k, v in written.items()} == EXPECTED_FILES
    on_disk = sorted(p.relative_to(run_dir).as_posix() for p in run_dir.rglob("*") if p.is_file())
    assert on_disk == sorted(f for files in EXPECTED_FILES.values() for f in files)


def test_split_writes_what_pipeline_declares(feed, run_dir, repo_root):
    """①②③이 쓰는 파일 이름이 agents/pipeline.json의 writes와 같다."""
    written = export_inputs.split_feed(feed, run_dir, RUN_ID)
    agents = json.loads((repo_root / "agents" / "pipeline.json").read_text(encoding="utf-8"))["agents"]
    names = {p.name for files in written.values() for p in files}
    for agent_id in ("01-collect", "02-congestion", "03-forecast"):
        assert set(agents[agent_id]["writes"]) <= names


def test_outputs_pass_format_check(feed, run_dir):
    written = export_inputs.split_feed(feed, run_dir, RUN_ID)
    context = run_dir / "shared" / "context.json"
    for files in written.values():
        for path in files:
            if path.suffix != ".json" or path.name == "clusters.json":
                continue
            assert check_output.check_file(check_output.kind_of(path), path, context=context) == [], path


def test_context(feed, run_dir):
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    ctx = read(run_dir / "shared" / "context.json")
    assert set(ctx) == {"runId", "asOf", "stale", "thresholds", "targetWaitMin", "clusters"}
    assert ctx["runId"] == RUN_ID
    assert ctx["asOf"] == "2026-12-14T15:20:00+09:00"
    assert ctx["stale"] is False
    assert ctx["thresholds"] == {"warn": 1.1, "jam": 1.4}
    assert ctx["targetWaitMin"] == 10
    assert len(ctx["clusters"]) == 10
    # 단계 번호(0~4)는 이름으로 적는다
    assert ctx["clusters"][0] == {"id": "shop", "name": "T1 면세매장", "stage": "주문", "sla": 30}
    assert ctx["clusters"][4] == {"id": "t2g1", "name": "통물→T1", "stage": "보세운송신고", "sla": 60}


def test_stale_is_carried_over(feed, run_dir):
    feed["stale"] = True
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    assert read(run_dir / "shared" / "context.json")["stale"] is True


def test_shared_files_are_copied(feed, run_dir, repo_root):
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    for name in ("glossary.md", "clusters.json"):
        assert (run_dir / "shared" / name).read_bytes() == (repo_root / "agents" / "shared" / name).read_bytes()


def test_stage_names_match_shared_clusters(feed, run_dir, repo_root):
    """번호를 이름으로 바꾼 결과가 agents/shared/clusters.json의 단계 이름과 같다."""
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    shared = {c["id"]: c["stage"] for c in read(repo_root / "agents" / "shared" / "clusters.json")}
    assert {c["id"]: c["stage"] for c in read(run_dir / "shared" / "context.json")["clusters"]} == shared
    assert {c["id"]: c["stage"] for c in read(run_dir / "02-congestion" / "out" / "congestion.json")["clusters"]} == shared


def test_voc_ids_and_fields(feed, run_dir):
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    voc = read(run_dir / "01-collect" / "out" / "voc.masked.json")
    assert [v["id"] for v in voc] == [f"v{n:03d}" for n in range(1, 13)]
    for v, src in zip(voc, feed["voc"]):
        assert set(v) == {"id", "receivedAt", "channel", "type", "text"}   # seq · 번호 · 원문은 나가지 않는다
        assert v["id"] == f"v{src['seq']:03d}"
        assert (v["receivedAt"], v["channel"], v["type"], v["text"]) == (src["receivedAt"], src["channel"], src["type"], src["text"])


def test_voc_id_grows_past_three_digits(feed, run_dir):
    feed["voc"][-1]["seq"] = 1234
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    assert read(run_dir / "01-collect" / "out" / "voc.masked.json")[-1]["id"] == "v1234"


def test_bills_summary(feed, run_dir):
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    bills = read(run_dir / "01-collect" / "out" / "bills.summary.json")
    assert bills["stages"][2] == {"stage": "보세운송신고", "name": "보세운송신고", "count": 154}
    assert bills["clusters"] == feed["billsSummary"]["clusters"]


def test_congestion_values_are_not_recomputed(feed, run_dir):
    """등급 · 비율은 서버 값 그대로. 경계와 어긋나는 값이 와도 고치지 않는다."""
    feed["congestion"]["clusters"][0]["ratio"] = 9.99    # 경계(1.4)를 넘지만 서버가 준 등급은 ok
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    cong = read(run_dir / "02-congestion" / "out" / "congestion.json")
    assert len(cong["clusters"]) == 10
    for out, src in zip(cong["clusters"], feed["congestion"]["clusters"]):
        for key in ("id", "name", "count", "avgDwellMin", "sla", "ratio", "level", "trend", "baselineRatio"):
            assert out[key] == src[key]
    assert cong["clusters"][0]["ratio"] == 9.99 and cong["clusters"][0]["level"] == "ok"
    assert cong["clusters"][3]["baselineRatio"] is None    # 평시 값이 없으면 null 그대로
    assert [s["level"] for s in cong["stages"]] == [s["level"] for s in feed["congestion"]["stages"]]
    assert cong["stages"][2]["stage"] == "보세운송신고"
    assert cong["departureRiskTotal"] == 7


def test_signals_mark_estimates(feed, run_dir):
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    signals = read(run_dir / "02-congestion" / "out" / "signals.json")
    assert len(signals["dispatch"]) == 3
    for out, src in zip(signals["dispatch"], feed["signals"]["dispatch"]):
        assert out == {**src, "estimated": True}
    assert signals["dispatch"][2]["recentMedianIntervalMin"] is None
    assert signals["processTime"] == feed["signals"]["processTime"]


def test_forecast_is_carried_over(feed, run_dir):
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    forecast = read(run_dir / "03-forecast" / "out" / "forecast.json")
    assert forecast["available"] is True
    assert forecast["leadSource"] == "history"
    assert forecast["flightsMissing"] is False
    assert forecast["accuracy"] is None    # 서버가 주지 않은 정확도는 null (지어내지 않는다)
    assert forecast["gates"] == feed["forecast"]["gates"]
    assert len(forecast["gates"]) == 4 and all(len(g["today"]) == 6 for g in forecast["gates"])


def test_forecast_accuracy_is_kept_when_given(feed, run_dir):
    feed["forecast"]["accuracy"] = {"maeWaitMin": 3.2, "samples": 48}
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    assert read(run_dir / "03-forecast" / "out" / "forecast.json")["accuracy"] == {"maeWaitMin": 3.2, "samples": 48}


def test_forecast_null(feed, run_dir):
    feed["forecast"] = None
    written = export_inputs.split_feed(feed, run_dir, RUN_ID)
    forecast = read(run_dir / "03-forecast" / "out" / "forecast.json")
    assert set(forecast) == {"available", "reason"}
    assert forecast["available"] is False
    assert isinstance(forecast["reason"], str) and forecast["reason"].strip()
    assert check_output.check_file("forecast", written["03-forecast"][0], context=run_dir / "shared" / "context.json") == []


def test_no_forbidden_strings_in_any_output(feed, run_dir):
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    files = [p for p in run_dir.rglob("*") if p.is_file()]
    assert len(files) == 8
    everything = "\n".join(p.read_text(encoding="utf-8") for p in files)
    for s in FORBIDDEN_STRINGS:
        assert s not in everything
    assert "billNo" not in everything and "vocNo" not in everything and "rawText" not in everything


# ── 문제가 있으면 예외 ─────────────────────────────────────


def test_bill_number_field_in_summary_fails(feed, run_dir):
    feed["billsSummary"]["clusters"][0]["billNos"] = ["BL7770012345678"]
    with pytest.raises(export_inputs.ExportError, match="bills.summary.json"):
        export_inputs.split_feed(feed, run_dir, RUN_ID)


def test_unknown_level_fails(feed, run_dir):
    """형식 검사에 걸리면 예외 (여기서는 모르는 등급)."""
    feed["congestion"]["clusters"][1]["level"] = "심각"
    with pytest.raises(export_inputs.ExportError, match="congestion.json"):
        export_inputs.split_feed(feed, run_dir, RUN_ID)


def test_unknown_cluster_fails(feed, run_dir):
    feed["context"]["clusters"][0]["id"] = "nowhere"
    with pytest.raises(export_inputs.ExportError, match="context.json"):
        export_inputs.split_feed(feed, run_dir, RUN_ID)


def test_duplicate_voc_seq_fails(feed, run_dir):
    feed["voc"][1]["seq"] = 1
    with pytest.raises(export_inputs.ExportError, match="voc.masked.json"):
        export_inputs.split_feed(feed, run_dir, RUN_ID)


@pytest.mark.parametrize("seq", [None, 0, -1, "3", True, 1.5])
def test_bad_voc_seq_fails(feed, run_dir, seq):
    feed["voc"][0]["seq"] = seq
    with pytest.raises(export_inputs.ExportError, match="seq"):
        export_inputs.split_feed(feed, run_dir, RUN_ID)


@pytest.mark.parametrize("key", ["asOf", "stale", "context", "billsSummary", "congestion", "signals", "forecast", "voc"])
def test_missing_top_level_key_fails(feed, run_dir, key):
    del feed[key]
    with pytest.raises(export_inputs.ExportError, match=key):
        export_inputs.split_feed(feed, run_dir, RUN_ID)


def test_split_does_not_change_the_feed(feed, run_dir):
    before = copy.deepcopy(feed)
    export_inputs.split_feed(feed, run_dir, RUN_ID)
    assert feed == before


# ── fetch_feed (가짜 응답) ────────────────────────────────


def test_fetch_feed_calls_once_with_window(monkeypatch, feed):
    calls = []

    def fake_urlopen(url, timeout=None):
        calls.append((url, timeout))
        return FakeResponse(json.dumps(feed).encode("utf-8"))

    monkeypatch.setattr(export_inputs.urllib.request, "urlopen", fake_urlopen)
    assert export_inputs.fetch_feed("http://localhost:4000/", window_min=90, timeout=3.0) == feed
    assert calls == [("http://localhost:4000/api/agents/feed?windowMin=90", 3.0)]


def test_fetch_feed_503_raises(monkeypatch):
    def fake_urlopen(url, timeout=None):
        raise urllib.error.HTTPError(url, 503, "Service Unavailable", None, io.BytesIO(b"{}"))

    monkeypatch.setattr(export_inputs.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(export_inputs.ExportError, match="503"):
        export_inputs.fetch_feed("http://localhost:4000")


def test_fetch_feed_connection_failure_raises(monkeypatch):
    def fake_urlopen(url, timeout=None):
        raise urllib.error.URLError(ConnectionRefusedError(111, "Connection refused"))

    monkeypatch.setattr(export_inputs.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(export_inputs.ExportError, match="연결"):
        export_inputs.fetch_feed("http://localhost:4000")


def test_fetch_feed_timeout_raises(monkeypatch):
    def fake_urlopen(url, timeout=None):
        raise TimeoutError("timed out")

    monkeypatch.setattr(export_inputs.urllib.request, "urlopen", fake_urlopen)
    with pytest.raises(export_inputs.ExportError):
        export_inputs.fetch_feed("http://localhost:4000")


@pytest.mark.parametrize("body", [b"<html>", b"[1, 2]", b"\xff\xfe"])
def test_fetch_feed_bad_body_raises(monkeypatch, body):
    monkeypatch.setattr(export_inputs.urllib.request, "urlopen", lambda url, timeout=None: FakeResponse(body))
    with pytest.raises(export_inputs.ExportError):
        export_inputs.fetch_feed("http://localhost:4000")


# ── 한 바퀴 · 명령줄 ──────────────────────────────────────


def test_export_fetches_once_and_returns_run_dir(monkeypatch, feed, tmp_path):
    calls = []

    def fake_fetch(base_url, window_min=120, timeout=10.0):
        calls.append((base_url, window_min))
        return feed

    monkeypatch.setattr(export_inputs, "fetch_feed", fake_fetch)
    run_dir = export_inputs.export("http://localhost:4000", tmp_path / "runs")
    assert calls == [("http://localhost:4000", 120)]
    assert run_dir == tmp_path / "runs" / RUN_ID
    assert read(run_dir / "shared" / "context.json")["runId"] == RUN_ID


def test_export_refuses_existing_run_dir(monkeypatch, feed, tmp_path):
    monkeypatch.setattr(export_inputs, "fetch_feed", lambda *a, **k: feed)
    export_inputs.export("http://localhost:4000", tmp_path / "runs")
    with pytest.raises(export_inputs.ExportError, match="이미 있다"):
        export_inputs.export("http://localhost:4000", tmp_path / "runs")


def test_main_prints_run_dir(monkeypatch, feed, tmp_path, capsys):
    monkeypatch.setattr(export_inputs, "fetch_feed", lambda *a, **k: feed)
    assert export_inputs.main(["--server", "http://localhost:4000", "--runs", str(tmp_path / "runs")]) == 0
    assert capsys.readouterr().out.strip() == str(tmp_path / "runs" / RUN_ID)


def test_main_fails_without_writing_when_server_is_down(monkeypatch, tmp_path, capsys):
    def fake_urlopen(url, timeout=None):
        raise urllib.error.URLError("connection refused")

    monkeypatch.setattr(export_inputs.urllib.request, "urlopen", fake_urlopen)
    assert export_inputs.main(["--server", "http://localhost:4000", "--runs", str(tmp_path / "runs")]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "연결" in captured.err
    assert not (tmp_path / "runs").exists()    # 예전 파일로 대신하지도, 빈 폴더를 남기지도 않는다


# ── 서버 Forecast의 추가 항목 ───────────────────────────────


def server_forecast(feed: dict) -> dict:
    """표본에 없지만 서버의 Forecast에 있는 항목을 더한 것. 구간 시작도 기준 시각(15:20)부터 30분씩으로 바꾼다."""
    f = copy.deepcopy(feed["forecast"])
    f["estimated"] = True
    f["arrivalBasis"] = {"unknownGate": 4, "fallbackUsed": 12}
    f["caveats"] = ["선행시간은 기본값 기준", "인도장을 모르는 빌 4건은 뺐다"]
    starts = ["15:20", "15:50", "16:20", "16:50", "17:20", "17:50"]
    for g in f["gates"]:
        for bucket, hm in zip(g["today"], starts):
            bucket["start"] = f"2026-12-14T{hm}:00+09:00"
        if g["peak"] is not None:
            g["peak"]["start"] = g["today"][1]["start"]
    return f


def test_forecast_extra_server_keys_are_accepted_and_kept(feed, run_dir):
    feed["forecast"] = server_forecast(feed)
    export_inputs.split_feed(feed, run_dir, RUN_ID)   # 형식 검사에 걸리지 않는다
    out = read(run_dir / "03-forecast" / "out" / "forecast.json")
    assert out["available"] is True
    assert out["estimated"] is True                                       # 추정 표시는 그대로 내려간다
    assert out["arrivalBasis"] == {"unknownGate": 4, "fallbackUsed": 12}
    assert out["caveats"] == ["선행시간은 기본값 기준", "인도장을 모르는 빌 4건은 뺐다"]
    assert out["gates"][0]["today"][0]["start"] == "2026-12-14T15:20:00+09:00"   # 정각으로 고치지 않는다
    ids = check_output.cluster_ids_from(read(run_dir / "shared" / "context.json"))
    assert check_output.check("forecast", out, cluster_ids=ids) == []
