import { describe, expect, it } from 'vitest';
import type { Insight } from '@ax/shared';
import { insightSource } from './insightSource';

const base: Insight = {
  generatedAt: '2026-12-14T15:32:00+09:00', source: 'rule', model: null, headline: { title: '특이사항 없음', clusterId: null },
  summary: '', causes: [], actions: [], cards: [], clusterNotes: {},
};

describe('insightSource', () => {
  it('규칙 기반 · AI 분석은 기존 표기 그대로', () => {
    expect(insightSource(base)).toEqual({ kind: 'rule', text: '규칙 기반', title: null, received: null });
    expect(insightSource({ ...base, source: 'llm', model: 'claude-opus-5-5' }).text).toBe('AI 분석 · claude-opus-5-5');
    expect(insightSource({ ...base, source: 'llm' }).text).toBe('AI 분석');
  });

  it('에이전트 분석은 기준 시각(KST HH:MM)을 함께 쓰고, 받은 시각과 실행 id는 풀이에 둔다', () => {
    const s = insightSource({
      ...base, source: 'agents',
      agentRun: { runId: '20261214-153200', gate: ['문장'], hq: [], receivedAt: '2026-12-14T15:34:10+09:00' },
    });
    expect(s.kind).toBe('agents');
    expect(s.text).toBe('에이전트 분석 · 15:32');
    expect(s.received).toBe('15:34');
    expect(s.title).toBe('에이전트 파이프라인이 검증해 보낸 문구 · 15:32 자료 기준 · 15:34 받음 · 실행 20261214-153200');
  });

  it('기준 시각은 KST로 읽는다 (UTC로 온 값도)', () => {
    expect(insightSource({ ...base, source: 'agents', generatedAt: '2026-12-14T06:32:00Z' }).text).toBe('에이전트 분석 · 15:32');
  });

  it('실행 정보가 없어도 출처는 에이전트 분석으로 밝힌다', () => {
    expect(insightSource({ ...base, source: 'agents' })).toMatchObject({ text: '에이전트 분석 · 15:32', received: null, title: '에이전트 파이프라인이 검증해 보낸 문구 · 15:32 자료 기준' });
  });
});
