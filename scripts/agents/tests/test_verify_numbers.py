"""verify_numbers: 경로 조회, 문장 속 숫자 추출, 근거 값 대조, 모르는 숫자 잡기, 명령줄."""

import copy
import json
from pathlib import Path

import pytest

from agents import check_output, export_inputs, verify_numbers, workdir
from agents.pipeline import load_pipeline
from agents.verify_numbers import extract_numbers, known_numbers, lookup, verify, verify_report

FIXTURE = Path(__file__).parent / "fixtures" / "feed.json"
RUN_ID = "20261214-152000"

# ②③④ 출력 표본 (손으로 적은 값. 아래 테스트의 기대값은 모두 여기서 눈으로 찾을 수 있다)
CONGESTION = {
    "clusters": [
        {"id": "t2g1", "count": 96, "avgDwellMin": 90.0, "sla": 60, "ratio": 1.5, "level": "jam", "baselineRatio": 0.8},
        {"id": "gT1E", "count": 64, "avgDwellMin": 25.0, "sla": 20, "ratio": 1.25, "level": "warn", "baselineRatio": 0.9},
    ],
    "stages": [],
    "departureRiskTotal": 7,
}
SIGNALS = {
    "dispatch": [
        {"clusterId": "t2g1", "recentMedianIntervalMin": 47, "baselineMedianIntervalMin": 21, "recentAvgLoad": 41.6, "waitingNow": 96, "estimated": True},
        {"clusterId": "s2g", "recentMedianIntervalMin": None, "baselineMedianIntervalMin": None, "waitingNow": 18, "estimated": True},
    ],
    "processTime": [
        {"stateId": "P10", "name": "원패킹", "recentAvgMin": 34.1, "baselineAvgMin": 24.0, "ratio": 1.4, "completed": 110},
    ],
}
FORECAST = {
    "available": True,
    "targetWaitMin": 10,
    "gates": [
        {
            "gate": "T1E", "clusterId": "gT1E", "counters": 3,
            "today": [
                {"start": "2026-12-14T15:30:00+09:00", "arrivals": 48, "waitMin": 14, "requiredCounters": 4, "level": "warn"},
                {"start": "2026-12-14T16:00:00+09:00", "arrivals": 60, "waitMin": 24, "requiredCounters": 6, "level": "jam"},
            ],
            "peak": {"start": "2026-12-14T16:00:00+09:00", "waitMin": 24, "requiredCounters": 6, "level": "jam"},
            "drivers": [{"flightNo": "KE0703", "depTime": "2026-12-14T17:35:00+09:00", "delayed": False, "count": 38}],
        },
    ],
}
VOC = {
    "items": [],
    "byCluster": [{"clusterId": "gT1E", "count": 5, "high": 1, "types": {"wait": 3, "not_arrived": 2}, "samples": []}],
    "unmapped": 8,
}
SOURCES = {"congestion": CONGESTION, "signals": SIGNALS, "forecast": FORECAST, "voc.classified": VOC}
CONTEXT = {
    "runId": RUN_ID,
    "asOf": "2026-12-14T15:20:00+09:00",
    "stale": False,
    "thresholds": {"warn": 1.1, "jam": 1.4},
    "targetWaitMin": 10,
    "clusters": [
        {"id": "t2g1", "name": "통물→T1", "stage": "보세운송신고", "sla": 60},
        {"id": "gT1E", "name": "T1 인도장 동", "stage": "인도장 대기", "sla": 20},
    ],
}
ANALYSIS = {
    "headline": "통물→T1 배차 간격 확대(추정)로 T1 동편 16:00 대기 24분 예고",
    "findings": [
        {
            "clusterId": "t2g1",
            "kind": "current",
            "cause": "보세운송 배차 간격 확대(추정)",
            "confidence": 0.7,
            "evidence": [
                {"source": "signals", "path": "dispatch.t2g1.baselineMedianIntervalMin", "value": 21, "text": "배차 간격 평시 21분 (추정)"},
                {"source": "signals", "path": "dispatch.t2g1.recentMedianIntervalMin", "value": 47, "text": "배차 간격 최근 47분 (추정)"},
                {"source": "signals", "path": "processTime[stateId=P10].ratio", "value": 1.4, "text": "원패킹 처리시간 평시의 1.4배"},
                {"source": "voc.classified", "path": "byCluster[clusterId=gT1E].types.not_arrived", "value": 2, "text": "T1 인도장 동 미도착 VOC 2건"},
            ],
            "alternatives": ["원패킹 일괄 처리로 99건이 한꺼번에 유입"],
        },
        {
            "clusterId": "gT1E",
            "kind": "forecast",
            "cause": "KE0703 출발 전 수령 집중",
            "confidence": 0.5,
            "evidence": [
                {"source": "forecast", "path": "gates.T1E.today[start=2026-12-14T16:00:00+09:00].waitMin", "value": 24, "text": "16:00 예상 대기 24분 (추정)"},
                {"source": "congestion", "path": "clusters[id=gT1E].ratio", "value": 1.25, "text": "체류 SLA의 1.25배"},
            ],
            "alternatives": [],
        },
    ],
    "actions": [{"owner": "gate", "gate": "T1E", "text": "16:00부터 창구 6개 운영", "basis": "forecast.gates.T1E.peak"}],
    "requests": [{"to": "물류센터", "text": "통물→T1 배차 간격 확인 요청"}],
    "caveats": ["목표 대기 10분 기준, 선행시간은 기본값 기준"],
}


def analysis(**changes) -> dict:
    a = copy.deepcopy(ANALYSIS)
    a.update(changes)
    return a


def write(path: Path, data) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


# ── lookup ───────────────────────────────────────────────


def test_lookup_dict_keys():
    """형식 1: 객체의 키를 점으로 잇는다."""
    data = {"dispatch": {"t2g1": {"recentMedianIntervalMin": 47}}}
    assert lookup(data, "dispatch.t2g1.recentMedianIntervalMin") == 47


def test_lookup_list_item_by_its_id_field():
    """형식 2: 목록이면 이름으로 항목을 찾는다 (dispatch는 clusterId, gates는 gate)."""
    assert lookup(SIGNALS, "dispatch.t2g1.recentMedianIntervalMin") == 47
    assert lookup(FORECAST, "gates.T1E.peak.waitMin") == 24
    assert lookup(FORECAST, "gates.T1E.counters") == 3


def test_lookup_bracket_filter():
    """형식 3: `목록[키=값]`."""
    assert lookup(CONGESTION, "clusters[id=gT1E].ratio") == 1.25
    assert lookup(CONGESTION, "clusters[id=t2g1].ratio") == 1.5
    assert lookup(SIGNALS, "processTime[stateId=P10].ratio") == 1.4
    assert lookup(VOC, "byCluster[clusterId=gT1E].count") == 5
    assert lookup(VOC, "byCluster[clusterId=gT1E].types.wait") == 3


def test_lookup_bracket_value_with_colons_and_dots():
    assert lookup(FORECAST, "gates.T1E.today[start=2026-12-14T16:00:00+09:00].waitMin") == 24
    assert lookup(FORECAST, "gates.T1E.today[start=2026-12-14T15:30:00+09:00].requiredCounters") == 4
    data = {"rows": [{"v": 1.5, "n": 7}]}
    assert lookup(data, "rows[v=1.5].n") == 7


def test_lookup_list_index():
    assert lookup(VOC, "byCluster.0.count") == 5
    assert lookup(FORECAST, "gates.T1E.today.1.waitMin") == 24


def test_lookup_returns_non_numbers_too():
    assert lookup(CONGESTION, "clusters[id=t2g1].level") == "jam"
    assert lookup(SIGNALS, "dispatch.s2g.recentMedianIntervalMin") is None
    assert lookup(FORECAST, "gates.T1E.peak")["requiredCounters"] == 6


@pytest.mark.parametrize(
    "data, path",
    [
        (SIGNALS, "dispatch.t2g9.recentMedianIntervalMin"),   # 없는 구간
        (SIGNALS, "dispatch.t2g1.noSuchField"),               # 없는 항목
        (CONGESTION, "clusters[id=nope].ratio"),              # 조건에 맞는 항목 없음
        (CONGESTION, "clusters[id=t2g1].ratio.more"),         # 값 아래로 더 내려감
        (CONGESTION, "departureRiskTotal[id=t2g1]"),          # 목록이 아닌 곳에 조건
        (VOC, "byCluster.3.count"),                           # 범위 밖
        (CONGESTION, ""),
        (CONGESTION, "clusters[id=t2g1"),                     # 괄호가 닫히지 않음
        (CONGESTION, "clusters..ratio"),
    ],
)
def test_lookup_missing_path_raises(data, path):
    with pytest.raises(LookupError):
        lookup(data, path)


def test_lookup_ambiguous_filter_raises():
    data = {"rows": [{"k": "a", "n": 1}, {"k": "a", "n": 2}]}
    with pytest.raises(LookupError):
        lookup(data, "rows[k=a].n")


# ── extract_numbers ──────────────────────────────────────


def test_extract_time_minutes_and_count():
    assert extract_numbers("15:30부터 대기 24분, 창구 6개") == [("15:30", 930.0), ("24분", 24.0), ("6개", 6.0)]


def test_extract_ratio_percent_and_thousands():
    assert extract_numbers("평시의 1.4배, 전체의 12%, 누적 1,200건") == [("1.4배", 1.4), ("12%", 12.0), ("1,200건", 1200.0)]


def test_extract_time_range():
    assert extract_numbers("15:30~16:30 창구 6개 운영") == [("15:30", 930.0), ("16:30", 990.0), ("6개", 6.0)]


def test_extract_bare_number_and_sentence_end():
    assert extract_numbers("대기 고객은 24.") == [("24", 24.0)]
    assert extract_numbers("3~4개") == [("3", 3.0), ("4개", 4.0)]


def test_extract_hour_in_korean():
    assert extract_numbers("17시 30분 출발, 16시 이후 3시간") == [("17시 30분", 1050.0), ("16시", 960.0), ("3시간", 3.0)]


@pytest.mark.parametrize(
    "text",
    [
        "T1 인도장 동, T2 인도장",
        "통물→T1 배차 간격 확인 요청",
        "KE123 출발 전 수령 집중",
        "KE0703 · OZ0102 · 7C1104 지연",
        "구간 t2g1, gT1E, 처리상태 P10",
        "KE-123편",
        "특이사항 없음",
        "①② 단계",
    ],
)
def test_extract_ignores_names_and_flight_numbers(text):
    assert extract_numbers(text) == []


def test_extract_number_next_to_a_name():
    assert extract_numbers("T1 인도장 동 대기 24분 (KE0703 38건)") == [("24분", 24.0), ("38건", 38.0)]


# ── known_numbers ────────────────────────────────────────


def test_known_numbers_collects_every_number_in_sources_and_context():
    known = known_numbers(SOURCES, CONTEXT)
    for n in (96, 90.0, 1.5, 1.25, 7, 47, 21, 41.6, 1.4, 34.1, 24, 6, 38, 5, 3, 2, 8, 10, 60, 20, 1.1):
        assert n in known, n
    assert 50 not in known


def test_known_numbers_times_as_minutes():
    known = known_numbers(SOURCES, CONTEXT)
    assert 930 in known     # today[0].start 15:30
    assert 960 in known     # peak.start 16:00
    assert 1055 in known    # drivers[0].depTime 17:35
    assert 920 in known     # context.asOf 15:20
    assert 990 not in known  # 16:30은 어디에도 없다


def test_known_numbers_time_is_read_in_kst():
    known = known_numbers({"forecast": {"at": "2026-12-14T07:00:00Z"}}, {})
    assert 960 in known and 420 not in known   # 07:00Z = 16:00 KST


def test_known_numbers_ignores_flags_and_digits_inside_strings():
    known = known_numbers({"x": {"flag": True, "flightNo": "KE0703", "date": "20261215", "evidence": "40분째 대기"}}, {})
    assert known == set()


# ── verify ───────────────────────────────────────────────


def test_verify_all_matching():
    facts = verify(ANALYSIS, SOURCES, CONTEXT)
    assert facts["ok"] is True
    assert facts["evidenceMismatch"] == []
    assert facts["unknownNumbers"] == []
    assert len(facts["facts"]) == 6
    assert facts["facts"][0] == {
        "source": "signals",
        "path": "dispatch.t2g1.baselineMedianIntervalMin",
        "value": 21,
        "text": "배차 간격 평시 21분 (추정)",
    }
    assert check_output.check("facts", facts, cluster_ids=set()) == []


def test_verify_does_not_change_its_inputs():
    a, s, c = copy.deepcopy(ANALYSIS), copy.deepcopy(SOURCES), copy.deepcopy(CONTEXT)
    verify(a, s, c)
    assert (a, s, c) == (ANALYSIS, SOURCES, CONTEXT)


def test_verify_evidence_value_mismatch():
    a = analysis()
    a["findings"][0]["evidence"][1]["value"] = 41   # 실제 47
    a["findings"][0]["evidence"][1]["text"] = "배차 간격 최근 47분 (추정)"
    facts = verify(a, SOURCES, CONTEXT)
    assert facts["ok"] is False
    assert len(facts["evidenceMismatch"]) == 1
    m = facts["evidenceMismatch"][0]
    assert (m["where"], m["claimed"], m["actual"]) == ("findings[0].evidence[1]", 41, 47)
    assert len(facts["facts"]) == 5
    assert all(f["path"] != "dispatch.t2g1.recentMedianIntervalMin" for f in facts["facts"])
    assert check_output.check("facts", facts, cluster_ids=set()) == []


def test_verify_evidence_compared_to_one_decimal():
    a = analysis()
    a["findings"][1]["evidence"][1]["value"] = 1.3     # 실제 1.25 → 소수 첫째 자리 1.3
    assert verify(a, SOURCES, CONTEXT)["evidenceMismatch"] == []
    a["findings"][1]["evidence"][1]["value"] = 1.2
    assert [m["where"] for m in verify(a, SOURCES, CONTEXT)["evidenceMismatch"]] == ["findings[1].evidence[1]"]


def test_verify_evidence_missing_path_is_mismatch():
    a = analysis()
    a["findings"][0]["evidence"][0]["path"] = "dispatch.t2g9.baselineMedianIntervalMin"
    facts = verify(a, SOURCES, CONTEXT)
    assert facts["ok"] is False
    m = facts["evidenceMismatch"][0]
    assert (m["where"], m["claimed"], m["actual"]) == ("findings[0].evidence[0]", 21, None)
    assert "reason" in m


def test_verify_evidence_unknown_source_is_mismatch():
    a = analysis()
    a["findings"][0]["evidence"][0]["source"] = "bills.summary"
    facts = verify(a, SOURCES, CONTEXT)
    assert [m["where"] for m in facts["evidenceMismatch"]] == ["findings[0].evidence[0]"]


def test_verify_evidence_number_against_non_number():
    a = analysis()
    a["findings"][0]["evidence"][0].update(path="dispatch.s2g.recentMedianIntervalMin", value=21)   # 실제 null
    a["findings"][0]["evidence"][1].update(path="clusters[id=t2g1].level", source="congestion", value=47)   # 실제 "jam"
    facts = verify(a, SOURCES, CONTEXT)
    assert [m["where"] for m in facts["evidenceMismatch"]] == ["findings[0].evidence[0]", "findings[0].evidence[1]"]
    assert facts["evidenceMismatch"][1]["actual"] == "jam"


def test_verify_evidence_true_is_not_one():
    a = analysis()
    a["findings"][0]["evidence"][0].update(path="dispatch.t2g1.estimated", value=1, text="추정 신호")
    assert len(verify(a, SOURCES, CONTEXT)["evidenceMismatch"]) == 1


def test_verify_evidence_text_value():
    a = analysis()
    a["findings"][0]["evidence"][0].update(source="congestion", path="clusters[id=t2g1].level", value="jam", text="통물→T1 정체 등급")
    assert verify(a, SOURCES, CONTEXT)["ok"] is True


def test_verify_unknown_number_in_headline():
    facts = verify(analysis(headline="T1 동편 대기 50분 예고"), SOURCES, CONTEXT)
    assert facts["ok"] is False
    assert facts["unknownNumbers"] == [{"where": "headline", "token": "50분", "value": 50}]
    assert check_output.check("facts", facts, cluster_ids=set()) == []


def test_verify_unknown_numbers_in_every_checked_field():
    a = analysis(caveats=["선행시간 33분 가정"])
    a["findings"][0]["cause"] = "배차 간격 55분으로 확대"
    a["findings"][0]["evidence"][0]["text"] = "배차 간격 평시 21분, 지연 77건"
    a["actions"][0]["text"] = "16:30부터 창구 9개 운영"
    a["requests"][0]["text"] = "배차 2.5배 증편 요청"
    facts = verify(a, SOURCES, CONTEXT)
    assert [(u["where"], u["token"]) for u in facts["unknownNumbers"]] == [
        ("findings[0].cause", "55분"),
        ("findings[0].evidence[0].text", "77건"),
        ("actions[0].text", "16:30"),
        ("actions[0].text", "9개"),
        ("requests[0].text", "2.5배"),
        ("caveats[0]", "33분"),
    ]
    assert facts["unknownNumbers"][2]["value"] == 990


def test_verify_does_not_read_alternatives():
    """`alternatives`는 검사 대상 목록에 없다 (ANALYSIS의 '99건')."""
    assert verify(ANALYSIS, SOURCES, CONTEXT)["unknownNumbers"] == []


def test_verify_rounding_of_integers():
    """41.6(recentAvgLoad) → '42'(반올림) · '41'(내림)은 인정, '45'는 아니다."""
    assert verify(analysis(headline="회차당 적재 42건 (추정)"), SOURCES, CONTEXT)["ok"] is True
    assert verify(analysis(headline="회차당 적재 41건 (추정)"), SOURCES, CONTEXT)["ok"] is True
    facts = verify(analysis(headline="회차당 적재 45건 (추정)"), SOURCES, CONTEXT)
    assert facts["unknownNumbers"] == [{"where": "headline", "token": "45건", "value": 45}]


def test_verify_rounding_example_from_step():
    sources = {"signals": {"dispatch": {"t2g1": {"recentMedianIntervalMin": 41.6, "estimated": True}}}}
    base = {"findings": [], "actions": [], "requests": [], "caveats": []}
    assert verify({**base, "headline": "배차 간격 42분"}, sources, {})["ok"] is True
    assert verify({**base, "headline": "배차 간격 45분"}, sources, {})["ok"] is False
    assert verify({**base, "headline": "배차 간격 43분"}, sources, {})["ok"] is False


def test_verify_decimal_must_match_as_written():
    assert verify(analysis(headline="적재 41.6건"), SOURCES, CONTEXT)["ok"] is True
    assert verify(analysis(headline="체류 SLA의 1.3배"), SOURCES, CONTEXT)["ok"] is True      # 1.25를 한 자리로
    assert verify(analysis(headline="적재 41.2건"), SOURCES, CONTEXT)["ok"] is False
    assert verify(analysis(headline="적재 42.0건"), SOURCES, CONTEXT)["ok"] is False          # 소수로 썼으면 내림 · 정수 반올림 불가


def test_verify_time_and_plain_number_are_separate():
    """16:00(=960분)이 입력에 있어도 '960건'은 모르는 숫자다. 반대도 같다."""
    facts = verify(analysis(headline="대기 960건"), SOURCES, CONTEXT)
    assert [u["token"] for u in facts["unknownNumbers"]] == ["960건"]
    sources = {"congestion": {"total": 990}}
    base = {"findings": [], "actions": [], "requests": [], "caveats": []}
    assert verify({**base, "headline": "16:30 정체"}, sources, {})["ok"] is False


def test_verify_names_and_flight_numbers_are_not_numbers():
    a = analysis(headline="T2 · T1 인도장 동 KE123 · KE0703 · 7C1104 수령 집중")
    assert verify(a, SOURCES, CONTEXT)["ok"] is True


def test_verify_cluster_names_from_context_are_not_numbers():
    context = {**CONTEXT, "clusters": [*CONTEXT["clusters"], {"id": "g3", "name": "제3 인도장", "stage": "인도장 대기", "sla": 77}]}
    sources = {"congestion": {"clusters": []}}
    base = {"findings": [], "actions": [], "requests": [], "caveats": []}
    assert verify({**base, "headline": "제3 인도장 정체"}, sources, context)["ok"] is True
    assert verify({**base, "headline": "제4 인도장 정체"}, sources, context)["ok"] is False


def test_verify_target_wait_is_not_checked():
    sources = {"congestion": {"clusters": []}}
    base = {"findings": [], "actions": [], "requests": [], "caveats": []}
    assert verify({**base, "headline": "목표 대기 10분 초과"}, sources, {"targetWaitMin": 10})["ok"] is True
    assert verify({**base, "headline": "목표 대기 15분 초과"}, sources, {"targetWaitMin": 10})["ok"] is False


def test_verify_empty_analysis_is_ok():
    a = {"headline": "특이사항 없음", "findings": [], "actions": [], "requests": [], "caveats": []}
    assert verify(a, SOURCES, CONTEXT) == {"facts": [], "evidenceMismatch": [], "unknownNumbers": [], "ok": True}


def test_verify_survives_malformed_analysis():
    """형식 검사는 check_output의 일이다. 여기서는 죽지 않고, 읽을 수 없는 근거는 불일치로 둔다."""
    a = {"headline": 3, "findings": [{"evidence": ["x", {"source": "signals"}]}, "y"], "actions": "z"}
    facts = verify(a, SOURCES, CONTEXT)
    assert facts["ok"] is False
    assert [m["where"] for m in facts["evidenceMismatch"]] == ["findings[0].evidence[0]", "findings[0].evidence[1]"]


# ── verify_report ────────────────────────────────────────


def test_verify_report_known_numbers_pass():
    report = {"gate": ["T1 동편 16:00 대기 24분 예상(추정)", "창구 6개 운영 권고"], "hq": ["통물→T1 배차 간격 47분(추정)"], "source": "agents", "runId": RUN_ID}
    assert verify_report(report, SOURCES, CONTEXT) == {"unknownNumbers": [], "ok": True}


def test_verify_report_new_number_fails():
    report = {"gate": ["T1 동편 16:00 대기 24분 예상(추정)", "창구 9개 운영 권고"], "hq": ["배차 간격 47분(추정)", "VOC 31건"], "source": "agents", "runId": RUN_ID}
    result = verify_report(report, SOURCES, CONTEXT)
    assert result["ok"] is False
    assert result["unknownNumbers"] == [
        {"where": "gate[1]", "token": "9개", "value": 9},
        {"where": "hq[1]", "token": "31건", "value": 31},
    ]


def test_verify_report_ignores_run_id():
    report = {"gate": ["특이사항 없음"], "hq": [], "source": "agents", "runId": RUN_ID}
    assert verify_report(report, SOURCES, CONTEXT)["ok"] is True


# ── 명령줄 ───────────────────────────────────────────────

# feed.json 값에 맞춘 분석 (dispatch t2g1: 최근 42 · 평시 20, T1E 16:00: 대기 22 · 창구 5)
RUN_ANALYSIS = {
    "headline": "통물→T1 배차 간격 확대(추정)로 T1 동편 16:00 대기 22분 예고",
    "findings": [
        {
            "clusterId": "t2g1",
            "kind": "current",
            "cause": "보세운송 배차 간격 확대(추정)",
            "confidence": 0.7,
            "evidence": [
                {"source": "signals", "path": "dispatch.t2g1.recentMedianIntervalMin", "value": 42, "text": "배차 간격 최근 42분 (추정)"},
                {"source": "congestion", "path": "clusters[id=t2g1].ratio", "value": 1.5, "text": "체류 SLA의 1.5배"},
                {"source": "forecast", "path": "gates.T1E.today[start=2026-12-14T16:00:00+09:00].waitMin", "value": 22, "text": "16:00 예상 대기 22분 (추정)"},
                {"source": "voc.classified", "path": "byCluster[clusterId=gT1E].count", "value": 3, "text": "T1 인도장 동 VOC 3건"},
            ],
            "alternatives": [],
        }
    ],
    "actions": [{"owner": "gate", "gate": "T1E", "text": "16:00부터 창구 5개 운영", "basis": "forecast.gates.T1E.peak"}],
    "requests": [{"to": "물류센터", "text": "통물→T1 배차 간격 확인 요청"}],
    "caveats": [],
}
RUN_VOC = {
    "items": [],
    "byCluster": [{"clusterId": "gT1E", "count": 3, "high": 0, "types": {"wait": 3}, "samples": []}],
    "unmapped": 0,
}


@pytest.fixture()
def run_dir(tmp_path: Path) -> Path:
    """①~⑤가 끝난 실행 폴더."""
    d = tmp_path / "runs" / RUN_ID
    export_inputs.split_feed(json.loads(FIXTURE.read_text(encoding="utf-8")), d, RUN_ID)
    write(d / "04-voc-classify" / "out" / "voc.classified.json", RUN_VOC)
    write(d / "05-root-cause" / "out" / "analysis.json", RUN_ANALYSIS)
    return d


FACTS_PATH = Path("06-verify-report") / "out" / "facts.json"


def test_cli_writes_facts_and_exits_zero(run_dir, capsys):
    assert verify_numbers.main([str(run_dir)]) == 0
    facts = read(run_dir / FACTS_PATH)
    assert facts["ok"] is True
    assert [f["value"] for f in facts["facts"]] == [42, 1.5, 22, 3]
    assert check_output.check_file("facts", run_dir / FACTS_PATH) == []
    assert capsys.readouterr().out == ""


def test_cli_exit_one_when_not_ok(run_dir, capsys):
    bad = copy.deepcopy(RUN_ANALYSIS)
    bad["headline"] = "T1 동편 대기 53분 예고"   # feed.json에는 50이 있다 (pickups). 53은 없다
    bad["findings"][0]["evidence"][0]["value"] = 47
    write(run_dir / "05-root-cause" / "out" / "analysis.json", bad)
    assert verify_numbers.main([str(run_dir)]) == 1
    facts = read(run_dir / FACTS_PATH)
    assert facts["ok"] is False
    assert facts["unknownNumbers"] == [{"where": "headline", "token": "53분", "value": 53}]
    assert facts["evidenceMismatch"][0]["actual"] == 42
    out = capsys.readouterr().out
    assert "headline" in out and "53분" in out and "findings[0].evidence[0]" in out


def test_cli_facts_reach_the_next_parts(run_dir, repo_root):
    """뒤 부분(문구 검증 · 보고 문장)이 facts.json을 받을 수 있고, 접근 점검에 걸리지 않는다."""
    p = load_pipeline(repo_root / "agents" / "pipeline.json")
    assert verify_numbers.main([str(run_dir)]) == 0
    assert workdir.audit(run_dir, p) == []
    in_dir = workdir.prepare_inputs(run_dir, "06-verify-report", p, part="claim-verify")
    assert read(in_dir / "facts.json") == read(run_dir / FACTS_PATH)


def test_cli_missing_input_fails_without_writing_facts(run_dir, capsys):
    (run_dir / "05-root-cause" / "out" / "analysis.json").unlink()
    assert verify_numbers.main([str(run_dir)]) == 1
    assert not (run_dir / FACTS_PATH).exists()
    assert capsys.readouterr().out.strip() != ""


def test_cli_stale_facts_are_removed_when_inputs_cannot_be_read(run_dir):
    """직전 시도의 facts.json(ok)이 남아 뒤 부분으로 넘어가면 안 된다."""
    assert verify_numbers.main([str(run_dir)]) == 0
    (run_dir / "05-root-cause" / "out" / "analysis.json").write_text("{", encoding="utf-8")
    assert verify_numbers.main([str(run_dir)]) == 1
    assert not (run_dir / FACTS_PATH).exists()


def test_cli_report_mode(run_dir, capsys):
    assert verify_numbers.main([str(run_dir)]) == 0
    before = (run_dir / FACTS_PATH).read_text(encoding="utf-8")
    report = {"gate": ["T1 동편 16:00 대기 22분 예상(추정)", "창구 5개 운영 권고"], "hq": ["통물→T1 배차 간격 42분(추정)"], "source": "agents", "runId": RUN_ID}
    write(run_dir / "06-verify-report" / "out" / "report.json", report)
    assert verify_numbers.main([str(run_dir), "--report"]) == 0

    report["gate"][1] = "창구 45개 운영 권고"
    write(run_dir / "06-verify-report" / "out" / "report.json", report)
    capsys.readouterr()
    assert verify_numbers.main([str(run_dir), "--report"]) == 1
    out = capsys.readouterr().out
    assert "gate[1]" in out and "45개" in out
    assert (run_dir / FACTS_PATH).read_text(encoding="utf-8") == before   # 재확인은 facts.json을 건드리지 않는다


def test_cli_report_mode_without_report_fails(run_dir):
    assert verify_numbers.main([str(run_dir), "--report"]) == 1


def test_cli_usage_error():
    with pytest.raises(SystemExit) as e:
        verify_numbers.main([])
    assert e.value.code == 2


# ── 예측 범위(horizonMin)를 시간으로 옮긴 값 ─────────────────

HORIZON_SOURCES = {**SOURCES, "forecast": {**FORECAST, "horizonMin": 180}}   # 180분 = 3시간


def test_fixed_sentence_three_hours_is_known_from_horizon():
    """고정 문장 '앞으로 3시간 특이사항 없음': 3은 forecast.horizonMin 180을 시간으로 옮긴 값이다."""
    report = {"gate": ["앞으로 3시간 특이사항 없음"], "hq": ["전 구간 원활, 예고 없음"], "source": "agents", "runId": RUN_ID}
    assert verify_report(report, HORIZON_SOURCES, CONTEXT) == {"unknownNumbers": [], "ok": True}
    # 분석 문장에서도 같다
    assert verify(analysis(headline="앞으로 3시간 안에 T1 동편 대기 예고"), HORIZON_SOURCES, CONTEXT)["unknownNumbers"] == []


def test_three_hours_is_unknown_without_horizon():
    """예측이 없거나 horizonMin이 없으면 3시간은 근거 없는 숫자다."""
    report = {"gate": ["앞으로 3시간 특이사항 없음"], "hq": [], "source": "agents", "runId": RUN_ID}
    expected = [{"where": "gate[0]", "token": "3시간", "value": 3}]
    context = {"clusters": []}
    no_horizon = {"forecast": {"available": True, "gates": [{"gate": "T1E", "counters": 5}]}}
    assert verify_report(report, no_horizon, context)["unknownNumbers"] == expected
    unavailable = {"forecast": {"available": False, "reason": "예측 없음"}}
    assert verify_report(report, unavailable, context)["unknownNumbers"] == expected


def test_horizon_hours_only_for_that_value_and_unit():
    """180 → 3시간 말고 다른 환산은 인정하지 않는다."""
    sources = {**HORIZON_SOURCES, "forecast": {"available": True, "horizonMin": 180, "gates": []}, "congestion": {}, "signals": {}, "voc.classified": {}}
    context = {**CONTEXT, "thresholds": {}, "targetWaitMin": 10, "clusters": []}

    def unknown(line: str) -> list[str]:
        report = {"gate": [line], "hq": []}
        return [u["token"] for u in verify_report(report, sources, context)["unknownNumbers"]]

    assert unknown("앞으로 3시간 특이사항 없음") == []
    assert unknown("앞으로 2시간 특이사항 없음") == ["2시간"]      # 다른 시간
    assert unknown("창구 3개 운영") == ["3개"]                    # 단위가 시간이 아닌 3
    assert unknown("대기 3분") == ["3분"]
    assert unknown("3시 이후 원활") == ["3시"]                    # 시각 3시(03:00)는 시간 길이가 아니다
    assert unknown("앞으로 180분 특이사항 없음") == []            # 입력 값 그대로는 원래 아는 수


def test_horizon_half_hours():
    sources = {"forecast": {"available": True, "horizonMin": 150, "gates": []}}
    context = {"clusters": []}
    assert verify_report({"gate": ["앞으로 2.5시간 특이사항 없음"], "hq": []}, sources, context)["ok"] is True
    assert verify_report({"gate": ["앞으로 3시간 특이사항 없음"], "hq": []}, sources, context)["ok"] is False


def test_known_numbers_does_not_gain_converted_values():
    """환산 값은 '시간' 단위 문장에만 쓰인다. 아는 수 집합에는 넣지 않는다 (창구 3개 같은 문장이 통과하지 않게)."""
    sources = {"forecast": {"available": True, "horizonMin": 180, "gates": []}}
    assert known_numbers(sources, {"clusters": []}) == {180.0}


def test_lookup_bucket_start_not_on_the_hour():
    """구간 시작은 정각이 아니라 기준 시각부터 30분씩이다 (15:20, 15:50 …)."""
    forecast = {"gates": [{"gate": "T1E", "today": [
        {"start": "2026-12-14T15:20:00+09:00", "waitMin": 14},
        {"start": "2026-12-14T15:50:00+09:00", "waitMin": 22},
    ]}]}
    assert lookup(forecast, "gates.T1E.today[start=2026-12-14T15:50:00+09:00].waitMin") == 22
    result = verify_report({"gate": ["15:50 예상 대기 22분(추정)"], "hq": []}, {"forecast": forecast}, {"clusters": []})
    assert result["ok"] is True
    assert verify_report({"gate": ["16:00 예상 대기 22분(추정)"], "hq": []}, {"forecast": forecast}, {"clusters": []})["ok"] is False
