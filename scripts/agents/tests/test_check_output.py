"""출력 형식 검사기 테스트. 올바른 표본은 통과하고, 일부러 망가뜨린 출력은 잡힌다."""

import copy
import json
import subprocess
import sys
from pathlib import Path

import pytest

from agents import check_output as co

IDS = {"shop", "shopwh", "tcenter", "s2g", "t2g1", "t2g2", "gT1E", "gT1W", "gCon", "gT2"}


def chk(kind, data, refs=None):
    return co.check(kind, data, cluster_ids=IDS, refs=refs)


def has(out: list[str], *words: str) -> bool:
    return any(all(w in m for w in words) for m in out)


# ── 올바른 표본 ───────────────────────────────────────────


def context():
    return {
        "runId": "20261214-152000",
        "asOf": "2026-12-14T15:20:00+09:00",
        "stale": False,
        "thresholds": {"warn": 0.8, "jam": 1.0},
        "targetWaitMin": 15,
        "clusters": [{"id": i, "name": i, "stage": "인도장 대기" if i.startswith("g") else "창고작업", "sla": 30} for i in sorted(IDS)],
    }


def bills_summary():
    return {
        "stages": [{"stage": "주문", "name": "주문", "count": 120}, {"stage": "인도장 대기", "name": "인도장 대기", "count": 64}],
        "clusters": [{"id": "shop", "count": 120}, {"id": "gT1E", "count": 40}, {"id": "gT2", "count": 24}],
    }


def voc_masked():
    return [
        {"id": "v001", "receivedAt": "2026-12-14T14:05:00+09:00", "channel": "APP", "type": "C", "text": "동편 인도장 줄이 40분째입니다 [전화]"},
        {"id": "v002", "receivedAt": "2026-12-14T14:20:00+09:00", "channel": "CALL", "type": "C", "text": "동편 인도장에서 물건을 못 받고 출국했어요"},
        {"id": "v003", "receivedAt": "2026-12-14T14:31:00+09:00", "channel": "GATE", "type": "C", "text": "T2 인도장에 물건이 아직 안 왔대요"},
        {"id": "v004", "receivedAt": "2026-12-14T14:40:00+09:00", "channel": "BOT", "type": "Q", "text": "인도장이 어디인가요"},
        {"id": "v005", "receivedAt": "2026-12-14T14:52:00+09:00", "channel": "APP", "type": "P", "text": "[이름] 직원분이 친절했어요"},
    ]


def voc_classified():
    return {
        "items": [
            {"id": "v001", "type": "wait", "clusterId": "gT1E", "severity": "mid", "confidence": 0.85, "evidence": "동편 인도장 줄이 40분"},
            {"id": "v002", "type": "missed", "clusterId": "gT1E", "severity": "high", "confidence": 0.8, "evidence": "못 받고 출국"},
            {"id": "v003", "type": "not_arrived", "clusterId": "gT2", "severity": "high", "confidence": 0.9, "evidence": "물건이 아직 안 왔대요"},
            {"id": "v004", "type": "guide", "clusterId": None, "severity": "low", "confidence": 0.3, "evidence": "인도장이 어디"},
            {"id": "v005", "type": "other", "clusterId": None, "severity": "low", "confidence": 0.9, "evidence": "친절했어요"},
        ],
        "byCluster": [
            {"clusterId": "gT1E", "count": 2, "high": 1, "types": {"wait": 1, "missed": 1}, "samples": ["v001", "v002"]},
            {"clusterId": "gT2", "count": 1, "high": 1, "types": {"not_arrived": 1}, "samples": ["v003"]},
        ],
        "unmapped": 2,
    }


def congestion():
    return {
        "clusters": [
            {"id": "t2g1", "name": "통물→T1", "stage": "보세운송신고", "count": 88, "avgDwellMin": 71.5, "sla": 60, "ratio": 1.19, "level": "jam",
             "trend": [{"hour": 13, "avgDwellMin": 40.2}, {"hour": 14, "avgDwellMin": None}], "baselineRatio": 0.7},
            {"id": "gT1E", "name": "T1 인도장 동", "stage": "인도장 대기", "count": 40, "avgDwellMin": 12, "sla": 30, "ratio": 0.4, "level": "ok",
             "trend": [], "baselineRatio": None},
        ],
        "stages": [{"stage": "보세운송신고", "name": "보세운송신고", "count": 88, "avgDwellMin": 71.5, "sla": 60, "ratio": 1.19, "level": "jam"}],
        "departureRiskTotal": 7,
    }


def signals():
    return {
        "dispatch": {
            "t2g1": {"route": "통물→T1", "recentMedianIntervalMin": 47, "baselineMedianIntervalMin": 21, "recentAvgLoad": 31.5,
                     "baselineAvgLoad": None, "waitingNow": 88, "estimated": True},
        },
        "processTime": [
            {"stateId": "P07", "name": "원패킹", "recentAvgMin": 18.2, "baselineAvgMin": 12.0, "ratio": 1.5, "completed": 140, "baselineCompleted": 150},
            {"stateId": "P09", "name": "면장", "recentAvgMin": 5.0, "baselineAvgMin": None, "ratio": None, "completed": 30, "baselineCompleted": None},
        ],
    }


def forecast():
    bucket = {"start": "2026-12-14T15:30:00+09:00", "arrivals": 30, "pickups": 42, "backlog": 18, "waitMin": 24, "requiredCounters": 6, "level": "warn"}
    return {
        "generatedAt": "2026-12-14T15:20:00+09:00",
        "bucketMin": 30,
        "horizonMin": 180,
        "targetWaitMin": 15,
        "leadSource": "default",
        "flightsMissing": False,
        "accuracy": None,
        "tomorrow": None,
        "gates": {
            "T1E": {
                "gate": "T1E", "clusterId": "gT1E", "counters": 4, "perCounterPerHour": 20, "backlogNow": 12,
                "today": [bucket],
                "peak": {"start": "2026-12-14T15:30:00+09:00", "waitMin": 24, "requiredCounters": 6, "level": "warn"},
                "drivers": [{"flightNo": "KE123", "depTime": "2026-12-14T17:40:00+09:00", "delayed": False, "count": 35}],
                "tomorrow": [],
            },
        },
    }


def analysis():
    return {
        "headline": "통물→T1 배차 간격이 벌어진 것으로 추정, 동편 인도장 대기 증가 예고",
        "findings": [{
            "clusterId": "t2g1", "kind": "current",
            "cause": "보세운송 배차 간격 확대 (추정)",
            "confidence": 0.7,
            "evidence": [{"source": "signals", "path": "dispatch.t2g1.recentMedianIntervalMin", "value": 47, "text": "배차 간격 평시 21분 → 최근 47분"}],
            "alternatives": ["원패킹 일괄 처리로 한꺼번에 유입"],
        }, {
            "clusterId": "gT1E", "kind": "forecast",
            "cause": "도착 몰림으로 대기 증가 예고",
            "confidence": 0.5,
            "evidence": [{"source": "forecast", "path": "gates.T1E.peak.waitMin", "value": 24, "text": "15:30 대기 24분 예상"}],
        }],
        "actions": [{"owner": "gate", "gate": "T1E", "text": "15:30~16:30 창구 6개 운영", "basis": "forecast.gates.T1E.peak"}],
        "requests": [{"to": "물류센터", "text": "통물→T1 배차 간격 확인 요청"}],
        "caveats": ["선행시간은 기본값 기준"],
    }


def facts():
    return {
        "facts": [{"source": "signals", "path": "dispatch.t2g1.recentMedianIntervalMin", "value": 47, "text": "배차 간격 평시 21분 → 최근 47분"}],
        "evidenceMismatch": [],
        "unknownNumbers": [],
        "ok": True,
    }


def verdict():
    return {"pass": False, "issues": [{"where": "findings[0].cause", "problem": "배차 간격은 추정값인데 단정", "fix": "'추정'을 붙이고 confidence에 맞게 완화"}]}


def report():
    return {
        "gate": ["15:30 T1 동편 대기 24분 예상, 창구 6개 필요"],
        "hq": ["통물→T1 배차 간격 47분(추정)으로 평시 21분보다 벌어짐", "물류센터에 배차 간격 확인 요청"],
        "source": "agents",
        "runId": "20261214-152000",
    }


SAMPLES = {
    "context": context, "bills.summary": bills_summary, "voc.masked": voc_masked, "congestion": congestion, "signals": signals,
    "forecast": forecast, "voc.classified": voc_classified, "analysis": analysis, "facts": facts, "verdict": verdict, "report": report,
}


@pytest.mark.parametrize("kind", sorted(SAMPLES))
def test_올바른_표본은_통과한다(kind):
    refs = {"voc.masked": voc_masked()} if kind == "voc.classified" else None
    assert chk(kind, SAMPLES[kind](), refs) == []


def test_검사하는_종류_목록():
    assert set(co.KINDS) == set(SAMPLES)


def test_모르는_종류는_문제로_돌려준다():
    assert has(chk("nothing", {}), "nothing")


@pytest.mark.parametrize("kind", sorted(SAMPLES))
@pytest.mark.parametrize("bad", [None, "문자열", 3])
def test_최상위_형식이_틀리면_예외_없이_문제로_돌려준다(kind, bad):
    assert chk(kind, bad) != []


# ── context ───────────────────────────────────────────────


def test_context_항목_누락과_없는_구간():
    d = context()
    del d["targetWaitMin"]
    d["clusters"][0]["id"] = "nowhere"
    out = chk("context", d)
    assert has(out, "targetWaitMin")
    assert has(out, "nowhere")


def test_context_stale은_불리언():
    d = context()
    d["stale"] = "no"
    assert has(chk("context", d), "stale")


# ── bills.summary ─────────────────────────────────────────


def test_bills_summary에_빌번호가_있으면_오류():
    d = bills_summary()
    d["clusters"][0]["BILL_NO"] = "B2026121400001"
    assert has(chk("bills.summary", d), "BILL_NO")
    d = bills_summary()
    d["bills"] = [{"billNo": "B2026121400001"}]
    assert chk("bills.summary", d) != []


def test_bills_summary_없는_구간과_건수_형식():
    d = bills_summary()
    d["clusters"][1]["id"] = "gX"
    d["stages"][0]["count"] = "많음"
    out = chk("bills.summary", d)
    assert has(out, "gX")
    assert has(out, "stages[0].count")


# ── voc.masked ────────────────────────────────────────────


@pytest.mark.parametrize("field", ["raw", "original", "billNo", "BILL_NO", "vocNo", "name"])
def test_voc_masked에_허용되지_않은_필드가_있으면_오류(field):
    d = voc_masked()
    d[2][field] = "010-1234-5678"
    assert has(chk("voc.masked", d), "[2]", field)


@pytest.mark.parametrize("bad_id", ["1", "v1", "V001", "voc-001", "v00a", 7])
def test_voc_masked_id는_v001_형식(bad_id):
    d = voc_masked()
    d[0]["id"] = bad_id
    assert has(chk("voc.masked", d), "[0].id")


def test_voc_masked_id_중복과_text_누락():
    d = voc_masked()
    d[1]["id"] = "v001"
    del d[3]["text"]
    out = chk("voc.masked", d)
    assert has(out, "v001", "중복")
    assert has(out, "[3]", "text")


def test_voc_masked_빈_목록은_통과():
    assert chk("voc.masked", []) == []


# ── congestion · signals · forecast ───────────────────────


def test_congestion_등급과_구간과_평시값():
    d = congestion()
    d["clusters"][0]["level"] = "정체"
    d["clusters"][1]["id"] = "gX"
    del d["clusters"][1]["baselineRatio"]
    out = chk("congestion", d)
    assert has(out, "clusters[0].level")
    assert has(out, "gX")
    assert has(out, "clusters[1]", "baselineRatio")


def test_congestion_단계_요약과_리스크_건수가_있어야_한다():
    d = congestion()
    del d["stages"]
    del d["departureRiskTotal"]
    out = chk("congestion", d)
    assert has(out, "stages")
    assert has(out, "departureRiskTotal")


def test_signals_배차_신호는_추정_표시가_있어야_한다():
    d = signals()
    del d["dispatch"]["t2g1"]["estimated"]
    assert has(chk("signals", d), "estimated")
    d = signals()
    d["dispatch"]["t2g1"]["estimated"] = False
    assert has(chk("signals", d), "estimated")


def test_signals_배차를_목록으로_써도_된다():
    d = signals()
    d["dispatch"] = [dict(d["dispatch"]["t2g1"], clusterId="t2g1")]
    assert chk("signals", d) == []
    d["dispatch"][0]["clusterId"] = "gX"
    assert has(chk("signals", d), "gX")


def test_signals_평시값은_null_허용_문자열은_오류():
    d = signals()
    d["processTime"][0]["baselineAvgMin"] = "없음"
    del d["processTime"][1]["recentAvgMin"]
    out = chk("signals", d)
    assert has(out, "processTime[0].baselineAvgMin")
    assert has(out, "processTime[1]", "recentAvgMin")


def test_forecast_만들지_못한_경우():
    assert chk("forecast", {"available": False, "reason": "평시 기준 없음"}) == []
    assert has(chk("forecast", {"available": False}), "reason")
    # 만들지 못했으면 다른 내용을 섞지 않는다
    assert chk("forecast", {"available": False, "reason": "x", "gates": {}}) != []


def test_forecast_확신_정도에_쓰는_항목을_빼면_오류():
    for key in ("leadSource", "accuracy", "flightsMissing"):
        d = forecast()
        del d[key]
        assert has(chk("forecast", d), key)


def test_forecast_인도장_구간_형식():
    d = forecast()
    g = d["gates"]["T1E"]
    del g["today"][0]["requiredCounters"]
    g["today"][0]["level"] = "bad"
    g["clusterId"] = "gX"
    del g["peak"]
    out = chk("forecast", d)
    assert has(out, "requiredCounters")
    assert has(out, "today[0].level")
    assert has(out, "gX")
    assert has(out, "peak")


def test_forecast_peak은_null_가능_인도장을_목록으로_써도_된다():
    d = forecast()
    d["gates"]["T1E"]["peak"] = None
    assert chk("forecast", d) == []
    d["gates"] = list(d["gates"].values())
    assert chk("forecast", d) == []


# ── voc.classified ────────────────────────────────────────


def vc(refs=True):
    d = voc_classified()
    return d, ({"voc.masked": voc_masked()} if refs else None)


def test_voc_classified_입력_id가_빠지면_오류():
    d, refs = vc()
    d["items"].pop()          # v005 빠짐
    d["unmapped"] = 1
    assert has(chk("voc.classified", d, refs), "v005", "없")


def test_voc_classified_입력에_없는_id를_만들어_내면_오류():
    d, refs = vc()
    d["items"].append({"id": "v099", "type": "other", "clusterId": None, "severity": "low", "confidence": 0.5, "evidence": "x"})
    d["unmapped"] = 3
    assert has(chk("voc.classified", d, refs), "v099")


def test_voc_classified_같은_id가_두_번이면_오류():
    d, refs = vc()
    d["items"].append(copy.deepcopy(d["items"][4]))
    d["unmapped"] = 3
    assert has(chk("voc.classified", d, refs), "v005", "2번")
    # 입력 목록(refs)이 없어도 중복은 잡는다
    assert has(chk("voc.classified", d), "v005", "2번")


@pytest.mark.parametrize("field,value", [
    ("type", "delay"), ("type", None), ("severity", "critical"), ("severity", "HIGH"),
    ("clusterId", "T1E"), ("clusterId", ""), ("confidence", 1.2), ("confidence", -0.1), ("confidence", "0.8"), ("confidence", True),
])
def test_voc_classified_항목_값(field, value):
    d, refs = vc()
    d["items"][4][field] = value     # v005는 구간 없음 → 집계에 영향 없는 필드만 바꾼다
    assert has(chk("voc.classified", d, refs), "items[4]." + field)


def test_voc_classified_근거는_20자_이내():
    d, refs = vc()
    d["items"][0]["evidence"] = "가" * 21
    assert has(chk("voc.classified", d, refs), "items[0].evidence")
    d["items"][0]["evidence"] = "가" * 20
    assert chk("voc.classified", d, refs) == []


def test_voc_classified_byCluster_count가_items와_다르면_오류():
    d, refs = vc()
    d["byCluster"][0]["count"] = 9
    assert has(chk("voc.classified", d, refs), "gT1E", "count", "9", "2")


def test_voc_classified_byCluster_high가_다르면_오류():
    d, refs = vc()
    d["byCluster"][0]["high"] = 2
    assert has(chk("voc.classified", d, refs), "gT1E", "high")


def test_voc_classified_byCluster_types가_다르면_오류():
    d, refs = vc()
    d["byCluster"][0]["types"] = {"wait": 2}
    assert has(chk("voc.classified", d, refs), "gT1E", "types")


def test_voc_classified_items에_있는_구간이_byCluster에_없으면_오류():
    d, refs = vc()
    d["byCluster"].pop()
    assert has(chk("voc.classified", d, refs), "gT2", "byCluster")


def test_voc_classified_byCluster_구간이_틀리거나_중복이면_오류():
    d, refs = vc()
    d["byCluster"][1]["clusterId"] = "gX"
    assert has(chk("voc.classified", d, refs), "gX")
    d, refs = vc()
    d["byCluster"].append(copy.deepcopy(d["byCluster"][0]))
    assert has(chk("voc.classified", d, refs), "gT1E", "중복")


def test_voc_classified_unmapped가_null_건수와_다르면_오류():
    d, refs = vc()
    d["unmapped"] = 6
    assert has(chk("voc.classified", d, refs), "unmapped", "6", "2")


def test_voc_classified_samples는_그_구간의_id_최대_3개():
    d, refs = vc()
    d["byCluster"][0]["samples"] = ["v001", "v003"]      # v003은 gT2
    assert has(chk("voc.classified", d, refs), "samples", "v003")
    d, refs = vc()
    d["byCluster"][0]["samples"] = ["v001", "v404"]      # 없는 id
    assert has(chk("voc.classified", d, refs), "samples", "v404")
    # 4개: 같은 구간 항목을 늘려서 확인
    d, refs = vc()
    refs["voc.masked"] += [dict(refs["voc.masked"][0], id=f"v00{n}") for n in (6, 7)]
    d["items"] += [dict(d["items"][0], id=f"v00{n}") for n in (6, 7)]
    d["byCluster"][0].update(count=4, types={"wait": 3, "missed": 1}, samples=["v001", "v002", "v006"])
    assert chk("voc.classified", d, refs) == []
    d["byCluster"][0]["samples"] = ["v001", "v002", "v006", "v007"]
    assert has(chk("voc.classified", d, refs), "samples", "3")


# ── analysis ──────────────────────────────────────────────


def test_analysis_headline_60자_경계():
    d = analysis()
    d["headline"] = "가" * 60
    assert chk("analysis", d) == []
    d["headline"] = "가" * 61
    assert has(chk("analysis", d), "headline", "61")


def test_analysis_없는_구간():
    d = analysis()
    d["findings"][0]["clusterId"] = "t2g9"
    assert has(chk("analysis", d), "findings[0].clusterId", "t2g9")
    d["findings"][0]["clusterId"] = None
    assert has(chk("analysis", d), "findings[0].clusterId")


def test_analysis_kind():
    d = analysis()
    d["findings"][1]["kind"] = "future"
    assert has(chk("analysis", d), "findings[1].kind")


@pytest.mark.parametrize("value", [1.01, -0.2, "높음", None, True])
def test_analysis_confidence_범위(value):
    d = analysis()
    d["findings"][0]["confidence"] = value
    assert has(chk("analysis", d), "findings[0].confidence")


@pytest.mark.parametrize("field", ["source", "path", "value"])
def test_analysis_evidence_필수_항목(field):
    d = analysis()
    del d["findings"][0]["evidence"][0][field]
    assert has(chk("analysis", d), "findings[0].evidence[0]", field)


def test_analysis_evidence_source는_읽을_수_있는_입력만():
    d = analysis()
    d["findings"][0]["evidence"][0]["source"] = "voc.masked"
    assert has(chk("analysis", d), "findings[0].evidence[0].source")


def test_analysis_actions_owner는_gate():
    d = analysis()
    d["actions"][0]["owner"] = "logistics"
    assert has(chk("analysis", d), "actions[0].owner")
    del d["actions"][0]["owner"]
    assert has(chk("analysis", d), "actions[0]", "owner")


def test_analysis_특이사항_없음은_통과():
    d = {"headline": "특이사항 없음", "findings": [], "actions": [], "requests": [], "caveats": []}
    assert chk("analysis", d) == []


def test_analysis_필수_항목_누락():
    for key in ("headline", "findings", "actions", "requests", "caveats"):
        d = analysis()
        del d[key]
        assert has(chk("analysis", d), key)


# ── facts · verdict · report ──────────────────────────────


def test_facts_ok는_불일치와_모르는_숫자가_없을_때만_true():
    d = facts()
    d["unknownNumbers"] = [{"where": "headline", "token": "50분", "value": 50}]
    assert has(chk("facts", d), "ok")
    d["ok"] = False
    assert chk("facts", d) == []
    d = facts()
    del d["evidenceMismatch"]
    assert has(chk("facts", d), "evidenceMismatch")


def test_verdict_pass_false면_issues가_있어야_한다():
    assert has(chk("verdict", {"pass": False, "issues": []}), "issues")
    assert has(chk("verdict", {"pass": False}), "issues")
    assert chk("verdict", {"pass": True, "issues": []}) == []


def test_verdict_형식():
    assert has(chk("verdict", {"pass": "no", "issues": []}), "pass")
    d = verdict()
    del d["issues"][0]["fix"]
    assert has(chk("verdict", d), "issues[0]", "fix")


def test_report_줄_수():
    d = report()
    d["gate"] = ["가", "나", "다"]
    d["hq"] = ["가", "나", "다", "라", "마"]
    assert chk("report", d) == []
    d["gate"] = ["가", "나", "다", "라"]
    assert has(chk("report", d), "gate", "3")
    d = report()
    d["hq"] = ["가"] * 6
    assert has(chk("report", d), "hq", "5")


def test_report_한_항목에_여러_줄을_넣어_줄_수를_피할_수_없다():
    d = report()
    d["gate"] = ["가\n나\n다\n라"]
    assert has(chk("report", d), "gate")


def test_report_source와_runId():
    d = report()
    d["source"] = "ai"
    assert has(chk("report", d), "source")
    d = report()
    del d["source"]
    assert has(chk("report", d), "source")
    d = report()
    del d["runId"]
    assert has(chk("report", d), "runId")
    # context가 주어지면 runId가 같아야 한다
    d = report()
    assert chk("report", d, {"context": context()}) == []
    d["runId"] = "20260101-000000"
    assert has(chk("report", d, {"context": context()}), "runId")


# ── 파일 · 명령줄 ─────────────────────────────────────────


def write(path: Path, data) -> Path:
    path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return path


def run_cli(*args) -> subprocess.CompletedProcess:
    script = Path(co.__file__)
    return subprocess.run([sys.executable, str(script), *map(str, args)], capture_output=True, text=True)


def test_kind_of():
    assert co.kind_of("runs/x/04-voc-classify/out/voc.classified.json") == "voc.classified"
    assert co.kind_of(Path("shared/context.json")) == "context"
    with pytest.raises(ValueError):
        co.kind_of("pipeline.log")


def test_check_file_구간은_context에서_없으면_저장소_clusters에서(tmp_path):
    f = write(tmp_path / "analysis.json", analysis())
    assert co.check_file("analysis", f) == []                       # agents/shared/clusters.json
    ctx = context()
    ctx["clusters"] = [c for c in ctx["clusters"] if c["id"] != "t2g1"]   # t2g1이 없는 context
    c = write(tmp_path / "context.json", ctx)
    assert has(co.check_file("analysis", f, context=c), "t2g1")


def test_check_file_JSON이_아니면_문제로_돌려준다(tmp_path):
    f = tmp_path / "verdict.json"
    f.write_text("{ pass: 여기서 끊김", encoding="utf-8")
    assert has(co.check_file("verdict", f), "JSON")
    assert has(co.check_file("verdict", tmp_path / "none.json"), "none.json")


def test_명령줄_정상이면_0(tmp_path):
    c = write(tmp_path / "context.json", context())
    m = write(tmp_path / "voc.masked.json", voc_masked())
    f = write(tmp_path / "voc.classified.json", voc_classified())
    r = run_cli("voc.classified", f, "--context", c, "--ref", m)
    assert r.returncode == 0, r.stdout + r.stderr
    assert r.stdout.strip() == ""


def test_명령줄_문제가_있으면_1이고_한_줄에_하나씩(tmp_path):
    c = write(tmp_path / "context.json", context())
    m = write(tmp_path / "voc.masked.json", voc_masked())
    d = voc_classified()
    d["byCluster"][0]["count"] = 9
    d["unmapped"] = 6
    f = write(tmp_path / "voc.classified.json", d)
    r = run_cli("voc.classified", f, "--context", c, "--ref", m)
    assert r.returncode == 1
    lines = r.stdout.strip().splitlines()
    assert len(lines) == 2
    assert any("count" in line for line in lines) and any("unmapped" in line for line in lines)


def test_명령줄_ref_없이_집계만_검사(tmp_path):
    f = write(tmp_path / "voc.classified.json", voc_classified())
    assert run_cli("voc.classified", f).returncode == 0


def test_명령줄_모르는_종류는_1이_아닌_사용법_오류(tmp_path):
    f = write(tmp_path / "x.json", {})
    r = run_cli("nothing", f)
    assert r.returncode == 2


# ── 서버 Forecast의 추가 항목 ───────────────────────────────


def test_forecast_accepts_server_extra_keys_and_off_hour_starts():
    """서버의 Forecast에는 estimated · arrivalBasis · caveats가 더 있고, 구간 시작은 기준 시각부터 30분씩이다."""
    bucket = {"arrivals": 48, "pickups": 40.5, "backlog": 72, "waitMin": 14, "requiredCounters": 4, "level": "warn"}
    forecast = {
        "available": True,
        "generatedAt": "2026-12-14T15:20:00+09:00",
        "estimated": True,
        "bucketMin": 30,
        "horizonMin": 180,
        "targetWaitMin": 10,
        "leadSource": "default",
        "tomorrow": None,
        "flightsMissing": True,
        "arrivalBasis": {"unknownGate": 4, "fallbackUsed": 12},
        "caveats": ["선행시간은 기본값 기준"],
        "accuracy": None,
        "gates": [{
            "gate": "T1E", "clusterId": "gT1E", "counters": 3, "perCounterPerHour": 30, "backlogNow": 64,
            "today": [{"start": "2026-12-14T15:20:00+09:00", **bucket}, {"start": "2026-12-14T15:50:00+09:00", **bucket}],
            "peak": {"start": "2026-12-14T15:20:00+09:00", "waitMin": 14, "requiredCounters": 4, "level": "warn"},
            "drivers": [],
            "tomorrow": [],
        }],
    }
    assert co.check("forecast", forecast, cluster_ids={"gT1E"}) == []


def test_forecast_drivers_count는_소수여도_된다_음수는_안_된다():
    """서버의 drivers[].count는 기댓값(지금 기다리는 건수 + 예측 범위 안 수요)이라 소수일 수 있다 (예: 20.9)."""
    d = forecast()
    d["gates"]["T1E"]["drivers"][0]["count"] = 20.9
    assert chk("forecast", d) == []
    d["gates"]["T1E"]["drivers"][0]["count"] = -1
    assert has(chk("forecast", d), "drivers[0].count")
    d["gates"]["T1E"]["drivers"][0]["count"] = "21"
    assert has(chk("forecast", d), "drivers[0].count")
