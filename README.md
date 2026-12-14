# ax-gate-monitor · 인천공항 면세 인도 흐름 실시간 정체 분석

면세점 판매빌이 **주문 → 창고작업 → 보세운송신고 → 인도장 대기 → 수령**으로 이동하는 데이터를 실시간으로 받아
어디서 정체되는지 찾고, **VOC와 연계**해 원인과 해결 방안을 보여주는 관제 시스템.

## 현재 상태
설계 · 인터뷰 단계. 1차 범위는 **더미 데이터 시뮬레이터 + 디자인 시안 전체 화면**.

| 문서 | 내용 |
|---|---|
| [docs/design-handoff](docs/design-handoff/README.md) | 디자인 시안(고정밀) · 토큰 · 인터랙션 |
| [docs/domain-rules.md](docs/domain-rules.md) | 처리상태 × 판매형태 → 빌상태 · 상품위치 규칙, 단계 분류, 정체 판정 |
| [docs/tables](docs/tables) | 받은 테이블 정의 (B00101H, IFWM01L) |
| [docs/interview.md](docs/interview.md) | 인터뷰 결정사항 · 확인 대기 항목 |
| [docs/data-requests.md](docs/data-requests.md) | 추가로 필요한 테이블 · 정보 |

## 예정 스택
- 프론트: React + TypeScript + Vite (SVG 직접 렌더링)
- 백엔드: Node.js + TypeScript — 수집기(API Gateway 60초 증분 폴링) · 집계 · SSE 푸시
- 더미: 실제 테이블 구조를 따르는 이벤트 시뮬레이터 + Mock Gateway
