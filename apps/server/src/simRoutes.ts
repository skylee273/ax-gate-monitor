/**
 * 더미 데이터(시뮬레이터) 설정 라우트: GET · PUT /api/sim/config.
 * Mock Gateway의 /_sim/config를 그대로 전달한다. 실제 Gateway 모드에서는 Gateway로 아무것도 보내지 않고 404.
 * PUT은 받은 자료를 모두 비우는 변경 요청이므로 설정 저장과 같은 관리 토큰 검사(guard.ts의 tokenMatches, ADR-007)를 거친다.
 * 설정 값만 오가므로 개인정보는 없다. 토큰 값은 로그 · 응답에 남기지 않는다.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ADMIN_TOKEN_HEADER, ADMIN_TOKEN_REQUIRED, describeSimChanges, type SimConfigState } from '@ax/shared';
import { SimConfigRejectedError, type GatewayClient } from './gateway.js';
import { tokenMatches } from './guard.js';
import type { HistoryStore } from './history.js';

export const SIM_GATEWAY_MODE_MESSAGE = '실제 Gateway 연결에서는 더미 데이터 설정을 쓸 수 없습니다';

export interface SimRouteDeps {
  mode: 'mock' | 'gateway';
  gateway: Pick<GatewayClient, 'simConfig' | 'putSimConfig'>;
  engine: { resetForSim(): Promise<void> };
  /** 이력 저장소. null이면 이력을 남기지 않는다 */
  history: Pick<HistoryStore, 'append'> | null;
  /** null이면 누구나 변경할 수 있다 */
  adminToken: string | null;
}

/** Gateway에 닿지 않았거나 400이 아닌 오류 → 502 문구 */
const unreachable = (e: unknown) => ({ message: `Mock Gateway에 닿지 않습니다: ${e instanceof Error ? e.message : String(e)}` });

export function registerSimRoutes(app: FastifyInstance, { mode, gateway, engine, history, adminToken }: SimRouteDeps) {
  // 설정 저장(PUT /api/settings)과 같은 검사: 토큰이 설정돼 있으면 x-admin-token이 같아야 한다
  const guard = async (req: FastifyRequest, reply: FastifyReply) => {
    if (adminToken === null) return;
    if (!tokenMatches(adminToken, req.headers[ADMIN_TOKEN_HEADER])) return reply.status(401).send({ error: ADMIN_TOKEN_REQUIRED });
  };

  app.get('/api/sim/config', async (_req, reply) => {
    if (mode !== 'mock') return reply.status(404).send({ message: SIM_GATEWAY_MODE_MESSAGE });
    try {
      return await gateway.simConfig();
    } catch (e) {
      return reply.status(502).send(unreachable(e));
    }
  });

  app.put('/api/sim/config', { preHandler: guard }, async (req, reply) => {
    if (mode !== 'mock') return reply.status(404).send({ message: SIM_GATEWAY_MODE_MESSAGE });
    let prev: SimConfigState;
    let next: SimConfigState;
    try {
      // 변경 문장을 만들려고 적용 전 설정을 먼저 읽는다
      prev = await gateway.simConfig();
      next = await gateway.putSimConfig(req.body);
    } catch (e) {
      if (e instanceof SimConfigRejectedError) return reply.status(400).send({ message: e.message, errors: e.errors });
      return reply.status(502).send(unreachable(e));
    }
    if (history) {
      // 적용 직후의 시뮬레이터 시각으로 남긴다 (새 하루의 이력과 같은 날짜 파일). 실패해도 적용은 이미 됐으므로 계속한다
      try {
        await history.append({ kind: 'sim-change', t: Date.parse(next.simNow), generation: next.generation, changes: describeSimChanges(prev.config, next.config) });
      } catch (e) {
        console.warn('[sim] 설정 적용 이력 쓰기 실패 (적용은 계속):', e instanceof Error ? e.message : e);
      }
    }
    await engine.resetForSim();
    return next;
  });
}
