"""에이전트 출력 파일의 형식 검사 (정답이 정해진 검사이므로 스크립트, 표준 라이브러리만).

형식은 `agents/0N-*/GUIDE.md`의 "출력" 절을 따른다. 수치가 맞는지는 여기서 보지 않는다
(그것은 `verify_numbers.py`의 일이다). 여기서는 모양, 허용된 값, 출력 안의 집계 정합성만 본다.

명령줄:
    python3 scripts/agents/check_output.py <종류> <파일> [--context <shared/context.json>] [--ref <다른 출력 파일>]
문제가 있으면 문제 목록을 한 줄씩 출력하고 종료 코드 1, 없으면 아무것도 출력하지 않고 0.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from pathlib import Path
from typing import Any, Callable

LEVELS = ("ok", "warn", "jam")
VOC_TYPES = ("wait", "not_arrived", "missed", "guide", "staff", "other")
SEVERITIES = ("high", "mid", "low")
FINDING_KINDS = ("current", "forecast")
# ⑤ 원인 분석이 근거로 인용할 수 있는 입력 (pipeline.json의 05-root-cause reads)
EVIDENCE_SOURCES = ("congestion", "signals", "forecast", "voc.classified")
VOC_MASKED_FIELDS = ("id", "receivedAt", "channel", "type", "text")
VOC_ID = re.compile(r"v\d{3,}")
HEADLINE_MAX = 60
VOC_EVIDENCE_MAX = 20
SAMPLES_MAX = 3
GATE_LINES_MAX = 3
HQ_LINES_MAX = 5
# 빌번호 · VOC 번호 · 원문처럼 ① 밖으로 나가면 안 되는 값의 필드 이름 (대소문자 · 밑줄 무시)
FORBIDDEN_KEYS = ("billno", "billnos", "vocno", "vocid", "raw", "rawtext", "original", "originaltext", "passport", "phone", "email", "customer", "customerid")

DEFAULT_CLUSTERS = Path(__file__).resolve().parents[2] / "agents" / "shared" / "clusters.json"


# ── 작은 도구 ─────────────────────────────────────────────


def _num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def _count(x: Any) -> bool:
    return isinstance(x, int) and not isinstance(x, bool) and x >= 0


def _text(x: Any) -> bool:
    return isinstance(x, str) and x.strip() != ""


def _show(x: Any) -> str:
    return json.dumps(x, ensure_ascii=False)


class _Out:
    """문제 목록을 모으는 도구. 검사 함수가 True를 돌려주면 그 값은 이어서 써도 된다."""

    def __init__(self) -> None:
        self.problems: list[str] = []

    def add(self, where: str, message: str) -> None:
        self.problems.append(f"{where}: {message}")

    def obj(self, where: str, x: Any) -> bool:
        if isinstance(x, dict):
            return True
        self.add(where, "객체여야 한다")
        return False

    def arr(self, where: str, x: Any) -> bool:
        if isinstance(x, list):
            return True
        self.add(where, "목록이어야 한다")
        return False

    def need(self, where: str, d: dict, key: str, ok: Callable[[Any], bool], what: str) -> bool:
        """d[key]가 있고 조건에 맞는지. 문제 위치는 '{where}.{key}'로 적는다."""
        path = f"{where}.{key}" if where else key
        if key not in d:
            self.add(path, "항목이 없다")
            return False
        if not ok(d[key]):
            self.add(path, f"{what} (지금 값: {_show(d[key])})")
            return False
        return True

    def num(self, where: str, d: dict, key: str, *, nullable: bool = False) -> bool:
        return self.need(where, d, key, lambda v: _num(v) or (nullable and v is None), "수여야 한다" + (" (없으면 null)" if nullable else ""))

    def count(self, where: str, d: dict, key: str) -> bool:
        return self.need(where, d, key, _count, "0 이상의 정수여야 한다")

    def text(self, where: str, d: dict, key: str) -> bool:
        return self.need(where, d, key, _text, "비어 있지 않은 문자열이어야 한다")

    def flag(self, where: str, d: dict, key: str) -> bool:
        return self.need(where, d, key, lambda v: isinstance(v, bool), "true 또는 false여야 한다")

    def one_of(self, where: str, d: dict, key: str, allowed: tuple[str, ...]) -> bool:
        return self.need(where, d, key, lambda v: isinstance(v, str) and v in allowed, "다음 중 하나여야 한다: " + " · ".join(allowed))

    def unit(self, where: str, d: dict, key: str) -> bool:
        return self.need(where, d, key, lambda v: _num(v) and 0 <= v <= 1, "0~1 사이의 수여야 한다")

    def cluster(self, where: str, d: dict, key: str, ids: set[str], *, nullable: bool = False) -> bool:
        return self.need(
            where, d, key,
            lambda v: (isinstance(v, str) and v in ids) or (nullable and v is None),
            "구간 id여야 한다" + (" (단서가 없으면 null)" if nullable else ""),
        )

    def texts(self, where: str, d: dict, key: str) -> bool:
        return self.need(where, d, key, lambda v: isinstance(v, list) and all(_text(s) for s in v), "문자열 목록이어야 한다")


def _forbidden_keys(out: _Out, where: str, x: Any) -> None:
    """빌번호 · 원문 등을 담는 필드가 어디에도 없는지 (값이 아니라 필드 이름으로 본다)."""
    if isinstance(x, dict):
        for key, value in x.items():
            path = f"{where}.{key}" if where else str(key)
            if re.sub(r"[^a-z]", "", str(key).lower()) in FORBIDDEN_KEYS:
                out.add(path, "빌번호 · 원문 · 고객 식별 값을 담는 필드는 쓸 수 없다")
            _forbidden_keys(out, path, value)
    elif isinstance(x, list):
        for i, value in enumerate(x):
            _forbidden_keys(out, f"{where}[{i}]", value)


def _entries(out: _Out, where: str, x: Any, key_field: str) -> list[tuple[str, dict]]:
    """{키: 객체} 또는 [객체(key_field 포함)] 두 형태를 모두 받아 (위치, 객체) 목록으로 만든다."""
    result: list[tuple[str, dict]] = []
    if isinstance(x, dict):
        for key, value in x.items():
            if out.obj(f"{where}.{key}", value):
                result.append((f"{where}.{key}", {key_field: key, **value}))
    elif isinstance(x, list):
        for i, value in enumerate(x):
            if out.obj(f"{where}[{i}]", value):
                result.append((f"{where}[{i}]", value))
    else:
        out.add(where, "객체 또는 목록이어야 한다")
    return result


# ── 종류별 검사 ───────────────────────────────────────────


def _context(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.obj("context", d):
        return
    out.text("", d, "runId")
    out.text("", d, "asOf")
    out.flag("", d, "stale")
    out.num("", d, "targetWaitMin")
    if out.need("", d, "thresholds", lambda v: isinstance(v, dict), "객체여야 한다"):
        out.num("thresholds", d["thresholds"], "warn")
        out.num("thresholds", d["thresholds"], "jam")
    if out.need("", d, "clusters", lambda v: isinstance(v, list) and len(v) > 0, "비어 있지 않은 목록이어야 한다"):
        for i, c in enumerate(d["clusters"]):
            w = f"clusters[{i}]"
            if out.obj(w, c):
                out.cluster(w, c, "id", ids)
                out.text(w, c, "name")
                out.text(w, c, "stage")
                out.num(w, c, "sla")


def _bills_summary(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.obj("bills.summary", d):
        return
    _forbidden_keys(out, "", d)
    if out.need("", d, "stages", lambda v: isinstance(v, list), "목록이어야 한다"):
        for i, s in enumerate(d["stages"]):
            w = f"stages[{i}]"
            if out.obj(w, s):
                out.text(w, s, "stage")
                out.text(w, s, "name")
                out.count(w, s, "count")
    if out.need("", d, "clusters", lambda v: isinstance(v, list), "목록이어야 한다"):
        for i, c in enumerate(d["clusters"]):
            w = f"clusters[{i}]"
            if out.obj(w, c):
                out.cluster(w, c, "id", ids)
                out.count(w, c, "count")


def _voc_masked(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.arr("voc.masked", d):
        return
    seen: set[str] = set()
    for i, v in enumerate(d):
        w = f"[{i}]"
        if not out.obj(w, v):
            continue
        for key in v:
            if key not in VOC_MASKED_FIELDS:
                out.add(f"{w}.{key}", "허용되지 않은 필드 (id · receivedAt · channel · type · text만 쓴다. 원문 · 빌번호 금지)")
        if out.need(w, v, "id", lambda x: isinstance(x, str) and VOC_ID.fullmatch(x) is not None, "실행 안의 순번 'v001' 형식이어야 한다"):
            if v["id"] in seen:
                out.add(f"{w}.id", f"'{v['id']}' 중복")
            seen.add(v["id"])
        out.text(w, v, "receivedAt")
        out.text(w, v, "channel")
        out.text(w, v, "type")
        out.need(w, v, "text", lambda x: isinstance(x, str), "문자열(가린 본문)이어야 한다")


def _congestion(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.obj("congestion", d):
        return
    if out.need("", d, "clusters", lambda v: isinstance(v, list), "목록이어야 한다"):
        seen: set[str] = set()
        for i, c in enumerate(d["clusters"]):
            w = f"clusters[{i}]"
            if not out.obj(w, c):
                continue
            if out.cluster(w, c, "id", ids):
                if c["id"] in seen:
                    out.add(f"{w}.id", f"'{c['id']}' 중복")
                seen.add(c["id"])
            out.text(w, c, "name")
            out.text(w, c, "stage")
            out.count(w, c, "count")
            out.num(w, c, "avgDwellMin")
            out.num(w, c, "sla")
            out.num(w, c, "ratio")
            out.one_of(w, c, "level", LEVELS)
            out.need(w, c, "trend", lambda v: isinstance(v, list), "목록이어야 한다")
            out.num(w, c, "baselineRatio", nullable=True)   # 평시 값이 없으면 null (0으로 채우지 않는다)
    if out.need("", d, "stages", lambda v: isinstance(v, list), "목록이어야 한다 (단계별 요약)"):
        for i, s in enumerate(d["stages"]):
            w = f"stages[{i}]"
            if out.obj(w, s):
                out.text(w, s, "stage")
                out.count(w, s, "count")
                out.one_of(w, s, "level", LEVELS)
    out.count("", d, "departureRiskTotal")


def _signals(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.obj("signals", d):
        return
    if "dispatch" not in d:
        out.add("dispatch", "항목이 없다")
    else:
        for w, s in _entries(out, "dispatch", d["dispatch"], "clusterId"):
            out.cluster(w, s, "clusterId", ids)
            for key in ("recentMedianIntervalMin", "baselineMedianIntervalMin", "recentAvgLoad", "baselineAvgLoad"):
                out.num(w, s, key, nullable=True)
            out.count(w, s, "waitingNow")
            # 배차 간격 · 적재량은 인도장 도착 묶음에서 추정한 값이다. 추정임을 반드시 표시한다.
            out.need(w, s, "estimated", lambda v: v is True, "추정값이므로 true여야 한다")
    if out.need("", d, "processTime", lambda v: isinstance(v, list), "목록이어야 한다"):
        for i, s in enumerate(d["processTime"]):
            w = f"processTime[{i}]"
            if out.obj(w, s):
                out.text(w, s, "stateId")
                out.text(w, s, "name")
                out.num(w, s, "recentAvgMin")
                out.num(w, s, "baselineAvgMin", nullable=True)
                out.num(w, s, "ratio", nullable=True)
                out.count(w, s, "completed")


def _forecast(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.obj("forecast", d):
        return
    if d.get("available") is False:
        out.text("", d, "reason")
        extra = sorted(k for k in d if k not in ("available", "reason"))
        if extra:
            out.add("forecast", f"available: false면 reason만 쓴다 (다른 항목: {', '.join(extra)})")
        return
    if "available" in d and d["available"] is not True:
        out.add("available", f"true 또는 false여야 한다 (지금 값: {_show(d['available'])})")
    # 예측은 추정이다. 확신 정도를 정할 때 쓰는 항목은 빠지면 안 된다.
    out.text("", d, "leadSource")
    out.flag("", d, "flightsMissing")
    if "accuracy" not in d:
        out.add("accuracy", "항목이 없다 (정확도가 아직 없으면 null)")
    elif d["accuracy"] is not None and not isinstance(d["accuracy"], dict):
        out.add("accuracy", "객체 또는 null이어야 한다")
    if "gates" not in d:
        out.add("gates", "항목이 없다")
        return
    for w, g in _entries(out, "gates", d["gates"], "gate"):
        out.text(w, g, "gate")
        out.cluster(w, g, "clusterId", ids)
        out.num(w, g, "counters")
        out.num(w, g, "perCounterPerHour")
        if out.need(w, g, "today", lambda v: isinstance(v, list), "목록이어야 한다 (30분 단위 구간)"):
            for i, b in enumerate(g["today"]):
                bw = f"{w}.today[{i}]"
                if out.obj(bw, b):
                    out.text(bw, b, "start")
                    for key in ("arrivals", "pickups", "backlog", "waitMin", "requiredCounters"):
                        out.num(bw, b, key)
                    out.one_of(bw, b, "level", LEVELS)
        if "peak" not in g:
            out.add(f"{w}.peak", "항목이 없다 (전부 원활이면 null)")
        elif g["peak"] is not None:
            if out.obj(f"{w}.peak", g["peak"]):
                out.text(f"{w}.peak", g["peak"], "start")
                out.num(f"{w}.peak", g["peak"], "waitMin")
                out.num(f"{w}.peak", g["peak"], "requiredCounters")
                out.one_of(f"{w}.peak", g["peak"], "level", LEVELS)
        if out.need(w, g, "drivers", lambda v: isinstance(v, list), "목록이어야 한다"):
            for i, drv in enumerate(g["drivers"]):
                dw = f"{w}.drivers[{i}]"
                if out.obj(dw, drv):
                    out.text(dw, drv, "flightNo")
                    out.text(dw, drv, "depTime")
                    # 서버의 추정 기댓값이라 소수일 수 있다 (지금 기다리는 건수 + 예측 범위 안 수요)
                    out.need(dw, drv, "count", lambda v: _num(v) and v >= 0, "0 이상의 수여야 한다")
                    out.flag(dw, drv, "delayed")


def _voc_classified(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.obj("voc.classified", d):
        return
    ok_items = out.need("", d, "items", lambda v: isinstance(v, list), "목록이어야 한다")
    items: list[dict] = []
    if ok_items:
        for i, it in enumerate(d["items"]):
            w = f"items[{i}]"
            if not out.obj(w, it):
                continue
            items.append(it)
            out.need(w, it, "id", lambda x: isinstance(x, str) and VOC_ID.fullmatch(x) is not None, "입력 VOC의 id('v001' 형식)여야 한다")
            out.one_of(w, it, "type", VOC_TYPES)
            out.cluster(w, it, "clusterId", ids, nullable=True)
            out.one_of(w, it, "severity", SEVERITIES)
            out.unit(w, it, "confidence")
            out.need(w, it, "evidence", lambda x: isinstance(x, str) and len(x) <= VOC_EVIDENCE_MAX, f"본문 구절 인용, {VOC_EVIDENCE_MAX}자 이내여야 한다")

    # 모든 입력 VOC가 items에 정확히 한 번
    counts: dict[str, int] = {}
    for it in items:
        if isinstance(it.get("id"), str):
            counts[it["id"]] = counts.get(it["id"], 0) + 1
    for vid, n in counts.items():
        if n > 1:
            out.add("items", f"id '{vid}'가 {n}번 나온다 (한 번씩만 있어야 한다)")
    masked = refs.get("voc.masked")
    if masked is not None and ok_items:
        if not isinstance(masked, list):
            out.add("refs[voc.masked]", "목록이어야 한다")
        else:
            input_ids = [v.get("id") for v in masked if isinstance(v, dict)]
            for vid in input_ids:
                if vid not in counts:
                    out.add("items", f"입력 VOC '{vid}'가 없다 (빠뜨리면 안 된다)")
            known = set(input_ids)
            for vid in counts:
                if vid not in known:
                    out.add("items", f"입력에 없는 id '{vid}' (만들어 내면 안 된다)")

    # items를 구간별로 집계한 값 (구간이 유효한 항목만)
    agg: dict[str, dict[str, Any]] = {}
    unmapped = 0
    for it in items:
        cid = it.get("clusterId")
        if cid is None:
            unmapped += 1
            continue
        if not isinstance(cid, str):
            continue
        a = agg.setdefault(cid, {"count": 0, "high": 0, "types": {}, "ids": set()})
        a["count"] += 1
        if it.get("severity") == "high":
            a["high"] += 1
        if isinstance(it.get("type"), str):
            a["types"][it["type"]] = a["types"].get(it["type"], 0) + 1
        if isinstance(it.get("id"), str):
            a["ids"].add(it["id"])

    if out.need("", d, "byCluster", lambda v: isinstance(v, list), "목록이어야 한다") and ok_items:
        listed: set[str] = set()
        for i, b in enumerate(d["byCluster"]):
            w = f"byCluster[{i}]"
            if not out.obj(w, b):
                continue
            if not out.cluster(w, b, "clusterId", ids):
                continue
            cid = b["clusterId"]
            w = f"byCluster[{i}]({cid})"
            if cid in listed:
                out.add(w, "구간 중복")
                continue
            listed.add(cid)
            a = agg.get(cid, {"count": 0, "high": 0, "types": {}, "ids": set()})
            if out.count(w, b, "count") and b["count"] != a["count"]:
                out.add(f"{w}.count", f"count {b['count']} ≠ items {a['count']}")
            if out.count(w, b, "high") and b["high"] != a["high"]:
                out.add(f"{w}.high", f"high {b['high']} ≠ items {a['high']}")
            if out.need(w, b, "types", lambda v: isinstance(v, dict), "유형별 건수 객체여야 한다"):
                given = {k: v for k, v in b["types"].items() if v != 0}
                if given != a["types"]:
                    out.add(f"{w}.types", f"types {_show(b['types'])} ≠ items {_show(a['types'])}")
            if out.need(w, b, "samples", lambda v: isinstance(v, list), "VOC id 목록이어야 한다"):
                if len(b["samples"]) > SAMPLES_MAX:
                    out.add(f"{w}.samples", f"{len(b['samples'])}개 — 최대 {SAMPLES_MAX}개")
                if len(set(map(str, b["samples"]))) != len(b["samples"]):
                    out.add(f"{w}.samples", "같은 id가 두 번 있다")
                for s in b["samples"]:
                    if s not in a["ids"]:
                        out.add(f"{w}.samples", f"'{s}'는 이 구간으로 분류된 VOC가 아니다")
        for cid in agg:
            if cid in ids and cid not in listed:
                out.add("byCluster", f"items에 있는 구간 '{cid}'가 byCluster에 없다")

    if out.count("", d, "unmapped") and ok_items and d["unmapped"] != unmapped:
        out.add("unmapped", f"unmapped {d['unmapped']} ≠ items의 clusterId null {unmapped}건")


def _analysis(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.obj("analysis", d):
        return
    if out.text("", d, "headline") and len(d["headline"]) > HEADLINE_MAX:
        out.add("headline", f"{len(d['headline'])}자 — {HEADLINE_MAX}자 이내여야 한다")
    if out.need("", d, "findings", lambda v: isinstance(v, list), "목록이어야 한다"):
        for i, f in enumerate(d["findings"]):
            w = f"findings[{i}]"
            if not out.obj(w, f):
                continue
            out.cluster(w, f, "clusterId", ids)
            out.one_of(w, f, "kind", FINDING_KINDS)
            out.text(w, f, "cause")
            out.unit(w, f, "confidence")
            if out.need(w, f, "evidence", lambda v: isinstance(v, list), "목록이어야 한다"):
                for j, e in enumerate(f["evidence"]):
                    ew = f"{w}.evidence[{j}]"
                    if not out.obj(ew, e):
                        continue
                    out.one_of(ew, e, "source", EVIDENCE_SOURCES)
                    out.text(ew, e, "path")
                    if "value" not in e:
                        out.add(f"{ew}.value", "항목이 없다 (입력 파일의 값을 그대로 옮긴다)")
                    if "text" in e and not isinstance(e["text"], str):
                        out.add(f"{ew}.text", "문자열이어야 한다")
            if "alternatives" in f:
                out.texts(w, f, "alternatives")
    if out.need("", d, "actions", lambda v: isinstance(v, list), "목록이어야 한다"):
        for i, a in enumerate(d["actions"]):
            w = f"actions[{i}]"
            if out.obj(w, a):
                # 인도장 관리자가 할 수 있는 조치만 actions에 둔다. 그 밖은 requests다.
                out.need(w, a, "owner", lambda v: v == "gate", "'gate'여야 한다 (그 밖의 조치는 requests에 쓴다)")
                out.text(w, a, "text")
    if out.need("", d, "requests", lambda v: isinstance(v, list), "목록이어야 한다"):
        for i, r in enumerate(d["requests"]):
            w = f"requests[{i}]"
            if out.obj(w, r):
                out.text(w, r, "to")
                out.text(w, r, "text")
    out.texts("", d, "caveats")


def _facts(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.obj("facts", d):
        return
    lists_ok = True
    if out.need("", d, "facts", lambda v: isinstance(v, list), "목록이어야 한다"):
        for i, f in enumerate(d["facts"]):
            w = f"facts[{i}]"
            if out.obj(w, f):
                out.text(w, f, "source")
                out.text(w, f, "path")
                if "value" not in f:
                    out.add(f"{w}.value", "항목이 없다")
    for key in ("evidenceMismatch", "unknownNumbers"):
        if not out.need("", d, key, lambda v: isinstance(v, list) and all(isinstance(x, dict) for x in v), "객체 목록이어야 한다"):
            lists_ok = False
    if out.flag("", d, "ok") and lists_ok:
        clean = not d["evidenceMismatch"] and not d["unknownNumbers"]
        if d["ok"] != clean:
            out.add("ok", "불일치(evidenceMismatch)와 확인하지 못한 숫자(unknownNumbers)가 모두 없을 때만 true여야 한다")


def _verdict(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.obj("verdict", d):
        return
    passed = out.flag("", d, "pass")
    if "issues" not in d:
        if passed and d["pass"] is False:
            out.add("issues", "pass가 false면 issues가 1개 이상 있어야 한다")
        return
    if not out.need("", d, "issues", lambda v: isinstance(v, list), "목록이어야 한다"):
        return
    for i, issue in enumerate(d["issues"]):
        w = f"issues[{i}]"
        if out.obj(w, issue):
            out.text(w, issue, "where")
            out.text(w, issue, "problem")
            out.text(w, issue, "fix")
    if passed and d["pass"] is False and not d["issues"]:
        out.add("issues", "pass가 false면 issues가 1개 이상 있어야 한다")


def _report(out: _Out, d: Any, ids: set[str], refs: dict) -> None:
    if not out.obj("report", d):
        return
    for key, limit, minimum in (("gate", GATE_LINES_MAX, 1), ("hq", HQ_LINES_MAX, 0)):
        if not out.need("", d, key, lambda v: isinstance(v, list), "문장 목록이어야 한다"):
            continue
        lines = d[key]
        if len(lines) > limit:
            out.add(key, f"{len(lines)}줄 — {limit}줄 이내여야 한다")
        if len(lines) < minimum:
            out.add(key, f"{minimum}줄 이상이어야 한다")
        for i, line in enumerate(lines):
            if not _text(line):
                out.add(f"{key}[{i}]", "비어 있지 않은 문자열이어야 한다")
            elif "\n" in line.strip():
                out.add(f"{key}[{i}]", "한 항목에 한 줄만 쓴다 (줄바꿈 금지)")
    out.need("", d, "source", lambda v: v == "agents", "'agents'여야 한다")
    if out.text("", d, "runId"):
        ctx = refs.get("context")
        if isinstance(ctx, dict) and "runId" in ctx and ctx["runId"] != d["runId"]:
            out.add("runId", f"context.json의 runId({_show(ctx['runId'])})와 다르다")


_CHECKS: dict[str, Callable[[_Out, Any, set[str], dict], None]] = {
    "context": _context,
    "bills.summary": _bills_summary,
    "voc.masked": _voc_masked,
    "congestion": _congestion,
    "signals": _signals,
    "forecast": _forecast,
    "voc.classified": _voc_classified,
    "analysis": _analysis,
    "facts": _facts,
    "verdict": _verdict,
    "report": _report,
}
KINDS: tuple[str, ...] = tuple(_CHECKS)


# ── 공개 함수 ─────────────────────────────────────────────


def check(kind: str, data: Any, *, cluster_ids: set[str], refs: dict[str, Any] | None = None) -> list[str]:
    """출력 하나의 문제 목록을 돌려준다. 비어 있으면 정상.

    refs: 함께 대조할 다른 출력. 키는 종류 이름 ('voc.masked': voc.classified의 id 대조, 'context': report의 runId 대조).
    """
    fn = _CHECKS.get(kind)
    if fn is None:
        return [f"알 수 없는 종류 '{kind}' (가능: {', '.join(KINDS)})"]
    out = _Out()
    fn(out, data, set(cluster_ids), refs or {})
    return out.problems


def kind_of(path: str | Path) -> str:
    """파일 이름에서 종류를 얻는다 ('voc.classified.json' → 'voc.classified'). 모르는 이름이면 ValueError."""
    name = Path(path).name
    kind = name[: -len(".json")] if name.endswith(".json") else name
    if kind not in _CHECKS:
        raise ValueError(f"종류를 알 수 없는 파일 이름: {name}")
    return kind


def cluster_ids_from(data: Any) -> set[str]:
    """context.json(객체의 clusters) 또는 clusters.json(목록)에서 구간 id 집합을 얻는다."""
    rows = data.get("clusters") if isinstance(data, dict) else data
    if not isinstance(rows, list):
        return set()
    return {r["id"] for r in rows if isinstance(r, dict) and isinstance(r.get("id"), str)}


def check_file(kind: str, path: str | Path, *, context: str | Path | None = None, refs: list[str | Path] | tuple = ()) -> list[str]:
    """파일을 읽어 검사한다. 읽지 못하거나 JSON이 아니면 그것도 문제로 돌려준다.

    구간 id는 context(`shared/context.json`)가 주어지면 거기서, 없으면 `agents/shared/clusters.json`에서 얻는다.
    refs의 종류는 파일 이름으로 정한다 (`voc.masked.json` → 'voc.masked').
    """
    problems: list[str] = []

    def read(p: str | Path) -> tuple[bool, Any]:
        try:
            return True, json.loads(Path(p).read_text(encoding="utf-8"))
        except OSError as e:
            problems.append(f"{p}: 파일을 읽을 수 없다 ({e.strerror or e})")
        except (json.JSONDecodeError, UnicodeDecodeError) as e:
            problems.append(f"{p}: JSON 형식이 아니다 ({e})")
        return False, None

    ref_data: dict[str, Any] = {}
    if context is not None:
        ok, ctx = read(context)
        if ok:
            ref_data["context"] = ctx
            ids = cluster_ids_from(ctx)
        else:
            ids = set()
    else:
        ok, clusters = read(DEFAULT_CLUSTERS)
        ids = cluster_ids_from(clusters) if ok else set()
    for ref in refs:
        try:
            ref_kind = kind_of(ref)
        except ValueError as e:
            problems.append(f"--ref {ref}: {e}")
            continue
        ok, value = read(ref)
        if ok:
            ref_data[ref_kind] = value
    ok, data = read(path)
    if problems:
        return problems
    return check(kind, data, cluster_ids=ids, refs=ref_data)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="에이전트 출력 파일의 형식 검사")
    parser.add_argument("kind", choices=KINDS, metavar="종류", help=" | ".join(KINDS))
    parser.add_argument("file", metavar="파일")
    parser.add_argument("--context", help="shared/context.json (구간 id 기준)")
    parser.add_argument("--ref", action="append", default=[], help="함께 대조할 다른 출력 파일 (여러 번 쓸 수 있다)")
    args = parser.parse_args(argv)   # 사용법 오류는 종료 코드 2
    problems = check_file(args.kind, args.file, context=args.context, refs=args.ref)
    for line in problems:
        print(line)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
