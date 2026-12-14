"""감시: 에이전트 파이프라인을 언제 한 바퀴 돌릴지 정한다 (표준 라이브러리만).

기준은 `agents/pipeline.json`의 `trigger`다: `everyMin`(30)분마다, 그리고 상태가 바뀌면(`onChange`) 바로.
단 직전 실행 뒤 `minGapMin`(5)분 안에는 다시 돌지 않는다.

- `poll_sec`(60)초마다 `GET /api/agents/feed`를 받아 `signature`(구간 등급 + VOC 급증 구간)를 만든다.
- 돌릴지 여부는 순수 함수 `should_run`이 정한다. 현재 시각은 인자로 받는다.
- 견주는 대상은 '직전 확인'이 아니라 **직전 실행 때의 표시**다. 그래서 최소 간격 때문에 건너뛴 변화가
  버려지지 않고, 간격이 지난 뒤에도 그대로면 그때 돈다 (그 사이 원래대로 돌아갔으면 돌지 않는다).
- '직전 실행 시각'은 그 바퀴를 **시작한** 시각이고, 실패한 바퀴도 직전 실행으로 친다 (실패가 이어질 때 1분마다
  다시 돌지 않게). 서버에 닿지 못했거나 `stale`이어서 시작하지 않은 경우는 실행으로 치지 않는다.
- 한 바퀴는 이 프로세스 안에서 끝날 때까지 기다린다. 그래서 도는 중에는 새로 시작하지 않는다.
- 서버가 `stale: true`면 돌지 않는다 (수집이 늦은 자료로 판단하지 않는다).

로그는 `runs/watch.log`에 한 줄씩: `시각(KST)<TAB>판단<TAB>사유`.
판단은 run(시작) · done(끝, 통과) · fail(끝, 실패) · error(실행기 자체의 오류) · skip(건너뜀) · note(알림).
로그에는 구간 id · 등급 · 실행 id · 사유만 적는다. VOC 본문, 빌번호, 주소에 든 계정 · 질의 값은 적지 않는다.

⚠ 가정 스키마: VOC 급증 판단에 쓰는 값은 `phases/3-agent-pipeline/step1.md`의 응답 형식에 없다.
이 모듈은 아래 자리에 있다고 보고 읽는다 (`voc_spike_gaps`가 빠진 자리를 알려 준다).
    context.vocBadgeMin, context.vocSpikeRatio          — 설정값 (Settings의 같은 이름)
    congestion.clusters[].voc.count1h, .voc.baseline    — 스냅샷의 구간별 최근 1시간 건수 · 평시 건수
자리가 없으면 VOC 급증은 판단하지 않고(주기 · 등급 변화는 그대로) 로그에 한 번 알린다.

명령줄:
    python3 scripts/agents/watch.py --server http://localhost:4000 [--once] [--poll 60] [--no-publish] [--stub <폴더>]
"""

from __future__ import annotations

import argparse
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

if __package__ in (None, ""):   # 파일을 직접 실행할 때: scripts/를 가져오기 경로에 넣는다
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agents import export_inputs, run_pipeline  # noqa: E402
from agents.pipeline import load_pipeline  # noqa: E402

KST = timezone(timedelta(hours=9))
LOG_FILE = "watch.log"
DEFAULT_POLL_SEC = 60
ON_LEVEL = "cluster_level_changed"
ON_VOC = "voc_spike"
REASON_LIMIT = 240

_URL_SECRETS = re.compile(r"(https?://)[^/\s@]+@")     # 주소의 계정 · 비밀번호
_URL_QUERY = re.compile(r"(https?://[^\s?)]+)\?[^\s)]*")   # 주소의 질의 (토큰이 들 수 있다)


# ── 표시 만들기 ────────────────────────────────────────────


def _num(value: Any) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _clusters(feed: dict) -> list[dict]:
    congestion = feed.get("congestion") if isinstance(feed, dict) else None
    clusters = congestion.get("clusters") if isinstance(congestion, dict) else None
    if not isinstance(clusters, list) or not clusters:
        raise ValueError("응답에 congestion.clusters가 없다")
    for i, c in enumerate(clusters):
        if not isinstance(c, dict) or not isinstance(c.get("id"), str) or not isinstance(c.get("level"), str):
            raise ValueError(f"congestion.clusters[{i}]에 id 또는 level이 없다")
    return clusters


def voc_spike_gaps(feed: dict) -> list[str]:
    """VOC 급증을 판단하는 데 필요한데 응답에 없는 자리 (없으면 빈 목록)."""
    gaps: list[str] = []
    context = feed.get("context") if isinstance(feed.get("context"), dict) else {}
    for key in ("vocBadgeMin", "vocSpikeRatio"):
        if _num(context.get(key)) is None:
            gaps.append(f"context.{key}")
    for c in _clusters(feed):
        voc = c.get("voc")
        if not isinstance(voc, dict) or _num(voc.get("count1h")) is None or _num(voc.get("baseline")) is None:
            gaps.append("congestion.clusters[].voc.{count1h,baseline}")
            break
    return gaps


def signature(feed: dict) -> dict:
    """응답에서 실행 판단에 쓰는 것만 뽑는다: `{'levels': {구간 id: 등급}, 'vocSpike': [급증 구간 id]}`.

    등급은 응답 값을 그대로 옮긴다 (다시 계산하지 않는다).
    VOC 급증: 구간의 최근 1시간 건수 > 평시 건수 × `vocSpikeRatio` 이고 건수 ≥ `vocBadgeMin`.
    판단에 필요한 값이 응답에 없으면 급증 구간은 빈 목록이다 (`voc_spike_gaps`로 확인).
    구간 목록 자체가 없으면 ValueError.
    """
    clusters = _clusters(feed)
    levels = {c["id"]: c["level"] for c in clusters}
    spike: list[str] = []
    if not voc_spike_gaps(feed):
        badge_min = float(feed["context"]["vocBadgeMin"])
        ratio = float(feed["context"]["vocSpikeRatio"])
        for c in clusters:
            count, baseline = float(c["voc"]["count1h"]), float(c["voc"]["baseline"])
            if count > baseline * ratio and count >= badge_min:
                spike.append(c["id"])
    return {"levels": levels, "vocSpike": sorted(spike)}


# ── 돌릴지 판단 (순수 함수) ──────────────────────────────────


def _changes(prev_sig: dict, cur_sig: dict, on_change: list) -> list[str]:
    parts: list[str] = []
    if ON_LEVEL in on_change:
        before, after = prev_sig.get("levels", {}), cur_sig.get("levels", {})
        moved = [f"{cid} {before.get(cid, '없음')}→{after.get(cid, '없음')}"
                 for cid in list(after) + [c for c in before if c not in after]
                 if before.get(cid) != after.get(cid)]
        if moved:
            parts.append(f"{ON_LEVEL}: " + ", ".join(moved))
    if ON_VOC in on_change:
        old = set(prev_sig.get("vocSpike", []))
        new = [cid for cid in cur_sig.get("vocSpike", []) if cid not in old]
        if new:
            parts.append(f"{ON_VOC}: " + ", ".join(new))
    return parts


def should_run(prev_sig: dict | None, cur_sig: dict, last_run_at: float | None, now: float,
               trigger: dict) -> tuple[bool, str]:
    """지금 한 바퀴를 돌릴지와 그 사유.

    `prev_sig` · `last_run_at`은 직전 실행 때의 표시와 시각(epoch 초), `now`는 현재 시각(epoch 초),
    `trigger`는 `pipeline.json`의 `trigger`.
    사유: 'first' | 'interval' | 'cluster_level_changed: gT1E ok→warn' | 'voc_spike: gT1E'
          | 'skip: min_gap' | 'skip: no_change'. 변화가 여럿이면 ', '와 '; '로 잇는다.
    """
    if prev_sig is None or last_run_at is None:
        return True, "first"
    on_change = trigger.get("onChange", [])
    changes = _changes(prev_sig, cur_sig, on_change if isinstance(on_change, list) else [])
    elapsed = now - last_run_at
    if elapsed < float(trigger["minGapMin"]) * 60:
        return False, "skip: min_gap" if changes else "skip: no_change"
    if changes:
        return True, "; ".join(changes)
    if elapsed >= float(trigger["everyMin"]) * 60:
        return True, "interval"
    return False, "skip: no_change"


# ── 감시 ──────────────────────────────────────────────────


def _clean(reason: Any) -> str:
    """로그 한 칸에 넣을 수 있게: 한 줄로, 주소의 계정 · 질의 값은 떼고, 길면 자른다."""
    text = _URL_SECRETS.sub(r"\1", str(reason))
    text = _URL_QUERY.sub(r"\1", text)
    text = " / ".join(part.strip() for part in text.replace("\t", " ").splitlines() if part.strip())
    return text if len(text) <= REASON_LIMIT else text[: REASON_LIMIT - 1] + "…"


def _log(runs_dir: Path, at: float, decision: str, reason: str) -> None:
    runs_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.fromtimestamp(at, KST).strftime("%Y-%m-%d %H:%M:%S")
    with (runs_dir / LOG_FILE).open("a", encoding="utf-8") as f:
        f.write(f"{stamp}\t{decision}\t{_clean(reason)}\n")


def watch(server: str, runs_dir: Path, runner: Any, *, poll_sec: int = DEFAULT_POLL_SEC, once: bool = False,
          publish: bool = True, timeout: int = run_pipeline.DEFAULT_TIMEOUT, root: Path | None = None,
          trigger: dict | None = None, clock: Callable[[], float] = time.time,
          sleep: Callable[[float], None] = time.sleep, fetch: Callable[..., dict] | None = None,
          run: Callable[..., Any] | None = None, max_polls: int | None = None) -> None:
    """`poll_sec`초마다 서버 상태를 보고, `should_run`이 그러라고 하면 한 바퀴를 돌린다.

    `once`면 한 번만 확인하고 끝낸다. `max_polls`는 확인 횟수 제한(테스트용, 기본은 끝없이).
    `trigger`를 주지 않으면 `{root}/agents/pipeline.json`에서 읽는다. `clock` · `sleep` · `fetch` · `run`은
    테스트에서 바꿔 끼우는 자리다 (기본: 실제 시계, `export_inputs.fetch_feed`, `run_pipeline.run_once`).
    한 바퀴가 실패하거나 서버에 닿지 못해도 멈추지 않고, 사유를 `{runs_dir}/watch.log`에 남긴다.
    """
    root = Path(root) if root is not None else Path(__file__).resolve().parents[2]
    runs_dir = Path(runs_dir)
    if trigger is None:
        trigger = load_pipeline(root / "agents" / "pipeline.json").trigger
    fetch = fetch or export_inputs.fetch_feed
    run = run or run_pipeline.run_once

    prev_sig: dict | None = None
    last_run_at: float | None = None
    gaps_noted = False
    polls = 0
    while True:
        polls += 1
        now = clock()
        try:
            feed = fetch(server)
            cur_sig = signature(feed)
            gaps = voc_spike_gaps(feed)
        except (export_inputs.ExportError, ValueError) as e:
            _log(runs_dir, now, "skip", f"skip: feed_error ({e})")
        else:
            if gaps and not gaps_noted:
                gaps_noted = True
                _log(runs_dir, now, "note", f"{ON_VOC} 판단 불가: 응답에 {', '.join(gaps)} 없음")
            if feed.get("stale") is True:
                _log(runs_dir, now, "skip", "skip: stale (수집 지연)")
            else:
                go, why = should_run(prev_sig, cur_sig, last_run_at, now, trigger)
                _log(runs_dir, now, "run" if go else "skip", why)
                if go:
                    prev_sig, last_run_at = cur_sig, now
                    _run_and_log(run, root, runs_dir, server, runner, publish, timeout, clock)
        if once or (max_polls is not None and polls >= max_polls):
            return
        sleep(poll_sec)


def _run_and_log(run: Callable[..., Any], root: Path, runs_dir: Path, server: str, runner: Any, publish: bool,
                 timeout: int, clock: Callable[[], float]) -> None:
    try:
        summary = run(root, runs_dir, server, runner, publish=publish, timeout=timeout, clock=clock)
    except Exception as e:   # 실행기는 예외를 던지지 않기로 했지만, 던져도 감시는 계속한다
        _log(runs_dir, clock(), "error", f"실행기 오류: {type(e).__name__}")   # 문장은 적지 않는다 (내용이 섞일 수 있다)
        return
    run_id = summary.run_id or "실행 폴더 없음"
    if summary.ok:
        state = "발행함" if summary.published else "발행 건너뜀"
        _log(runs_dir, clock(), "done", f"{run_id} · {summary.seconds:.0f}초 · {state}")
    else:
        _log(runs_dir, clock(), "fail", f"{run_id} · 발행하지 않음 · {summary.reason}")


def main(argv: list[str] | None = None) -> int:
    root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description="에이전트 파이프라인을 30분마다, 그리고 상태가 바뀌면 바로 돌린다")
    parser.add_argument("--server", default="http://localhost:4000", help="분석 서버 주소")
    parser.add_argument("--runs", default=str(root / "runs"), help="실행 폴더들과 watch.log를 두는 곳")
    parser.add_argument("--poll", type=int, default=DEFAULT_POLL_SEC, help="서버 상태를 확인하는 간격(초)")
    parser.add_argument("--once", action="store_true", help="한 번만 확인하고 끝낸다")
    parser.add_argument("--no-publish", action="store_true", help="서버로 보내지 않는다 (발행 전 확인까지만)")
    parser.add_argument("--stub", metavar="폴더", help="claude 대신 이 폴더의 출력 파일을 쓴다 ({skill}/*.json)")
    parser.add_argument("--timeout", type=int, default=run_pipeline.DEFAULT_TIMEOUT, help="skill 한 번의 제한 시간(초)")
    args = parser.parse_args(argv)   # 사용법 오류는 종료 코드 2
    if args.poll < 1:
        print("--poll은 1 이상이어야 한다", file=sys.stderr)
        return 2
    if args.stub:
        if not Path(args.stub).is_dir():
            print(f"--stub 폴더가 없다: {args.stub}", file=sys.stderr)
            return 2
        runner: Any = run_pipeline.StubRunner.from_dir(Path(args.stub))
    else:
        runner = run_pipeline.ClaudeRunner()
    try:
        watch(args.server, Path(args.runs), runner, poll_sec=args.poll, once=args.once,
              publish=not args.no_publish, timeout=args.timeout)
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
