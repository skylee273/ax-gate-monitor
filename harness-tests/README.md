# 하네스 기능 테스트

하네스의 에이전트(계획 → 실행 → 검토)가 요청을 받아 끝까지 일하는지 시나리오로 확인한다.

- `scenarios/sNN-*/request.md` — 에이전트가 받는 요청서. `setup.json`이 있으면 기준 코드에 결함을 심는다.
- `hidden/` — 채점 자료. 에이전트 세션에는 보이지 않고(작업 폴더에 넣지 않는다), 이 저장소의 Claude 세션도 읽지 못한다(`.claude/settings.json`).
- `results/<run-id>/` — 실행 결과: `report.html`(보고서), `events.jsonl`(기능 호출 순서 로그), `sNN/`(기능별 원본 출력 · 계획 문서 · 채점 결과), `findings.json`(해석).

```bash
python3 scripts/harness_test.py run                      # 전체 (실제 Claude를 부른다 — 10개에 약 20분, 35달러)
python3 scripts/harness_test.py run --only s01,s07       # 일부만
python3 scripts/harness_test.py report <run-id>          # 보고서만 다시 만들기
python3 -m pytest scripts/test_harness_test.py -q        # 실행기 자체 테스트
```

실행기는 시나리오마다 기준 커밋(`e431369`)의 파일만 이력 없이 풀어 놓은 임시 저장소에서 일하게 하고, 에이전트 세션이 모두 끝난 뒤에야 숨긴 테스트를 넣어 채점한다.
