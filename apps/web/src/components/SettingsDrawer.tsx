import { useCallback, useEffect, useRef, useState } from 'react';
import { CLUSTERS, DEFAULT_SETTINGS, GATES, SETTINGS_RANGE, STAGES, type ClusterId, type GateCode, type SettingRange, type Settings } from '@ax/shared';
import { clearAdminToken, isSendableToken, readAdminToken, tokenErrorText, writeAdminToken } from '../adminToken';
import { api, ApiError, isFixture } from '../api';
import { useReducedMotion, useReduceMotionToggle } from '../motion/hooks';
import { drawerCloseMs, nextFocusIndex } from '../motion/polish';
import { C } from '../theme';

/**
 * initial: 지금 설정, warnings: 설정 파일 경고(스냅샷 settingsWarnings, 결정 #53).
 * onSaved: 저장된 설정과 저장 뒤 경고(서버는 저장에 성공하면 경고를 비운다)
 */
type Props = { initial: Settings; warnings: string[]; onClose: () => void; onSaved: (s: Settings, warnings: string[]) => void };

/** 폼은 문자열로 들고 저장 시 검증 (입력 중 빈 칸 허용) */
type Form = {
  sla: Record<ClusterId, string>;
  warn: string;
  jam: string;
  vocBadgeMin: string;
  vocSpikeRatio: string;
  riskWindowMin: string;
  gates: Record<GateCode, { counters: string; perCounterPerHour: string }>;
  targetWaitMin: string;
  leadMedianMin: string;
  leadSpreadMin: string;
  onePackMinSample: string;
  onePackMergeMinPerBill: string;
};

const GATE_CODES = Object.keys(GATES) as GateCode[];

/** 입력 범위. 서버 검증(apps/server/src/settings.ts)과 같은 SETTINGS_RANGE(packages/shared)에서 만든다 */
type Range = { min: number; max: number; step: number | 'any' };
const R = SETTINGS_RANGE;
const range = (r: SettingRange, scale = 1): Range => ({ min: r.min * scale, max: r.max * scale, step: r.int ? 1 : 'any' });
const RANGE = {
  sla: range(R.sla),
  /** 화면은 %로 입력받는다 (비율 0.5~5 → 50~500%) */
  thresholdPct: range(R.threshold, 100),
  vocBadgeMin: range(R.vocBadgeMin),
  vocSpikeRatio: range(R.vocSpikeRatio),
  riskWindowMin: range(R.riskWindowMin),
  counters: range(R.counters),
  perCounterPerHour: range(R.perCounterPerHour),
  targetWaitMin: range(R.targetWaitMin),
  leadMedianMin: range(R.leadMedianMin),
  leadSpreadMin: range(R.leadSpreadMin),
  onePackMinSample: range(R.onePackMinSample),
  onePackMergeMinPerBill: range(R.onePackMergeMinPerBill),
} as const;

/** 비율(1.125) → 소수 1자리 %('112.5'). 결정 #52: 경계 %는 소수 1자리로 보이고 저장한다 */
const pctText = (ratio: number) => String(Math.round(ratio * 1000) / 10);
/** 소수 자리가 1자리 이하인가 (SLA · 경계 %, 결정 #52 — 조용히 반올림하지 않고 그 이상이면 오류) */
const upTo1Decimal = (v: string) => /^\s*-?\d+(\.\d)?\s*$/.test(v);

/**
 * 설정 파일 경고 알림 (결정 #53). 서버는 범위를 벗어난 항목만 기본값으로 바꾸고 그 경로를 settingsWarnings로 준다.
 * 파일 전체를 읽지 못했으면 서버가 '(전체)'(apps/server/src/settings.ts의 SETTINGS_WHOLE_FILE)로 알린다. 경고가 없으면 null
 */
export function settingsWarningText(warnings: string[]): string | null {
  if (warnings.length === 0) return null;
  if (warnings.includes('(전체)')) return '설정 파일을 읽지 못해 모든 항목에 기본값을 썼습니다';
  return `설정 파일의 ${warnings.length}개 항목이 범위를 벗어나 기본값을 썼습니다`;
}

export const toForm = (s: Settings): Form => ({
  sla: Object.fromEntries(CLUSTERS.map((c) => [c.id, String(s.sla[c.id] ?? c.defaultSla)])) as Record<ClusterId, string>,
  warn: pctText(s.thresholds.warn),
  jam: pctText(s.thresholds.jam),
  vocBadgeMin: String(s.vocBadgeMin),
  vocSpikeRatio: String(s.vocSpikeRatio),
  riskWindowMin: String(s.riskWindowMin),
  gates: Object.fromEntries(
    GATE_CODES.map((g) => [g, { counters: String(s.gates[g].counters), perCounterPerHour: String(s.gates[g].perCounterPerHour) }]),
  ) as Form['gates'],
  targetWaitMin: String(s.targetWaitMin),
  leadMedianMin: String(s.pickupLead.medianMin),
  leadSpreadMin: String(s.pickupLead.spreadMin),
  onePackMinSample: String(s.onePack.minSample),
  onePackMergeMinPerBill: String(s.onePack.mergeMinPerBill),
});

/**
 * 선행시간 기본 분포 설명 (결정 #34). 서버(apps/server/src/forecast/pickup.ts)는 꼭짓점 = 중앙값, 한쪽 너비 = 퍼짐 × 2인
 * 좌우 대칭 삼각 분포를 쓰고 0분 아래는 잘라 낸다. 입력이 숫자가 아니면 null
 */
export function leadShapeText(median: string, spread: string): string | null {
  const m = median.trim() === '' ? NaN : Number(median);
  const s = spread.trim() === '' ? NaN : Number(spread);
  if (!Number.isFinite(m) || !Number.isFinite(s)) return null;
  const fmt = (v: number) => String(Math.round(v * 10) / 10);
  const lo = m - 2 * s;
  return `꼭짓점 ${fmt(m)}분 전, ${fmt(Math.max(0, lo))}~${fmt(m + 2 * s)}분 전 삼각 분포${lo < 0 ? ' (0분 아래는 잘라 냄)' : ''}`;
}

/** base: 이 화면에서 입력받지 않는 항목이 생겨도 그대로 넘기기 위한 현재 설정 (PUT은 전체 Settings를 요구한다) */
export function fromForm(f: Form, base: Settings): Settings | string {
  const n = (v: string) => Number(v);
  /** 빈 칸 · 글자 · 범위 밖이면 null */
  const inRange = (v: string, r: Range) => {
    const x = v.trim() === '' ? NaN : n(v);
    return Number.isFinite(x) && x >= r.min && x <= r.max && (r.step === 'any' || Number.isInteger(x)) ? x : null;
  };
  const span = (r: Range) => `${r.min}~${r.max}`;
  const sla = {} as Record<ClusterId, number>;
  for (const c of CLUSTERS) {
    const v = inRange(f.sla[c.id], RANGE.sla);
    if (v == null) return `${c.name} SLA는 ${span(RANGE.sla)}분 사이로 입력하세요.`;
    // 결정 #52: 반올림하지 않는다. 소수 1자리까지만 받는다
    if (!upTo1Decimal(f.sla[c.id])) return `${c.name} SLA는 소수 1자리까지 입력하세요.`;
    sla[c.id] = v;
  }
  const warnPct = inRange(f.warn, RANGE.thresholdPct), jamPct = inRange(f.jam, RANGE.thresholdPct);
  if (warnPct == null || jamPct == null) return `정체 기준은 ${span(RANGE.thresholdPct)}% 사이로 입력하세요.`;
  if (!upTo1Decimal(f.warn) || !upTo1Decimal(f.jam)) return '정체 기준 %는 소수 1자리까지 입력하세요.';
  // 소수 1자리 % = 비율 소수 3자리. 112.3 / 100이 1.1229999…가 되지 않게 맞춘다 (입력이 소수 1자리라 값은 바뀌지 않는다)
  const warn = Math.round(warnPct * 10) / 1000, jam = Math.round(jamPct * 10) / 1000;
  if (warn >= jam) return '주의 기준은 정체 기준보다 작아야 합니다.';
  const vocBadgeMin = inRange(f.vocBadgeMin, RANGE.vocBadgeMin);
  if (vocBadgeMin == null) return `VOC 배지 기준은 ${span(RANGE.vocBadgeMin)}건 사이의 정수로 입력하세요.`;
  const vocSpikeRatio = inRange(f.vocSpikeRatio, RANGE.vocSpikeRatio);
  if (vocSpikeRatio == null) return `VOC 급증 배수는 ${span(RANGE.vocSpikeRatio)}배 사이로 입력하세요.`;
  const riskWindowMin = inRange(f.riskWindowMin, RANGE.riskWindowMin);
  if (riskWindowMin == null) return `출국 임박 기준은 ${span(RANGE.riskWindowMin)}분 사이의 정수로 입력하세요.`;
  const gates = {} as Settings['gates'];
  for (const g of GATE_CODES) {
    const counters = inRange(f.gates[g].counters, RANGE.counters);
    if (counters == null) return `${GATES[g]} 창구 수는 ${RANGE.counters.min}~${RANGE.counters.max} 사이의 정수로 입력하세요.`;
    const perCounterPerHour = inRange(f.gates[g].perCounterPerHour, RANGE.perCounterPerHour);
    if (perCounterPerHour == null)
      return `${GATES[g]} 창구당 시간당 처리 건수는 ${RANGE.perCounterPerHour.min}~${RANGE.perCounterPerHour.max}건 사이로 입력하세요.`;
    gates[g] = { counters, perCounterPerHour };
  }
  const targetWaitMin = inRange(f.targetWaitMin, RANGE.targetWaitMin);
  if (targetWaitMin == null) return `고객 대기시간 목표는 ${RANGE.targetWaitMin.min}~${RANGE.targetWaitMin.max}분 사이로 입력하세요.`;
  const medianMin = inRange(f.leadMedianMin, RANGE.leadMedianMin);
  if (medianMin == null) return `선행시간 중앙값은 ${RANGE.leadMedianMin.min}~${RANGE.leadMedianMin.max}분 사이로 입력하세요.`;
  const spreadMin = inRange(f.leadSpreadMin, RANGE.leadSpreadMin);
  if (spreadMin == null) return `선행시간 퍼짐은 ${RANGE.leadSpreadMin.min}~${RANGE.leadSpreadMin.max}분 사이로 입력하세요.`;
  const minSample = inRange(f.onePackMinSample, RANGE.onePackMinSample);
  if (minSample == null) return `원패킹 최소 고객 수는 ${span(RANGE.onePackMinSample)}명 사이의 정수로 입력하세요.`;
  const mergeMinPerBill = inRange(f.onePackMergeMinPerBill, RANGE.onePackMergeMinPerBill);
  if (mergeMinPerBill == null) return `건당 합치기 시간은 ${span(RANGE.onePackMergeMinPerBill)}분 사이로 입력하세요.`;
  return {
    ...base,
    sla,
    thresholds: { warn, jam },
    vocBadgeMin,
    vocSpikeRatio,
    riskWindowMin,
    gates,
    targetWaitMin,
    pickupLead: { medianMin, spreadMin },
    onePack: { minSample, mergeMinPerBill },
  };
}

export function SettingsDrawer({ initial, warnings: initialWarnings, onClose, onSaved }: Props) {
  const [form, setForm] = useState<Form>(() => toForm(initial));
  const [base, setBase] = useState<Settings>(initial);
  const [warnings, setWarnings] = useState<string[]>(initialWarnings);
  const warningText = settingsWarningText(warnings);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 서버가 401을 돌려준 뒤에만 관리 비밀번호 칸을 보여 준다 */
  const [askToken, setAskToken] = useState(false);
  const [pw, setPw] = useState('');
  /** 움직임 줄이기: 서버 설정이 아니라 이 브라우저에만 저장되고 바로 적용된다 (저장 단추와 무관) */
  const [reduceOn, osReduce, setReduce] = useReduceMotionToggle();

  useEffect(() => {
    if (isFixture()) return;
    api.getSettings().then(({ settingsWarnings, ...s }) => { setBase(s); setForm(toForm(s)); setWarnings(settingsWarnings ?? []); }).catch(() => {});
  }, []);
  // 서랍(E28, step 8-7): 오른쪽에서 미끄러져 들어오고 뒤는 연하게 흐려진다. 닫을 때는 미끄러져 나간 뒤(--dur-base) 화면에서 뗀다
  // (움직임 줄이기면 바로). 배경 클릭 · Esc · ✕ · 취소 모두 같은 닫기
  const reduced = useReducedMotion();
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<number | null>(null);
  const close = useCallback(() => {
    if (closeTimer.current != null) return;
    setClosing(true);
    closeTimer.current = window.setTimeout(onClose, drawerCloseMs(reduced));
  }, [onClose, reduced]);
  useEffect(() => () => { if (closeTimer.current != null) window.clearTimeout(closeTimer.current); }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [close]);
  // 포커스를 서랍 안에 가둔다: 열면 서랍으로, Tab · Shift+Tab은 끝에서 반대쪽 끝으로 (motion/polish.ts nextFocusIndex), 닫으면 연 단추로 돌려준다
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    return () => before?.focus?.({ preventScroll: true });
  }, []);
  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab' || !panel.current) return;
    const items = [...panel.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter((el) => el.offsetParent !== null || el === document.activeElement);
    const next = nextFocusIndex(items.length, items.indexOf(document.activeElement as HTMLElement), e.shiftKey);
    if (next == null) return;
    e.preventDefault();
    items[next].focus();
  };

  const save = async () => {
    const s = fromForm(form, base);
    if (typeof s === 'string') return setErr(s);
    // 비밀번호 칸이 보이면 입력값을, 아니면 이 탭에서 앞서 통과한 값을 보낸다
    const typed = askToken ? pw.trim() : '';
    if (askToken && !typed) return setErr('관리 비밀번호를 입력하세요');
    if (askToken && !isSendableToken(typed)) return setErr(tokenErrorText(true));
    const token = askToken ? typed : readAdminToken();
    setErr(null);
    setBusy(true);
    try {
      // 서버는 저장에 성공하면 설정 파일 경고를 비운다 (결정 #53)
      const { settingsWarnings, ...saved } = isFixture() ? { ...s, settingsWarnings: [] } : await api.putSettings(s, token);
      if (askToken && !isFixture()) writeAdminToken(typed);
      onSaved(saved, settingsWarnings ?? []);
      close();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        // 서버가 관리 비밀번호를 요구한다: 입력 칸을 보여 주고, 통하지 않은 값은 버린다
        clearAdminToken();
        setErr(tokenErrorText(askToken));
        setAskToken(true);
      } else setErr(`저장 실패: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  /** 범위(min · max)를 건 숫자 입력 — 예측 항목용 */
  const ranged = (label: string, value: string, r: Range, onChange: (v: string) => void) => (
    <input
      type="number"
      inputMode={r.step === 'any' ? 'decimal' : 'numeric'}
      min={r.min}
      max={r.max}
      step={r.step}
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const num = (label: string, hint: string, value: string, unit: string, onChange: (v: string) => void, def?: string | number, range?: Range) => (
    <label className="field" key={label}>
      <span>
        {label}
        <small>{hint}{def != null ? ` · 기본 ${def}${unit}` : ''}</small>
      </span>
      <span className="unit" data-unit={unit} style={{ marginRight: unit.length > 1 ? 18 : 12 }}>
        {range ? ranged(label, value, range, onChange) : <input inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />}
      </span>
    </label>
  );
  const setGate = (g: GateCode, patch: Partial<Form['gates'][GateCode]>) => set({ gates: { ...form.gates, [g]: { ...form.gates[g], ...patch } } });

  return (
    <div className={closing ? 'drawer-bg out' : 'drawer-bg'} onClick={close}>
      <div className="drawer" role="dialog" aria-modal="true" aria-label="정체 기준 설정" tabIndex={-1} ref={panel} onKeyDown={trapTab} onClick={(e) => e.stopPropagation()}>
        <header>
          <div className="col" style={{ gap: 2 }}>
            <span style={{ fontSize: 16, fontWeight: 700 }}>정체 기준 설정</span>
            <span style={{ fontSize: 11, color: C.muted }}>저장 즉시 모든 사용자 화면의 정체 판정에 반영됩니다.</span>
          </div>
          <button className="btn" onClick={close} aria-label="닫기">✕</button>
        </header>
        {warningText && (
          <div className="set-warn" role="alert" data-testid="settings-warning" title={`기본값을 쓴 항목: ${warnings.join(', ')}`}>
            {warningText}. 저장하면 지금 화면의 값으로 파일을 다시 씁니다.
            <small>항목: {warnings.join(', ')}</small>
          </div>
        )}
        <div className="body">
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>구간별 SLA (허용 체류시간) · 소수 1자리까지</span>
            {CLUSTERS.map((c) =>
              num(c.name, STAGES[c.stage], form.sla[c.id], '분', (v) => set({ sla: { ...form.sla, [c.id]: v } }), DEFAULT_SETTINGS.sla[c.id], RANGE.sla),
            )}
          </section>
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>판정 경계 (평균 체류 ÷ SLA)</span>
            {num('주의 시작', '이 비율 초과 시 주의 · 소수 1자리까지', form.warn, '%', (v) => set({ warn: v }), pctText(DEFAULT_SETTINGS.thresholds.warn), RANGE.thresholdPct)}
            {num('정체 시작', '이 비율 초과 시 정체 · 소수 1자리까지', form.jam, '%', (v) => set({ jam: v }), pctText(DEFAULT_SETTINGS.thresholds.jam), RANGE.thresholdPct)}
          </section>
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>VOC · 리스크</span>
            {num('VOC 배지 표시', '최근 1시간 VOC가 이 건수 이상이면 도면에 표시', form.vocBadgeMin, '건', (v) => set({ vocBadgeMin: v }), DEFAULT_SETTINGS.vocBadgeMin, RANGE.vocBadgeMin)}
            {num('VOC 급증 배수', '평시 대비 이 배수 초과 시 빨간 배지', form.vocSpikeRatio, '배', (v) => set({ vocSpikeRatio: v }), DEFAULT_SETTINGS.vocSpikeRatio, RANGE.vocSpikeRatio)}
            {num('출국 임박 기준', '출발까지 남은 시간', form.riskWindowMin, '분', (v) => set({ riskWindowMin: v }), DEFAULT_SETTINGS.riskWindowMin, RANGE.riskWindowMin)}
          </section>
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>인도장 창구</span>
            <span className="set-note">창구 수와 처리 건수는 현장 확인 전 임시값입니다</span>
            <div className="gate-row gate-head">
              <span>인도장</span>
              <span>창구 수</span>
              <span>창구당 시간당 처리 건수</span>
            </div>
            {GATE_CODES.map((g) => (
              <div className="field gate-row" key={g}>
                <span>
                  {GATES[g]}
                  <small>기본 {DEFAULT_SETTINGS.gates[g].counters}개 · {DEFAULT_SETTINGS.gates[g].perCounterPerHour}건</small>
                </span>
                <span className="unit" data-unit="개">
                  {ranged(`${GATES[g]} 창구 수`, form.gates[g].counters, RANGE.counters, (v) => setGate(g, { counters: v }))}
                </span>
                <span className="unit" data-unit="건">
                  {ranged(`${GATES[g]} 창구당 시간당 처리 건수`, form.gates[g].perCounterPerHour, RANGE.perCounterPerHour, (v) => setGate(g, { perCounterPerHour: v }))}
                </span>
              </div>
            ))}
            {num('고객 대기시간 목표(분)', '필요 창구 수를 계산하는 기준', form.targetWaitMin, '분', (v) => set({ targetWaitMin: v }), DEFAULT_SETTINGS.targetWaitMin, RANGE.targetWaitMin)}
          </section>
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>선행시간 기본값</span>
            <span className="set-note">
              출국 몇 분 전에 찾으러 오는지. 평시 이력에서 구하지 못했을 때만 사용
              {leadShapeText(form.leadMedianMin, form.leadSpreadMin) && <> · 지금 입력: {leadShapeText(form.leadMedianMin, form.leadSpreadMin)}</>}
            </span>
            {num('중앙값(분)', '삼각 분포의 꼭짓점 (가장 많이 오는 시점)', form.leadMedianMin, '분', (v) => set({ leadMedianMin: v }), DEFAULT_SETTINGS.pickupLead.medianMin, RANGE.leadMedianMin)}
            {num('퍼짐(분)', '꼭짓점 앞뒤로 퍼짐 × 2분까지 고객이 온다고 봄', form.leadSpreadMin, '분', (v) => set({ leadSpreadMin: v }), DEFAULT_SETTINGS.pickupLead.spreadMin, RANGE.leadSpreadMin)}
          </section>
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>원패킹 분석</span>
            <span className="set-note">원패킹 분석 화면의 판정 · 작업량 추정에 씁니다. 둘 다 현장 확인 전 임시값입니다</span>
            {num('최소 고객 수', '원패킹 · 분할 집단마다 이 수 미만이면 판정하지 않음', form.onePackMinSample, '명', (v) => set({ onePackMinSample: v }), DEFAULT_SETTINGS.onePack.minSample, RANGE.onePackMinSample)}
            {num('건당 합치기 시간', '늦게 도착한 빌 1건을 다시 합치는 시간 (작업량 추정)', form.onePackMergeMinPerBill, '분', (v) => set({ onePackMergeMinPerBill: v }), DEFAULT_SETTINGS.onePack.mergeMinPerBill, RANGE.onePackMergeMinPerBill)}
          </section>
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>화면</span>
            <span className="set-note">이 브라우저에만 저장됩니다 (서버 설정 아님 · 다른 사용자 화면에는 영향 없음) · 바로 적용</span>
            <label className="field switch-row">
              <span>
                움직임 줄이기
                <small>
                  숫자 굴리기 · 고리 · 미끄러짐 없이 색 변화만 보입니다
                  {osReduce && ' · OS의 "동작 줄이기"가 켜져 있어 지금도 줄이는 중'}
                </small>
              </span>
              <input type="checkbox" role="switch" className="switch" aria-label="움직임 줄이기" checked={reduceOn} aria-checked={reduceOn}
                onChange={(e) => setReduce(e.target.checked)} data-testid="reduce-motion-toggle" />
            </label>
          </section>
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>받는 자료</span>
            <span className="set-note">Gateway에서 받아야 하는 테이블 관계(ERD)와 API 목록</span>
            <a className="btn dc-link" href="#/data" onClick={close}>받는 자료 · API 보기</a>
          </section>
        </div>
        {askToken && (
          <label className="field admin-pw">
            <span>
              관리 비밀번호
              <small>이 서버는 설정 변경에 관리 비밀번호가 필요합니다 · 탭을 닫으면 다시 묻습니다</small>
            </span>
            <input
              type="password"
              autoComplete="off"
              autoFocus
              aria-label="관리 비밀번호"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void save(); }}
            />
          </label>
        )}
        <footer>
          <button className="btn" onClick={() => { setForm(toForm(DEFAULT_SETTINGS)); setErr(null); }}>기본값으로</button>
          {err && <span className="err" style={{ flex: 1 }}>{err}</span>}
          <span style={{ flex: err ? 0 : 1 }} />
          <button className="btn" onClick={close}>취소</button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? '저장 중…' : '저장'}</button>
        </footer>
      </div>
    </div>
  );
}
