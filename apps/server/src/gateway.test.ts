import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SIM_CONFIG, type SimConfigState } from '@ax/shared';
import { GatewayClient, GatewayHttpError, SimConfigRejectedError } from './gateway.js';

const STATE: SimConfigState = {
  config: DEFAULT_SIM_CONFIG, defaults: DEFAULT_SIM_CONFIG, generation: 2, appliedAt: '2026-12-16T10:00:00+09:00',
  day: '20261216', simNow: '2026-12-16T15:20:00+09:00', totals: { bills: 2768, events: 24987, voc: 903 },
};

/** fetch를 가로채 부른 내역을 남기고 정해진 응답을 준다 */
function stubFetch(status: number, body: unknown) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (url: URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}

describe('GatewayClient — 시뮬레이터 설정', () => {
  afterEach(() => vi.unstubAllGlobals());
  const g = new GatewayClient({ baseUrl: 'http://sim.test:4100' });

  it('simConfig: GET /_sim/config 응답을 그대로', async () => {
    const calls = stubFetch(200, STATE);
    expect(await g.simConfig()).toEqual(STATE);
    expect(calls).toEqual([{ url: 'http://sim.test:4100/_sim/config', method: 'GET', body: undefined }]);
  });

  it('simInfo: GET /_sim/info', async () => {
    const calls = stubFetch(200, { day: '20261201', generation: 3, appliedAt: STATE.appliedAt, config: DEFAULT_SIM_CONFIG });
    expect((await g.simInfo()).day).toBe('20261201');
    expect(calls[0].url).toBe('http://sim.test:4100/_sim/info');
  });

  it('putSimConfig: 본문을 PUT으로 보내고 응답을 그대로', async () => {
    const calls = stubFetch(200, STATE);
    const body = { ...DEFAULT_SIM_CONFIG, salesScale: 1.5 };
    expect(await g.putSimConfig(body)).toEqual(STATE);
    expect(calls).toEqual([{ url: 'http://sim.test:4100/_sim/config', method: 'PUT', body }]);
  });

  it('putSimConfig: Gateway 400이면 메시지와 errors를 담은 SimConfigRejectedError', async () => {
    stubFetch(400, { code: 'BAD_REQUEST', message: '시뮬레이터 설정이 올바르지 않습니다', errors: ['speed: 1~60 사이여야 합니다 (받은 값 0)', 'seed: null이거나 정수'] });
    const e = await g.putSimConfig({}).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SimConfigRejectedError);
    expect(e).toMatchObject({ message: '시뮬레이터 설정이 올바르지 않습니다', errors: ['speed: 1~60 사이여야 합니다 (받은 값 0)', 'seed: null이거나 정수'] });
  });

  it('putSimConfig: 400인데 errors가 없으면 빈 목록', async () => {
    stubFetch(400, { code: 'BAD_REQUEST', message: 'Body cannot be empty' });
    await expect(g.putSimConfig(undefined)).rejects.toMatchObject({ message: 'Body cannot be empty', errors: [] });
  });

  it('400이 아닌 실패는 상태 코드를 담은 GatewayHttpError (메시지 형식은 그대로)', async () => {
    stubFetch(500, { code: 'INTERNAL', message: 'x' });
    const e = await g.putSimConfig(DEFAULT_SIM_CONFIG).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GatewayHttpError);
    expect(e).not.toBeInstanceOf(SimConfigRejectedError);
    expect((e as GatewayHttpError).status).toBe(500);
    expect((e as Error).message).toMatch(/^Gateway 500 \/_sim\/config: /);
  });
});
