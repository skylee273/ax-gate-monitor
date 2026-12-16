/** 모션 토큰 (JS용). styles.css :root의 --dur-* · --ease-out과 같은 값이어야 한다 — tokens.test.ts가 맞춰 본다 */
export const DUR_FAST_MS = 200;
export const DUR_BASE_MS = 400;
/** 바뀐 칸 하이라이트가 사라지는 시간 */
export const DUR_FLASH_MS = 1400;
export const EASE_OUT = 'cubic-bezier(0.25, 0.1, 0.25, 1)';
/** 지도 마커 고리(나빠진 순간 한 번) 지속 — styles.css 8-2 블록의 --dur-ring */
export const DUR_RING_MS = 900;
/** 호버 · 선택 때 나머지의 투명도 (E14) — styles.css 8-3 탐색 블록의 --dim-opacity */
export const DIM_OPACITY = 0.4;
