import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GATEWAY_APIS, RELATIONS, SERVER_APIS, TABLES, erdBoxes, erdEdges, tableById, type CatalogTable } from './dataCatalog';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('받는 자료 목록이 기준 문서와 맞는가', () => {
  it('Gateway API 경로가 모두 연동 규격에 있다', () => {
    const spec = read('docs/api/gateway-spec.md');
    for (const a of GATEWAY_APIS) expect(spec, a.path).toContain(a.path);
  });

  it('컬럼 이름이 테이블 정의서나 공용 타입에 있다 (없는 컬럼을 지어내지 않는다)', () => {
    const known = read('packages/shared/src/types.ts') + readdirSync(join(root, 'docs/tables')).map((f) => read(`docs/tables/${f}`)).join('\n');
    for (const t of TABLES) for (const c of t.columns) expect(known, `${t.id}.${c.name}`).toContain(c.name);
  });

  it('분석 서버 API 경로가 모두 서버 코드에 있다', () => {
    const dir = join(root, 'apps/server/src');
    // 라우트가 하위 폴더(onepack/routes.ts 등)에 있어도 찾는다
    const src = (readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('\n');
    for (const a of SERVER_APIS) expect(src, a.path).toContain(`'${a.path}'`);
  });

  it('흐름 분석 API 4개(/api/flow/*)가 있고, 연결망은 추정 · 인과 아님, 흐름도는 건수만임을 적는다', () => {
    const flow = SERVER_APIS.filter((a) => a.path.startsWith('/api/flow/'));
    expect(flow.map((a) => a.path)).toEqual(['/api/flow/days', '/api/flow/timeline', '/api/flow/sankey', '/api/flow/network']);
    const net = flow.find((a) => a.path === '/api/flow/network')!.detail;
    expect(net).toContain('추정');
    expect(net).toContain('인과가 아님');
    expect(flow.find((a) => a.path === '/api/flow/sankey')!.detail).toContain('빌번호 · 고객번호는 없음');
  });

  it('관계와 API가 가리키는 테이블 · 컬럼이 목록에 있다', () => {
    for (const r of RELATIONS) {
      const from = tableById(r.from);
      const to = tableById(r.to);
      expect(from, r.from).toBeTruthy();
      expect(to, r.to).toBeTruthy();
      expect(from!.columns.some((c) => c.name === r.fromCol), `${r.from}.${r.fromCol}`).toBe(true);
      if (r.toCol) expect(to!.columns.some((c) => c.name === r.toCol), `${r.to}.${r.toCol}`).toBe(true);
    }
    for (const a of GATEWAY_APIS) expect(tableById(a.table!), a.path).toBeTruthy();
  });

  it('가정 · 요청 상태가 표시된다: 받은 정의서는 두 개뿐이고, 요청 예정 자료에는 컬럼을 적지 않는다', () => {
    expect(TABLES.filter((t) => t.status === 'received').map((t) => t.id).sort()).toEqual(['B00101H', 'IFWM01L']);
    for (const t of TABLES.filter((x) => x.status === 'requested')) expect(t.columns).toEqual([]);
    for (const a of GATEWAY_APIS) expect(!!a.assumed, a.path).toBe(tableById(a.table!)!.status !== 'received');
  });

  it('운항정보 주기 · 설정 API 설명이 실제와 같다 (결정 #55)', () => {
    // 서버 engine.ts: FLIGHTS_TODAY_MS 5분, FLIGHTS_TOMORROW_MS 30분
    expect(GATEWAY_APIS.find((a) => a.path === '/v1/flights')!.detail).toContain('당일분 5분 · 다음 날분 30분마다 재조회');
    const get = SERVER_APIS.find((a) => a.method === 'GET' && a.path === '/api/settings')!.detail;
    for (const w of ['SLA', '판정 경계', 'VOC 기준', '출국 임박', '인도장 창구', '목표 대기', '선행시간', '원패킹']) expect(get, w).toContain(w);
  });

  it('격자 위치가 겹치지 않는다', () => {
    const seen = new Set(TABLES.map((t) => t.pos.join(',')));
    expect(seen.size).toBe(TABLES.length);
  });
});

describe('ERD 배치', () => {
  const t = (id: string, pos: [number, number], cols: string[]): CatalogTable => ({
    id, name: id, title: id, status: 'assumed', use: '', pos, columns: cols.map((name) => ({ name, label: name })),
  });

  it('상자 좌표: 열 간격 340(250 + 90), 행은 윗줄에서 가장 큰 상자 아래 34', () => {
    // 높이 = 44 + 컬럼 수 × 19 + 8 → A(3컬럼) 109, B(1컬럼) 71, C(컬럼 없음도 1줄로) 71
    const { boxes, width, height } = erdBoxes([t('A', [0, 0], ['a', 'b', 'c']), t('B', [1, 0], ['a']), t('C', [0, 1], [])]);
    expect(boxes.map((b) => [b.id, b.x, b.y, b.h])).toEqual([['A', 12, 12, 109], ['B', 352, 12, 71], ['C', 12, 155, 71]]);
    expect([width, height]).toEqual([614, 238]);
  });

  it('관계선은 컬럼 줄 높이에서 마주 보는 옆면을 잇는다', () => {
    const { boxes } = erdBoxes([t('A', [0, 0], ['a', 'b']), t('B', [1, 0], ['k'])]);
    const [e] = erdEdges(boxes, [{ from: 'A', fromCol: 'b', to: 'B', toCol: 'k', card: 'N:1', label: '' }]);
    // A의 오른쪽 면 x = 12 + 250 = 262, 'b'는 두 번째 줄: 12 + 44 + 19 + 9.5 = 84.5 / B의 왼쪽 면 x = 352, 'k' 첫 줄: 12 + 44 + 9.5 = 65.5
    expect(e!.fromXY).toEqual([262, 84.5]);
    expect(e!.toXY).toEqual([352, 65.5]);
    expect(e!.d).toBe('M262,84.5 C307,84.5 307,65.5 352,65.5');
  });

  it('반대 방향 · 같은 열 · 없는 컬럼 · 없는 테이블', () => {
    const { boxes } = erdBoxes([t('A', [0, 0], ['a']), t('B', [1, 0], ['k']), t('C', [0, 1], [])]);
    const edges = erdEdges(boxes, [
      { from: 'B', fromCol: 'k', to: 'A', toCol: 'a', card: 'N:1', label: '' },
      { from: 'A', fromCol: 'a', to: 'C', toCol: '', card: 'N:1', label: '' },
      { from: 'A', fromCol: 'a', to: 'X', toCol: '', card: 'N:1', label: '' },
    ]);
    expect(edges).toHaveLength(2);
    expect(edges[0]!.fromXY[0]).toBe(352);      // B의 왼쪽 면
    expect(edges[0]!.toXY[0]).toBe(262);        // A의 오른쪽 면
    expect(edges[1]!.fromXY[0]).toBe(262);      // 같은 열이면 둘 다 오른쪽 면
    expect(edges[1]!.toXY).toEqual([262, 12 + 71 + 34 + 22]); // 컬럼이 없으면 상자 머리 가운데
  });
});
