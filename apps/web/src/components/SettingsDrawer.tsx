import { useEffect, useState } from 'react';
import { CLUSTERS, DEFAULT_SETTINGS, STAGES, type ClusterId, type Settings } from '@ax/shared';
import { api, isFixture } from '../api';
import { C } from '../theme';

type Props = { initial: Settings; onClose: () => void; onSaved: (s: Settings) => void };

/** 폼은 문자열로 들고 저장 시 검증 (입력 중 빈 칸 허용) */
type Form = {
  sla: Record<ClusterId, string>;
  warn: string;
  jam: string;
  vocBadgeMin: string;
  vocSpikeRatio: string;
  riskWindowMin: string;
};

const toForm = (s: Settings): Form => ({
  sla: Object.fromEntries(CLUSTERS.map((c) => [c.id, String(s.sla[c.id] ?? c.defaultSla)])) as Record<ClusterId, string>,
  warn: String(Math.round(s.thresholds.warn * 100)),
  jam: String(Math.round(s.thresholds.jam * 100)),
  vocBadgeMin: String(s.vocBadgeMin),
  vocSpikeRatio: String(s.vocSpikeRatio),
  riskWindowMin: String(s.riskWindowMin),
});

/** base: 이 화면에서 입력받지 않는 항목(인도장 창구 · 목표 대기시간 · 선행시간)을 그대로 넘기기 위한 현재 설정 */
function fromForm(f: Form, base: Settings): Settings | string {
  const n = (v: string) => Number(v);
  const sla = {} as Record<ClusterId, number>;
  for (const c of CLUSTERS) {
    const v = n(f.sla[c.id]);
    if (!Number.isFinite(v) || v <= 0 || v > 1440) return `${c.name} SLA는 1~1440분 사이로 입력하세요.`;
    sla[c.id] = Math.round(v);
  }
  const warn = n(f.warn) / 100, jam = n(f.jam) / 100;
  if (!(warn > 0) || !(jam > 0)) return '정체 기준은 0보다 커야 합니다.';
  if (warn >= jam) return '주의 기준은 정체 기준보다 작아야 합니다.';
  const vocBadgeMin = n(f.vocBadgeMin), vocSpikeRatio = n(f.vocSpikeRatio), riskWindowMin = n(f.riskWindowMin);
  if (!Number.isInteger(vocBadgeMin) || vocBadgeMin < 0) return 'VOC 배지 기준은 0 이상의 정수입니다.';
  if (!(vocSpikeRatio > 1)) return 'VOC 급증 배수는 1보다 커야 합니다.';
  if (!Number.isInteger(riskWindowMin) || riskWindowMin < 10 || riskWindowMin > 720) return '출국 임박 기준은 10~720분 정수입니다.';
  return { ...base, sla, thresholds: { warn, jam }, vocBadgeMin, vocSpikeRatio, riskWindowMin };
}

export function SettingsDrawer({ initial, onClose, onSaved }: Props) {
  const [form, setForm] = useState<Form>(() => toForm(initial));
  const [base, setBase] = useState<Settings>(initial);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (isFixture()) return;
    api.getSettings().then((s) => { setBase(s); setForm(toForm(s)); }).catch(() => {});
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  const save = async () => {
    const s = fromForm(form, base);
    if (typeof s === 'string') return setErr(s);
    setErr(null);
    setBusy(true);
    try {
      const saved = isFixture() ? s : await api.putSettings(s);
      onSaved(saved);
      onClose();
    } catch (e) {
      setErr(`저장 실패: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  const num = (label: string, hint: string, value: string, unit: string, onChange: (v: string) => void, def?: string | number) => (
    <label className="field" key={label}>
      <span>
        {label}
        <small>{hint}{def != null ? ` · 기본 ${def}${unit}` : ''}</small>
      </span>
      <span className="unit" data-unit={unit} style={{ marginRight: unit.length > 1 ? 18 : 12 }}>
        <input inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />
      </span>
    </label>
  );

  return (
    <div className="drawer-bg" onClick={onClose}>
      <div className="drawer" role="dialog" aria-modal="true" aria-label="정체 기준 설정" onClick={(e) => e.stopPropagation()}>
        <header>
          <div className="col" style={{ gap: 2 }}>
            <span style={{ fontSize: 16, fontWeight: 700 }}>정체 기준 설정</span>
            <span style={{ fontSize: 11, color: C.muted }}>저장 즉시 모든 사용자 화면의 정체 판정에 반영됩니다.</span>
          </div>
          <button className="btn" onClick={onClose} aria-label="닫기">✕</button>
        </header>
        <div className="body">
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>구간별 SLA (허용 체류시간)</span>
            {CLUSTERS.map((c) =>
              num(c.name, STAGES[c.stage], form.sla[c.id], '분', (v) => set({ sla: { ...form.sla, [c.id]: v } }), DEFAULT_SETTINGS.sla[c.id]),
            )}
          </section>
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>판정 경계 (평균 체류 ÷ SLA)</span>
            {num('주의 시작', '이 비율 초과 시 주의', form.warn, '%', (v) => set({ warn: v }), Math.round(DEFAULT_SETTINGS.thresholds.warn * 100))}
            {num('정체 시작', '이 비율 초과 시 정체', form.jam, '%', (v) => set({ jam: v }), Math.round(DEFAULT_SETTINGS.thresholds.jam * 100))}
          </section>
          <section className="col">
            <span className="ttl" style={{ marginBottom: 4 }}>VOC · 리스크</span>
            {num('VOC 배지 표시', '최근 1시간 VOC가 이 건수 이상이면 도면에 표시', form.vocBadgeMin, '건', (v) => set({ vocBadgeMin: v }), DEFAULT_SETTINGS.vocBadgeMin)}
            {num('VOC 급증 배수', '평시 대비 이 배수 초과 시 빨간 배지', form.vocSpikeRatio, '배', (v) => set({ vocSpikeRatio: v }), DEFAULT_SETTINGS.vocSpikeRatio)}
            {num('출국 임박 기준', '출발까지 남은 시간', form.riskWindowMin, '분', (v) => set({ riskWindowMin: v }), DEFAULT_SETTINGS.riskWindowMin)}
          </section>
        </div>
        <footer>
          <button className="btn" onClick={() => { setForm(toForm(DEFAULT_SETTINGS)); setErr(null); }}>기본값으로</button>
          {err && <span className="err" style={{ flex: 1 }}>{err}</span>}
          <span style={{ flex: err ? 0 : 1 }} />
          <button className="btn" onClick={onClose}>취소</button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? '저장 중…' : '저장'}</button>
        </footer>
      </div>
    </div>
  );
}
