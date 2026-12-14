import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '@ax/shared';
import { ADMIN_TOKEN_HEADER, readAdminToken, registerSettingsRoutes, tokenMatches } from './guard.js';
import { SettingsStore } from './settings.js';

const TOKEN = 'gate-admin-2026';

describe('readAdminToken', () => {
  it('환경변수가 없거나 비어 있으면(공백만 포함) null — 보호하지 않음', () => {
    expect(readAdminToken({})).toBeNull();
    expect(readAdminToken({ SETTINGS_ADMIN_TOKEN: '' })).toBeNull();
    expect(readAdminToken({ SETTINGS_ADMIN_TOKEN: '   ' })).toBeNull();
  });
  it('앞뒤 공백은 뗀다 (HTTP 머리말 값은 앞뒤 공백이 떼여 도착한다)', () => {
    expect(readAdminToken({ SETTINGS_ADMIN_TOKEN: ` ${TOKEN} ` })).toBe(TOKEN);
  });
});

describe('tokenMatches', () => {
  it('같으면 true', () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
  });
  it('길이가 다르면 거절 (앞부분만 같아도)', () => {
    expect(tokenMatches(TOKEN, TOKEN.slice(0, -1))).toBe(false);
    expect(tokenMatches(TOKEN, `${TOKEN}x`)).toBe(false);
    expect(tokenMatches(TOKEN, '')).toBe(false);
  });
  it('길이가 같고 값이 다르면 거절', () => {
    expect(tokenMatches(TOKEN, 'gate-admin-2027')).toBe(false);
  });
  it('머리말이 없거나 여러 번 왔으면 거절', () => {
    expect(tokenMatches(TOKEN, undefined)).toBe(false);
    expect(tokenMatches(TOKEN, [TOKEN, TOKEN])).toBe(false);
  });
});

describe('설정 변경 보호 (라우트)', () => {
  let dir: string;
  let app: FastifyInstance;
  let store: SettingsStore;
  let changed: number;
  let refreshed: number;

  const build = async (adminToken: string | null) => {
    app = Fastify({ logger: false });
    registerSettingsRoutes(app, {
      settings: store,
      engine: {
        onSettingsChanged: () => void changed++,
        refreshInsight: async () => {
          refreshed++;
          return { title: 'ok' };
        },
      },
      adminToken,
    });
    await app.ready();
  };
  const next = (): Settings => ({ ...structuredClone(DEFAULT_SETTINGS), targetWaitMin: 15 });
  const put = (headers: Record<string, string> = {}) => app.inject({ method: 'PUT', url: '/api/settings', payload: next(), headers });
  const refresh = (headers: Record<string, string> = {}) => app.inject({ method: 'POST', url: '/api/insight/refresh', headers });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ax-guard-'));
    store = new SettingsStore(join(dir, 'settings.json'));
    await store.load();
    changed = 0;
    refreshed = 0;
  });
  afterEach(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });

  describe('토큰이 설정된 서버', () => {
    beforeEach(() => build(TOKEN));

    it('머리말 없이 설정을 바꾸면 401 admin_token_required, 설정은 그대로', async () => {
      const res = await put();
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'admin_token_required' });
      expect(store.get()).toEqual(DEFAULT_SETTINGS);
      expect(changed).toBe(0);
    });
    it('토큰이 틀리면 401, 설정은 그대로', async () => {
      const res = await put({ [ADMIN_TOKEN_HEADER]: 'gate-admin-2027' });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({ error: 'admin_token_required' });
      expect(store.get()).toEqual(DEFAULT_SETTINGS);
    });
    it('토큰이 맞으면 200이고 저장된다', async () => {
      const res = await put({ [ADMIN_TOKEN_HEADER]: TOKEN });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(next());
      expect(store.get().targetWaitMin).toBe(15);
      expect(changed).toBe(1);
    });
    it('토큰이 맞아도 범위 밖 값은 400', async () => {
      const res = await app.inject({ method: 'PUT', url: '/api/settings', payload: { ...next(), targetWaitMin: 0 }, headers: { [ADMIN_TOKEN_HEADER]: TOKEN } });
      expect(res.statusCode).toBe(400);
    });
    it('인사이트 새로 만들기도 같은 규칙: 없음 · 틀림 401, 맞음 200', async () => {
      expect((await refresh()).statusCode).toBe(401);
      expect((await refresh({ [ADMIN_TOKEN_HEADER]: 'x' })).statusCode).toBe(401);
      expect(refreshed).toBe(0);
      const ok = await refresh({ [ADMIN_TOKEN_HEADER]: TOKEN });
      expect(ok.statusCode).toBe(200);
      expect(refreshed).toBe(1);
    });
    it('조회는 토큰 없이 200', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/settings' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(DEFAULT_SETTINGS);
    });
    it('GET /api/meta → settingsProtected true, 설정 조회에는 보호 여부를 덧붙이지 않는다', async () => {
      const meta = await app.inject({ method: 'GET', url: '/api/meta' });
      expect(meta.statusCode).toBe(200);
      expect(meta.json()).toEqual({ settingsProtected: true });
      expect((await app.inject({ method: 'GET', url: '/api/settings' })).json()).not.toHaveProperty('_protected');
    });
    it('어떤 응답에도 토큰 값이 담기지 않는다', async () => {
      const bodies = [
        (await put()).body,
        (await put({ [ADMIN_TOKEN_HEADER]: 'wrong' })).body,
        (await put({ [ADMIN_TOKEN_HEADER]: TOKEN })).body,
        (await app.inject({ method: 'GET', url: '/api/meta' })).body,
        (await app.inject({ method: 'GET', url: '/api/settings' })).body,
      ];
      for (const b of bodies) expect(b).not.toContain(TOKEN);
    });
  });

  describe('토큰이 설정되지 않은 서버', () => {
    beforeEach(() => build(null));

    it('누구나 설정을 바꿀 수 있다 (머리말이 있든 없든 200)', async () => {
      expect((await put()).statusCode).toBe(200);
      expect((await put({ [ADMIN_TOKEN_HEADER]: 'anything' })).statusCode).toBe(200);
      expect(store.get().targetWaitMin).toBe(15);
    });
    it('인사이트 새로 만들기 200, 조회 200', async () => {
      expect((await refresh()).statusCode).toBe(200);
      expect((await app.inject({ method: 'GET', url: '/api/settings' })).statusCode).toBe(200);
    });
    it('GET /api/meta → settingsProtected false', async () => {
      expect((await app.inject({ method: 'GET', url: '/api/meta' })).json()).toEqual({ settingsProtected: false });
    });
  });
});
