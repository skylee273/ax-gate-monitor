#!/usr/bin/env bash
# 배포 묶음 확인: Mock Gateway와 분석 서버(웹 빌드 결과 포함)를 띄워 화면과 예측이 나오는지 본다.
#
#   bash scripts/smoke.sh
#
# 확인하는 것 (하나라도 틀리면 종료 코드 1):
#   1. 최대 90초 안에 GET /api/health 가 { snapshot: true }
#   2. GET / 가 HTML (웹 빌드 결과의 index.html)
#   3. GET /api/snapshot 의 forecast 가 null 이 아님
#   4. GET /api/snapshot 의 collector 가 실제로 수집에 성공한 상태 (lastPollAt 있음 · error 없음 · stale 아님 · billsTracked > 0)
#      — 서버는 수집에 실패해도 빈 스냅샷과 예측을 내므로 1~3만으로는 "자료가 들어왔다"를 알 수 없다.
#
# 환경변수:
#   SMOKE_PORT=4099            분석 서버 포트 (개발 기본 4000과 겹치지 않게)
#   SMOKE_GATEWAY_PORT=4199    Mock Gateway 포트 (개발 기본 4100과 겹치지 않게)
#                              주의: 4190 · 4045 · 6000 등 fetch 차단 포트는 쓸 수 없다 (Node fetch가 "bad port"로 거절)
#   SMOKE_TIMEOUT_SEC=90       health 대기 한도
#
# 설정 · 이력은 임시 폴더에 쓰고 끝나면 지운다 (apps/server/data 를 건드리지 않는다).
# AI 인사이트는 규칙 기반(INSIGHT_MODE=rule)으로 고정해 외부 API를 부르지 않는다.
# 띄운 프로세스는 성공 · 실패 · 중단(Ctrl+C) 어느 경우에도 스스로 정리한다.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

PORT="${SMOKE_PORT:-4099}"
GW_PORT="${SMOKE_GATEWAY_PORT:-4199}"
TIMEOUT="${SMOKE_TIMEOUT_SEC:-90}"
BASE="http://127.0.0.1:${PORT}"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ax-smoke.XXXXXX")"
GW_PID=""
SV_PID=""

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
  rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

fail() {
  echo "[smoke] 실패: $1" >&2
  for f in gateway server; do
    if [ -s "$TMP/$f.log" ]; then
      echo "── $f 로그 (끝 20줄) ──" >&2
      tail -n 20 "$TMP/$f.log" >&2
    fi
  done
  exit 1
}

# 응답을 받아 검사한다: check <이름> <node 스크립트(url은 process.argv[1])>
check() {
  node --input-type=module -e "$2" "$3" || fail "$1"
  echo "[smoke] 확인: $1"
}

[ -f apps/web/dist/index.html ] || fail "웹 빌드 결과가 없습니다 (apps/web/dist/index.html) — 먼저 npm run build"

# 포트가 이미 쓰이고 있으면 남의 서버를 검사하게 되므로 바로 멈춘다
for p in "$PORT" "$GW_PORT"; do
  if node -e "require('node:net').connect(Number(process.argv[1]),'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))" "$p"; then
    fail "포트 $p 가 이미 사용 중입니다 (SMOKE_PORT · SMOKE_GATEWAY_PORT 로 바꾸세요)"
  fi
done

echo "[smoke] Mock Gateway :$GW_PORT · 분석 서버 :$PORT 기동"
# 화면에서 저장한 시뮬레이터 설정 파일이 섞이지 않게 임시 폴더의 (없는) 파일을 쓴다
env -u SIM_DATE -u SAFETY_LAG_SEC PORT="$GW_PORT" SIM_START=15:20 SIM_SPEED=1 SIM_CONFIG_FILE="$TMP/sim-config.json" \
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
  POLL_INTERVAL_SEC=5 INSIGHT_MODE=rule \
  SETTINGS_FILE="$TMP/settings.json" HISTORY_DIR="$TMP/history" WEB_DIST="$ROOT/apps/web/dist" \
  node --import tsx apps/server/src/main.ts >"$TMP/server.log" 2>&1 &
SV_PID=$!

echo "[smoke] /api/health 대기 (최대 ${TIMEOUT}초)"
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
echo "[smoke] 확인: /api/health snapshot: true (${SECONDS}초)"

check "/ 가 HTML을 돌려준다" "
  const r = await fetch(process.argv[1] + '/');
  const t = await r.text();
  const ok = r.status === 200 && (r.headers.get('content-type') ?? '').startsWith('text/html') && /<div id=\"root\">/.test(t);
  if (!ok) console.error('status', r.status, 'content-type', r.headers.get('content-type'));
  process.exit(ok ? 0 : 1);" "$BASE"

check "/api/snapshot 의 forecast 가 null 이 아니다" "
  const r = await fetch(process.argv[1] + '/api/snapshot');
  const j = r.ok ? await r.json() : null;
  const ok = !!j && j.forecast !== null && j.forecast !== undefined && typeof j.forecast === 'object';
  if (!ok) console.error('status', r.status, 'forecast', j ? j.forecast : null);
  process.exit(ok ? 0 : 1);" "$BASE"

check "/api/snapshot 의 collector 가 수집 성공 상태다" "
  const r = await fetch(process.argv[1] + '/api/snapshot');
  const c = r.ok ? (await r.json()).collector : null;
  const ok = !!c && c.lastPollAt !== null && c.error === null && c.stale === false && c.billsTracked > 0;
  if (!ok) console.error('status', r.status, 'collector', JSON.stringify(c));
  process.exit(ok ? 0 : 1);" "$BASE"

echo "[smoke] 통과"
exit 0
