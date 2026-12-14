import type { Insight } from '@ax/shared';
import { timeHm } from '../format';

export interface InsightSourceText {
  kind: Insight['source'];
  /** 문구 옆 작은 글씨로 쓰는 출처 표기 */
  text: string;
  /** 마우스를 올렸을 때의 풀이. 없으면 null */
  title: string | null;
  /** 에이전트 분석을 서버가 받은 시각 (KST HH:MM). 그 밖에는 null */
  received: string | null;
}

/**
 * 인사이트 문구의 출처 표기.
 * 에이전트 분석은 "에이전트 분석 · 15:32"처럼 분석이 본 자료의 기준 시각을 함께 쓴다 (지금 시각의 분석처럼 보이지 않게).
 */
export function insightSource(insight: Insight): InsightSourceText {
  if (insight.source === 'agents') {
    const asOf = timeHm(insight.generatedAt);
    const run = insight.agentRun;
    const received = run ? timeHm(run.receivedAt) : null;
    const title = ['에이전트 파이프라인이 검증해 보낸 문구', `${asOf} 자료 기준`, ...(run ? [`${received} 받음`, `실행 ${run.runId}`] : [])].join(' · ');
    return { kind: 'agents', text: `에이전트 분석 · ${asOf}`, title, received };
  }
  if (insight.source === 'llm') return { kind: 'llm', text: `AI 분석${insight.model ? ` · ${insight.model}` : ''}`, title: null, received: null };
  return { kind: 'rule', text: '규칙 기반', title: null, received: null };
}
