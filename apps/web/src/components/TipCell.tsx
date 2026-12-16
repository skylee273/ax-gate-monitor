import type { ComponentProps } from 'react';
import { NumCell } from '../motion/NumCell';
import { joinHandlers, useTip } from './RichTooltip';
import { tooltipModel, type TipInput } from './tooltipModel';

/** 표 숫자 칸 + 공용 툴팁(E15). title 속성 툴팁 대신 쓴다. 다른 이벤트(호버 연동 · 펼침)와 함께 붙일 수 있다 */
export function TipCell({ tip, ...props }: { tip: TipInput } & Omit<ComponentProps<typeof NumCell>, 'title'>) {
  const t = useTip(tooltipModel(tip));
  const { value, polarity, format, empty, tone, className, children, ...events } = props;
  return (
    <NumCell value={value} polarity={polarity} format={format} empty={empty} tone={tone} className={className}
      {...joinHandlers(events as Record<string, unknown>, t as Record<string, unknown>)}>
      {children}
    </NumCell>
  );
}
