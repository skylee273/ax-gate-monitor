# 검토 체계

작업 폴더의 신뢰성을 높이기 위한 검토 장치, 실행 로그, 지식 DB의 설계 문서다.
원칙은 둘이다. **한 가지 일은 한 장치만 맡는다** (장치끼리 부딪히지 않게). **멈추는 곳은 한 군데뿐이다** (루프가 자주 서지 않게).

## 결정된 것 (2026-12-14, 사용자)

| 질문 | 결정 |
|---|---|
| 사람 판단까지 멈추는 지점 | 기준값 · 합격선 변경만 |
| 검토 에이전트를 부르는 때 | 위험 경로를 건드린 step만 |
| 검토에서 문제가 나오면 | 1회 자동 수정 후 계속. 남은 것은 기록 |
| 지식 갱신 | 제안은 자동, 반영은 승인 후 |

## 세 단계

| 단계 | 언제 | 무엇을 | 멈추는가 |
|---|---|---|---|
| ① 자동 검사 | 커밋할 때 | 스테이징된 파일 종류에 맞는 타입 검사 · 테스트 · 빌드 · pytest | 실패하면 커밋만 막힌다. 고치고 다시 커밋한다 |
| ② 검토 에이전트 | 위험 경로를 건드린 step의 커밋 전 | `step-reviewer`(읽기 전용)가 규칙 위반 · 합격선 낮추기 · 빈 통과를 찾는다 | 멈추지 않는다. 한 번 고치고, 남은 것은 로그에 남긴다 |
| ③ 사람 판단 | 기준값 · 합격선 구역을 바꾸려 할 때 | 편집 직전에 사용자에게 묻는다 | **여기서만 멈춘다** |

## 장치별 담당 (겹치지 않게)

| 일 | 맡은 장치 | 다른 장치는 하지 않는다 |
|---|---|---|
| 위험한 Bash 명령 차단 (통째 삭제, 강제 push, 검사 건너뛰기, 숨긴 정답 읽기) | `PreToolUse(Bash)` hook → `hooks.py pre-bash` | `permissions`에 Bash 규칙을 두지 않는다 |
| 파일 읽기 경계 (숨긴 정답, `.env`) | `permissions.deny`의 `Read(...)` | hook은 읽기 도구를 검사하지 않는다 |
| 기준값 · 합격선 변경 묻기 | `PreToolUse(Edit\|Write)` hook → `hooks.py pre-edit` | `permissions.ask`는 쓰지 않는다 (파일 안의 어느 줄인지 구분하지 못한다) |
| 묻기를 우회한 변경 잡기 | git `pre-commit` → `precommit.py` | — |
| 타입 검사 · 테스트 · 빌드 | git `pre-commit` → `precommit.py` | **Stop hook에 두지 않는다** (K-004) |
| 위험 경로 편집 기록 · 검토 안내 | `PostToolUse(Edit\|Write)` hook → `hooks.py post-edit` | 막지 않는다 |
| 판단이 필요한 검토 | `.claude/agents/step-reviewer.md` (도구: Read, Grep, Glob) | 고치는 것은 호출한 쪽이 한다 |
| 무엇을 지켜야 하는지 | `CLAUDE.md`(규칙) + `knowledge/`(사례에서 나온 규칙) | hook은 규칙을 설명하지 않고 막기만 한다 |
| 위험 경로 · gate 목록 | `review/config.json` 한 곳 | 스크립트에 경로를 박지 않는다 |
| 한도 도달 뒤 재개 | `autoContinueAtUsageLimit` 설정 | hook(`StopFailure`)은 끊긴 사실만 기록한다 |

## 위험 경로를 건드린 step의 순서

1. `python3 scripts/review/prepare.py` — `review/.work/`에 diff와 검토 자료를 만든다.
2. `step-reviewer` 에이전트를 부른다 (step 문서 경로를 함께 준다).
3. "고쳐야 함"을 **한 번** 고친다. 다시 검토하지 않는다.
4. `python3 scripts/review/log.py review --verdict issues --files a.ts,b.ts --summary "..." --key hollow-pass --fixed 1 --remaining 0`
5. 커밋한다. 검토 기록 없이 커밋하면 커밋은 되지만 경고가 나오고 `review-missing`이 로그에 남는다.

## 기준값 · 합격선 (gate)

`review/config.json`의 `gates`가 구역을 정한다. 지금은 예측 합격선(`BACKTEST_LIMIT`), 운영 기준값 기본값 · 입력 범위,
구간별 기본 SLA, 에이전트 산출물 한계 · 재실행 횟수, 숨긴 정답, 그리고 이 설정 파일 자체다.

- 구역 밖을 고치는 편집은 묻지 않는다. 구역 안의 값이 달라지는 편집만 묻는다.
- 승인하면 `gate-approved`가 로그에 남고 커밋이 통과한다. 거절하면 값은 그대로 두고 결과를 그대로 기록한다 (K-005).
- 편집 도구를 거치지 않고 바뀐 경우(sed 등)는 커밋에서 막힌다. 사용자가 직접 승인하려면 터미널에서
  `python3 scripts/review/log.py approve-gate backtest-limit`을 실행한다. 이 명령은 Claude가 실행하지 못하게 막혀 있다.

## 실행 로그

`review/log/events.jsonl` — 한 줄에 한 사건. git에 올린다.

| 종류 | 누가 남기는가 |
|---|---|
| `risk-touch`, `guard-block`, `gate-ask`, `gate-approved` | hook (자동) |
| `check`, `review-missing` | 커밋 검사 (자동) |
| `error` (key `usage-limit`, `turn-failed`) | `StopFailure` hook (자동) |
| `review`, `deviation`, `error`, `step`, `note` | 작업자 (`log.py add`, `log.py review`) |
| `knowledge` | `knowledge.py` (자동) |

`key`가 반복을 세는 단위다. 같은 종류의 문제에는 같은 키를 쓴다 (`knowledge/INDEX.md`에서 먼저 찾는다).
작업자가 지시대로 남기는 "문서와 다르게 함 · 문서에 없어 정함" 기록은 `spec-deviation`으로 남긴다. 막힘 · 실패는 이 키로 남기지 않는다 (K-013).
집계는 `python3 scripts/review/log.py summary`.

## 지식 DB와 재귀적 개선

```
작업 → 로그(키) → knowledge.py propose → 제안(P-xxx) → 사용자 승인 → 반영(CLAUDE.md · hook · 테스트 · step 작성 규칙)
  ↑                                                                              │
  └──────── 다음 작업이 지식 항목을 읽고 시작한다 ←── 지식 항목(K-xxx) ←──────────┘
                    같은 키가 항목을 만든 뒤에도 2번 반복되면 → "강화" 제안 (문서 → 장치)
```

- `knowledge/items/K-xxx-*.md` — 상황 · 규칙 · 근거. `audience`(누가 읽는가), `enforced_by`(무엇이 지키는가)를 적는다.
- `knowledge/proposals/P-xxx-*.md` — 자동으로 쌓인다. **사용자가 승인한 것만 반영한다.**
- `knowledge/INDEX.md` — 자동 생성 목록. 작업을 시작할 때 읽는다.

명령:
- `python3 scripts/review/knowledge.py propose` — 로그에서 반복을 찾아 제안을 쌓는다
- `python3 scripts/review/knowledge.py decide P-001 approved --by "사용자"` — 사용자가 결정한 뒤에만
- `python3 scripts/review/knowledge.py applied P-001 --note "반영한 곳"`

## 알려진 한계

- 검토 에이전트 호출은 강제가 아니다. 빠뜨리면 경고와 `review-missing` 기록만 남는다. 두 번 반복되면 지식 항목으로 만들자는 제안이 올라온다.
- 승인 기록은 로그 파일의 한 줄이다. 편집 도구와 셸 덧쓰기로는 로그를 쓰지 못하게 막았지만, 스크립트를 짜서 쓰는 것까지는 막지 못한다. 승인 기록은 git 이력에 남으므로 사후에 확인할 수 있다.
- `.claude/settings.json`과 `scripts/review/*.py`(장치 자체)는 gate가 아니다. 장치를 약하게 만드는 편집은 묻지 않고 검토 에이전트와 테스트에만 맡긴다.
- 커밋 검사의 gate 목록은 HEAD의 `review/config.json` 기준이다. gate를 추가한 커밋에서는 새 gate가 아직 적용되지 않는다.
- Bash 차단은 명령 문자열 전체를 본다. 위험 명령을 글자로만 담은 명령(`grep "rm -rf"`, 커밋 메시지 안의 옵션 이름)도 막힌다. 그럴 때는 글을 파일에 쓰고 파일을 넘긴다.
- 커밋 검사는 스테이징된 내용이 아니라 작업 폴더에서 돈다. 스테이징하지 않은 수정이 있으면 결과가 실제 커밋과 다를 수 있다.
- gate 파일의 이름을 바꾸면서 값을 고치는 경우는 잡지 못한다 (새 경로를 새 파일로 본다).
- `review/config.json`이 깨지면 편집 시점의 묻기는 조용히 사라지고, 커밋 검사에서 오류로 드러난다.
- 관찰 중(observing) 항목의 키가 반복되면 "새 항목" 제안으로 올라온다. 지식 항목을 만든 당일의 사건은 "강화" 집계에 넣지 않는다.
- 묻기(ask)는 사람이 있는 세션을 전제로 한다. `scripts/execute.py`는 권한 검사를 끄지 않고 허용 도구 목록 + `--permission-prompts none`으로 step을 돌린다 (제안 P-001 반영). 기능 테스트(20261215-full)에서 허용 목록 밖 명령이 거절되는 것은 확인했다. gate 묻기가 거절로 끝나는지는 그 테스트에 해당 경우가 없어 확인하지 못했다. 어느 쪽이든 커밋 검사가 승인 없는 변경을 막는다.
- Bash 차단은 문자열 패턴이다. 같은 일을 하는 다른 표현(스크립트 파일 안의 명령, `python3 -`에 먹이는 코드)을 모두 막지는 못한다.
- 커밋 검사의 타입 검사 · 테스트는 작업 폴더 전체를 본다. 다른 작업자가 같은 폴더에서 TypeScript를 고치는 중이면 그쪽 실패로 커밋이 막힐 수 있다.
- pre-commit 연결은 Claude 세션이 시작될 때 자동으로 된다. 세션 없이 처음 받은 폴더에서는 git 설정의 hooks 경로를 `scripts/githooks`로 한 번 지정한다.
- `autoContinueAtUsageLimit`이 클라우드 세션에서도 적용되는지는 확인하지 못했다.
