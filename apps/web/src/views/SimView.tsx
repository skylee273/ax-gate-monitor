import { useCallback, useEffect, useMemo, useState } from 'react';
import { GATES, SIM_CONFIG_RANGE, WEEKDAYS, WEEKDAY_LABEL, isDefaultSimConfig, type GateCode, type SimConfig, type SimConfigState, type Snapshot } from '@ax/shared';
import { clearAdminToken, isSendableToken, readAdminToken, tokenErrorText, writeAdminToken } from '../adminToken';
import { api, ApiError } from '../api';
import { nextDayDateText } from './forecastText';
import {
  SPEED_PRESETS, bundleSum, changesOf, errorText, errorsFor, fromForm, pctText, scenarioLabel, simClockText, simProgressText, statusPollMs, toForm, weekPreset,
  type SimForm,
} from './simForm';

const same = (a: SimConfig, b: SimConfig) => JSON.stringify(a) === JSON.stringify(b);

const GATE_CODES = Object.keys(GATES) as GateCode[];
const num = (n: number) => n.toLocaleString('ko-KR');
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** '2026-12-16T15:20:00+09:00' → '2026-12-16 15:20:00' */
const isoText = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
const R = SIM_CONFIG_RANGE;
const pctSpan = (r: { min: number; max: number }) => `${r.min * 100}~${r.max * 100}%`;

/** 입력 칸 묶음: 어느 오류 경로가 어느 칸 묶음 아래에 보이는가 */
const SECTION = {
  time: ['date', 'start', 'speed', 'days', 'seed'],
  scenarios: ['scenarios'],
  volume: ['salesScale', 'weekdayScale', 'flightDelayRate', 'gateOps'],
  split: ['split', 'bundleSize'],
};
const ALL_SECTION_PATHS = Object.values(SECTION).flat();

const APPLY_WARNING = '시작일부터 다시 만들고 서버가 받은 자료를 비웁니다. 예측 정확도 · 원패킹 이력에 바꾸기 전 자료가 섞일 수 있습니다.';

type Load = { state: SimConfigState | null; error: string | null; status: number | null };

/**
 * 더미 데이터(시뮬레이터) 설정 화면 `#/sim`. 시뮬레이터(Mock Gateway)로 돌 때만 쓴다.
 * 값은 시뮬레이터 전용 가정값이고, 운영 기준값(Settings · 설정 서랍)과 별개다. 특히 인도장 창구 수는 "현장이 실제로 이렇게 운영된다"를 흉내 내는 값이다.
 * 적용은 서버가 받은 자료를 모두 비우는 변경이므로 관리 비밀번호(설정 서랍과 같은 방식)로 보호된다.
 */
export function SimView({ snap }: { snap: Snapshot | null }) {
  const mode = snap?.collector.mode ?? null;
  const [load, setLoad] = useState<Load>({ state: null, error: null, status: null });
  const [form, setForm] = useState<SimForm | null>(null);
  /** 폼을 마지막으로 채운 서버 설정 (다른 곳에서 적용됐을 때 폼을 고쳤는지 가리는 기준) */
  const [base, setBase] = useState<SimConfig | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<{ config: SimConfig; changes: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [askToken, setAskToken] = useState(false);
  const [pw, setPw] = useState('');
  const [dlgErr, setDlgErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const state = load.state;

  const refresh = useCallback(async (resetForm: boolean) => {
    try {
      const s = await api.simConfig();
      setLoad({ state: s, error: null, status: null });
      if (resetForm) {
        setForm(toForm(s.config));
        setBase(s.config);
      }
    } catch (e) {
      setLoad((l) => ({ state: l.state, error: errText(e), status: e instanceof ApiError ? e.status : null }));
    }
  }, []);

  useEffect(() => {
    if (mode === 'gateway') return;
    void refresh(true);
  }, [mode, refresh]);

  /** 지금 상태를 다시 읽는 주기 (시뮬레이터 현재 시각 · 진행 · 다른 사람이 적용한 세대): 빨리 감기 중이면 1초, 아니면 10초 */
  const pollMs = load.state ? statusPollMs(load.state.config.speed, load.state.ended ?? false) : statusPollMs(1, false);
  useEffect(() => {
    if (mode === 'gateway') return;
    const id = setInterval(() => void refresh(false), pollMs);
    return () => clearInterval(id);
  }, [mode, refresh, pollMs]);

  // 다른 곳에서 적용해 설정이 바뀌었는데 폼을 고치지 않았으면 새 설정으로 채운다 (고치던 폼은 그대로 둔다)
  useEffect(() => {
    if (!state || !base || same(base, state.config)) return;
    setForm((f) => (f && JSON.stringify(f) === JSON.stringify(toForm(base)) ? toForm(state.config) : f));
    setBase(state.config);
  }, [state, base]);

  /** 폼에서 만든 설정 (검사 통과 시) */
  const parsed = useMemo(() => (form ? fromForm(form) : null), [form]);
  const pending = useMemo(() => (state && parsed?.ok ? changesOf(state.config, parsed.config) : null), [state, parsed]);

  if (mode === 'gateway' || load.status === 404) {
    return (
      <div className="full fc sim">
        <h2 className="view-title">더미 데이터</h2>
        <div className="card sim-card">
          <p className="sim-notice">실제 Gateway 연결에서는 쓸 수 없습니다.</p>
          <p className="nd-note">더미 데이터 설정은 분석 서버가 시뮬레이터(Mock Gateway)에서 자료를 받을 때만 씁니다.{load.status === 404 && load.error ? ` (서버: ${load.error})` : ''}</p>
        </div>
      </div>
    );
  }

  if (!state || !form) {
    return (
      <div className="full fc sim">
        <h2 className="view-title">더미 데이터</h2>
        <div className="card sim-card">
          {load.error ? (
            <>
              <p className="sim-notice">더미 데이터 설정을 불러오지 못했습니다: {load.error}</p>
              <div><button type="button" className="btn" onClick={() => void refresh(true)}>다시 불러오기</button></div>
            </>
          ) : (
            <p className="empty">더미 데이터 설정을 불러오는 중…</p>
          )}
        </div>
      </div>
    );
  }

  const isDefault = isDefaultSimConfig(state.config);
  const sum = bundleSum(form);
  /** 폼이 서버의 지금 설정과 다른가 (검사를 통과하지 못하는 입력도 고친 것으로 본다) */
  const dirty = JSON.stringify(form) !== JSON.stringify(toForm(state.config));
  const bad = (path: string) => errors.some((e) => e.startsWith(`${path}: `));
  const others = errors.filter((e) => errorsFor([e], ALL_SECTION_PATHS).length === 0);

  const set = (patch: Partial<SimForm>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setDone(null);
  };
  const setGate = (g: GateCode, patch: Partial<SimForm['gateOps'][GateCode]>) => set({ gateOps: { ...form.gateOps, [g]: { ...form.gateOps[g], ...patch } } });
  const setScenario = (i: number, patch: Partial<SimForm['scenarios'][number]>) => set({ scenarios: form.scenarios.map((s, j) => (j === i ? { ...s, ...patch } : s)) });

  const openConfirm = () => {
    const r = fromForm(form);
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    setErrors([]);
    setDlgErr(null);
    setConfirm({ config: r.config, changes: changesOf(state.config, r.config) });
  };

  const apply = async () => {
    if (!confirm) return;
    const typed = askToken ? pw.trim() : '';
    if (askToken && !typed) return setDlgErr('관리 비밀번호를 입력하세요');
    if (askToken && !isSendableToken(typed)) return setDlgErr(tokenErrorText(true));
    const token = askToken ? typed : readAdminToken();
    setDlgErr(null);
    setBusy(true);
    try {
      const next = await api.putSimConfig(confirm.config, token);
      if (askToken) writeAdminToken(typed);
      setLoad({ state: next, error: null, status: null });
      setBase(next.config);
      setForm(toForm(next.config));
      setConfirm(null);
      setAskToken(false);
      setPw('');
      setDone(
        `적용했습니다 (${next.generation}세대, 시뮬레이터 ${isoText(next.simNow)}${next.config.days > 1 ? `, ${next.config.days}일` : ''}). 서버가 받은 자료를 비우고 시작일을 처음부터 받고 있습니다 — 관제 화면 수치는 첫 수집이 끝나면 바뀝니다.`,
      );
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        // 설정 서랍과 같은 방식: 입력 칸을 보여 주고, 통하지 않은 값은 버린다
        clearAdminToken();
        setDlgErr(askToken ? tokenErrorText(true) : '관리 비밀번호를 입력한 뒤 다시 적용하세요');
        setAskToken(true);
      } else if (e instanceof ApiError && e.status === 400 && e.errors.length) {
        setErrors(e.errors);
        setConfirm(null);
      } else setDlgErr(`적용 실패: ${errText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const errList = (paths: string[]) => {
    const list = errorsFor(errors, paths);
    return list.length ? (
      <ul className="sim-errs" role="alert">
        {list.map((e) => <li key={e}>{errorText(e)}</li>)}
      </ul>
    ) : null;
  };

  /** 숫자 입력 한 줄 */
  const field = (path: string, label: string, hint: string, value: string, unit: string, onChange: (v: string) => void, opts?: { min?: number; max?: number; step?: number | 'any'; placeholder?: string }) => (
    <label className="field" key={path}>
      <span>
        {label}
        <small>{hint}</small>
      </span>
      <span className="unit" data-unit={unit}>
        <input
          type="number"
          inputMode="decimal"
          aria-label={label}
          aria-invalid={bad(path) || undefined}
          min={opts?.min}
          max={opts?.max}
          step={opts?.step ?? 'any'}
          placeholder={opts?.placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </span>
    </label>
  );

  const d = state.defaults;
  /** "1주 빨리 감기"의 기준 날: 서버의 오늘(스냅샷 today). 기간이 끝나면 today가 기간 다음 날이 되므로 그때 · 스냅샷이 없을 때는 시뮬레이터의 진행 중인 날(마지막 날) */
  const weekBase = snap && !snap.collector.sim?.ended ? snap.today : state.day;

  return (
    <div className="full fc sim">
      <div className="hd">
        <div className="nd-head">
          <h2 className="view-title">더미 데이터</h2>
          <span className="chip">시뮬레이터 전용 · 운영 기준값 아님</span>
        </div>
      </div>
      <p className="nd-note">
        시뮬레이터(Mock Gateway)가 만드는 더미 자료의 조건입니다. 기간이 2일 이상이면 자정마다 다음 날로 이어 갑니다. "적용"을 누르면 시뮬레이터가 시작일부터 다시 만들고, 분석 서버는 받은 자료를 비운 뒤 처음부터 다시 받습니다.
      </p>

      {/* 지금 상태 */}
      <section className="card sim-card" aria-label="지금 상태">
        <div className="hd">
          <span className="fc-ttl">
            지금 상태
            <span className={isDefault ? 'chip' : 'chip sim-chip-custom'}>{isDefault ? '기본 데이터' : '사용자 설정'}</span>
          </span>
          <span className="sub">{pollMs / 1000}초마다 다시 읽음 · 기본 여부는 날짜 · 시작 시각 · 배속을 빼고 비교</span>
        </div>
        <p className={state.ended ? 'sim-progress ended' : 'sim-progress'} aria-live="polite">{simProgressText(state)}</p>
        <dl className="sim-stat">
          <div><dt>시뮬레이터 날짜{(state.days ?? state.config.days) > 1 && ' (진행 중인 날)'}</dt><dd>{nextDayDateText(state.day)}{state.config.date === null && <small>띄운 날</small>}</dd></div>
          <div><dt>시뮬레이터 현재 시각</dt><dd>{simClockText(state)}</dd></div>
          <div><dt>배속 · 기간</dt><dd>×{state.config.speed}<small>· {state.days ?? state.config.days}일</small></dd></div>
          <div><dt>적용 세대</dt><dd>{state.generation}<small>세대</small></dd></div>
          <div><dt>마지막 적용 (실제 시각)</dt><dd>{isoText(state.appliedAt)}</dd></div>
          <div><dt>만든 빌 (진행 중인 날)</dt><dd>{num((state.today ?? state.totals).bills)}<small>건</small></dd></div>
          <div><dt>만든 이벤트 (진행 중인 날)</dt><dd>{num((state.today ?? state.totals).events)}<small>건</small></dd></div>
          <div><dt>만든 VOC (진행 중인 날)</dt><dd>{num((state.today ?? state.totals).voc)}<small>건</small></dd></div>
          {(state.days ?? state.config.days) > 1 && <div><dt>만든 빌 (만든 날 누계)</dt><dd>{num(state.totals.bills)}<small>건</small></dd></div>}
        </dl>
        {load.error && <span className="err">상태를 다시 읽지 못했습니다 (위 값은 마지막으로 읽은 값): {load.error}</span>}
      </section>

      {errors.length > 0 && (
        <div className="sim-errbox" role="alert">
          입력값을 확인하세요 ({errors.length}건, 각 칸 묶음 아래에 표시).
          {others.length > 0 && <ul className="sim-errs">{others.map((e) => <li key={e}>{errorText(e)}</li>)}</ul>}
        </div>
      )}

      <div className="sim-grid">
        {/* 시간 */}
        <section className="card sim-card" aria-label="시간">
          <div className="hd">
            <span className="fc-ttl">시간</span>
            <button type="button" className="btn sim-week" onClick={() => { set(weekPreset(form, weekBase)); setErrors([]); }}
              title="시작일 = 이번 주 월요일 · 06:00 · 7일 · 1,440배로 채웁니다 (적용은 아래 '적용'을 눌러서)">
              1주 빨리 감기
            </button>
          </div>
          <label className="field">
            <span>
              날짜
              <small>비우면 오늘 (Mock Gateway를 띄운 날)</small>
            </span>
            <span className="sim-in-wrap">
              <input type="date" aria-label="날짜" aria-invalid={bad('date') || undefined} value={form.date} onChange={(e) => set({ date: e.target.value })} />
              {form.date && <button type="button" className="btn sim-clear" onClick={() => set({ date: '' })} aria-label="날짜 비우기">비우기</button>}
            </span>
          </label>
          <label className="field">
            <span>
              시작 시각
              <small>적용 순간의 시뮬레이터 시각 · 기본 {d.start}</small>
            </span>
            <input type="time" aria-label="시작 시각" aria-invalid={bad('start') || undefined} value={form.start} onChange={(e) => set({ start: e.target.value })} />
          </label>
          {field('speed', '배속', `1 = 실시간 · 1440 = 하루 1분 · ${R.speed.min}~${num(R.speed.max)} · 기본 ${d.speed}`, form.speed, '배', (v) => set({ speed: v }), { min: R.speed.min, max: R.speed.max })}
          <div className="sim-presets" role="group" aria-label="배속 빠른 선택">
            {SPEED_PRESETS.map((v) => (
              <button key={v} type="button" className={form.speed === String(v) ? 'btn on' : 'btn'} aria-pressed={form.speed === String(v)} onClick={() => set({ speed: String(v) })}>
                ×{num(v)}
              </button>
            ))}
          </div>
          {field('days', '기간(일)', `1 = 그날 하루만 · ${R.days.min}~${R.days.max} · 자정마다 다음 날로 · 기본 ${d.days}`, form.days, '일', (v) => set({ days: v }), { min: R.days.min, max: R.days.max, step: 1 })}
          {field('seed', '시드', '비우면 날짜 시드 · 같은 시드면 같은 하루', form.seed, '', (v) => set({ seed: v }), { min: 1, step: 1, placeholder: '날짜 시드' })}
          {errList(SECTION.time)}
        </section>

        {/* 물량 · 운항 · 창구 */}
        <section className="card sim-card" aria-label="물량 · 운항 · 창구">
          <span className="fc-ttl">물량 · 운항 · 창구</span>
          {field('salesScale', '판매량 배율', `1 = 지금 · ${R.salesScale.min}~${R.salesScale.max} · 기본 ${d.salesScale}`, form.salesScale, '배', (v) => set({ salesScale: v }), { min: R.salesScale.min, max: R.salesScale.max })}
          <div className="sim-wd-wrap">
            <span className="sim-sub">요일별 물량 배율 <small>그날 배율 = 판매량 배율 × 요일 배율 · {R.weekdayScale.min}~{R.weekdayScale.max} · 기본 모두 1</small></span>
            <div className="sim-wd">
              {WEEKDAYS.map((w) => (
                <label key={w}>
                  <span>{WEEKDAY_LABEL[w]}</span>
                  <input type="number" inputMode="decimal" min={R.weekdayScale.min} max={R.weekdayScale.max} step="any" aria-label={`요일별 물량 배율 ${WEEKDAY_LABEL[w]}`}
                    aria-invalid={bad(`weekdayScale.${w}`) || undefined} value={form.weekdayScale[w]} onChange={(e) => set({ weekdayScale: { ...form.weekdayScale, [w]: e.target.value } })} />
                </label>
              ))}
            </div>
          </div>
          {field('flightDelayRate', '운항 지연 비율', `${pctSpan(R.flightDelayRate)} · 기본 ${pctText(d.flightDelayRate)}%`, form.flightDelayPct, '%', (v) => set({ flightDelayPct: v }), { min: 0, max: R.flightDelayRate.max * 100 })}
          <p className="sim-note">시뮬레이터가 흉내 내는 현장 실제 운영입니다. 예측이 가정하는 창구 수는 설정(톱니바퀴)에서 바꿉니다.</p>
          <div className="scroll-x">
            <table className="fc-tbl sim-tbl">
              <thead>
                <tr>
                  <th scope="col">인도장</th>
                  <th scope="col">창구 수 <small>개</small></th>
                  <th scope="col">창구당 시간당 처리 <small>건</small></th>
                </tr>
              </thead>
              <tbody>
                {GATE_CODES.map((g) => (
                  <tr key={g}>
                    <th scope="row">
                      {GATES[g]}
                      <small>기본 {d.gateOps[g].counters}개 · {d.gateOps[g].perCounterPerHour}건</small>
                    </th>
                    <td>
                      <input type="number" inputMode="numeric" min={R.counters.min} max={R.counters.max} step={1} aria-label={`${GATES[g]} 시뮬레이터 창구 수`}
                        aria-invalid={bad(`gateOps.${g}.counters`) || undefined} value={form.gateOps[g].counters} onChange={(e) => setGate(g, { counters: e.target.value })} />
                    </td>
                    <td>
                      <input type="number" inputMode="decimal" min={R.perCounterPerHour.min} max={R.perCounterPerHour.max} step="any" aria-label={`${GATES[g]} 시뮬레이터 창구당 시간당 처리 건수`}
                        aria-invalid={bad(`gateOps.${g}.perCounterPerHour`) || undefined} value={form.gateOps[g].perCounterPerHour} onChange={(e) => setGate(g, { perCounterPerHour: e.target.value })} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {errList(SECTION.volume)}
        </section>
      </div>

      {/* 정체 시나리오 */}
      <section className="card sim-card" aria-label="정체 시나리오">
        <div className="hd">
          <span className="fc-ttl">정체 시나리오</span>
          <span className="sub">끄면 그 시간대에 정체를 일부러 만들지 않습니다 · 시간은 당일 HH:MM, 시작이 끝보다 앞서야 함</span>
        </div>
        <div className="scroll-x">
          <table className="fc-tbl sim-tbl sim-sc">
            <thead>
              <tr>
                <th scope="col">켬</th>
                <th scope="col">설명</th>
                <th scope="col">시작</th>
                <th scope="col">끝</th>
                <th scope="col">기본 시간대</th>
              </tr>
            </thead>
            <tbody>
              {form.scenarios.map((s, i) => {
                const def = d.scenarios.find((x) => x.id === s.id);
                const label = scenarioLabel(s.id);
                return (
                  <tr key={s.id} className={s.enabled ? undefined : 'off'}>
                    <td className="sim-on">
                      <input type="checkbox" aria-label={`${label} 켬`} checked={s.enabled} onChange={(e) => setScenario(i, { enabled: e.target.checked })} />
                    </td>
                    <th scope="row">{label}</th>
                    <td>
                      <input type="time" aria-label={`${label} 시작`} aria-invalid={bad(`scenarios[${i}].from`) || bad(`scenarios[${i}]`) || undefined} value={s.from} onChange={(e) => setScenario(i, { from: e.target.value })} />
                    </td>
                    <td>
                      <input type="time" aria-label={`${label} 끝`} aria-invalid={bad(`scenarios[${i}].to`) || bad(`scenarios[${i}]`) || undefined} value={s.to} onChange={(e) => setScenario(i, { to: e.target.value })} />
                    </td>
                    <td className="sim-def">{def ? `${def.from}~${def.to}` : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {errList(SECTION.scenarios)}
      </section>

      {/* 원패킹 분할 */}
      <section className="card sim-card" aria-label="원패킹 분할">
        <span className="fc-ttl">원패킹 분할</span>
        <div className="sim-grid">
          <div className="col">
            <span className="sim-sub">분할 도착 확률</span>
            {field('split.onePackBatch', '원패킹 일괄 처리 시간대', `${pctSpan(R.splitProb)} · 기본 ${pctText(d.split.onePackBatch)}%`, form.splitBatchPct, '%', (v) => set({ splitBatchPct: v }), { min: 0, max: 100 })}
            {field('split.other', '그 밖의 시간대', `${pctSpan(R.splitProb)} · 기본 ${pctText(d.split.other)}%`, form.splitOtherPct, '%', (v) => set({ splitOtherPct: v }), { min: 0, max: 100 })}
          </div>
          <div className="col">
            <span className="sim-sub">고객 묶음 크기 (고객 1명의 빌 수, 합 100%)</span>
            {field('bundleSize.one', '1건', `기본 ${d.bundleSize.one}%`, form.bundle.one, '%', (v) => set({ bundle: { ...form.bundle, one: v } }), { min: 0, max: 100 })}
            {field('bundleSize.twoToThree', '2~3건', `기본 ${d.bundleSize.twoToThree}%`, form.bundle.twoToThree, '%', (v) => set({ bundle: { ...form.bundle, twoToThree: v } }), { min: 0, max: 100 })}
            {field('bundleSize.fourToEight', '4~8건', `기본 ${d.bundleSize.fourToEight}%`, form.bundle.fourToEight, '%', (v) => set({ bundle: { ...form.bundle, fourToEight: v } }), { min: 0, max: 100 })}
            {field('bundleSize.ninePlus', '9~15건', `기본 ${d.bundleSize.ninePlus}%`, form.bundle.ninePlus, '%', (v) => set({ bundle: { ...form.bundle, ninePlus: v } }), { min: 0, max: 100 })}
            <div className={sum === 100 ? 'sim-sum' : 'sim-sum bad'} aria-live="polite">
              <span>합계</span>
              <span>{sum === null ? '—' : `${sum}%`}</span>
            </div>
            {sum !== 100 && <span className="err">합계가 100%여야 합니다{sum === null ? ' (빈 칸 · 숫자 아닌 칸이 있음)' : ''}</span>}
          </div>
        </div>
        {errList(SECTION.split)}
      </section>

      <div className="card sim-bar">
        <button type="button" className="btn" onClick={() => { setForm(toForm(d)); setErrors([]); setDone(null); }}>기본값으로</button>
        <button type="button" className="btn" disabled={!dirty} onClick={() => { setForm(toForm(state.config)); setErrors([]); setDone(null); }}>지금 설정으로 되돌리기</button>
        <span className="sim-bar-msg">
          {done ?? (dirty ? (pending ? (pending.length ? `바뀌는 항목 ${pending.length}개 · 아직 적용하지 않음` : '바뀌는 항목 없음') : '입력값을 확인하세요 · 아직 적용하지 않음') : '지금 적용된 설정입니다')}
        </span>
        <button type="button" className="btn btn-primary" onClick={openConfirm} disabled={busy}>적용</button>
      </div>

      {confirm && (
        <div className="drawer-bg sim-dlg-bg" onClick={() => !busy && setConfirm(null)}>
          <div className="sim-dlg" role="dialog" aria-modal="true" aria-label="더미 데이터 적용 확인" onClick={(e) => e.stopPropagation()}>
            <header>
              <span style={{ fontSize: 16, fontWeight: 700 }}>더미 데이터를 적용할까요?</span>
            </header>
            <div className="body">
              <span className="sim-sub">바뀌는 항목</span>
              {confirm.changes.length ? (
                <ul className="sim-changes">{confirm.changes.map((c) => <li key={c}>{c}</li>)}</ul>
              ) : (
                <p className="nd-note">바뀌는 항목이 없습니다. 같은 설정으로 시작일부터 다시 만듭니다.</p>
              )}
              <p className="sim-warn">{APPLY_WARNING}</p>
            </div>
            {askToken && (
              <label className="field admin-pw">
                <span>
                  관리 비밀번호
                  <small>이 서버는 설정 변경에 관리 비밀번호가 필요합니다 · 탭을 닫으면 다시 묻습니다</small>
                </span>
                <input type="password" autoComplete="off" autoFocus aria-label="관리 비밀번호" value={pw} onChange={(e) => setPw(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !busy) void apply(); }} />
              </label>
            )}
            <footer>
              {dlgErr && <span className="err" style={{ flex: 1 }}>{dlgErr}</span>}
              <span style={{ flex: dlgErr ? 0 : 1 }} />
              <button type="button" className="btn" onClick={() => setConfirm(null)} disabled={busy}>취소</button>
              <button type="button" className="btn btn-primary" onClick={() => void apply()} disabled={busy}>{busy ? '적용 중…' : '적용'}</button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
