#!/usr/bin/env bash
# 실기 점검: Mock Gateway와 분석 서버를 띄우고 실제 Claude 에이전트로 파이프라인을 한 바퀴 돌려 본다.
#
#   bash scripts/agents/smoke_live.sh                  # 띄우고 → 한 바퀴(--no-publish) → 확인 → 정리
#   bash scripts/agents/smoke_live.sh --check <실행 폴더>   # 이미 끝난 실행 폴더만 확인 (아무것도 띄우지 않는다)
#
# 확인하는 것 (하나라도 틀리면 pipeline.log 끝 30줄을 내고 종료 코드 1):
#   1. 최대 120초 안에 GET /api/health 가 { snapshot: true }
#   2. run_pipeline.py --no-publish 가 종료 코드 0
#   3. 실행 폴더에 04-voc-classify/out/voc.classified.json, 05-root-cause/out/analysis.json,
#      06-verify-report/out/{facts,verdict,report}.json 이 있고 모두 형식 검사(check_output)를 통과
#   4. pipeline.log 에 6개 에이전트의 시작 · 완료가 있다
#   5. 접근 점검(workdir.audit)에 문제가 없다
#
# 주의:
#   - 실제 `claude`를 부른다 (비용이 든다, 한 바퀴에 몇 분). Claude 인증이 없으면 skill 단계가 "실행 실패"로 끝난다.
#   - 에이전트는 파일 읽기 · 쓰기만 허용된 채로 돈다 (run_pipeline.ClaudeRunner). 이 스크립트는 그 제한을 바꾸지 않는다.
#   - 서버로 보내지 않는다 (--no-publish). 시뮬레이터가 10배속이라 한 바퀴가 도는 동안 기준 시각이 금방 낡는다.
#
# 환경변수:
#   SMOKE_LIVE_PORT=4000           분석 서버 포트
#   SMOKE_LIVE_GATEWAY_PORT=4100   Mock Gateway 포트 (4190 · 4045 · 6000 등 fetch 차단 포트는 쓸 수 없다)
#   SMOKE_LIVE_RUNS=runs           실행 폴더들을 두는 곳 (기본은 저장소의 runs/ — 커밋하지 않는다)
#   SMOKE_LIVE_TIMEOUT_SEC=120     health 대기 한도
#   SMOKE_LIVE_SKILL_TIMEOUT=300   skill 한 번의 제한 시간(초)
#
# 설정 · 이력은 임시 폴더에 쓰고 끝나면 지운다. 서버의 AI 인사이트는 규칙 기반(INSIGHT_MODE=rule)으로 고정한다.
# 띄운 프로세스는 성공 · 실패 · 중단(Ctrl+C) 어느 경우에도 스스로 정리한다.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# --check 의 폴더는 부른 곳 기준의 상대 경로일 수 있으므로 저장소 루트로 옮기기 전에 절대 경로로 바꾼다
CHECK_DIR=""
if [ "${1:-}" = "--check" ]; then
  CHECK_DIR="$(cd "${2:-/nonexistent}" 2>/dev/null && pwd)"
  [ -n "$CHECK_DIR" ] || { echo "사용법: bash scripts/agents/smoke_live.sh --check <실행 폴더>" >&2; exit 2; }
fi
cd "$ROOT" || exit 1

PORT="${SMOKE_LIVE_PORT:-4000}"
GW_PORT="${SMOKE_LIVE_GATEWAY_PORT:-4100}"
RUNS="${SMOKE_LIVE_RUNS:-$ROOT/runs}"
TIMEOUT="${SMOKE_LIVE_TIMEOUT_SEC:-120}"
SKILL_TIMEOUT="${SMOKE_LIVE_SKILL_TIMEOUT:-300}"
BASE="http://localhost:${PORT}"

TMP=""
GW_PID=""
SV_PID=""
RUN_DIR=""

stop() { # $1 = pid
  [ -n "$1" ] || return 0
  kill "$1" 2>/dev/null || return 0
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    kill -0 "$1" 2>/dev/null || return 0
    sleep 0.3
  done
  kill -9 "$1" 2>/dev/null
}
cleanup() {
  stop "$SV_PID"
  stop "$GW_PID"
  wait 2>/dev/null
  [ -n "$TMP" ] && rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

fail() {
  echo "[smoke-live] 실패: $1" >&2
  if [ -n "$RUN_DIR" ] && [ -s "$RUN_DIR/pipeline.log" ]; then
    echo "── $RUN_DIR/pipeline.log (끝 30줄) ──" >&2
    tail -n 30 "$RUN_DIR/pipeline.log" >&2
  fi
  for f in gateway server; do
    if [ -n "$TMP" ] && [ -s "$TMP/$f.log" ]; then
      echo "── $f 로그 (끝 20줄) ──" >&2
      tail -n 20 "$TMP/$f.log" >&2
    fi
  done
  exit 1
}

# 실행 폴더 확인: 출력 파일 · 형식 검사 · 로그의 시작/완료 · 접근 점검. 문제를 한 줄씩 내고, 있으면 종료 코드 1.
# 출력에는 파일 이름 · 자리 · 건수만 나온다 (형식 검사 문제에 붙는 '지금 값'은 뗀다 — 에이전트가 쓴 내용이다).
check_run() { # $1 = 실행 폴더
  python3 - "$ROOT" "$1" <<'PY'
import json
import sys
from pathlib import Path

root, run_dir = Path(sys.argv[1]), Path(sys.argv[2])
sys.path.insert(0, str(root / "scripts"))
from agents import check_output, run_pipeline, workdir  # noqa: E402
from agents.pipeline import load_pipeline  # noqa: E402

p = load_pipeline(root / "agents" / "pipeline.json")
problems: list[str] = []

context = run_dir / workdir.SHARED_DIR / "context.json"
outputs = [
    ("04-voc-classify", "voc.classified.json"),
    ("05-root-cause", "analysis.json"),
    ("06-verify-report", "facts.json"),
    ("06-verify-report", "verdict.json"),
    ("06-verify-report", "report.json"),
]
for agent, name in outputs:
    path = run_dir / agent / "out" / name
    if not path.is_file():
        problems.append(f"출력 파일이 없다: {agent}/out/{name}")
        continue
    refs = [run_dir / workdir.VOC_MASKED[0] / "out" / workdir.VOC_MASKED[1]] if name == "voc.classified.json" else []
    found = check_output.check_file(check_output.kind_of(name), path, context=context, refs=refs)
    problems += [f"형식 검사 실패: {agent}/out/{name}: {run_pipeline._safe(m, 160)}" for m in found]

events: dict[str, set[str]] = {}
log = run_dir / run_pipeline.JSONL_FILE
if log.is_file():
    for line in log.read_text(encoding="utf-8").splitlines():
        try:
            record = json.loads(line)
        except ValueError:
            continue
        events.setdefault(str(record.get("agent")), set()).add(str(record.get("event")))
else:
    problems.append(f"로그가 없다: {run_pipeline.JSONL_FILE}")
for agent in p.agents:
    for event, word in (("start", "시작"), ("done", "완료")):
        if event not in events.get(agent, set()):
            problems.append(f"pipeline 로그에 {agent}의 {word} 줄이 없다")

problems += [f"접근 점검: {m}" for m in workdir.audit(run_dir, p)]

for m in problems:
    print(m)
sys.exit(1 if problems else 0)
PY
}

if [ -n "$CHECK_DIR" ]; then
  RUN_DIR="$CHECK_DIR"
  check_run "$RUN_DIR" || fail "실행 폴더 확인에서 문제가 나왔습니다 ($RUN_DIR)"
  echo "[smoke-live] 확인: 출력 5개 형식 검사 통과 · 6개 에이전트 시작/완료 · 접근 점검 이상 없음 ($RUN_DIR)"
  exit 0
fi
[ $# -eq 0 ] || { echo "사용법: bash scripts/agents/smoke_live.sh [--check <실행 폴더>]" >&2; exit 2; }

command -v claude >/dev/null 2>&1 || fail "claude 명령이 없습니다 (Claude Code CLI 설치 · 인증 필요)"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ax-smoke-live.XXXXXX")"

# 포트가 이미 쓰이고 있으면 남의 서버로 돌리게 되므로 바로 멈춘다
for p in "$PORT" "$GW_PORT"; do
  if node -e "require('node:net').connect(Number(process.argv[1]),'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" "$p"; then
    fail "포트 $p 가 이미 사용 중입니다 (SMOKE_LIVE_PORT · SMOKE_LIVE_GATEWAY_PORT 로 바꾸세요)"
  fi
done

echo "[smoke-live] Mock Gateway :$GW_PORT · 분석 서버 :$PORT 기동 (SIM_SPEED=10 POLL_INTERVAL_SEC=10)"
env -u SIM_DATE -u SAFETY_LAG_SEC PORT="$GW_PORT" SIM_START=15:20 SIM_SPEED=10 \
  node --import tsx apps/mock-gateway/src/main.ts >"$TMP/gateway.log" 2>&1 &
GW_PID=$!

# Gateway가 응답한 뒤에 서버를 띄운다 (먼저 띄우면 첫 수집이 실패한 빈 스냅샷으로 시작한다)
gw_ready=0
SECONDS=0
while [ "$SECONDS" -lt "$TIMEOUT" ]; do
  kill -0 "$GW_PID" 2>/dev/null || fail "Mock Gateway가 종료되었습니다"
  if node --input-type=module -e "
      const r = await fetch(process.argv[1] + '/health', { signal: AbortSignal.timeout(3000) }).catch(() => null);
      process.exit(r && r.ok ? 0 : 1);" "http://127.0.0.1:${GW_PORT}" 2>/dev/null; then
    gw_ready=1
    break
  fi
  sleep 0.5
done
[ "$gw_ready" = 1 ] || fail "${TIMEOUT}초 안에 Mock Gateway가 응답하지 않았습니다"

# 바깥 셸의 운영용 값(.env를 export해 둔 경우 등)이 섞이지 않게 지우고 시작한다
env -u GATEWAY_AUTH_HEADER -u SETTINGS_ADMIN_TOKEN -u BACKFILL_FROM -u HISTORY_KEEP_DAYS -u INSIGHT_INTERVAL_MIN \
  PORT="$PORT" GATEWAY_MODE=mock GATEWAY_BASE_URL="http://127.0.0.1:${GW_PORT}" \
  POLL_INTERVAL_SEC=10 INSIGHT_MODE=rule \
  SETTINGS_FILE="$TMP/settings.json" HISTORY_DIR="$TMP/history" \
  node --import tsx apps/server/src/main.ts >"$TMP/server.log" 2>&1 &
SV_PID=$!

echo "[smoke-live] /api/health 대기 (최대 ${TIMEOUT}초)"
ready=0
SECONDS=0
while [ "$SECONDS" -lt "$TIMEOUT" ]; do
  kill -0 "$GW_PID" 2>/dev/null || fail "Mock Gateway가 종료되었습니다"
  kill -0 "$SV_PID" 2>/dev/null || fail "분석 서버가 종료되었습니다"
  if node --input-type=module -e "
      const r = await fetch(process.argv[1] + '/api/health', { signal: AbortSignal.timeout(3000) }).catch(() => null);
      const j = r && r.ok ? await r.json().catch(() => null) : null;
      process.exit(j && j.snapshot === true ? 0 : 1);" "$BASE" 2>/dev/null; then
    ready=1
    break
  fi
  sleep 1
done
[ "$ready" = 1 ] || fail "${TIMEOUT}초 안에 /api/health 가 snapshot: true 가 되지 않았습니다"
echo "[smoke-live] 확인: /api/health snapshot: true (${SECONDS}초)"

mkdir -p "$RUNS" || fail "실행 폴더를 만들 수 없습니다 ($RUNS)"
RUNS="$(cd "$RUNS" && pwd)"
touch "$TMP/before"

echo "[smoke-live] 파이프라인 한 바퀴 (--no-publish, 실제 claude) — 몇 분 걸립니다"
python3 scripts/agents/run_pipeline.py --server "$BASE" --runs "$RUNS" --no-publish --timeout "$SKILL_TIMEOUT"
rc=$?

# 이번에 만든 실행 폴더 (pipeline.log가 있는 가장 새 폴더)
for d in "$RUNS"/*/; do
  [ -f "${d}pipeline.log" ] && [ "${d}pipeline.log" -nt "$TMP/before" ] || continue
  if [ -z "$RUN_DIR" ] || [ "${d}pipeline.log" -nt "$RUN_DIR/pipeline.log" ]; then RUN_DIR="${d%/}"; fi
done

[ "$rc" = 0 ] || fail "run_pipeline.py 종료 코드 $rc (Claude 인증이 없으면 skill 단계가 '실행 실패'로 끝납니다)"
[ -n "$RUN_DIR" ] || fail "실행 폴더를 찾지 못했습니다 ($RUNS)"
echo "[smoke-live] 확인: 한 바퀴 종료 코드 0 ($RUN_DIR)"

check_run "$RUN_DIR" || fail "실행 폴더 확인에서 문제가 나왔습니다"
echo "[smoke-live] 확인: 출력 5개 형식 검사 통과 · 6개 에이전트 시작/완료 · 접근 점검 이상 없음"

echo "[smoke-live] 통과 · 로그 $RUN_DIR/pipeline.log"
exit 0
