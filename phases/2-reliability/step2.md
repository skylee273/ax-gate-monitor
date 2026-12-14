# Step 2: voc-masking

**VOC 개인정보 가리기**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/apps/server/src/insight.ts`
- `/apps/server/src/voc.ts`
- `/apps/server/src/aggregate.ts`
- `/packages/shared/src/types.ts`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

VOC 본문을 외부 AI로 보내기 전에 개인정보를 가린다 (ADR-006). `apps/server/src/mask.ts`, 테스트, `insight.ts` 연결.

```ts
export interface MaskResult { text: string; counts: Record<'phone' | 'email' | 'passport' | 'rrn' | 'card' | 'bill' | 'name', number> }
export function maskPii(text: string): MaskResult;
```

가릴 대상과 치환 문자열:
- 전화번호 (010-1234-5678, 01012345678, +82 10 …) → `[전화]`
- 이메일 → `[이메일]`
- 여권번호 (영문 1~2자 + 숫자 7~8자) → `[여권]`
- 주민등록번호 형식 (6자리-7자리) → `[주민번호]`
- 카드번호 (13~16자리 숫자, 구분자 허용) → `[카드]`
- 빌번호 · 주문번호로 보이는 10자리 이상 연속 숫자 → `[번호]`
- 이름: "홍길동 고객", "김○○님", "성함은 OOO" 같이 호칭 · 표지와 붙은 한글 2~4자 → `[이름]` (호칭은 남긴다)
- 편명(KE123), 시각, 인도장 이름, 금액은 가리지 않는다. 원인 분석에 필요하다.

연결:
- `insight.ts`에서 Claude로 보내는 내용에 들어가는 **모든 VOC 본문**은 `maskPii`를 거친다. 보내기 직전 한 곳에서 처리한다.
- 요청마다 가린 건수 합계만 로그로 남긴다 (예: `[insight] VOC 12건 전송, 가림 전화 3 · 이름 5`). 본문은 로그에 남기지 않는다.
- 환경변수 `AI_SEND_VOC_TEXT=false`이면 VOC 본문을 아예 보내지 않고 건수 · 키워드 집계만 보낸다. `.env.example`에 설명과 함께 추가한다.

테스트 (`apps/server/src/mask.test.ts`):
- 위 대상별 표본 문장이 가려지고 편명 · 시각 · 인도장 이름은 남는지
- `buildContext`(또는 실제 전송 본문을 만드는 함수)의 결과 문자열에 표본의 전화번호 · 이메일 · 이름 원문이 없는지
- `AI_SEND_VOC_TEXT=false`일 때 본문이 포함되지 않는지

## Acceptance Criteria

```bash
npx vitest run apps/server/src/mask.test.ts apps/server/src/server.test.ts
npm run typecheck   # 타입 오류 없음
npm test            # 기존 테스트 포함 전부 통과
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택과 결정을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가?
3. 결과에 따라 `phases/2-reliability/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 화면에 표시하는 VOC(스냅샷의 `voc.items`)의 처리 방식을 이 step에서 바꾸지 마라. 이유: 범위는 외부 전송이다. 화면 표시 가리기는 따로 결정한다
- 가리기를 프롬프트 지시(“개인정보를 무시해라”)로 대신하지 마라. 이유: 전송 자체를 막아야 한다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
