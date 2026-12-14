import { describe, expect, it } from 'vitest';
import { maskPii } from '../mask.js';

describe('VOC 개인정보 가리기', () => {
  it('휴대전화: 하이픈·붙여쓰기·국가번호', () => {
    const r = maskPii('연락처 010-9876-5432 또는 01098765432, 해외에서는 +82 10-9876-5432 로 주세요');
    expect(r.text).not.toMatch(/9876|5432/);
    expect(r.counts.phone).toBe(3);
    expect(r.text.match(/\[전화\]/g)).toHaveLength(3);
  });
  it('이메일', () => {
    const r = maskPii('회신은 minsu.kim+duty@example.co.kr 로 부탁드립니다');
    expect(r.text).toContain('[이메일]');
    expect(r.text).not.toContain('example.co.kr');
    expect(r.counts.email).toBe(1);
  });
  it('여권번호·주민번호·카드번호', () => {
    const r = maskPii('여권 M12345678, 주민 900101-1234567, 카드 1234-5678-9012-3456 / 1234 5678 9012 3456');
    expect(r.text).toContain('[여권]');
    expect(r.text).toContain('[주민번호]');
    expect(r.text).not.toMatch(/M12345678|1234567|9012/);
    expect(r.counts.passport).toBe(1);
    expect(r.counts.rrn).toBe(1);
    expect(r.counts.card).toBe(2);
  });
  it('10자리 이상 숫자는 번호로 가린다', () => {
    const r = maskPii('주문번호 20261214000123 건 확인 바랍니다');
    expect(r.text).toContain('[번호]');
    expect(r.text).not.toContain('20261214000123');
    expect(r.counts.number).toBe(1);
  });
  it('호칭과 붙은 이름은 가리고 호칭은 남긴다', () => {
    const r = maskPii('김민수 고객이 문의했고 박지영님도 같은 편입니다. 이서연 씨는 수령 완료.');
    expect(r.text).not.toMatch(/김민수|박지영|이서연/);
    expect(r.text).toContain('[이름] 고객');
    expect(r.text).toContain('[이름]님');
    expect(r.counts.name).toBe(3);
  });
  it('분석에 필요한 정보는 남긴다', () => {
    const src = 'KE123편 15:30 출발인데 T1 인도장 동 에서 40분 대기, 35,000원 상품 미수령. OZ8901도 동일.';
    const r = maskPii(src);
    expect(r.text).toBe(src);
    expect(Object.values(r.counts).every((n) => n === 0)).toBe(true);
  });
  it('일반 명사 + 호칭은 이름으로 가리지 않는다', () => {
    const src = '대기 고객이 너무 많고 외국인 고객님 안내가 부족합니다. 면세점 고객 응대 개선 필요.';
    const r = maskPii(src);
    expect(r.text).toBe(src);
    expect(r.counts.name).toBe(0);
  });
  it('여러 종류가 섞여도 각각 센다', () => {
    const r = maskPii('최영호 고객(010-1111-2222, yh@test.com) KE907 16:10 편, 빌 3012345678901');
    expect(r.text).toContain('KE907');
    expect(r.text).toContain('16:10');
    expect(r.counts).toMatchObject({ phone: 1, email: 1, name: 1, number: 1 });
    expect(r.text).not.toMatch(/최영호|1111|yh@|3012345678901/);
  });
  it('빈 문자열', () => {
    const r = maskPii('');
    expect(r.text).toBe('');
    expect(r.counts).toEqual({ phone: 0, email: 0, passport: 0, rrn: 0, card: 0, number: 0, name: 0 });
  });
});
