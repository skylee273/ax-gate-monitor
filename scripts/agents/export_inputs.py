"""① 수집·정제 · ② 정체 판정 · ③ 예측: 분석 서버 자료를 에이전트별 파일로 나누기.

계산(처리상태 판별, 체류 ÷ SLA 등급, 예측, VOC 가리기)은 분석 서버가 이미 했다. 이 스크립트는
`GET /api/agents/feed` 응답을 **한 번** 받아 `agents/README.md`의 실행 폴더 구조대로 나누어 쓰기만 한다.
등급 · 비율 · 수치는 다시 계산하지 않고 받은 값을 그대로 옮긴다. 표준 라이브러리만 쓴다.

명령줄:
    python3 scripts/agents/export_inputs.py --server http://localhost:4000 --runs runs
성공하면 실행 폴더 경로를 한 줄 출력하고 0, 실패하면 이유를 stderr에 쓰고 1.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

if __package__ in (None, ""):   # 파일을 직접 실행할 때: scripts/를 가져오기 경로에 넣는다
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agents import check_output  # noqa: E402

KST = timezone(timedelta(hours=9))
FEED_PATH = "/api/agents/feed"
SHARED_SRC = Path(__file__).resolve().parents[2] / "agents" / "shared"
SHARED_FILES = ("glossary.md", "clusters.json")
# 서버는 단계를 0~4 번호로 준다 (packages/shared/src/codes.ts의 STAGES). 출력 파일에는 이름으로 적는다.
STAGE_NAMES = ("주문", "창고작업", "보세운송신고", "인도장 대기", "수령")
VOC_FIELDS = ("receivedAt", "channel", "type", "text")   # 여기에 id를 더한 5개만 내보낸다
FORECAST_MISSING_REASON = "분석 서버가 이번 시점의 예측을 만들지 못했다"


class ExportError(Exception):
    """이번 바퀴를 실패로 끝내야 하는 문제 (서버 연결 실패, 응답 형식 오류, 출력 검사 실패)."""


# ── 서버에서 받기 ─────────────────────────────────────────


def fetch_feed(base_url: str, window_min: int = 120, timeout: float = 10.0) -> dict:
    """`GET {base_url}/api/agents/feed?windowMin=N`을 한 번 호출한다.

    연결하지 못하거나 200이 아니면(스냅샷이 아직 없을 때의 503 포함) ExportError. 예전 파일로 대신하지 않는다.
    """
    url = base_url.rstrip("/") + FEED_PATH + "?" + urllib.parse.urlencode({"windowMin": int(window_min)})
    try:
        with urllib.request.urlopen(url, timeout=timeout) as res:
            status = getattr(res, "status", 200)
            body = res.read()
    except urllib.error.HTTPError as e:
        raise ExportError(f"분석 서버가 {e.code}로 응답했다 ({url})") from e
    except (urllib.error.URLError, OSError) as e:
        reason = getattr(e, "reason", e)
        raise ExportError(f"분석 서버에 연결하지 못했다 ({url}): {reason}") from e
    if status != 200:
        raise ExportError(f"분석 서버가 {status}로 응답했다 ({url})")
    try:
        feed = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise ExportError(f"분석 서버 응답이 JSON이 아니다 ({url}): {e}") from e
    if not isinstance(feed, dict):
        raise ExportError(f"분석 서버 응답이 객체가 아니다 ({url})")
    return feed


def new_run_id(as_of: str) -> str:
    """기준 시각(ISO)을 KST로 바꿔 실행 id로 만든다. 예: '2026-12-14T15:20:00+09:00' → '20261214-152000'.

    시간대 표시가 없으면 KST로 본다 (서버는 KST ISO를 준다).
    """
    if not isinstance(as_of, str) or not as_of.strip():
        raise ExportError(f"기준 시각(asOf)이 없다: {as_of!r}")
    text = as_of.strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        t = datetime.fromisoformat(text)
    except ValueError as e:
        raise ExportError(f"기준 시각(asOf)을 읽을 수 없다: {as_of!r}") from e
    t = t.replace(tzinfo=KST) if t.tzinfo is None else t.astimezone(KST)
    return t.strftime("%Y%m%d-%H%M%S")


# ── 나누기 ────────────────────────────────────────────────


def _need(d: Any, key: str, kind: type | tuple[type, ...], where: str) -> Any:
    if not isinstance(d, dict) or key not in d:
        raise ExportError(f"서버 응답에 '{where}{key}' 항목이 없다")
    if not isinstance(d[key], kind):
        raise ExportError(f"서버 응답의 '{where}{key}' 형식이 다르다")
    return d[key]


def _stage_name(stage: Any) -> Any:
    """단계 번호(0~4)를 이름으로. 이미 이름이거나 모르는 값이면 그대로 둔다 (검사가 걸러 낸다)."""
    if isinstance(stage, int) and not isinstance(stage, bool) and 0 <= stage < len(STAGE_NAMES):
        return STAGE_NAMES[stage]
    return stage


def _with_stage_names(rows: list) -> list:
    return [{**r, "stage": _stage_name(r["stage"])} if isinstance(r, dict) and "stage" in r else r for r in rows]


def _voc_id(seq: Any) -> str:
    if not isinstance(seq, int) or isinstance(seq, bool) or seq < 1:
        raise ExportError(f"VOC 순번(seq)이 1 이상의 정수가 아니다: {seq!r}")
    return f"v{seq:03d}"


def _masked_voc(rows: list) -> list[dict]:
    """허용된 5개 항목만 옮긴다. 응답에 다른 값(번호 · 원문 등)이 섞여 있어도 파일에는 쓰지 않는다."""
    out: list[dict] = []
    for i, v in enumerate(rows):
        if not isinstance(v, dict):
            raise ExportError(f"서버 응답의 'voc[{i}]'가 객체가 아니다")
        out.append({"id": _voc_id(v.get("seq")), **{k: v[k] for k in VOC_FIELDS if k in v}})
    return out


def _signals(signals: dict) -> dict:
    """배차 간격 · 적재량은 인도장 도착 묶음에서 추정한 값이다. 항목마다 추정임을 표시한다."""
    dispatch = signals.get("dispatch")
    if isinstance(dispatch, list):
        dispatch = [{**s, "estimated": True} if isinstance(s, dict) else s for s in dispatch]
    elif isinstance(dispatch, dict):
        dispatch = {k: {**s, "estimated": True} if isinstance(s, dict) else s for k, s in dispatch.items()}
    return {**signals, "dispatch": dispatch}


def _forecast(forecast: Any) -> dict:
    if forecast is None:
        return {"available": False, "reason": FORECAST_MISSING_REASON}
    if not isinstance(forecast, dict):
        raise ExportError("서버 응답의 'forecast' 형식이 다르다")
    # 정확도는 서버가 아직 주지 않으면 null로 둔다 (지어내지 않는다).
    return {"available": True, **forecast, "accuracy": forecast.get("accuracy")}


def _write_json(path: Path, data: Any) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def split_feed(feed: dict, run_dir: Path, run_id: str, *, shared_src: Path | None = None) -> dict[str, list[Path]]:
    """feed를 실행 폴더(`run_dir` = `runs/{run-id}`)에 에이전트별 파일로 나누어 쓴다.

    돌려주는 값: 에이전트 id → 쓴 파일들. 공용 폴더는 'shared' 키에 담는다.
    쓴 파일은 모두 `check_output.check`로 검사하고, 문제가 있으면 ExportError (문제 목록 포함).
    """
    run_dir = Path(run_dir)
    src = Path(shared_src) if shared_src is not None else SHARED_SRC
    if not isinstance(feed, dict):
        raise ExportError("서버 응답이 객체가 아니다")

    ctx = _need(feed, "context", dict, "")
    bills = _need(feed, "billsSummary", dict, "")
    cong = _need(feed, "congestion", dict, "")
    signals = _need(feed, "signals", dict, "")
    voc = _need(feed, "voc", list, "")
    if "forecast" not in feed:
        raise ExportError("서버 응답에 'forecast' 항목이 없다 (예측이 없으면 null이어야 한다)")

    context = {
        "runId": run_id,
        "asOf": _need(feed, "asOf", str, ""),
        "stale": _need(feed, "stale", bool, ""),
        "thresholds": _need(ctx, "thresholds", dict, "context."),
        "targetWaitMin": _need(ctx, "targetWaitMin", (int, float), "context."),
        "clusters": _with_stage_names(_need(ctx, "clusters", list, "context.")),
    }
    outputs: list[tuple[str, str, Path, Any]] = [   # (에이전트, 종류, 경로, 내용)
        ("shared", "context", run_dir / "shared" / "context.json", context),
        ("01-collect", "bills.summary", run_dir / "01-collect" / "out" / "bills.summary.json",
         {**bills, "stages": _with_stage_names(_need(bills, "stages", list, "billsSummary."))}),
        ("01-collect", "voc.masked", run_dir / "01-collect" / "out" / "voc.masked.json", _masked_voc(voc)),
        ("02-congestion", "congestion", run_dir / "02-congestion" / "out" / "congestion.json",
         {**cong,
          "clusters": _with_stage_names(_need(cong, "clusters", list, "congestion.")),
          "stages": _with_stage_names(_need(cong, "stages", list, "congestion."))}),
        ("02-congestion", "signals", run_dir / "02-congestion" / "out" / "signals.json", _signals(signals)),
        ("03-forecast", "forecast", run_dir / "03-forecast" / "out" / "forecast.json", _forecast(feed["forecast"])),
    ]

    written: dict[str, list[Path]] = {"shared": [], "01-collect": [], "02-congestion": [], "03-forecast": []}
    for agent, _kind, path, data in outputs:
        written[agent].append(_write_json(path, data))
    for name in SHARED_FILES:
        if not (src / name).is_file():
            raise ExportError(f"공용 파일이 없다: {src / name}")
        written["shared"].append(Path(shutil.copyfile(src / name, run_dir / "shared" / name)))

    # 검사: context의 구간은 공용 clusters.json 기준, 나머지는 이번 실행의 context 기준
    try:
        known_ids = check_output.cluster_ids_from(json.loads((src / "clusters.json").read_text(encoding="utf-8")))
    except (OSError, json.JSONDecodeError) as e:
        raise ExportError(f"{src / 'clusters.json'}을 읽을 수 없다 ({e})") from e
    run_ids = check_output.cluster_ids_from(context)
    problems: list[str] = []
    for _agent, kind, path, data in outputs:
        ids = known_ids if kind == "context" else run_ids
        problems += [f"{path.relative_to(run_dir)}: {p}" for p in check_output.check(kind, data, cluster_ids=ids)]
    if problems:
        raise ExportError("출력 형식 검사 실패:\n" + "\n".join(problems))
    return written


def export(base_url: str, runs_dir: Path, window_min: int = 120, timeout: float = 10.0) -> Path:
    """한 바퀴의 ①②③: feed를 한 번 받아 `runs_dir/{run-id}/`에 나누어 쓰고 그 폴더를 돌려준다."""
    feed = fetch_feed(base_url, window_min, timeout)
    run_id = new_run_id(feed.get("asOf"))
    run_dir = Path(runs_dir) / run_id
    if run_dir.exists():
        # 같은 기준 시각의 실행이 이미 있다. 예전 실행의 파일과 섞이지 않게 실패로 끝낸다.
        raise ExportError(f"실행 폴더가 이미 있다: {run_dir}")
    split_feed(feed, run_dir, run_id)
    return run_dir


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="분석 서버 자료를 에이전트별 파일로 나눈다 (① ② ③)")
    parser.add_argument("--server", default="http://localhost:4000", help="분석 서버 주소")
    parser.add_argument("--runs", default="runs", help="실행 폴더들을 두는 곳")
    parser.add_argument("--window-min", type=int, default=120, help="VOC를 최근 몇 분까지 받을지")
    parser.add_argument("--timeout", type=float, default=10.0, help="서버 응답 대기(초)")
    args = parser.parse_args(argv)
    try:
        run_dir = export(args.server, Path(args.runs), args.window_min, args.timeout)
    except ExportError as e:
        print(f"실패: {e}", file=sys.stderr)
        return 1
    print(run_dir)
    return 0


if __name__ == "__main__":
    sys.exit(main())
