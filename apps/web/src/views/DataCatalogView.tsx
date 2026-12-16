import { cx } from '../format';
import { ERD, GATEWAY_APIS, RELATIONS, SERVER_APIS, STATUS_LABEL, TABLES, erdBoxes, erdEdges, tableById, type CatalogApi } from './dataCatalog';
import { toHash } from './route';

/**
 * 받는 자료 화면 (설정에서 들어온다): Gateway에서 받아야 하는 테이블과 관계(ERD), API 목록.
 * 설명 자료이며 실시간 값이 아니다. 받지 못해 가정한 스키마 · 아직 요청하지 않은 자료는 상태로 구분해 보여 준다.
 */
export function DataCatalogView() {
  const { boxes, width, height } = erdBoxes(TABLES);
  const edges = erdEdges(boxes, RELATIONS);
  const count = (s: keyof typeof STATUS_LABEL) => TABLES.filter((t) => t.status === s).length;

  return (
    <div className="dc col full">
      <div className="card view-ph col" style={{ gap: 6 }}>
        <div className="dc-head">
          <h2 className="view-title">받는 자료 · API</h2>
          <a className="btn" href={toHash('monitor')}>관제 화면으로</a>
        </div>
        <p className="dc-lead">
          분석 서버가 API Gateway에서 받아야 하는 테이블과 그 사이의 관계, API 목록입니다. 정의서를 받은 테이블은 {count('received')}개(일부 컬럼만),
          받지 못해 <b>가정한 스키마</b>가 {count('assumed')}개, 추가로 <b>요청할 자료</b>가 {count('requested')}개입니다. 가정 · 요청 항목은 Gateway 협의 결과에 따라 바뀝니다.
        </p>
        <div className="dc-legend">
          {(['received', 'assumed', 'requested'] as const).map((s) => (
            <span key={s} className={cx('dc-st', s)}>{STATUS_LABEL[s]}</span>
          ))}
          <span className="dc-lg"><svg width="34" height="8"><path d="M0,4 H34" className="dc-edge" /></svg> 키로 연결</span>
          <span className="dc-lg"><svg width="34" height="8"><path d="M0,4 H34" className="dc-edge soft" /></svg> 가정이거나 값이 없을 수 있는 연결</span>
        </div>
      </div>

      <div className="card col" style={{ gap: 10 }}>
        <span className="ttl">테이블 관계 (ERD)</span>
        <div className="dc-erd">
          <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label="받는 테이블 사이의 관계도">
            {edges.map((e, i) => (
              <g key={i}>
                <path d={e.d} className={cx('dc-edge', e.rel.soft && 'soft')} />
                <circle cx={e.fromXY[0]} cy={e.fromXY[1]} r="3" className="dc-dot" />
                <circle cx={e.toXY[0]} cy={e.toXY[1]} r="3" className="dc-dot" />
              </g>
            ))}
            {boxes.map((b) => (
              <g key={b.id} transform={`translate(${b.x},${b.y})`}>
                <rect width={b.w} height={b.h} rx="8" className={cx('dc-box', b.table.status)} />
                <text x="10" y="18" className="dc-name">{b.table.name}</text>
                <text x="10" y="34" className="dc-sub">{STATUS_LABEL[b.table.status]}</text>
                <path d={`M0,${ERD.headH - 4} H${b.w}`} className="dc-sep" />
                {b.table.columns.length === 0 && <text x="10" y={ERD.headH + 13} className="dc-sub">스키마 미정 — 요청할 자료</text>}
                {b.table.columns.map((c, i) => (
                  <g key={c.name} transform={`translate(0,${ERD.headH + i * ERD.rowH})`}>
                    <text x="10" y="13" className={cx('dc-col', c.key && 'key')}>{c.name}</text>
                    {c.key && <text x={b.w - 10} y="13" textAnchor="end" className="dc-key">{c.key}</text>}
                  </g>
                ))}
              </g>
            ))}
          </svg>
        </div>
        <div className="tbl-wrap">
          <table className="tbl tbl-text dc-tbl">
            <thead><tr><th>관계</th><th>연결 키</th><th>대응</th><th>설명</th></tr></thead>
            <tbody>
              {RELATIONS.map((r, i) => (
                <tr key={i}>
                  <th>{tableById(r.from)?.name} → {tableById(r.to)?.name}</th>
                  <td className="mono">{r.fromCol}{r.toCol && r.toCol !== r.fromCol ? ` = ${r.toCol}` : ''}</td>
                  <td className="mono">{r.card}</td>
                  <td>{r.label}{r.soft && <span className="dc-st assumed sm">가정</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card col" style={{ gap: 10 }}>
        <span className="ttl">테이블별 쓰임</span>
        <div className="tbl-wrap">
          <table className="tbl tbl-text dc-tbl">
            <thead><tr><th>테이블</th><th>상태</th><th>이 시스템에서 쓰는 곳</th><th>확인이 필요한 점</th></tr></thead>
            <tbody>
              {TABLES.map((t) => (
                <tr key={t.id}>
                  <th>{t.name}<small>{t.title}</small></th>
                  <td><span className={cx('dc-st', t.status)}>{STATUS_LABEL[t.status]}</span></td>
                  <td>{t.use}</td>
                  <td>{t.note ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <ApiTable title="Gateway에서 받는 API" note="우리가 설계해 요청하는 규격입니다 (docs/api/gateway-spec.md). 시뮬레이터(Mock Gateway)가 같은 규격으로 응답합니다." apis={GATEWAY_APIS} withTable />
      <ApiTable title="분석 서버가 내주는 API" note="화면과 운영 분석 에이전트가 쓰는 API입니다." apis={SERVER_APIS} />
    </div>
  );
}

function ApiTable({ title, note, apis, withTable }: { title: string; note: string; apis: CatalogApi[]; withTable?: boolean }) {
  return (
    <div className="card col" style={{ gap: 10 }}>
      <div className="col" style={{ gap: 2 }}>
        <span className="ttl">{title}</span>
        <span className="set-note">{note}</span>
      </div>
      <div className="tbl-wrap">
        <table className="tbl tbl-text dc-tbl">
          <thead><tr><th>방식</th><th>경로</th><th>내용</th>{withTable && <th>테이블</th>}<th>설명</th></tr></thead>
          <tbody>
            {apis.map((a) => (
              <tr key={a.method + a.path}>
                <td><span className={cx('dc-m', a.method)}>{a.method}</span></td>
                <td className="mono">{a.path}</td>
                <th>{a.title}{a.assumed && <span className="dc-st assumed sm">가정</span>}</th>
                {withTable && <td>{a.table ? tableById(a.table)?.name : '–'}</td>}
                <td>{a.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
