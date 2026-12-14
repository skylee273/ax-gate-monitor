# Step 6: verify-numbers

**⑥-1 수치 대조 스크립트**

## 읽어야 할 파일

먼저 아래 파일들을 읽고 프로젝트의 아키텍처와 설계 의도를 파악하라:

- `/CLAUDE.md`
- `/docs/ARCHITECTURE.md`
- `/docs/ADR.md`
- `/agents/README.md`
- `/agents/pipeline.json`
- `/agents/06-verify-report/GUIDE.md`
- `/agents/05-root-cause/GUIDE.md`
- `/scripts/agents/check_output.py`
- `/scripts/agents/workdir.py`

이전 step에서 만들어진 코드를 꼼꼼히 읽고, 설계 의도를 이해한 뒤 작업하라. 파일이 아직 없으면 이 step에서 새로 만드는 파일이다.

## 작업

분석 문구에 나온 수치가 ② · ③ 출력에 실제로 있는 값인지 대조한다. 값이 같은지는 정답이 정해져 있으므로 스크립트로 만든다. 표준 라이브러리만 쓴다.

`scripts/agents/verify_numbers.py`:

```python
def lookup(data: Any, path: str) -> Any            # 'dispatch.t2g1.recentMedianIntervalMin', 'gates.T1E.peak.waitMin', 'clusters[id=gT1E].ratio'
def known_numbers(sources: dict[str, Any], context: dict) -> set[float]   # ②③ 출력과 context에 있는 모든 수 (시각 HH:MM은 분 단위로도)
def extract_numbers(text: str) -> list[tuple[str, float]]                 # 문장 속 숫자와 원문 조각. '47분', '6개', '15:30', '1.4배', '12%'
def verify(analysis: dict, sources: dict[str, Any], context: dict) -> dict  # facts.json 내용
```

`verify` 결과(`facts.json`):
```json
{
  "facts": [{ "source": "signals", "path": "...", "value": 47, "text": "..." }],
  "evidenceMismatch": [{ "where": "findings[0].evidence[1]", "claimed": 47, "actual": 41 }],
  "unknownNumbers": [{ "where": "headline", "token": "50분", "value": 50 }],
  "ok": false
}
```

규칙:
- `evidence[]`마다 `lookup(sources[source], path)`가 `value`와 같아야 한다 (수는 소수 첫째 자리까지 비교). 경로가 없으면 불일치로 본다.
- `headline`, `findings[].cause`, `evidence[].text`, `actions[].text`, `requests[].text`, `caveats[]`의 숫자는 `known_numbers` 안에 있어야 한다. 반올림 허용: 정수로 쓴 값은 원래 값을 반올림 · 내림한 것이면 인정한다.
- 숫자로 보지 않는 것: 구간 · 인도장 이름 속 숫자(`T1`, `T2`), 편명(`KE123`), `context.targetWaitMin`과 같은 값.
- `ok`는 불일치와 모르는 숫자가 모두 없을 때만 `true`.
- 명령줄: `python3 scripts/agents/verify_numbers.py <run_dir>` → `06-verify-report/out/facts.json`을 쓰고, `ok`가 아니면 종료 코드 1.
- `--report` 옵션: `report.json`의 `gate` · `hq` 문장에 같은 검사를 한다 (발행 직전 재확인용).

테스트 `scripts/agents/tests/test_verify_numbers.py`: 경로 조회 3가지 형식, 숫자 추출('15:30부터 대기 24분, 창구 6개' → 3개), `T1` · `KE123`이 숫자로 잡히지 않음, 일치 · 불일치 · 모르는 숫자 각각, 반올림 허용(41.6 → "42분" 인정, "45분" 불인정).

## Acceptance Criteria

```bash
python3 -m pytest scripts/agents -q
npm run typecheck   # 타입 오류 없음
npm test            # 기존 테스트 포함 전부 통과
```

## 검증 절차

1. 위 AC 커맨드를 실행한다.
2. 아키텍처 체크리스트를 확인한다:
   - ARCHITECTURE.md 디렉토리 구조를 따르는가?
   - ADR 기술 스택과 결정을 벗어나지 않았는가?
   - CLAUDE.md CRITICAL 규칙을 위반하지 않았는가?
3. 결과에 따라 `phases/3-agent-pipeline/index.json`의 해당 step을 업데이트한다:
   - 성공 → `"status": "completed"`, `"summary": "산출물 한 줄 요약"` (만든 파일 경로와 다음 step이 알아야 할 결정을 담는다)
   - 수정 3회 시도 후에도 실패 → `"status": "error"`, `"error_message": "구체적 에러 내용"`
   - 사용자 개입 필요 (API 키, 외부 인증, 수동 설정 등) → `"status": "blocked"`, `"blocked_reason": "구체적 사유"` 후 즉시 중단

## 금지사항

- 모르는 숫자를 경고로만 처리하고 통과시키지 마라. 이유: 지어낸 수치가 현장 화면에 나가는 것을 막는 마지막 장치다
- 문장의 뜻을 해석하려 하지 마라. 이유: 이 스크립트는 값 대조만 한다. 과장 · 단정 여부는 다음 step의 skill이 판단한다
- 기존 테스트를 깨뜨리지 마라
- 이 step에 적히지 않은 기능이나 화면을 추가하지 마라. 이유: 다음 step이 이 step의 산출물 범위를 전제로 작성되어 있다
