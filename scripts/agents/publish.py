"""⑥-4 발행: 검증을 통과한 보고 문장과 분석을 분석 서버로 보낸다 (표준 라이브러리만).

`POST {server}/api/agents/result`에 `{ runId, asOf, report: { gate, hq }, analysis }`를 보낸다.
보내기 전에 형식 검사(`check_output`)와 보고 문장의 수치 재확인(`verify_numbers.run_report`)을 한 번 더 한다.
하나라도 걸리면 보내지 않는다 — 검증을 통과하지 못한 문구는 "참고용"으로도 나가지 않는다.
문장은 받은 그대로 보낸다 (여기서 고치지 않는다).

서버에 `SETTINGS_ADMIN_TOKEN`이 설정되어 있으면 같은 값을 `x-admin-token` 머리말로 보내야 한다.
명령줄은 환경 변수 `SETTINGS_ADMIN_TOKEN`에서 읽는다 (인자로 받지 않고, 출력에도 남기지 않는다).

명령줄:
    python3 scripts/agents/publish.py <run_dir> --server http://localhost:4000
성공하면 0, 보내지 않았거나 실패하면 이유를 stderr에 쓰고 1.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

if __package__ in (None, ""):   # 파일을 직접 실행할 때: scripts/를 가져오기 경로에 넣는다
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agents import check_output, verify_numbers, workdir  # noqa: E402
from agents.pipeline import Pipeline, load_pipeline  # noqa: E402

RESULT_PATH = "/api/agents/result"
TOKEN_ENV = "SETTINGS_ADMIN_TOKEN"
TOKEN_HEADER = "x-admin-token"
AGENT_ID = "06-verify-report"
ANALYSIS_SRC = ("05-root-cause", workdir.ANALYSIS)
DEFAULT_PIPELINE = Path(__file__).resolve().parents[2] / "agents" / "pipeline.json"


class PublishError(Exception):
    """발행하지 못했다 (형식 · 수치 재확인에서 걸림, 서버 연결 실패, 서버가 거절)."""


def _read_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except OSError as e:
        raise PublishError(f"파일을 읽을 수 없다: {path.name} ({e.strerror or e})") from e
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        raise PublishError(f"JSON으로 읽을 수 없다: {path.name} ({e})") from e


def build_payload(context: dict, report: dict, analysis: dict) -> dict:
    """서버에 보낼 내용. 보고 문장은 `gate` · `hq`만 옮기고 고치지 않는다."""
    return {
        "runId": context["runId"],
        "asOf": context["asOf"],
        "report": {"gate": list(report["gate"]), "hq": list(report["hq"])},
        "analysis": analysis,
    }


def load_payload(run_dir: Path, p: Pipeline) -> dict:
    """실행 폴더에서 발행할 내용을 읽고 형식 · 수치를 다시 확인한다. 걸리면 PublishError (문제 목록 포함)."""
    run_dir = Path(run_dir)
    context_path = run_dir / workdir.SHARED_DIR / "context.json"
    report_path = run_dir / AGENT_ID / "out" / workdir.REPORT
    analysis_path = run_dir / ANALYSIS_SRC[0] / "out" / ANALYSIS_SRC[1]
    context = _read_json(context_path)
    report = _read_json(report_path)
    analysis = _read_json(analysis_path)

    problems = [f"report.json: {m}" for m in check_output.check_file("report", report_path, context=context_path)]
    problems += [f"analysis.json: {m}" for m in check_output.check_file("analysis", analysis_path, context=context_path)]
    if not problems:
        try:
            recheck = verify_numbers.run_report(run_dir, p)
        except verify_numbers.InputError as e:
            raise PublishError(f"보고 문장의 수치를 재확인할 수 없다: {e}") from e
        problems += [f"report.json {u['where']}: 입력에 없는 숫자 '{u['token']}'" for u in recheck["unknownNumbers"]]
    if problems:
        raise PublishError("발행 전 확인 실패:\n" + "\n".join(problems))
    return build_payload(context, report, analysis)


def post_result(server: str, payload: dict, *, token: str | None = None, timeout: float = 10.0) -> None:
    """`POST {server}/api/agents/result`. 2xx가 아니거나 연결하지 못하면 PublishError."""
    url = server.rstrip("/") + RESULT_PATH
    headers = {"content-type": "application/json; charset=utf-8"}
    if token:
        headers[TOKEN_HEADER] = token
    req = urllib.request.Request(url, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            status = getattr(res, "status", 200)
    except urllib.error.HTTPError as e:
        raise PublishError(f"분석 서버가 {e.code}로 거절했다 ({url})") from e
    except (urllib.error.URLError, OSError) as e:
        raise PublishError(f"분석 서버에 연결하지 못했다 ({url}): {getattr(e, 'reason', e)}") from e
    if not 200 <= status < 300:
        raise PublishError(f"분석 서버가 {status}로 응답했다 ({url})")


def publish(server: str, run_dir: Path, p: Pipeline, *, token: str | None = None, timeout: float = 10.0) -> dict:
    """확인 → 전송. 보낸 내용을 돌려준다. 확인에서 걸리면 보내지 않고 PublishError."""
    payload = load_payload(run_dir, p)
    post_result(server, payload, token=token, timeout=timeout)
    return payload


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="검증을 통과한 보고 문장과 분석을 분석 서버로 보낸다 (⑥-4)")
    parser.add_argument("run_dir", help="실행 폴더 (runs/{run-id})")
    parser.add_argument("--server", default="http://localhost:4000", help="분석 서버 주소")
    parser.add_argument("--pipeline", default=str(DEFAULT_PIPELINE), help="파이프라인 정의 파일")
    parser.add_argument("--timeout", type=float, default=10.0, help="서버 응답 대기(초)")
    args = parser.parse_args(argv)
    try:
        p = load_pipeline(Path(args.pipeline))
        publish(args.server, Path(args.run_dir), p, token=os.environ.get(TOKEN_ENV) or None, timeout=args.timeout)
    except (PublishError, ValueError, OSError) as e:
        print(f"발행하지 않음: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
