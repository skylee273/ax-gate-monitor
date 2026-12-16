/**
 * Mock API Gateway 기동 — 환경변수 · 설정 파일을 읽고 listen만 한다 (앱은 app.ts).
 *
 * 환경변수 (`.env` 파일은 자동으로 읽히지 않는다 — 명령 앞에 붙이거나 화면의 더미 데이터 탭에서 바꾼다)
 *   PORT=4100
 *   SIM_CONFIG_FILE=apps/mock-gateway/data/sim-config.json
 *                            적용한 설정을 저장하는 파일. 있으면 이 파일로 뜨고 아래 SIM_* 는 쓰지 않는다
 *   SIM_DATE=2026-12-14      시뮬레이션 날짜 (기본: 오늘, KST)
 *   SIM_START=15:20          기동 시점의 시뮬레이션 시각 (KST)
 *   SIM_SPEED=1              배속 (1 = 실시간)
 *   SAFETY_LAG_SEC=30        이 시간 이내 행은 아직 반환하지 않음 (지연 커밋 대비)
 */
import { fileURLToPath } from 'node:url';
import { createApp, loadSimConfig } from './app.js';

const env = process.env;
const PORT = Number(env.PORT || 4100);
const lagSec = Number(env.SAFETY_LAG_SEC || 30);
const SAFETY_LAG_MS = (Number.isFinite(lagSec) && lagSec >= 0 ? lagSec : 30) * 1000;
const CONFIG_FILE = env.SIM_CONFIG_FILE || fileURLToPath(new URL('../data/sim-config.json', import.meta.url));

const { config, source } = loadSimConfig({ file: CONFIG_FILE, env });
if (source === 'file') {
  console.log(`[mock-gateway] 설정 파일로 뜹니다: ${CONFIG_FILE}`);
  if (env.SIM_DATE || env.SIM_START || env.SIM_SPEED) console.warn('[mock-gateway] 설정 파일이 있어 SIM_DATE · SIM_START · SIM_SPEED는 쓰지 않습니다');
}

const app = createApp({ config, configFile: CONFIG_FILE, clock: Date.now, safetyLagMs: SAFETY_LAG_MS });
app.listen({ port: PORT, host: '0.0.0.0' }).then(() => console.log(`[mock-gateway] http://localhost:${PORT}`));
