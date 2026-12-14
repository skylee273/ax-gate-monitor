"""⑥-1 수치 대조: 분석 문구의 수치가 ② · ③ · ④ 출력에 실제로 있는 값인지 본다 (표준 라이브러리만).

값이 같은지는 정답이 정해져 있으므로 스크립트다. 여기서는 **값 대조만** 한다. 문장의 뜻(과장 · 단정)은
읽지 않는다 — 그것은 다음 부분(skill `claim-verify`)의 일이다.

보는 것 두 가지:
1. `findings[].evidence[]`마다 `source` 파일의 `path` 자리에 있는 값이 `value`와 같은가.
2. `headline` · `findings[].cause` · `evidence[].text` · `actions[].text` · `requests[].text` · `caveats[]`에
   나온 숫자가 입력(② · ③ · ④ 출력과 context)에 있는 값인가. 없는 숫자는 경고가 아니라 실패다
   (지어낸 수치가 현장 화면에 나가는 것을 막는 마지막 장치).

명령줄:
    python3 scripts/agents/verify_numbers.py <run_dir>            # 06-verify-report/out/facts.json을 쓴다
    python3 scripts/agents/verify_numbers.py <run_dir> --report   # report.json의 문장을 재확인 (파일은 쓰지 않는다)
문제가 있으면 한 줄씩 출력하고 종료 코드 1, 없으면 아무것도 출력하지 않고 0.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from datetime import datetime, timedelta, timezone
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any

if __package__ in (None, ""):   # `python3 scripts/agents/verify_numbers.py`로 직접 실행할 때
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agents import workdir  # noqa: E402
from agents.pipeline import Pipeline, load_pipeline  # noqa: E402

AGENT_ID = "06-verify-report"
PART = "verify-numbers"
ANALYSIS_FILE = "analysis.json"
FACTS_FILE = "facts.json"
REPORT_FILE = "report.json"
CONTEXT_FILE = "context.json"
DEFAULT_PIPELINE = Path(__file__).resolve().parents[2] / "agents" / "pipeline.json"
KST = timezone(timedelta(hours=9))

# 이름으로 목록의 항목을 찾을 때 보는 필드 (`dispatch.t2g1` → clusterId, `gates.T1E` → gate)
NAME_FIELDS = ("id", "clusterId", "gate", "stateId")


# ── 경로 조회 ─────────────────────────────────────────────


class PathNotFound(LookupError):
    """경로가 가리키는 자리가 자료에 없다 (또는 경로를 읽을 수 없다)."""


_SEGMENT = re.compile(r"([^.\[\]]+)(?:\[([^=\[\]]+)=([^\[\]]*)\])?")


def _segments(path: str) -> list[tuple[str, str | None, str | None]]:
    """'gates.T1E.today[start=…].waitMin' → [(이름, 조건 키, 조건 값)]. 괄호 안의 점은 나누지 않는다."""
    out: list[tuple[str, str | None, str | None]] = []
    pos = 0
    while True:
        m = _SEGMENT.match(path, pos)
        if not m:
            raise PathNotFound(f"경로를 읽을 수 없다: {path!r}")
        out.append((m.group(1), m.group(2), m.group(3)))
        pos = m.end()
        if pos == len(path):
            return out
        if path[pos] != ".":
            raise PathNotFound(f"경로를 읽을 수 없다: {path!r}")
        pos += 1


def _matches(actual: Any, wanted: str) -> bool:
    """조건 값 비교. 자료의 값이 글자면 글자 그대로, 수면 수로 비교한다."""
    if isinstance(actual, str):
        return actual == wanted
    if _is_num(actual):
        try:
            return float(wanted) == float(actual)
        except ValueError:
            return False
    return False


def _one(found: list[Any], what: str, path: str) -> Any:
    if not found:
        raise PathNotFound(f"{what}에 맞는 항목이 없다: {path!r}")
    if len(found) > 1:
        raise PathNotFound(f"{what}에 맞는 항목이 {len(found)}개다: {path!r}")
    return found[0]


def _step(node: Any, name: str, path: str) -> Any:
    if isinstance(node, dict):
        if name in node:
            return node[name]
        raise PathNotFound(f"'{name}' 항목이 없다: {path!r}")
    if isinstance(node, list):
        named = [x for x in node if isinstance(x, dict) and any(x.get(f) == name for f in NAME_FIELDS)]
        if named:
            return _one(named, f"'{name}'", path)
        if name.isdigit() and int(name) < len(node):
            return node[int(name)]
        raise PathNotFound(f"목록에 '{name}'이 없다: {path!r}")
    raise PathNotFound(f"'{name}' 아래로 내려갈 수 없다: {path!r}")


def lookup(data: Any, path: str) -> Any:
    """`path` 자리의 값을 돌려준다. 자리가 없으면 PathNotFound(LookupError).

    형식 (source 파일 이름은 path에 넣지 않는다):
    - 객체의 키: `dispatch.t2g1.recentMedianIntervalMin`
    - 목록의 항목을 이름으로: `gates.T1E.peak.waitMin` (id · clusterId · gate · stateId 중 하나가 그 이름인 항목),
      순번으로: `byCluster.0.count`
    - 목록의 항목을 조건으로: `clusters[id=gT1E].ratio`, `gates.T1E.today[start=2026-12-14T16:00:00+09:00].waitMin`
    """
    if not isinstance(path, str) or not path:
        raise PathNotFound(f"경로가 비어 있다: {path!r}")
    node = data
    for name, key, wanted in _segments(path):
        node = _step(node, name, path)
        if key is not None:
            if not isinstance(node, list):
                raise PathNotFound(f"'{name}'은 목록이 아니다: {path!r}")
            found = [x for x in node if isinstance(x, dict) and key in x and _matches(x[key], wanted or "")]
            node = _one(found, f"{name}[{key}={wanted}]", path)
    return node


# ── 수 다루기 ─────────────────────────────────────────────


def _is_num(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def _dec(x: Any) -> Decimal:
    return Decimal(str(x))


def _round(x: Any, places: int) -> Decimal:
    """소수 `places`자리까지 반올림 (0.5는 올림. 1.25 → 1.3)."""
    return _dec(x).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)


def _plain(x: float) -> int | float:
    return int(x) if float(x).is_integer() else x


def _same(claimed: Any, actual: Any) -> bool:
    """근거 값 비교. 수끼리는 소수 첫째 자리까지, 그 밖에는 종류와 값이 모두 같아야 한다 (true ≠ 1)."""
    if _is_num(claimed) and _is_num(actual):
        return _round(claimed, 1) == _round(actual, 1)
    if _is_num(claimed) or _is_num(actual):
        return False
    return type(claimed) is type(actual) and claimed == actual


# ── 입력에 있는 수 ────────────────────────────────────────

_ISO = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?")


def _minutes_of(stamp: str) -> float | None:
    """ISO 시각 → 그날 0시부터의 분 (KST). 시간대가 없으면 적힌 그대로."""
    try:
        t = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    except ValueError:
        return None
    if t.tzinfo is not None:
        t = t.astimezone(KST)
    return float(t.hour * 60 + t.minute)


def _walk(node: Any, numbers: set[float], times: set[float]) -> None:
    if _is_num(node):
        numbers.add(float(node))
    elif isinstance(node, str):
        if _ISO.fullmatch(node):   # 글자 속 숫자('KE0703', '40분째')는 값이 아니다. 시각만 읽는다
            minutes = _minutes_of(node)
            if minutes is not None:
                times.add(minutes)
    elif isinstance(node, dict):
        for v in node.values():
            _walk(v, numbers, times)
    elif isinstance(node, list):
        for v in node:
            _walk(v, numbers, times)


def _known(sources: dict[str, Any], context: dict) -> tuple[set[float], set[float]]:
    """(수, 시각의 분). 문장의 '16:00'은 시각끼리만, '960건'은 수끼리만 대조하려고 나눠 둔다."""
    numbers: set[float] = set()
    times: set[float] = set()
    _walk(sources, numbers, times)
    _walk(context, numbers, times)
    return numbers, times


def known_numbers(sources: dict[str, Any], context: dict) -> set[float]:
    """입력(② · ③ · ④ 출력)과 context에 있는 모든 수. 시각은 그날 0시부터의 분(KST)으로도 넣는다 (15:30 → 930)."""
    numbers, times = _known(sources, context)
    return numbers | times


# ── 문장 속 숫자 ──────────────────────────────────────────

_UNITS = "퍼센트|시간|분|초|개|건|배|명|회|대|일|번|곳|줄|%"
_TOKEN = re.compile(
    r"(?P<iso>" + _ISO.pattern + r")"
    r"|(?<![0-9A-Za-z:.])(?P<hm>(?:[01]?[0-9]|2[0-3]):[0-5][0-9])(?![0-9:])"
    r"|(?<![0-9A-Za-z.])(?<![A-Za-z]-)(?P<kh>[0-9]{1,2})시(?!간)(?:\s*(?P<km>[0-9]{1,2})분)?"
    r"|(?<![0-9A-Za-z.])(?<![A-Za-z]-)(?P<num>[0-9]{1,3}(?:,[0-9]{3})+(?:\.[0-9]+)?|[0-9]+(?:\.[0-9]+)?)(?![0-9A-Za-z])(?P<unit>" + _UNITS + r")?"
)


def _tokens(text: str) -> list[tuple[str, float, bool, int]]:
    """(원문 조각, 값, 시각인가, 소수 자릿수). 영문자에 붙은 숫자(T1, KE123, P10, 7C1104)는 이름으로 보고 건너뛴다."""
    out: list[tuple[str, float, bool, int]] = []
    for m in _TOKEN.finditer(text):
        if m.group("iso"):
            minutes = _minutes_of(m.group("iso"))
            if minutes is not None:
                out.append((m.group("iso"), minutes, True, 0))
        elif m.group("hm"):
            h, mm = m.group("hm").split(":")
            out.append((m.group("hm"), float(int(h) * 60 + int(mm)), True, 0))
        elif m.group("kh"):
            out.append((m.group(0), float(int(m.group("kh")) * 60 + int(m.group("km") or 0)), True, 0))
        else:
            raw = m.group("num").replace(",", "")
            places = len(raw.split(".")[1]) if "." in raw else 0
            out.append((m.group(0), float(raw), False, places))
    return out


def extract_numbers(text: str) -> list[tuple[str, float]]:
    """문장 속 숫자와 원문 조각. '47분' → 47, '1.4배' → 1.4, '12%' → 12, 시각 '15:30' → 930(분)."""
    return [(token, value) for token, value, _, _ in _tokens(text)]


def _accepted(value: float, places: int, numbers: set[float]) -> bool:
    """문장에 쓴 수가 입력의 어떤 값을 옮긴 것인가.

    정수로 썼으면 원래 값을 반올림하거나 내림한 것까지, 소수로 썼으면 쓴 자릿수로 반올림한 것만 인정한다.
    """
    if value in numbers:
        return True
    written = _round(value, places)
    for k in numbers:
        if _round(k, places) == written:
            return True
        if places == 0 and _dec(k).to_integral_value(rounding=ROUND_FLOOR) == written:
            return True
    return False


class _Checker:
    """문장 하나하나에서 모르는 숫자를 모은다."""

    def __init__(self, sources: dict[str, Any], context: dict) -> None:
        self.numbers, self.times = _known(sources, context)
        target = context.get("targetWaitMin") if isinstance(context, dict) else None
        self.skip = {float(target)} if _is_num(target) else set()
        # 예측 범위(forecast.horizonMin, 분)를 시간으로 옮긴 값. '앞으로 3시간'(180분)처럼 단위가 '시간'인 수에만 인정한다.
        # 다른 환산(분 ↔ 시간, 비율 ↔ %)은 하지 않는다.
        forecast = sources.get("forecast") if isinstance(sources, dict) else None
        horizon = forecast.get("horizonMin") if isinstance(forecast, dict) else None
        self.horizon_hours = {float(horizon) / 60} if _is_num(horizon) and horizon > 0 else set()
        # 구간 · 인도장 이름과 id 속 숫자는 수가 아니다 ('제3 인도장'). 긴 이름부터 지운다
        names: set[str] = set()
        clusters = context.get("clusters") if isinstance(context, dict) else None
        for c in clusters if isinstance(clusters, list) else []:
            if isinstance(c, dict):
                names.update(v for v in (c.get("id"), c.get("name")) if isinstance(v, str) and any(ch.isdigit() for ch in v))
        self.names = sorted(names, key=len, reverse=True)
        self.unknown: list[dict] = []

    def text(self, where: str, text: Any) -> None:
        if not isinstance(text, str):
            return
        for name in self.names:
            text = text.replace(name, " ")
        for token, value, is_time, places in _tokens(text):
            if is_time:
                ok = value in self.times
            else:
                ok = value in self.skip or _accepted(value, places, self.numbers)
                if not ok and token.endswith("시간"):
                    ok = value in self.horizon_hours
            if not ok:
                self.unknown.append({"where": where, "token": token, "value": _plain(value)})


# ── 대조 ─────────────────────────────────────────────────


def _dicts(x: Any) -> list[tuple[int, dict]]:
    return [(i, v) for i, v in enumerate(x) if isinstance(v, dict)] if isinstance(x, list) else []


def verify(analysis: dict, sources: dict[str, Any], context: dict) -> dict:
    """`analysis.json`을 입력과 대조한 결과 (`facts.json` 내용). 입력은 바꾸지 않는다.

    `sources`의 키는 근거의 `source` 이름('congestion' · 'signals' · 'forecast' · 'voc.classified').
    """
    facts: list[dict] = []
    mismatch: list[dict] = []
    checker = _Checker(sources, context)
    if not isinstance(analysis, dict):
        analysis = {}

    checker.text("headline", analysis.get("headline"))
    for i, finding in _dicts(analysis.get("findings")):
        checker.text(f"findings[{i}].cause", finding.get("cause"))
        evidence = finding.get("evidence")
        for j, ev in enumerate(evidence if isinstance(evidence, list) else []):
            where = f"findings[{i}].evidence[{j}]"
            if not isinstance(ev, dict):
                mismatch.append({"where": where, "claimed": None, "actual": None, "reason": "근거가 객체가 아니다"})
                continue
            checker.text(f"{where}.text", ev.get("text"))
            source, path, claimed = ev.get("source"), ev.get("path"), ev.get("value")
            if not isinstance(source, str) or source not in sources:
                mismatch.append({"where": where, "claimed": claimed, "actual": None, "reason": f"모르는 source: {source!r}"})
                continue
            try:
                actual = lookup(sources[source], path)
            except PathNotFound as e:
                mismatch.append({"where": where, "claimed": claimed, "actual": None, "reason": str(e)})
                continue
            if "value" in ev and _same(claimed, actual):
                facts.append({"source": source, "path": path, "value": actual, "text": ev.get("text", "")})
            else:
                mismatch.append({"where": where, "claimed": claimed, "actual": actual})
    for key in ("actions", "requests"):
        for i, item in _dicts(analysis.get(key)):
            checker.text(f"{key}[{i}].text", item.get("text"))
    caveats = analysis.get("caveats")
    for i, line in enumerate(caveats if isinstance(caveats, list) else []):
        checker.text(f"caveats[{i}]", line)

    return {
        "facts": facts,
        "evidenceMismatch": mismatch,
        "unknownNumbers": checker.unknown,
        "ok": not mismatch and not checker.unknown,
    }


def verify_report(report: dict, sources: dict[str, Any], context: dict) -> dict:
    """`report.json`의 `gate` · `hq` 문장에 같은 숫자 검사를 한다 (발행 직전 재확인). `{unknownNumbers, ok}`."""
    checker = _Checker(sources, context)
    for key in ("gate", "hq"):
        lines = report.get(key) if isinstance(report, dict) else None
        for i, line in enumerate(lines if isinstance(lines, list) else []):
            checker.text(f"{key}[{i}]", line)
    return {"unknownNumbers": checker.unknown, "ok": not checker.unknown}


# ── 명령줄 ───────────────────────────────────────────────


class _InputError(Exception):
    pass


InputError = _InputError   # 실행기(run_pipeline)가 잡는 이름


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except OSError as e:
        raise _InputError(f"파일을 읽을 수 없다: {path} ({e.strerror or e})") from e
    except json.JSONDecodeError as e:
        raise _InputError(f"JSON으로 읽을 수 없다: {path} ({e})") from e


def _read_names(p: Pipeline) -> list[tuple[str, str]]:
    """⑥의 reads → [(만든 에이전트, 파일 이름)]."""
    agent = p.agents.get(AGENT_ID)
    if agent is None:
        raise _InputError(f"파이프라인 정의에 {AGENT_ID}가 없다")
    out = []
    for ref in agent.reads:
        src, _, name = str(ref).rpartition("/")
        out.append((src, name))
    return out


def _source_key(name: str) -> str:
    return name[: -len(".json")] if name.endswith(".json") else name


def _lines(result: dict) -> list[str]:
    lines = []
    for m in result.get("evidenceMismatch", []):
        detail = m.get("reason") or f"실제 {json.dumps(m.get('actual'), ensure_ascii=False)}"
        lines.append(f"{m['where']}: 근거 값 불일치 — 적힌 값 {json.dumps(m.get('claimed'), ensure_ascii=False)}, {detail}")
    for u in result.get("unknownNumbers", []):
        lines.append(f"{u['where']}: 입력에 없는 숫자 '{u['token']}'")
    return lines


def _run(run_dir: Path, p: Pipeline) -> dict:
    """수치 대조 한 번: in/을 준비하고(허용된 파일만) 거기서 읽어 facts.json을 쓴다."""
    facts_path = run_dir / AGENT_ID / "out" / FACTS_FILE
    try:
        try:
            in_dir = workdir.prepare_inputs(run_dir, AGENT_ID, p, part=PART)
        except workdir.WorkdirError as e:
            raise _InputError(str(e)) from e
        context = _read_json(in_dir / workdir.SHARED_DIR / CONTEXT_FILE)
        analysis = _read_json(in_dir / ANALYSIS_FILE)
        sources = {_source_key(name): _read_json(in_dir / name) for _, name in _read_names(p) if name != ANALYSIS_FILE}
    except _InputError:
        facts_path.unlink(missing_ok=True)   # 직전 시도의 결과가 뒤 부분으로 넘어가지 않게 한다
        raise
    facts = verify(analysis, sources, context if isinstance(context, dict) else {})
    facts_path.parent.mkdir(parents=True, exist_ok=True)
    facts_path.write_text(json.dumps(facts, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return facts


def _run_report(run_dir: Path, p: Pipeline) -> dict:
    """발행 직전 재확인. 이때 in/은 보고 문장 부분의 것이므로 건드리지 않고, 앞 단계의 out/에서 바로 읽는다."""
    context = _read_json(run_dir / workdir.SHARED_DIR / CONTEXT_FILE)
    report = _read_json(run_dir / AGENT_ID / "out" / REPORT_FILE)
    sources = {
        _source_key(name): _read_json(run_dir / src / "out" / name)
        for src, name in _read_names(p)
        if name != ANALYSIS_FILE
    }
    return verify_report(report, sources, context if isinstance(context, dict) else {})


def run(run_dir: Path, p: Pipeline) -> dict:
    """수치 대조 한 번 (명령줄의 기본 동작과 같다). facts.json을 쓰고 그 내용을 돌려준다. 입력을 읽지 못하면 InputError."""
    return _run(Path(run_dir), p)


def run_report(run_dir: Path, p: Pipeline) -> dict:
    """발행 직전 재확인 (`--report`와 같다). `{unknownNumbers, ok}`. 파일은 쓰지 않는다. 입력을 읽지 못하면 InputError."""
    return _run_report(Path(run_dir), p)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="분석 문구의 수치를 입력과 대조한다")
    parser.add_argument("run_dir", help="실행 폴더 (runs/{run-id})")
    parser.add_argument("--report", action="store_true", help="report.json의 gate · hq 문장을 재확인한다 (facts.json은 쓰지 않는다)")
    parser.add_argument("--pipeline", default=str(DEFAULT_PIPELINE), help="파이프라인 정의 파일")
    args = parser.parse_args(argv)   # 사용법 오류는 종료 코드 2
    try:
        p = load_pipeline(Path(args.pipeline))
        result = (_run_report if args.report else _run)(Path(args.run_dir), p)
    except (OSError, ValueError, _InputError) as e:
        print(f"수치 대조를 할 수 없다: {e}")
        return 1
    for line in _lines(result):
        print(line)
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
