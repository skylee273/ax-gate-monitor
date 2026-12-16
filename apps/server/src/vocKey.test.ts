import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { vocFeedKey } from './vocKey.js';

const T = Date.parse('2026-12-14T13:30:00+09:00');

describe('VOC 피드 식별 키 — 원본 VOC_NO를 화면에 내지 않는다', () => {
  it('형식: "v" + 12자리 16진수, 같은 입력이면 같은 키 (스냅샷이 바뀌어도 같은 글)', () => {
    const k = vocFeedKey(T, 'VOC-2026-000123');
    expect(k).toMatch(/^v[0-9a-f]{12}$/);
    expect(vocFeedKey(T, 'VOC-2026-000123')).toBe(k);
  });
  it('키 = sha256("접수 epoch ms|VOC_NO") 앞 12자리 — 입력 문자열을 손으로 맞춰 본다', () => {
    const expected = 'v' + createHash('sha256').update(`${T}|V4`).digest('hex').slice(0, 12);
    expect(vocFeedKey(T, 'V4')).toBe(expected);
  });
  it('키에 원본 번호가 남지 않는다', () => {
    expect(vocFeedKey(T, '000123')).not.toContain('000123');
  });
  it('번호가 같아도 접수 시각이 다르면 다른 키, 시각이 같아도 번호가 다르면 다른 키', () => {
    expect(vocFeedKey(T, 'V1')).not.toBe(vocFeedKey(T + 1000, 'V1'));
    expect(vocFeedKey(T, 'V1')).not.toBe(vocFeedKey(T, 'V2'));
  });
});
