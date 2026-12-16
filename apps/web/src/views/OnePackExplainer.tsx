import { useId, useState } from 'react';
import { HELP_FIGURES, readHelpOpen, writeHelpOpen } from './onePackHelp';
import { ONEPACK_TERMS } from './onePackText';

/**
 * 원패킹 탭 맨 위의 "원패킹 분석이란?" 접히는 설명 카드 (phase 8 step 6).
 * 그림 3장은 인라인 SVG(외부 이미지 · 그림 문자 없음). 문구 · 용어는 onePackHelp.ts / ONEPACK_TERMS에서만 가져온다.
 * 처음 방문에는 펼침, 접으면 localStorage `ax.onepackHelp`에 기억. 높이 애니메이션은 CSS(grid-template-rows) —
 * OS 동작 줄이기 · 서랍 "움직임 줄이기"는 styles.css의 공통 규칙이 transition을 꺼서 바로 열리고 닫힌다.
 */
export function OnePackExplainer() {
  const [open, setOpen] = useState(() => readHelpOpen());
  const id = useId();
  const bodyId = `${id}-body`;
  const toggle = () => {
    setOpen((o) => {
      writeHelpOpen(!o);
      return !o;
    });
  };

  return (
    <section className={`card oph${open ? ' open' : ''}`} data-section="help" data-testid="op-help">
      <button type="button" className="oph-hd" aria-expanded={open} aria-controls={bodyId} onClick={toggle}>
        <span className="oph-ttl">원패킹 분석이란?</span>
        <span className="sub">그림 3장 · 화면 숫자 읽는 법</span>
        <svg className="oph-chev" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div className="oph-wrap" id={bodyId} aria-hidden={!open} inert={!open}>
        <div className="oph-in">
          <div className="oph-figs">
            <figure className="oph-fig">
              <FigOnePack />
              <figcaption>
                <b>{HELP_FIGURES.onePack.title}</b>
                <span>{HELP_FIGURES.onePack.text}</span>
              </figcaption>
            </figure>
            <figure className="oph-fig">
              <FigSplit />
              <figcaption>
                <b>{HELP_FIGURES.split.title}</b>
                <span>{HELP_FIGURES.split.text}</span>
              </figcaption>
            </figure>
            <figure className="oph-fig wide">
              <FigRead />
              <figcaption>
                <b>{HELP_FIGURES.read.title}</b>
                <span>{HELP_FIGURES.read.text}</span>
              </figcaption>
            </figure>
          </div>
          <p className="sub oph-foot">그림 속 시각 · 빌 수는 설명을 위한 예시이며 실제 값이 아닙니다. 계산식은 docs/explain/onepack-analysis.html 2부(F 원패킹 분석 탭)에 있습니다.</p>
        </div>
      </div>
    </section>
  );
}

// ───── 그림 조각 (SVG) ─────

/** 화살표 머리 marker. id는 그림마다 달라야 한다 */
function ArrowDef({ id }: { id: string }) {
  return (
    <defs>
      <marker id={id} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0 0 8 4 0 8z" className="oph-head" />
      </marker>
    </defs>
  );
}

/** 사람 (머리 + 어깨) */
function Person({ x, y, cls = '' }: { x: number; y: number; cls?: string }) {
  return (
    <g className={`oph-person ${cls}`} transform={`translate(${x} ${y})`}>
      <circle cx="0" cy="-10" r="6" />
      <path d="M-11 12 C-11 1 11 1 11 12 Z" />
    </g>
  );
}

/** 빌 (영수증 모양) */
function Bill({ x, y, cls = '' }: { x: number; y: number; cls?: string }) {
  return (
    <g className={`oph-bill ${cls}`} transform={`translate(${x} ${y})`}>
      <path d="M0 0h12v15l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5-2 1.5z" />
      <path d="M3 4h6M3 7h6M3 10h4" className="oph-bill-line" />
    </g>
  );
}

/** 상자 (묶음) */
function Box({ x, y, w = 26, h = 20, cls = '' }: { x: number; y: number; w?: number; h?: number; cls?: string }) {
  return (
    <g className={`oph-box ${cls}`} transform={`translate(${x} ${y})`}>
      <rect x="0" y="0" width={w} height={h} rx="2" />
      <path d={`M${w / 2} 0v${h}`} className="oph-tape" />
    </g>
  );
}

/** 인도장 창구 (지붕 + 창구대) */
function Counter({ x, y }: { x: number; y: number }) {
  return (
    <g className="oph-counter" transform={`translate(${x} ${y})`}>
      <path d="M-20 -6 0 -18 20 -6z" />
      <rect x="-18" y="-6" width="36" height="24" rx="1.5" />
      <rect x="-10" y="2" width="20" height="9" rx="1" className="oph-win" />
    </g>
  );
}

function Check({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`} className="oph-check">
      <circle r="7" />
      <path d="M-3.2 0.2 -1 2.6 3.4 -2.2" />
    </g>
  );
}

function Clock({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`} className="oph-clock">
      <circle r="7" />
      <path d="M0 -4V0l3 2" />
    </g>
  );
}

/** 그림 1: 빌 여러 개 → 창고에서 한 묶음 → 인도장에 한 번에 접수 → 한 번에 수령 */
function FigOnePack() {
  const m = useId();
  return (
    <svg className="oph-svg" viewBox="0 0 360 150" role="img" aria-label="원패킹: 한 고객의 빌 3건이 창고에서 한 묶음이 되어 인도장에 한 번에 접수되고, 고객이 한 번에 받는다">
      <ArrowDef id={m} />
      {/* 고객 + 빌 3건 */}
      <Person x={22} y={66} />
      <Bill x={40} y={44} />
      <Bill x={44} y={60} />
      <Bill x={40} y={76} />
      <text x="34" y="112" className="oph-t c">빌 3건</text>
      <path d="M62 66H92" className="oph-arrow" markerEnd={`url(#${m})`} />
      {/* 창고: 한 묶음 */}
      <path d="M98 54 122 40 146 54v30H98z" className="oph-house" />
      <Box x={109} y={60} cls="one" />
      <text x="122" y="112" className="oph-t c">창고에서 한 묶음</text>
      <path d="M152 66H184" className="oph-arrow one" markerEnd={`url(#${m})`} />
      {/* 인도장: 한 번에 접수 */}
      <Counter x={212} y={64} />
      <text x="212" y="112" className="oph-t c">인도장 접수 1회</text>
      <text x="212" y="126" className="oph-t c s one-t">20:54 · 3건</text>
      <path d="M238 66H266" className="oph-arrow" markerEnd={`url(#${m})`} />
      {/* 한 번에 수령 */}
      <Person x={292} y={66} cls="one" />
      <Check x={308} y={48} />
      <text x="296" y="112" className="oph-t c">한 번에 수령</text>
    </svg>
  );
}

/** 그림 2: 같은 고객의 빌이 두 회차로 나뉘어 접수 → 기다리거나 다시 옴 → 출국 전 다 못 받으면 미인도 */
function FigSplit() {
  const m = useId();
  return (
    <svg className="oph-svg" viewBox="0 0 360 150" role="img" aria-label="분할: 같은 고객의 빌이 20시 54분에 2건, 0시 23분에 1건으로 나뉘어 접수된다. 고객은 기다리거나 다시 와야 하고, 출국 전에 다 받지 못하면 미인도가 된다">
      <ArrowDef id={m} />
      <Person x={22} y={66} />
      <Bill x={40} y={44} />
      <Bill x={44} y={60} />
      <Bill x={40} y={76} cls="split" />
      <text x="34" y="112" className="oph-t c">빌 3건</text>
      {/* 1회차: 2건 제때 */}
      <path d="M62 56C90 40 130 36 168 44" className="oph-arrow" markerEnd={`url(#${m})`} />
      <Box x={100} y={26} w={22} h={16} />
      <text x="111" y="18" className="oph-t c s">1회차 20:54 · 2건</text>
      {/* 2회차: 1건 늦게 (늦게 도착한 빌) */}
      <path d="M62 78C92 98 130 102 168 88" className="oph-arrow split dash" markerEnd={`url(#${m})`} />
      <Box x={108} y={92} w={14} h={12} cls="split" />
      <text x="115" y="122" className="oph-t c s split-t">2회차 00:23 · 1건</text>
      <text x="115" y="136" className="oph-t c s split-t">= {ONEPACK_TERMS.lateBills}</text>
      <Counter x={196} y={64} />
      <text x="196" y="104" className="oph-t c">인도장 접수 2회</text>
      <path d="M222 66H262" className="oph-arrow" markerEnd={`url(#${m})`} />
      {/* 고객: 기다리거나 다시 옴 → 미인도 위험 */}
      <Person x={300} y={66} cls="split" />
      <Clock x={316} y={48} />
      <text x="302" y="104" className="oph-t c">기다리거나 다시 옴</text>
      <text x="302" y="120" className="oph-t c s split-t">출국 전에 다 못 받으면</text>
      <text x="302" y="134" className="oph-t c s split-t">미인도</text>
    </svg>
  );
}

const readRowY = (i: number) => 24 + i * 40;

/** 그림 3의 화면을 줄인 그림 (값은 넣지 않는다). 넓은 그림 · 좁은 그림이 함께 쓴다 */
function ReadSketch() {
  const rowY = readRowY;
  return (
    <g>
      <rect x="6" y="4" width="214" height="288" rx="8" className="oph-screen" />
      {/* 0 분할 고객 비율 · 1 늦게 도착한 빌 — 발생 현황 */}
      <text x="16" y="17" className="oph-t s mute">발생 현황</text>
      <rect x="16" y={rowY(0) - 3} width="64" height="10" rx="2" className="oph-blk" />
      <rect x="16" y={rowY(1) - 10} width="194" height="22" rx="3" className="oph-blk lite" />
      {[5, 9, 4, 12, 7, 3, 8, 10, 6, 4, 2, 5].map((h, i) => (
        <rect key={i} x={22 + i * 15} y={rowY(1) + 8 - h} width="9" height={h} rx="1" className="oph-bar late" />
      ))}
      {/* 2 미인도 비율 — 원패킹 vs 분할 */}
      <text x="16" y={rowY(2) - 9} className="oph-t s mute">원패킹 vs 분할</text>
      <rect x="16" y={rowY(2) - 3} width="88" height="6" rx="2" className="oph-bar one" />
      <rect x="16" y={rowY(2) + 5} width="118" height="6" rx="2" className="oph-bar split" />
      {/* 3 차이 · 95% 구간: 0 선을 걸치면 판정 없음 */}
      <path d={`M24 ${rowY(3)}H206`} className="oph-axis" />
      <path d={`M110 ${rowY(3) - 9}V${rowY(3) + 9}`} className="oph-zero" />
      <text x="110" y={rowY(3) + 20} className="oph-t c s mute">0</text>
      <path d={`M88 ${rowY(3)}H170`} className="oph-ci" />
      <circle cx="128" cy={rowY(3)} r="4" className="oph-dot" />
      {/* 4 일부만 도착 — 비교 밖 행 */}
      <rect x="16" y={rowY(4) - 8} width="194" height="16" rx="2" className="oph-blk out" />
      <text x="22" y={rowY(4) + 4} className="oph-t s mute">비교 밖 · 판정 없음</text>
      {/* 5 표본 부족 — 빌 수별 표의 숨긴 칸 */}
      <rect x="16" y={rowY(5) - 8} width="120" height="16" rx="2" className="oph-blk lite" />
      <rect x="140" y={rowY(5) - 8} width="70" height="16" rx="2" className="oph-blk dashed" />
      {/* 6 합치기 작업량 (추정) */}
      <rect x="16" y={rowY(6) - 9} width="150" height="18" rx="3" className="oph-blk lite" />
      <rect x="172" y={rowY(6) - 7} width="34" height="14" rx="3" className="oph-chip" />
      <text x="189" y={rowY(6) + 4} className="oph-t c s">추정</text>
    </g>
  );
}

/**
 * 그림 3: 화면 영역을 줄인 그림 + 화면 숫자 이름(ONEPACK_TERMS)에서 해당 영역으로 화살표.
 * 좁은 화면(560px 이하)에서는 640 폭 그림을 줄이면 글자가 너무 작아져서(step 8-7), 줄인 화면 그림에 번호만 달고
 * 이름 · 설명은 그림 아래 번호 목록(글자 크기 그대로)으로 보여 준다. 어느 쪽이 보일지는 CSS가 정한다.
 */
function FigRead() {
  const m = useId();
  const labels = HELP_FIGURES.read.labels;
  const rowY = readRowY;
  return (
    <>
      <svg className="oph-svg read oph-read-wide" viewBox="0 0 640 296" role="img" aria-label={`이 화면 숫자 읽는 법: ${labels.map((l) => `${l.term} — ${l.note}`).join('; ')}`}>
        <ArrowDef id={m} />
        <ReadSketch />
        {/* 이름표 + 화살표 */}
        {labels.map((l, i) => (
          <g key={l.term}>
            <path d={`M258 ${rowY(i)}H${i === 0 ? 86 : 216}`} className="oph-arrow lab" markerEnd={`url(#${m})`} />
            <text x="266" y={rowY(i) - 2} className="oph-t term">{l.term}</text>
            <text x="266" y={rowY(i) + 13} className="oph-t s note">{l.note}</text>
          </g>
        ))}
      </svg>
      <div className="oph-read-narrow">
        <svg className="oph-svg" viewBox="0 0 252 296" aria-hidden="true">
          <ReadSketch />
          {labels.map((l, i) => (
            <g key={l.term} className="oph-num">
              <circle cx="238" cy={rowY(i)} r="9" />
              <text x="238" y={rowY(i) + 4} className="oph-t c">{i + 1}</text>
            </g>
          ))}
        </svg>
        <ol className="oph-read-list" aria-label="이 화면 숫자 읽는 법">
          {labels.map((l) => (
            <li key={l.term}>
              <b>{l.term}</b>
              <span>{l.note}</span>
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}
