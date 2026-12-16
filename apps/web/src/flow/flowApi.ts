/**
 * 흐름 분석 탭 자료 불러오기. api.ts가 아니라 여기 두는 까닭: 흐름 탭(React.lazy)만 쓰므로 첫 로드 묶음(index)에 들어가지 않게 한다.
 * 오류 규칙(ApiError · json)과 데모 모드 판단(isFixture)은 api.ts의 것을 그대로 쓴다.
 */
import { isFixture, json } from '../api';
import { FLOW_NETWORK_DEFAULTS, type FlowBy, type FlowNetwork, type FlowSankey, type FlowTimeline } from '@ax/shared';

/**
 * 흐름 분석(`#/flow`, phase 9) 자료. 집계(건수 · 비율)만 온다 — 빌번호 · 고객번호 없음.
 * date는 YYYYMMDD, from · to는 HH:MM(to 제외, 끝은 24:00). 잘못된 값은 ApiError(status 400).
 * 데모 모드(?fixture · 목업)에서는 서버를 부르지 않고 결정적인 표본 집계(12월 12일~14일)를 돌려준다 (dev/flowFixture.ts).
 */
export const flowApi = {
  /** 이력이 있는 날짜 목록, 오래된 것부터 */
  days: async (): Promise<string[]> => {
    if (isFixture()) return (await import('../dev/flowFixture')).fixtureFlowDays();
    return fetch('/api/flow/days').then((r) => json<string[]>(r));
  },
  /** 그날 구간 상태 10분 칸 시계열 */
  timeline: async (date: string): Promise<FlowTimeline> => {
    if (isFixture()) return (await import('../dev/flowFixture')).fixtureFlowTimeline(date);
    return fetch(`/api/flow/timeline?date=${encodeURIComponent(date)}`).then((r) => json<FlowTimeline>(r));
  },
  /** 범위 안 구간 이동 건수 (흐름도). by가 있으면 판매형태 · 인도장 분해와 시별 분포 */
  sankey: async (date: string, from: string, to: string, by: FlowBy | null = null): Promise<FlowSankey> => {
    if (isFixture()) return (await import('../dev/flowFixture')).fixtureFlowSankey(date, from, to, by);
    const q = new URLSearchParams({ date, from, to, ...(by ? { by } : {}) });
    return fetch(`/api/flow/sankey?${q}`).then((r) => json<FlowSankey>(r));
  },
  /** 구간끼리 함께 막힘 · 반대로 움직임 (시차 상관 — 추정 연관, 인과 아님). 기준값을 안 주면 서버 기본값 */
  network: async (date: string, from: string, to: string, p: Partial<FlowNetwork['params']> = {}): Promise<FlowNetwork> => {
    if (isFixture()) return (await import('../dev/flowFixture')).fixtureFlowNetwork(date, from, to, { ...FLOW_NETWORK_DEFAULTS, ...p });
    const q = new URLSearchParams({ date, from, to });
    for (const k of ['minR', 'maxLagMin', 'minSamples'] as const) if (p[k] !== undefined) q.set(k, String(p[k]));
    return fetch(`/api/flow/network?${q}`).then((r) => json<FlowNetwork>(r));
  },
};
