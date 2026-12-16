# Step 0: motion-foundation

**모션 기반 — 디자인 토큰 · 변화 감지 · 움직임 줄이기**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/knowledge/INDEX.md`
- `/review/README.md`
- `/apps/web/src/styles.css`
- `/apps/web/src/theme.ts`
- `/apps/web/src/App.tsx`
- `/docs/explain/screens.html`
- `/apps/web/src/api.ts`
- `/apps/web/src/format.ts`
- `/apps/web/src/components/SettingsDrawer.tsx`
- `/apps/web/src/components/Header.tsx`
- `/packages/shared/src/levels.ts`
- `/packages/shared/src/types.ts`

이전 step에서 만들어진 코드와 `phases/8-ux-motion/index.json`의 이전 step summary를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라.

## 배경 (모든 step 공통)

사용자 요청(2026-12-16): 화면에 인터랙션 효과를 넣어 바뀐 것이 눈에 띄고 잘 확인되게 한다. **애플 디자인 원칙**(명료함 Clarity · 내용을 앞세움 Deference · 깊이 Depth)을 따른다 — 표는 깔끔하게, 중요한 부분만 하이라이트.

인터뷰로 정한 것:
- 가장 눈에 띄게 할 순간: **등급이 바뀔 때**(원활 → 주의 → 정체), **숫자가 바뀔 때**(수집마다 바뀌는 체류 빌 · 대기 분 · 권고 창구 등).
- 알리는 방식: **잔잔한 하이라이트** — 바뀐 칸 배경이 1~2초 연하게 빛났다 서서히 사라짐 + 숫자는 부드럽게 올라가거나 내려감. 깜빡임 없음.
- 숫자 방향: **나빠진 쪽만 색** — 대기 · 체류 · 정체처럼 늘면 나쁜 값이 늘면 주황(주의색 계열), 줄면 회색으로 빛남. "늘어남 = 나쁨"은 값마다 정한다(예: 권고 창구 증가 = 나쁨, 정확도 적중률 증가 = 좋음 → 회색).
- 등급 변화(지도 마커): **색 전환(약 0.4초) + 나빠질 때만 마커 둘레로 연한 고리가 한 번 퍼지고 사라짐**. 좋아질 때는 색 전환만. 계속 맥박치지 않는다.
- 탐색: **누르면 펼쳐짐**(지도 마커 · 표 행 → 근거가 부드럽게 열림), **호버 연동**(표의 한 칸에 올리면 지도 · 히트맵 · 차트의 같은 구간/시간이 함께 강조), **탭 전환 효과**(짧은 페이드, 선택 탭 밑줄이 미끄러지듯 이동).
- 범위: **전체 정리 + 인터랙션** — 모든 탭의 표를 같은 규칙으로 정리한다.
- 표 하이라이트: **주의 · 정체 칸만 색**(설정 경계 `snap.settings.thresholds` 기준, 결정 #4와 같은 경계) — 연한 배경 + 굵은 글자. 나머지는 흑백.
- 모션 줄이기: **OS "동작 줄이기"를 따르고, 설정 서랍에 "움직임 줄이기" 토글**(브라우저 localStorage 저장). 켜지면 움직임(크기 · 위치 · 숫자 굴리기 · 고리) 없이 색 변화만.
- 밝은/어두운 테마는 지금처럼.

추가 요청(2026-12-16, 인터뷰):
- **VOC 피드를 스레드/인스타처럼**: 새 VOC가 맨 위에 부드럽게 내려오며 등장(위로 밀어 올림), 스크롤 중이면 "새 VOC N건 ↑" 알약. 카드에 **구간 · 유형 태그**(구간명, 유형, 채널, 몇 분 전), 태그를 누르면 그 구간/유형만 걸러 보기. 본문은 지금처럼 가린(mask) 문장만.
- **지도 2D/3D 선택**: **CSS 3D 기울임** — 지도를 비스듬히 눕히고(원근) 마커는 서 있는 기둥(높이 = 체류 빌). 새 라이브러리 없음. 2D ↔ 3D 전환은 부드럽게 눕혀지며 바뀜. 선택은 브라우저에 저장.
- **원패킹 분석 설명**: 원패킹 탭 맨 위에 **접히는 그림 설명 카드** "원패킹 분석이란?" — 그림 3장(한 고객의 빌 여러 개가 한 번에 도착 = 원패킹 / 나눠 도착 = 분할 / 이 화면 숫자 읽는 법). 처음에는 펼쳐져 있고 접으면 기억(localStorage).


애플 스타일 규칙(모든 step 공통):
- 글꼴: 시스템 글꼴 우선(`-apple-system, BlinkMacSystemFont, "SF Pro Text", "Apple SD Gothic Neo", "Pretendard", system-ui, sans-serif`). 숫자는 `font-variant-numeric: tabular-nums`(자리 고정)로, 고정폭 글꼴 대신.
- 색: 강조는 시스템 색 계열(파랑 #007AFF/#0A84FF, 주황 #FF9500/#FF9F0A, 빨강 #FF3B30/#FF453A, 회색 #8E8E93) — 기존 `theme.ts`의 등급 색과 맞춘다(등급 색 값을 바꾸면 이유를 기록).
- 움직임: 지속 0.2~0.4초(하이라이트 사라짐만 1.2~1.6초), ease-out(`cubic-bezier(0.25, 0.1, 0.25, 1)`) 또는 스프링 느낌의 감속. 한 화면에서 동시에 여러 군데가 튀지 않게: 한 번의 수집에서 바뀐 칸들은 같은 시간에 함께 빛난다(차례로 흔들지 않음).
- 깊이: 펼침 패널 · 서랍은 얇은 그림자와 반투명 배경(backdrop-filter blur)을 쓸 수 있다. 과한 그라디언트 · 3D 금지.
- 새 외부 의존성 금지(애니메이션 라이브러리 없음) — CSS transition/animation과 `requestAnimationFrame`, React만.

전 step 공통 규칙:
- CRITICAL: 화면 값 · 계산은 바꾸지 않는다. 표시 방식만 바꾼다. 추정 표시("추정", 범위, 신뢰도)는 정리 뒤에도 그대로 보여야 한다.
- CRITICAL: 하이라이트 판단(바뀌었나 · 나빠졌나 · 주의/정체인가)은 컴포넌트 밖의 **순수 함수**로 만들고 손계산 예제로 테스트한다(`apps/web/src/motion/*.ts` 등). 경계값은 설정(`snap.settings`)에서 받는다 — 코드에 박지 않는다.
- 웹은 서버 코드를 import하지 않는다. 공용 규칙이 필요하면 `packages/shared`(위험 경로 → 검토).
- 접근성: 색만으로 뜻을 전하지 않는다(주의 · 정체 칸은 굵은 글자 또는 작은 표시 함께). 포커스 링 유지, 키보드로 펼침 가능(Enter/Space), 펼침 요소에 `aria-expanded`.
- 성능: 1,440배 빨리 감기(phase 7)에서 수집이 1초에 여러 번 와도 화면이 버벅이지 않게 — 하이라이트는 같은 칸에서 진행 중이면 다시 시작만 하고 쌓지 않는다. 숫자 굴리기는 새 값이 오면 지금 위치에서 새 목표로 이어 간다.
- TDD: 순수 함수는 테스트 먼저. 화면은 Playwright(별도 포트, `npm run dev`의 4000/4100/5173 말고)로 확인하고 스크린샷을 scratchpad에 남긴다. `rm -rf` 금지, 임시 파일은 절대 경로로 scratchpad에.

고른 샘플 효과(2026-12-16, 효과 카탈로그 E01~E33 중 사용자 선택 — 샘플 코드는 가져오지 않고 동작만 참고):
- **E01 숫자 굴리기**: 값이 바뀌면 숫자가 부드럽게 올라가거나 내려감. 샘플은 새 값마다 처음부터 다시 굴리지만 우리는 **지금 보이는 값에서 새 목표로 이어 간다**(빨리 감기 중 끊김 방지).
- **E02 바뀐 칸 잔잔한 빛남**: 바뀐 칸 배경이 연하게 빛났다 사라짐(나빠짐 주황 · 좋아짐 회색).
- **E11 히트맵 칸 누르면 상세가 열림**: 히트맵 칸을 누르면 그 칸(구간 × 시간)의 근거 — 체류 빌 · SLA 대비 · 평시 대비 · 평균 체류 — 가 칸 아래/옆에 펼쳐짐. 다시 누르거나 Esc로 닫힘.
- **E14 범주 거르기 — 나머지 흐리게**: 하나를 고르거나 올리면 관련된 것만 진하게, 나머지는 흐리게(투명도 약 0.35~0.45).
- **E15 풍부한 툴팁(기준 대비 표시)**: 지도 마커 · 히트맵 칸 · 표 숫자 · 흐름도 띠 툴팁에 값 + 기준(SLA · 평시 · 목표) 대비 % + 등급 점 + 작은 막대(기준선 표시) + "추정" 여부. 공용 컴포넌트 하나로.
- **E22 타임라인 재생 헤드 + 재생**: 시간 축 위 세로 재생 헤드를 끌거나 ▶로 재생, 지나간 부분은 진하게.
- **E28 오른쪽 서랍 + 흐린 배경**: 설정 서랍 · 근거 패널이 오른쪽에서 미끄러져 들어오고 뒤는 연하게 흐려짐(backdrop-filter), 배경 누르거나 Esc로 닫힘.
- **E29 세그먼트 단추 · 탭 밑줄**: 탭 밑줄이 미끄러지듯 이동, 보기 전환(2D|3D, 판매형태|인도장 등)은 세그먼트 단추(선택 칸이 부드럽게 이동).

## 작업

이후 step이 함께 쓸 기반을 만든다. 화면 모습은 글꼴 · 색 토큰 정리 외에는 거의 바뀌지 않는다.

- **디자인 토큰**(`styles.css` `:root`와 어두운 테마): 글꼴 스택, `--ease-out`, `--dur-fast`(0.2s) · `--dur-base`(0.4s) · `--dur-flash`(1.4s), 강조색 `--accent`, 하이라이트 배경 `--flash-worse`(주황 연하게) · `--flash-better`(회색 연하게), 표 구분선 `--hairline`. 숫자는 `.num { font-variant-numeric: tabular-nums }`.
- **변화 판단 순수 함수** `apps/web/src/motion/change.ts`:
  - `type Polarity = 'higherWorse' | 'higherBetter' | 'neutral'`
  - `changeOf(prev: number | null, next: number | null, polarity): 'worse' | 'better' | 'same' | 'none'` — null이 끼면 'none'(처음 값은 빛나지 않음). 손계산 테스트(예: 대기 12 → 15, higherWorse → worse; 적중률 0.6 → 0.7, higherBetter → better; 5 → 5 same).
  - `levelChange(prev: Level | null, next: Level)` → 'worse' | 'better' | 'same' | 'none'(원활 < 주의 < 정체).
- **훅** `apps/web/src/motion/hooks.ts`:
  - `useChangeFlash(value, polarity)` → 바뀐 순간 `flash-worse` 또는 `flash-better` 클래스를 붙였다 `--dur-flash` 뒤 뗌. 진행 중 새 변화면 다시 시작(쌓지 않음).
  - `useTweenNumber(value, { durationMs })` → 표시할 중간 값(rAF). 움직임 줄이기면 바로 새 값.
  - `useReducedMotion()` → OS 미디어쿼리 OR 서랍 토글(localStorage 키 `ax.reduceMotion`). 문서 루트에 `data-reduce-motion` 속성을 달아 CSS가 함께 끈다(기존 `@media (prefers-reduced-motion)` 규칙과 같은 효과).
- **설정 서랍**에 "움직임 줄이기" 토글(서버 설정이 아니라 이 브라우저에만 저장된다고 설명 문구).
- 공용 컴포넌트 `apps/web/src/motion/Num.tsx`: `<Num value polarity format />` — 굴리기 + 하이라이트 + `tabular-nums`. 다음 step들이 숫자 칸에 쓴다.

## Acceptance Criteria

```bash
npm run typecheck
npm test
npm run build
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 체크리스트:
   - 값 · 계산이 바뀌지 않았는가 (기존 텍스트 · 계산 테스트 통과)?
   - 추정 표시가 그대로 보이는가?
   - OS 동작 줄이기(`prefers-reduced-motion: reduce`, Playwright `reducedMotion: 'reduce'`)와 서랍 토글에서 움직임이 꺼지는가?
   - 새 외부 의존성이 없는가?
3. 결과에 따라 `phases/8-ux-motion/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "만든 모듈 · CSS 클래스 · 다음 step이 쓸 것"`
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 화면 값 · 문구의 뜻을 바꾸지 마라. 이유: 계산 · 문구는 phase 6(58건 결정)이 정한다. 이 phase는 표시 방식만.
- 계속 깜빡이거나 맥박치는 효과를 넣지 마라(기존 "수신 중" 점 제외). 이유: 사용자가 잔잔한 하이라이트를 골랐다.
- 애니메이션 라이브러리 등 새 의존성을 넣지 마라. 이유: CLAUDE.md.
- 기존 테스트를 깨뜨리지 마라.
