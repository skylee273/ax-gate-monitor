import { describe, expect, it } from 'vitest';
import { ADMIN_TOKEN_STORAGE_KEY, adminHeaders, clearAdminToken, isSendableToken, readAdminToken, tokenErrorText, writeAdminToken } from './adminToken';

/** sessionStorage 대역 */
const fakeStorage = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    size: () => m.size,
  };
};

describe('관리 비밀번호 보관 (sessionStorage)', () => {
  it('쓰고 읽고 지운다', () => {
    const s = fakeStorage();
    expect(readAdminToken(s)).toBeNull();
    writeAdminToken('gate-admin', s);
    expect(s.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('gate-admin');
    expect(readAdminToken(s)).toBe('gate-admin');
    clearAdminToken(s);
    expect(readAdminToken(s)).toBeNull();
    expect(s.size()).toBe(0);
  });
  it('저장소가 없거나(테스트 · 서버 환경) 막혀 있어도 던지지 않는다', () => {
    expect(readAdminToken(null)).toBeNull();
    expect(() => writeAdminToken('x', null)).not.toThrow();
    const blocked = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
    expect(readAdminToken(blocked)).toBeNull();
    expect(() => writeAdminToken('x', blocked)).not.toThrow();
    expect(() => clearAdminToken(blocked)).not.toThrow();
  });
});

describe('adminHeaders', () => {
  it('값이 있으면 x-admin-token 머리말, 없으면 빈 객체', () => {
    expect(adminHeaders('gate-admin')).toEqual({ 'x-admin-token': 'gate-admin' });
    expect(adminHeaders(null)).toEqual({});
    expect(adminHeaders('')).toEqual({});
  });
});

describe('isSendableToken', () => {
  it('머리말에 실을 수 있는 글자(ASCII 표시 문자)만 통과', () => {
    expect(isSendableToken('gate-admin_2026!')).toBe(true);
    expect(isSendableToken('with space')).toBe(true);
    expect(isSendableToken('')).toBe(false);
    expect(isSendableToken('비밀번호')).toBe(false);
    expect(isSendableToken('a\nb')).toBe(false);
  });
});

describe('tokenErrorText', () => {
  it('비밀번호를 보냈는데 401이면 "맞지 않습니다", 보내지 않았으면 입력 안내', () => {
    expect(tokenErrorText(true)).toBe('관리 비밀번호가 맞지 않습니다');
    expect(tokenErrorText(false)).toBe('관리 비밀번호를 입력한 뒤 다시 저장하세요');
  });
});
