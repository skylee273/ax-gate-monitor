import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkAdminToken } from '../guard.js';

describe('관리 토큰 확인', () => {
  it('토큰 미설정이면 open', () => {
    expect(checkAdminToken(undefined, undefined)).toBe('open');
    expect(checkAdminToken('', 'anything')).toBe('open');
  });
  it('일치하면 ok', () => expect(checkAdminToken('s3cret-토큰', 's3cret-토큰')).toBe('ok'));
  it('다르면 denied', () => expect(checkAdminToken('s3cret', 's3creT')).toBe('denied'));
  it('길이가 달라도 예외 없이 denied', () => {
    expect(checkAdminToken('s3cret', 's3')).toBe('denied');
    expect(checkAdminToken('s3cret', 's3cret-and-more')).toBe('denied');
    expect(checkAdminToken('s3cret', '')).toBe('denied');
  });
  it('글자 수는 같고 바이트 수가 다른 값', () => expect(checkAdminToken('abcd', '가나다라')).toBe('denied'));
  it('문자열이 아니면 denied', () => {
    for (const v of [undefined, null, 123, ['s3cret'], ['s3cret', 's3cret'], { token: 's3cret' }, true]) {
      expect(checkAdminToken('s3cret', v)).toBe('denied');
    }
  });
  it('공백을 다듬지 않는다', () => {
    expect(checkAdminToken('s3cret', ' s3cret')).toBe('denied');
    expect(checkAdminToken('s3cret', 's3cret\n')).toBe('denied');
  });
  it('timingSafeEqual을 쓰고 토큰을 로그에 남기지 않는다', () => {
    const src = readFileSync(fileURLToPath(new URL('../guard.ts', import.meta.url)), 'utf8');
    expect(src).toContain('timingSafeEqual');
    expect(src).not.toMatch(/console\.(log|warn|error|info|debug)/);
  });
});
