/**
 * 설정 변경 보호 (ADR-007).
 * 로그인이 없으므로 설정을 바꾸는 요청(PUT /api/settings, POST /api/insight/refresh)만 관리 토큰으로 막는다.
 * 토큰 값은 로그 · 응답에 남기지 않는다.
 */
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { ADMIN_TOKEN_HEADER, ADMIN_TOKEN_REQUIRED, type ServerMeta, type Settings, type SettingsResponse } from '@ax/shared';

export const ADMIN_TOKEN_ENV = 'SETTINGS_ADMIN_TOKEN';
export { ADMIN_TOKEN_HEADER };

/** 환경변수에서 관리 토큰을 읽는다. 없거나 비어 있으면 null(보호하지 않음). 앞뒤 공백은 뗀다 */
export function readAdminToken(env: Record<string, string | undefined>): string | null {
  const t = env[ADMIN_TOKEN_ENV]?.trim();
  return t ? t : null;
}

/** 요청 머리말 값이 토큰과 같은가. 길이가 다르면 바로 거절하고, 같으면 걸린 시간으로 값을 짐작할 수 없게 비교한다 */
export function tokenMatches(expected: string, given: unknown): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(given, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface SettingsRouteDeps {
  /** warnings: 읽은 설정 파일에서 기본값으로 바꾸거나 버린 항목 경로 (결정 #53) */
  settings: { get(): Settings; save(next: unknown): Promise<Settings>; warnings(): string[] };
  engine: { onSettingsChanged(): void; refreshInsight(): Promise<unknown> };
  /** null이면 누구나 변경할 수 있다 */
  adminToken: string | null;
}

/** 설정 조회 · 변경, 인사이트 새로 만들기, 보호 여부(/api/meta) 라우트 */
export function registerSettingsRoutes(app: FastifyInstance, { settings, engine, adminToken }: SettingsRouteDeps) {
  const guard = async (req: FastifyRequest, reply: FastifyReply) => {
    if (adminToken === null) return;
    if (!tokenMatches(adminToken, req.headers[ADMIN_TOKEN_HEADER])) return reply.status(401).send({ error: ADMIN_TOKEN_REQUIRED });
  };

  /** 설정 변경이 토큰으로 보호되는가 (토큰 값은 내보내지 않는다) */
  app.get('/api/meta', async (): Promise<ServerMeta> => ({ settingsProtected: adminToken !== null }));

  /** 설정 + 설정 파일 경고(항목 경로만, 결정 #53) */
  app.get('/api/settings', async (): Promise<SettingsResponse> => ({ ...settings.get(), settingsWarnings: settings.warnings() }));
  app.put('/api/settings', { preHandler: guard }, async (req, reply) => {
    try {
      const saved = await settings.save(req.body);
      engine.onSettingsChanged();
      return { ...saved, settingsWarnings: settings.warnings() } satisfies SettingsResponse;
    } catch (e) {
      if (e instanceof ZodError) return reply.status(400).send({ message: e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ') });
      throw e;
    }
  });

  app.post('/api/insight/refresh', { preHandler: guard }, async (_req, reply) => {
    try {
      return await engine.refreshInsight();
    } catch (e) {
      return reply.status(502).send({ message: e instanceof Error ? e.message : String(e) });
    }
  });
}
