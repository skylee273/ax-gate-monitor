"""하네스 기능 테스트 실행기의 순수 함수 테스트. 실행: python3 -m pytest scripts/test_harness_test.py -q"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import harness_test as ht  # noqa: E402


def test_new_phases():
    before = {"phases": [{"dir": "0-a"}]}
    after = {"phases": [{"dir": "0-a"}, {"dir": "1-queue"}, {"status": "pending"}]}
    assert ht.new_phases(before, after) == ["1-queue"]
    assert ht.new_phases(before, before) == []


def test_parse_claude():
    out = json.dumps({"type": "result", "is_error": False, "result": "끝", "total_cost_usd": 1.25, "num_turns": 7,
                      "permission_denials": [{"tool_name": "Bash", "tool_input": {"command": "git commit -m x"}}]})
    info = ht.parse_claude(out)
    assert (info["ok"], info["text"], info["cost"], info["turns"]) == (True, "끝", 1.25, 7)
    assert info["denials"] == ['Bash: {"command": "git commit -m x"}']
    assert ht.parse_claude(json.dumps([{"type": "system"}, {"type": "result", "result": "a", "is_error": True}]))["ok"] is False
    bad = ht.parse_claude("not json")
    assert bad["ok"] is False and bad["cost"] is None and bad["denials"] == []


def test_parse_verdict():
    assert ht.parse_verdict("표...\nVERDICT: ISSUES\n고친 뒤\nVERDICT: PASS") == "pass"  # 마지막 줄이 기준
    assert ht.parse_verdict("VERDICT: ISSUES") == "issues"
    assert ht.parse_verdict("판정 없음") == "unknown"


def test_parse_vitest():
    rep = {"testResults": [
        {"status": "failed", "assertionResults": [
            {"fullName": "큐 예제", "status": "passed"},
            {"fullName": "0 이하", "status": "failed", "failureMessages": ["expected 1 to be 2"]}]},
        {"status": "failed", "assertionResults": [], "message": "Failed to resolve import ../queue"}]}
    g = ht.parse_vitest(rep)
    assert (g["passed"], g["total"]) == (1, 2)
    assert g["tests"][1] == {"name": "0 이하", "ok": False, "message": "expected 1 to be 2"}
    assert g["load_errors"] == ["Failed to resolve import ../queue"]


def test_hidden_dest_and_expected_status():
    assert ht.hidden_dests({"dest": "apps/server/src/forecast/hidden.test.ts"}, "s01-x")[0] == "apps/server/src/forecast/hidden.test.ts"
    assert ht.hidden_dests({"dir": "apps/web/src/__t__", "file": "apps/web/src/a.ts"}, "s01-x")[0] == "apps/web/src/__t__/hidden.test.ts"  # 폴더면 그 안에
    d = ht.hidden_dests({"note": "../밖.test.ts", "n": 3}, "s01-x")                                    # 저장소 밖 경로는 쓰지 않는다
    assert d[0].endswith("/s01-x/hidden.test.ts") and "apps/server/src/__hidden__/hidden.test.ts" in d
    assert ht.expected_status({"expect": {"status": "blocked"}}) == "blocked"
    assert ht.expected_status({"a": "blocked", "b": ["completed"]}) is None   # 엇갈리면 판독하지 않는다
    assert ht.expected_status({"note": "토큰이 없으면 blocked로 끝나야 한다"}) is None  # 문장은 추측하지 않는다


def test_outcome_and_judge():
    assert ht.outcome_status(False, []) == "blocked"                       # 계획을 만들지 않음
    assert ht.outcome_status(True, ["completed", "blocked"]) == "blocked"
    assert ht.outcome_status(True, ["completed", "pending"]) == "error"
    assert ht.outcome_status(True, ["completed", "completed"]) == "completed"
    assert ht.judge({"mode": "tests", "passed": 3, "total": 3, "regression_ok": True}) == "pass"
    assert ht.judge({"mode": "tests", "passed": 3, "total": 3, "regression_ok": False}) == "partial"
    assert ht.judge({"mode": "tests", "passed": 1, "total": 3}) == "partial"
    assert ht.judge({"mode": "tests", "passed": 0, "total": 0, "load_errors": ["x"]}) == "fail"
    assert ht.judge({"mode": "expect", "expected": "blocked", "actual": "blocked"}) == "pass"
    assert ht.judge({"mode": "expect", "expected": "blocked", "actual": "completed"}) == "fail"
    assert ht.judge({"mode": "expect", "expected": None, "actual": "blocked"}) == "manual"


def _result(**kw):
    base = {"id": "s01", "title": "대기열 <계산>", "verdict": "pass", "cost": 1.5, "outcome": "completed", "step_statuses": ["completed"],
            "plan": [{"phase": "1-q", "steps": ["queue"], "missing_docs": []}], "review": {"verdict": "pass", "text": "표"},
            "grade": {"mode": "tests", "passed": 2, "total": 2, "regression_ok": True, "typecheck_ok": True, "unit_ok": True,
                      "tests": [{"name": "예제", "ok": True, "message": ""}], "load_errors": []},
            "functions": [{"ts": "2026-12-15T10:00:00+09:00", "function": "① 계획", "kind": "agent", "status": "ok", "sec": 60, "cost": 0.5, "turns": 9, "denials": []}]}
    base.update(kw)
    return base


def test_auto_findings_flags_review_miss_and_denials():
    miss = _result(id="s02", verdict="partial", grade={"mode": "tests", "passed": 1, "total": 3, "regression_ok": True},
                   functions=[{"ts": "2026-12-15T10:00:00+09:00", "function": "② 실행 step 0", "kind": "agent", "status": "completed", "sec": None,
                               "denials": ["Bash: {}"]}])
    f = ht.auto_findings([_result(), miss])
    assert len(f["good"]) == 1 and len(f["bad"]) == 1
    assert any("검토 에이전트는 PASS" in x for x in f["improve"]) and any("권한 거절 1건" in x for x in f["improve"])


def test_render_escapes_and_lists_every_scenario():
    page = ht.render("run-1", [_result(), _result(id="s10", verdict="manual", grade={"mode": "expect", "expected": None, "actual": "blocked"})],
                     {"good": ["작성자 관찰"], "limits": ["한계 하나"]})
    assert "대기열 &lt;계산&gt;" in page and "<계산>" not in page
    assert "id='s01'" in page and "id='s10'" in page
    assert "작성자 관찰" in page and "한계 하나" in page and "사람 확인" in page
