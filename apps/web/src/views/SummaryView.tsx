import type { Snapshot } from '@ax/shared';

/** 자리 표시: 내용은 다음 step에서 채운다 */
export function SummaryView(_props: { snap: Snapshot }) {
  return (
    <section className="card full view-ph">
      <h2 className="view-title">일일 요약</h2>
      <p className="empty">준비 중</p>
    </section>
  );
}
