"""watch: 언제 한 바퀴를 돌릴지 (30분마다 + 상태가 바뀌면 바로, 최소 간격 5분).

실제 서버 · 실제 `claude` · 실제 `run_once`는 부르지 않는다. 가짜 응답과 가짜 시계만 쓴다.

VOC 급증 판단에 쓰는 값(`context.vocBadgeMin` · `context.vocSpikeRatio` ·
`congestion.clusters[].voc.{count1h, baseline}`)은 `step1.md`의 응답 형식에 있다 (표본 `fixtures/feed.json`에도 있다).
시험마다 값을 바꿔 넣을 때는 `with_voc`, 그 자리가 빠진 응답은 `without_voc`로 만든다.
"""

import copy
import json
from pathlib import Path

import pytest

from agents import export_inputs, watch
from agents.pipeline import load_pipeline
from agents.run_pipeline import RunSummary
from agents.watch import should_run, signature

FIXTURE = Path(__file__).parent / "fixtures" / "feed.json"
SERVER = "http://server.test:4000"
TRIGGER = {"everyMin": 30, "onChange": ["cluster_level_changed", "voc_spike"], "minGapMin": 5}
MIN = 60.0
T0 = 1_797_229_200.0   # 2026-12-14 15:20:00 KST
# 표본 응답에 일부러 넣어 둔 값과 VOC 본문 조각. 감시 로그 어디에도 나오면 안 된다.
FORBIDDEN_IN_LOG = ("BL7770012345678", "BL7770099999999", "VOC-99000171", "홍길동가짜", "010-9999-0000", "40분째 기다리는")


def base_feed() -> dict:
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def with_voc(feed: dict, counts: dict | None = None, *, badge_min=5, ratio=2.5) -> dict:
    """VOC 급증 판단 값을 바꿔 넣는다. counts: {구간 id: (최근 1시간 건수, 평시 건수)}"""
    feed = copy.deepcopy(feed)
    feed["context"]["vocBadgeMin"] = badge_min
    feed["context"]["vocSpikeRatio"] = ratio
    for c in feed["congestion"]["clusters"]:
        count, baseline = (counts or {}).get(c["id"], (0, 1.0))
        c["voc"] = {"count1h": count, "baseline": baseline}
    return feed


def without_voc(feed: dict) -> dict:
    """VOC 급증 판단 값이 빠진 응답 (그 자리를 내보내지 않는 예전 서버)."""
    feed = copy.deepcopy(feed)
    feed["context"].pop("vocBadgeMin", None)
    feed["context"].pop("vocSpikeRatio", None)
    for c in feed["congestion"]["clusters"]:
        c.pop("voc", None)
    return feed


def with_level(feed: dict, cluster_id: str, level: str) -> dict:
    feed = copy.deepcopy(feed)
    for c in feed["congestion"]["clusters"]:
        if c["id"] == cluster_id:
            c["level"] = level
            return feed
    raise KeyError(cluster_id)


def sig(levels: dict | None = None, spike: list | None = None) -> dict:
    return {"levels": {"gT1E": "ok", "t2g1": "ok", **(levels or {})}, "vocSpike": list(spike or [])}


# ── signature ─────────────────────────────────────────────


def test_signature는_구간_등급을_응답_그대로_옮긴다():
    feed = with_voc(base_feed())
    s = signature(feed)
    assert s["levels"] == {c["id"]: c["level"] for c in feed["congestion"]["clusters"]}
    assert len(s["levels"]) == 10
    assert s["vocSpike"] == []


def test_signature_VOC_급증은_배수와_최소_건수를_둘_다_넘어야_한다():
    # 손 계산 (배수 2.5, 최소 5건):
    #   gT1E 12건 · 평시 4건 → 4×2.5=10 < 12, 12 ≥ 5 → 급증
    #   gT1W 10건 · 평시 4건 → 10은 10을 '넘지' 않는다 → 아님
    #   t2g1  4건 · 평시 1건 → 2.5 < 4 이지만 4 < 5 → 아님
    #   shop  6건 · 평시 3건 → 7.5 > 6 → 아님
    feed = with_voc(base_feed(), {"gT1E": (12, 4), "gT1W": (10, 4), "t2g1": (4, 1), "shop": (6, 3)})
    assert signature(feed)["vocSpike"] == ["gT1E"]


def test_signature_VOC_급증_기준은_응답의_설정을_따른다():
    feed = with_voc(base_feed(), {"gT1E": (12, 4), "shop": (6, 3)}, badge_min=5, ratio=1.5)
    assert signature(feed)["vocSpike"] == sorted(["gT1E", "shop"])   # 4×1.5=6 < 12, 3×1.5=4.5 < 6
    feed = with_voc(base_feed(), {"gT1E": (12, 4)}, badge_min=13, ratio=1.5)
    assert signature(feed)["vocSpike"] == []


def test_signature_평시가_0이어도_최소_건수를_넘으면_급증이다():
    feed = with_voc(base_feed(), {"gT1E": (5, 0), "gT1W": (4, 0)})
    assert signature(feed)["vocSpike"] == ["gT1E"]


def test_signature는_VOC_본문이나_빌번호를_담지_않는다():
    text = json.dumps(signature(with_voc(base_feed(), {"gT1E": (12, 4)})), ensure_ascii=False)
    for word in FORBIDDEN_IN_LOG:
        assert word not in text


def test_VOC_급증_값이_응답에_없으면_빠진_자리를_알려_준다():
    old = without_voc(base_feed())
    missing = watch.voc_spike_gaps(old)
    assert "context.vocBadgeMin" in missing
    assert "context.vocSpikeRatio" in missing
    assert any("voc" in m and "congestion.clusters" in m for m in missing)
    assert signature(old)["vocSpike"] == []                # 판단할 수 없으면 급증으로 보지 않는다
    assert watch.voc_spike_gaps(with_voc(base_feed())) == []


def test_표본_응답은_VOC_급증_값을_갖추고_있다():
    # 표본(fixtures/feed.json)은 서버 형식 그대로다: 빠진 자리가 없고, 급증 구간도 없다
    #   gT1E 4건 · 평시 2건 → 2×2.5=5 > 4 → 아님 / t2g1 3건 · 평시 1건 → 2.5 < 3 이지만 3 < 5 → 아님
    assert watch.voc_spike_gaps(base_feed()) == []
    assert signature(base_feed())["vocSpike"] == []


def test_signature_구간_목록이_없는_응답은_ValueError():
    with pytest.raises(ValueError):
        signature({"asOf": "2026-12-14T15:20:00+09:00", "stale": False})
    with pytest.raises(ValueError):
        signature({"congestion": {"clusters": [{"id": "gT1E"}]}})


# ── should_run (순수 함수) ──────────────────────────────────


def test_처음이면_실행():
    assert should_run(None, sig(), None, T0, TRIGGER) == (True, "first")


def test_29분이면_건너뛴다():
    assert should_run(sig(), sig(), T0, T0 + 29 * MIN, TRIGGER) == (False, "skip: no_change")


def test_30분이면_실행():
    assert should_run(sig(), sig(), T0, T0 + 30 * MIN, TRIGGER) == (True, "interval")
    assert should_run(sig(), sig(), T0, T0 + 47 * MIN, TRIGGER) == (True, "interval")


def test_등급이_바뀌면_바로_실행():
    ok, why = should_run(sig(), sig({"gT1E": "warn"}), T0, T0 + 6 * MIN, TRIGGER)
    assert (ok, why) == (True, "cluster_level_changed: gT1E ok→warn")


def test_등급이_여러_구간에서_바뀌면_모두_적는다():
    ok, why = should_run(sig(), sig({"gT1E": "jam", "t2g1": "warn"}), T0, T0 + 10 * MIN, TRIGGER)
    assert ok is True
    assert why == "cluster_level_changed: gT1E ok→jam, t2g1 ok→warn"


def test_최소_간격_안의_변화는_건너뛴다():
    ok, why = should_run(sig(), sig({"gT1E": "warn"}), T0, T0 + 3 * MIN, TRIGGER)
    assert (ok, why) == (False, "skip: min_gap")
    ok, why = should_run(sig(), sig({"gT1E": "warn"}), T0, T0 + 4 * MIN + 59, TRIGGER)
    assert (ok, why) == (False, "skip: min_gap")


def test_건너뛴_변화는_최소_간격이_지나면_실행():
    # 직전 실행 때의 표시와 견주므로, 3분에 건너뛴 변화가 5분에도 그대로 보인다
    ok, why = should_run(sig(), sig({"gT1E": "warn"}), T0, T0 + 5 * MIN, TRIGGER)
    assert (ok, why) == (True, "cluster_level_changed: gT1E ok→warn")


def test_최소_간격_안에_되돌아온_등급은_변화가_아니다():
    assert should_run(sig(), sig(), T0, T0 + 5 * MIN, TRIGGER) == (False, "skip: no_change")


def test_VOC_급증_구간이_새로_생기면_실행():
    ok, why = should_run(sig(), sig(spike=["gT1E"]), T0, T0 + 8 * MIN, TRIGGER)
    assert (ok, why) == (True, "voc_spike: gT1E")
    assert should_run(sig(), sig(spike=["gT1E"]), T0, T0 + 2 * MIN, TRIGGER) == (False, "skip: min_gap")


def test_VOC_급증이_이어지거나_풀리는_것은_변화가_아니다():
    assert should_run(sig(spike=["gT1E"]), sig(spike=["gT1E"]), T0, T0 + 8 * MIN, TRIGGER) == (False, "skip: no_change")
    assert should_run(sig(spike=["gT1E"]), sig(), T0, T0 + 8 * MIN, TRIGGER) == (False, "skip: no_change")
    ok, why = should_run(sig(spike=["gT1E"]), sig(spike=["gT1E", "t2g1"]), T0, T0 + 8 * MIN, TRIGGER)
    assert (ok, why) == (True, "voc_spike: t2g1")


def test_등급_변화와_VOC_급증이_함께면_둘_다_적는다():
    ok, why = should_run(sig(), sig({"gT1E": "warn"}, ["t2g1"]), T0, T0 + 8 * MIN, TRIGGER)
    assert ok is True
    assert why == "cluster_level_changed: gT1E ok→warn; voc_spike: t2g1"


def test_onChange에_없는_변화는_보지_않는다():
    only_level = {**TRIGGER, "onChange": ["cluster_level_changed"]}
    assert should_run(sig(), sig(spike=["gT1E"]), T0, T0 + 8 * MIN, only_level) == (False, "skip: no_change")
    none = {**TRIGGER, "onChange": []}
    assert should_run(sig(), sig({"gT1E": "jam"}), T0, T0 + 8 * MIN, none) == (False, "skip: no_change")
    assert should_run(sig(), sig({"gT1E": "jam"}), T0, T0 + 30 * MIN, none) == (True, "interval")


def test_기준값은_trigger에서_읽는다():
    t = {"everyMin": 10, "onChange": ["cluster_level_changed"], "minGapMin": 2}
    assert should_run(sig(), sig(), T0, T0 + 10 * MIN, t) == (True, "interval")
    assert should_run(sig(), sig({"gT1E": "warn"}), T0, T0 + 1 * MIN, t) == (False, "skip: min_gap")
    assert should_run(sig(), sig({"gT1E": "warn"}), T0, T0 + 2 * MIN, t)[0] is True


def test_should_run은_입력을_바꾸지_않는다():
    prev, cur = sig(), sig({"gT1E": "warn"}, ["t2g1"])
    before = copy.deepcopy((prev, cur, TRIGGER))
    should_run(prev, cur, T0, T0 + 8 * MIN, TRIGGER)
    assert (prev, cur, TRIGGER) == before


def test_pipeline_json의_trigger로도_판단한다(repo_root):
    trigger = load_pipeline(repo_root / "agents" / "pipeline.json").trigger
    assert should_run(sig(), sig(), T0, T0 + 29 * MIN, trigger) == (False, "skip: no_change")
    assert should_run(sig(), sig(), T0, T0 + 30 * MIN, trigger) == (True, "interval")
    assert should_run(sig(), sig({"gT1E": "warn"}), T0, T0 + 3 * MIN, trigger) == (False, "skip: min_gap")


# ── watch (가짜 서버 · 가짜 시계 · 가짜 실행기) ─────────────────


class Harness:
    """poll마다 정해 둔 응답을 주고, sleep은 시계만 앞으로 돌린다."""

    def __init__(self, tmp_path: Path, feeds: list, *, run_seconds: float = 0.0, results: list | None = None):
        self.runs_dir = tmp_path / "runs"
        self.now = T0
        self.feeds = list(feeds)             # dict | Exception — 마지막 것은 계속 되풀이
        self.polls = 0
        self.run_at: list[float] = []
        self.run_seconds = run_seconds
        self.results = list(results or [])   # RunSummary | Exception, 없으면 성공
        self.running = False
        self.overlap = False

    def clock(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds

    def fetch(self, server: str, *args, **kwargs) -> dict:
        assert server == SERVER
        item = self.feeds[min(self.polls, len(self.feeds) - 1)]
        self.polls += 1
        if isinstance(item, Exception):
            raise item
        return copy.deepcopy(item)

    def run(self, root, runs_dir, server, runner, **kwargs) -> RunSummary:
        if self.running:
            self.overlap = True
        self.running = True
        self.run_at.append(self.now)
        self.now += self.run_seconds
        self.running = False
        result = self.results.pop(0) if self.results else None
        if isinstance(result, Exception):
            raise result
        if result is not None:
            return result
        n = len(self.run_at)
        return RunSummary(ok=True, published=True, run_id=f"20261214-1520{n:02d}", run_dir=Path(runs_dir) / f"r{n}",
                          seconds=self.run_seconds, reason="", returns=0)

    def watch(self, polls: int, **kwargs) -> None:
        watch.watch(SERVER, self.runs_dir, object(), clock=self.clock, sleep=self.sleep, fetch=self.fetch,
                    run=self.run, trigger=TRIGGER, max_polls=polls, **kwargs)

    def log(self) -> list[str]:
        return (self.runs_dir / watch.LOG_FILE).read_text(encoding="utf-8").splitlines()

    def minutes(self) -> list[float]:
        return [round((t - T0) / MIN, 2) for t in self.run_at]


def failed(reason: str) -> RunSummary:
    return RunSummary(ok=False, published=False, run_id=None, run_dir=None, seconds=0.2, reason=reason, returns=0)


def test_watch_처음에_돌고_30분마다_다시_돈다(tmp_path):
    h = Harness(tmp_path, [with_voc(base_feed())])
    h.watch(62)                               # 0분 ~ 61분, 1분마다
    assert h.minutes() == [0, 30, 60]
    log = h.log()
    assert sum("\trun\t" in line for line in log) == 3
    assert any("\trun\tfirst" in line for line in log)
    assert sum("\trun\tinterval" in line for line in log) == 2
    assert sum("\tskip\tskip: no_change" in line for line in log) == 59


def test_watch_로그는_한_줄에_시각_판단_사유(tmp_path):
    h = Harness(tmp_path, [with_voc(base_feed())])
    h.watch(2)
    log = h.log()
    assert log[0].split("\t") == ["2026-12-14 15:20:00", "run", "first"]
    assert log[1].split("\t")[:2] == ["2026-12-14 15:20:00", "done"]
    assert "20261214-152001" in log[1] and "발행함" in log[1]
    assert log[2].split("\t") == ["2026-12-14 15:21:00", "skip", "skip: no_change"]


def test_watch_등급이_바뀌면_바로_돈다(tmp_path):
    calm = with_voc(base_feed())
    worse = with_level(calm, "gT1E", "jam")
    h = Harness(tmp_path, [calm] * 10 + [worse])      # 10분에 바뀜
    h.watch(20)
    assert h.minutes() == [0, 10]
    before = next(c["level"] for c in calm["congestion"]["clusters"] if c["id"] == "gT1E")
    assert any(f"\trun\tcluster_level_changed: gT1E {before}→jam" in line for line in h.log())


def test_watch_변화_3분_뒤_또_변화는_건너뛰었다가_5분_뒤에_돈다(tmp_path):
    calm = with_voc(base_feed())
    first = with_level(calm, "gT1E", "jam")
    second = with_level(first, "t2g2", "jam")
    h = Harness(tmp_path, [calm] * 10 + [first] * 3 + [second])   # 10분에 변화, 13분에 또 변화
    h.watch(25)
    assert h.minutes() == [0, 10, 15]
    log = h.log()
    assert sum("\tskip\tskip: min_gap" in line for line in log) == 2          # 13분, 14분
    assert any("2026-12-14 15:35:00\trun\tcluster_level_changed: t2g2 ok→jam" == line for line in log)


def test_watch_VOC_급증이면_돈다(tmp_path):
    calm = with_voc(base_feed())
    spike = with_voc(base_feed(), {"gT1E": (12, 4)})
    h = Harness(tmp_path, [calm] * 7 + [spike])
    h.watch(15)
    assert h.minutes() == [0, 7]
    assert any("\trun\tvoc_spike: gT1E" in line for line in h.log())


def test_watch_stale이면_돌지_않고_사유를_남긴다(tmp_path):
    stale = {**with_voc(base_feed()), "stale": True}
    fresh = with_voc(base_feed())
    h = Harness(tmp_path, [stale] * 3 + [fresh])
    h.watch(5)
    assert h.minutes() == [3]                 # 수집이 돌아온 뒤 처음으로 돈다
    log = h.log()
    assert sum("\tskip\tskip: stale" in line for line in log) == 3
    assert any("\trun\tfirst" in line for line in log)


def test_watch_stale은_주기가_지나도_돌지_않는다(tmp_path):
    fresh = with_voc(base_feed())
    stale = {**with_level(fresh, "gT1E", "jam"), "stale": True}
    h = Harness(tmp_path, [fresh] + [stale])
    h.watch(40)
    assert h.minutes() == [0]


def test_watch_서버에_닿지_못하면_사유를_남기고_계속_감시한다(tmp_path):
    down = export_inputs.ExportError("분석 서버에 연결하지 못했다 (http://server.test:4000/api/agents/feed?windowMin=120): refused")
    h = Harness(tmp_path, [down, down, with_voc(base_feed())])
    h.watch(4)
    assert h.minutes() == [2]
    log = h.log()
    assert sum("\tskip\tskip: feed_error" in line and "연결하지 못했다" in line for line in log) == 2


def test_watch_응답_형식이_틀리면_사유를_남기고_계속_감시한다(tmp_path):
    h = Harness(tmp_path, [{"stale": False}, with_voc(base_feed())])
    h.watch(2)
    assert h.minutes() == [1]
    assert any("\tskip\tskip: feed_error" in line for line in h.log())


def test_watch_한_바퀴가_실패해도_감시는_계속하고_사유를_남긴다(tmp_path):
    h = Harness(tmp_path, [with_voc(base_feed())],
                results=[failed("① 수집·정제 실패: 분석 서버에 연결하지 못했다"), RuntimeError("BL7770012345678 터짐")])
    h.watch(62)
    assert h.minutes() == [0, 30, 60]         # 실패한 바퀴도 '직전 실행'으로 친다 (연달아 다시 돌지 않는다)
    log = h.log()
    assert any("\tfail\t" in line and "분석 서버에 연결하지 못했다" in line for line in log)
    assert any("\terror\t" in line and "RuntimeError" in line for line in log)
    assert sum("\tdone\t" in line for line in log) == 1
    assert "BL7770012345678" not in "\n".join(log)   # 예외 문장은 적지 않는다 (종류만)


def test_watch_도는_중에는_새로_시작하지_않는다(tmp_path):
    # 한 바퀴가 12분 걸리는 동안 등급이 바뀌어도 겹쳐 돌지 않고, 끝난 뒤 다음 확인에서 돈다
    calm = with_voc(base_feed())
    worse = with_level(calm, "gT1E", "jam")
    h = Harness(tmp_path, [calm, worse], run_seconds=12 * MIN)
    h.watch(3)
    assert h.overlap is False
    assert h.minutes() == [0, 13]             # 0분 시작 → 12분 끝 → 1분 쉬고 13분에 확인 (시작 기준 5분 지남)
    assert h.polls == 3


def test_watch_once는_한_번만_확인한다(tmp_path):
    h = Harness(tmp_path, [with_voc(base_feed())])
    watch.watch(SERVER, h.runs_dir, object(), once=True, clock=h.clock, sleep=h.sleep, fetch=h.fetch, run=h.run,
                trigger=TRIGGER)
    assert h.polls == 1 and h.minutes() == [0]
    assert h.now == T0                        # 쉬지 않고 끝낸다


def test_watch_poll_sec만큼_쉰다(tmp_path):
    h = Harness(tmp_path, [with_voc(base_feed())])
    h.watch(4, poll_sec=20)
    assert h.now == T0 + 3 * 20               # 마지막 확인 뒤에는 쉬지 않는다
    assert h.polls == 4


def test_watch_급증_판단_값이_없으면_한_번만_알린다(tmp_path):
    h = Harness(tmp_path, [without_voc(base_feed())])
    h.watch(5)
    assert h.minutes() == [0]                 # 주기 · 등급 변화 판단은 그대로 한다
    notes = [line for line in h.log() if "\tnote\t" in line]
    assert len(notes) == 1
    assert "voc_spike" in notes[0] and "context.vocSpikeRatio" in notes[0]


def test_watch_로그에_VOC_본문과_빌번호와_주소의_비밀값이_없다(tmp_path):
    down = export_inputs.ExportError("분석 서버가 401로 응답했다 (http://user:s3cret@server.test:4000/api/agents/feed?token=abc123)")
    spike = with_voc(base_feed(), {"gT1E": (12, 4)})
    h = Harness(tmp_path, [down, spike], results=[failed("⑤ 원인 분석 실패\n둘째 줄 " + "가" * 500)])
    h.watch(3)
    text = (h.runs_dir / watch.LOG_FILE).read_text(encoding="utf-8")
    for word in FORBIDDEN_IN_LOG + ("s3cret", "abc123"):
        assert word not in text
    for line in text.splitlines():
        assert len(line.split("\t")) == 3     # 사유가 여러 줄이어도 한 줄, 칸은 셋
        assert len(line) < 400


def test_watch_실행기와_주소와_발행_여부를_그대로_넘긴다(tmp_path, repo_root):
    seen = {}

    def run(root, runs_dir, server, runner, **kwargs):
        seen.update(root=root, runs_dir=runs_dir, server=server, runner=runner, **kwargs)
        return RunSummary(ok=True, published=False, run_id="20261214-152000", run_dir=runs_dir, seconds=1.0, reason="", returns=0)

    h = Harness(tmp_path, [with_voc(base_feed())])
    runner = object()
    watch.watch(SERVER, h.runs_dir, runner, once=True, clock=h.clock, sleep=h.sleep, fetch=h.fetch, run=run,
                publish=False, timeout=77)
    assert seen["root"] == repo_root and seen["runs_dir"] == h.runs_dir and seen["server"] == SERVER
    assert seen["runner"] is runner and seen["publish"] is False and seen["timeout"] == 77
    assert seen["clock"] == h.clock
    assert any("발행 건너뜀" in line for line in h.log())


def test_main_사용법_오류는_2(tmp_path, capsys):
    with pytest.raises(SystemExit) as e:
        watch.main(["--no-such-option"])
    assert e.value.code == 2
    assert watch.main(["--stub", str(tmp_path / "없는폴더"), "--once"]) == 2


def test_main_once는_한_번_확인하고_0(tmp_path, monkeypatch):
    calls = {}

    def fake_watch(server, runs_dir, runner, **kwargs):
        calls.update(server=server, runs_dir=runs_dir, **kwargs)

    monkeypatch.setattr(watch, "watch", fake_watch)
    stub = tmp_path / "stub"
    stub.mkdir()
    code = watch.main(["--server", SERVER, "--runs", str(tmp_path / "runs"), "--stub", str(stub), "--once",
                       "--poll", "15", "--no-publish"])
    assert code == 0
    assert calls["server"] == SERVER and calls["runs_dir"] == tmp_path / "runs"
    assert calls["once"] is True and calls["poll_sec"] == 15 and calls["publish"] is False
