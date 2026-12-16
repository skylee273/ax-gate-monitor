import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_TOKEN_HEADER, ADMIN_TOKEN_REQUIRED, DEFAULT_SIM_CONFIG, type SimConfig, type SimConfigState } from '@ax/shared';
import { GatewayHttpError, SimConfigRejectedError } from './gateway.js';
import type { HistoryRecord } from './history.js';
import { registerSimRoutes, SIM_GATEWAY_MODE_MESSAGE } from './simRoutes.js';

const TOKEN = 'gate-admin-2026';
const state = (config: SimConfig, generation: number): SimConfigState => ({
  config, defaults: DEFAULT_SIM_CONFIG, generation, appliedAt: '2026-12-16T10:00:00+09:00', day: '20261216',
  simNow: '2026-12-16T15:20:00+09:00', totals: { bills: 2768, events: 24987, voc: 903 },
});
const NEXT: SimConfig = { ...structuredClone(DEFAULT_SIM_CONFIG), salesScale: 1.5 };

/** 가짜 Mock Gateway: 부른 내역을 남긴다. down이면 연결 실패, reject면 400 */
function fakeGateway(o: { down?: boolean; reject?: string[]; status?: number } = {}) {
  let current = state(structuredClone(DEFAULT_SIM_CONFIG), 1);
  const calls: string[] = [];
  const fail = () => {
    if (o.down) throw new TypeError('fetch failed');
    if (o.status) throw new GatewayHttpError(o.status, '/_sim/config', '{"code":"INTERNAL"}');
  };
  return {
    calls,
    simConfig: async () => {
      calls.push('GET');
      fail();
      return current;
    },
    putSimConfig: async (body: unknown) => {
      calls.push('PUT');
      fail();
      if (o.reject) throw new SimConfigRejectedError('시뮬레이터 설정이 올바르지 않습니다', o.reject);
      current = state(body as SimConfig, current.generation + 1);
      return current;
    },
  };
}

describe('시뮬레이터 설정 라우트 (/api/sim/config)', () => {
  let app: FastifyInstance;
  afterEach(async () => {
    await app?.close();
    vi.restoreAllMocks();
  });

  const build = async (o: { mode?: 'mock' | 'gateway'; adminToken?: string | null; gateway?: ReturnType<typeof fakeGateway>; historyFails?: boolean } = {}) => {
    const gateway = o.gateway ?? fakeGateway();
    const history: HistoryRecord[] = [];
    let resets = 0;
    app = Fastify({ logger: false });
    registerSimRoutes(app, {
      mode: o.mode ?? 'mock',
      gateway,
      engine: {
        resetForSim: async () => {
          resets++;
        },
      },
      history: {
        append: async (r) => {
          if (o.historyFails) throw new Error('디스크 가득');
          history.push(r);
        },
      },
      adminToken: o.adminToken === undefined ? TOKEN : o.adminToken,
    });
    await app.ready();
    return { gateway, history, resets: () => resets };
  };
  const put = (body: unknown, token: string | null = TOKEN) =>
    app.inject({ method: 'PUT', url: '/api/sim/config', payload: body as object, headers: token ? { [ADMIN_TOKEN_HEADER]: token } : {} });

  it('GET: Gateway 응답을 그대로', async () => {
    await build();
    const res = await app.inject({ method: 'GET', url: '/api/sim/config' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual(state(DEFAULT_SIM_CONFIG, 1));
  });

  it('GET은 토큰 없이도 된다 (읽기)', async () => {
    await build();
    expect((await app.inject({ method: 'GET', url: '/api/sim/config' })).statusCode).toBe(200);
  });

  it('PUT 성공: 200 · Gateway 응답 그대로 · 이력 sim-change 1건 · resetForSim 1회 (이력 → 초기화 순)', async () => {
    const ctx = await build();
    const res = await put(NEXT);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ generation: 2, config: { salesScale: 1.5 } });
    expect(ctx.resets()).toBe(1);
    expect(ctx.history).toEqual([
      { kind: 'sim-change', t: Date.parse('2026-12-16T15:20:00+09:00'), generation: 2, changes: ['판매량 배율 1 → 1.5'] },
    ]);
    expect(ctx.gateway.calls).toEqual(['GET', 'PUT']); // 변경 문장을 위해 적용 전 설정을 먼저 읽는다
  });

  it('PUT: 토큰이 설정돼 있으면 없거나 틀린 토큰은 401이고 Gateway에 아무것도 보내지 않는다', async () => {
    const ctx = await build();
    for (const token of [null, 'wrong-token-2026', `${TOKEN}x`]) {
      const res = await put(NEXT, token);
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: ADMIN_TOKEN_REQUIRED });
    }
    expect(ctx.gateway.calls).toEqual([]);
    expect(ctx.resets()).toBe(0);
    expect(ctx.history).toEqual([]);
  });

  it('PUT: 토큰이 설정되지 않았으면 누구나 (설정 저장과 같은 방식)', async () => {
    const ctx = await build({ adminToken: null });
    expect((await put(NEXT, null)).statusCode).toBe(200);
    expect(ctx.resets()).toBe(1);
  });

  it('PUT: Gateway 400이면 400 { message, errors } 이고 초기화 · 이력 없음', async () => {
    const errors = ['speed: 1~60 사이여야 합니다 (받은 값 0)'];
    const ctx = await build({ gateway: fakeGateway({ reject: errors }) });
    const res = await put({ ...NEXT, speed: 0 });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ message: '시뮬레이터 설정이 올바르지 않습니다', errors });
    expect(ctx.resets()).toBe(0);
    expect(ctx.history).toEqual([]);
  });

  it('실제 Gateway 모드: GET · PUT 모두 404이고 Gateway에 아무것도 보내지 않는다', async () => {
    const ctx = await build({ mode: 'gateway' });
    const get = await app.inject({ method: 'GET', url: '/api/sim/config' });
    expect(get.statusCode).toBe(404);
    expect(get.json()).toEqual({ message: SIM_GATEWAY_MODE_MESSAGE });
    expect(SIM_GATEWAY_MODE_MESSAGE).toBe('실제 Gateway 연결에서는 더미 데이터 설정을 쓸 수 없습니다');
    const res = await put(NEXT);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ message: SIM_GATEWAY_MODE_MESSAGE });
    expect(ctx.gateway.calls).toEqual([]);
    expect(ctx.resets()).toBe(0);
  });

  it('실제 Gateway 모드에서도 PUT 토큰 검사는 먼저 한다 (토큰 없으면 401)', async () => {
    await build({ mode: 'gateway' });
    expect((await put(NEXT, null)).statusCode).toBe(401);
  });

  it('Gateway에 닿지 않으면 GET · PUT 모두 502 { message }이고 초기화 · 이력 없음', async () => {
    const ctx = await build({ gateway: fakeGateway({ down: true }) });
    const get = await app.inject({ method: 'GET', url: '/api/sim/config' });
    expect(get.statusCode).toBe(502);
    expect(typeof get.json().message).toBe('string');
    const res = await put(NEXT);
    expect(res.statusCode).toBe(502);
    expect(res.json().message).toContain('Mock Gateway');
    expect(ctx.resets()).toBe(0);
    expect(ctx.history).toEqual([]);
  });

  it('Gateway가 400이 아닌 오류를 주면 502', async () => {
    await build({ gateway: fakeGateway({ status: 500 }) });
    expect((await put(NEXT)).statusCode).toBe(502);
    expect((await app.inject({ method: 'GET', url: '/api/sim/config' })).statusCode).toBe(502);
  });

  it('이력 쓰기가 실패해도 적용(초기화)은 하고 200 (경고만, 기록 내용은 로그에 남기지 않는다)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = await build({ historyFails: true });
    expect((await put(NEXT)).statusCode).toBe(200);
    expect(ctx.resets()).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('판매량 배율');
  });
});
