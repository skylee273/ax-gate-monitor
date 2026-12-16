"""검토 체계 스크립트 테스트. 손으로 만든 작은 예제로 판정 함수를 확인한다."""
from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import core  # noqa: E402
import hooks  # noqa: E402
import knowledge  # noqa: E402
import precommit  # noqa: E402
from log import summarize  # noqa: E402

CONFIG = {
    "riskPaths": ["packages/shared/src/**", "apps/server/src/mask.ts"],
    "gates": [
        {"id": "limit", "file": "scripts/backtest.ts", "start": r"BACKTEST_LIMIT\s*="},
        {"id": "defaults", "file": "levels.ts", "start": r"^export const DEFAULT_SETTINGS", "end": r"^\};"},
        {"id": "hidden", "glob": "harness-tests/hidden/**"},
    ],
}
BACKTEST = "// 설명\nexport const BACKTEST_LIMIT = 0.2;\nconst other = 1;\n"
LEVELS = "const a = 1;\nexport const DEFAULT_SETTINGS = {\n  targetWaitMin: 10,\n};\nexport const LABEL = 'x';\n"


# ── 경로 · gate 구역 ──
def test_risk_paths():
    assert core.is_risk("packages/shared/src/types.ts", CONFIG)
    assert core.is_risk("apps/server/src/mask.ts", CONFIG)
    assert not core.is_risk("apps/server/src/mask.test.ts", CONFIG)
    assert not core.is_risk("apps/web/src/App.tsx", CONFIG)


def test_gate_region_single_line_and_block():
    assert core.gate_region(BACKTEST, CONFIG["gates"][0]) == "export const BACKTEST_LIMIT = 0.2;"
    assert core.gate_region(LEVELS, CONFIG["gates"][1]) == "export const DEFAULT_SETTINGS = {\n  targetWaitMin: 10,\n};"
    assert core.gate_region(None, CONFIG["gates"][0]) == ""


def test_real_config_gates_find_their_regions():
    """실제 설정의 gate가 실제 파일에서 빈 구역을 잡지 않는다 (정규식이 틀어지면 gate가 조용히 죽는다)."""
    config = core.load_config()
    for g in config["gates"]:
        if "file" in g:
            text = (core.ROOT / g["file"]).read_text(encoding="utf-8")
            region = core.gate_region(text, g)
            assert region.strip(), f"gate {g['id']}가 {g['file']}에서 아무것도 잡지 못함"
            if g.get("end"):  # end가 안 맞아 파일 끝까지 잡히면 엉뚱한 편집에 묻게 된다
                assert len(region.splitlines()) < len(text.splitlines()) / 2, f"gate {g['id']} 구역이 너무 넓다"
                assert __import__("re").search(g["end"], region.splitlines()[-1]), f"gate {g['id']}의 end가 맞지 않는다"


# ── 편집 판정 ──
def test_edit_changing_limit_is_gated():
    gates = hooks.decide_edit("scripts/backtest.ts", BACKTEST, "Edit", {"old_string": "= 0.2;", "new_string": "= 0.3;"}, CONFIG)
    assert [g["id"] for g in gates] == ["limit"]


def test_edit_outside_region_is_not_gated():
    assert hooks.decide_edit("scripts/backtest.ts", BACKTEST, "Edit", {"old_string": "other = 1", "new_string": "other = 2"}, CONFIG) == []
    assert hooks.decide_edit("levels.ts", LEVELS, "Edit", {"old_string": "LABEL = 'x'", "new_string": "LABEL = 'y'"}, CONFIG) == []


def test_block_gate_and_write_and_glob():
    assert [g["id"] for g in hooks.decide_edit("levels.ts", LEVELS, "Edit", {"old_string": "targetWaitMin: 10", "new_string": "targetWaitMin: 30"}, CONFIG)] == ["defaults"]
    assert [g["id"] for g in hooks.decide_edit("scripts/backtest.ts", BACKTEST, "Write", {"content": BACKTEST.replace("0.2", "0.5")}, CONFIG)] == ["limit"]
    assert hooks.decide_edit("scripts/backtest.ts", BACKTEST, "Write", {"content": BACKTEST + "// 덧붙임\n"}, CONFIG) == []
    assert [g["id"] for g in hooks.decide_edit("harness-tests/hidden/s01/a.json", "{}", "Write", {"content": "{\"a\":1}"}, CONFIG)] == ["hidden"]


def test_replace_all_and_unknown_edit():
    assert core.apply_edit("a a", "Edit", {"old_string": "a", "new_string": "b", "replace_all": True}) == "b b"
    assert core.apply_edit("a a", "Edit", {"old_string": "a", "new_string": "b"}) == "b a"
    assert core.apply_edit("a", "Edit", {"old_string": "zzz", "new_string": "b"}) is None  # 어차피 실패할 편집 — 묻지 않는다


# ── Bash 차단 ──
def test_bash_guard():
    blocked = ["rm -rf dist", "cd x && rm -fr y", "rm -Rf a", "rm -r -f a", "git commit -n -m x", "git commit -anm x", "git -c core.hooksPath=/dev/null commit -m x",
               "echo '{}' >> review/log/events.jsonl", "cat <<EOF | bash\nrm -rf dist\nEOF", "git push --force origin a", "git push -f", "git reset --hard HEAD~1",
               "git commit --no-verify -m x", "git config core.hooksPath /tmp", "python3 scripts/review/log.py approve-gate backtest-limit",
               "cat harness-tests/hidden/s01/expected.json"]
    allowed = ["rm -r dist", "rm -f a.txt", "git commit -m 'docs: 설명'", "git commit -am x", "python3 scripts/review/log.py add --type note --summary x",
               "python3 - <<<'print(1)'\necho ok", "git push --force-with-lease origin a", "git push -u origin a", "npm test", "git reset HEAD a.ts",
               "python3 scripts/review/log.py summary", "git config --get core.hooksPath", "python3 -m pytest harness-tests/hidden -q", "ls harness-tests/scenarios"]
    assert all(hooks.decide_bash(c) for c in blocked), [c for c in blocked if not hooks.decide_bash(c)]
    assert not any(hooks.decide_bash(c) for c in allowed), [c for c in allowed if hooks.decide_bash(c)]


def test_bash_guard_ignores_heredoc_text_but_not_shell_heredoc():
    doc = "cat > README.md <<'EOF'\n위험한 명령: rm -rf dist, git reset --hard\nEOF\necho done"
    assert hooks.decide_bash(doc) is None                      # 문서에 적힌 글
    assert hooks.decide_bash(doc + "\nrm -rf dist")            # heredoc 뒤의 실제 명령
    assert hooks.decide_bash("bash <<'EOF'\nrm -rf dist\nEOF")  # 셸에 먹이는 heredoc은 실행된다


# ── 로그 ──
def test_event_roundtrip(tmp_path):
    p = tmp_path / "e.jsonl"
    ev = core.make_event("deviation", "요약", key="spec-gap", now=datetime(2026, 12, 14, 9, 0, tzinfo=core.KST), phase="p", step=None)
    assert ev == {"ts": "2026-12-14T09:00:00+09:00", "type": "deviation", "key": "spec-gap", "summary": "요약", "phase": "p"}
    core.append_event(ev, p)
    p.write_text(p.read_text() + "깨진 줄\n")
    assert core.read_events(p) == [ev]
    assert "spec-gap 1" in summarize([ev])


def test_gate_approval_lookup():
    evs = [{"type": "gate-approved", "gate": "limit", "hash": "abc"}]
    assert core.gate_approved(evs, "limit", "abc")
    assert not core.gate_approved(evs, "limit", "zzz")
    assert not core.gate_approved(evs, "defaults", "abc")


# ── 커밋 검사 ──
def test_plan_checks_by_file_kind():
    assert precommit.plan_checks(["docs/plan.md", "README.md"]) == []
    assert precommit.plan_checks(["apps/server/src/a.ts"]) == [["npm", "run", "typecheck"], ["npm", "test"]]
    assert ["npm", "run", "build"] in precommit.plan_checks(["apps/web/src/a.tsx"])
    assert precommit.plan_checks(["scripts/review/core.py"]) == [["python3", "-m", "pytest", "scripts/review", "-q"]]
    assert precommit.plan_checks(["agents/pipeline.json"]) == [["python3", "-m", "pytest", "scripts/agents", "-q"]]
    assert precommit.plan_checks(["phases/index.json"]) == []


def test_unapproved_gate_blocks_until_approved():
    head = {"scripts/backtest.ts": BACKTEST}.get
    index = {"scripts/backtest.ts": BACKTEST.replace("0.2", "0.3")}.get
    bad = precommit.unapproved_gates(["scripts/backtest.ts"], CONFIG, [], head, index)
    assert len(bad) == 1 and "limit" in bad[0]
    h = core.region_hash(index("scripts/backtest.ts"), CONFIG["gates"][0])
    assert precommit.unapproved_gates(["scripts/backtest.ts"], CONFIG, [{"type": "gate-approved", "gate": "limit", "hash": h}], head, index) == []
    assert precommit.unapproved_gates(["scripts/backtest.ts"], CONFIG, [], head, head) == []          # 구역이 그대로
    assert precommit.unapproved_gates(["scripts/backtest.ts"], CONFIG, [], lambda r: None, index) == []  # 새 파일
    hidden = "harness-tests/hidden/s99/a.json"
    assert len(precommit.unapproved_gates([hidden], CONFIG, [], lambda r: None, {hidden: "{}"}.get)) == 1  # 숨긴 정답은 새 파일도 승인 대상


def test_pick_ignores_other_values_on_the_line():
    gate = {"id": "sla", "file": "c.ts", "start": r"defaultSla:\s*\d", "pick": r"id: '[^']+'|defaultSla:\s*[\d.]+"}
    a = "  { id: 'shop', x: 330, y: 353, defaultSla: 15 },\n"
    assert core.gate_region(a, gate) == "id: 'shop' defaultSla: 15"
    assert core.gate_region(a.replace("330", "400"), gate) == core.gate_region(a, gate)      # 좌표만 바뀜 — 묻지 않는다
    assert core.gate_region(a.replace("15", "99"), gate) != core.gate_region(a, gate)        # SLA가 바뀜 — 묻는다


def test_unreviewed_risk_files():
    import hashlib
    text = "export const x = 1;\n"
    index = {"packages/shared/src/a.ts": text, "apps/web/a.ts": text}.get
    assert precommit.unreviewed(["packages/shared/src/a.ts", "apps/web/a.ts"], CONFIG, [], index) == ["packages/shared/src/a.ts"]
    ev = {"type": "review", "hashes": {"packages/shared/src/a.ts": hashlib.sha256(text.encode()).hexdigest()[:16]}}
    assert precommit.unreviewed(["packages/shared/src/a.ts"], CONFIG, [ev], index) == []
    assert precommit.unreviewed(["packages/shared/src/a.ts"], CONFIG, [ev], {"packages/shared/src/a.ts": text + "//수정\n"}.get) == ["packages/shared/src/a.ts"]


# ── step 문서 입력 확인 (K-001) ──
def test_step_docs_missing_inputs():
    import check_steps
    doc = lambda reads, work="": "# Step\n\n## 읽어야 할 파일\n\n" + "".join(f"- `/{r}`\n" for r in reads) + "\n글 속의 `/x/not-listed.ts`는 목록이 아니다\n\n## 작업\n" + work
    exists = {"docs/A.md", "apps/a.ts"}.__contains__
    steps = [
        (0, "completed", doc(["gone/old.ts"])),                               # 끝난 step은 보지 않는다
        (1, "pending", doc(["docs/A.md", "apps/new.ts"], "`apps/new.ts`를 만든다")),  # 이 step이 만드는 파일
        (2, "pending", doc(["apps/new.ts", "apps/a.ts", "apps/server/src/mask.ts"])),  # 앞 step이 만든 것 / 있는 것 / 어디에도 없는 것
    ]
    assert check_steps.missing_inputs(steps, exists) == [(2, "apps/server/src/mask.ts")]
    assert check_steps.missing_inputs([(0, "error", doc(["gone/old.ts"]))], exists) == [(0, "gone/old.ts")]       # 다시 실행할 step도 본다
    assert check_steps.missing_inputs([(0, "pending", doc(["apps/b.ts"]))], exists, "`apps/b.ts`를 만든다") == []  # 앞 phase가 만든 것
    tail = doc(["apps/c.ts"], "작업 내용\n\n## 금지사항\n- `apps/c.ts`를 건드리지 마라")
    assert check_steps.missing_inputs([(0, "pending", tail)], exists) == [(0, "apps/c.ts")]                        # "작업" 구역 밖의 언급은 세지 않는다
    assert check_steps.phase_order({"phases": [{"dir": "1-b"}, {"dir": "0-a"}]}, ["0-a", "1-b", "2-c"]) == ["1-b", "0-a", "2-c"]
    assert check_steps.read_list(doc(["phases/{phase}/step{N}.md", "docs/A.md"])) == ["docs/A.md"]  # 자리표시 경로는 뺀다
    assert precommit.plan_checks(["phases/x/step1.md"]) == [["python3", "scripts/review/check_steps.py"]]
    assert check_steps.main() == 0  # 실제 저장소의 step 문서


# ── 지식 DB ──
def _ev(key, ts="2026-12-20T10:00:00+09:00", type_="deviation", **kw):
    return {"ts": ts, "type": type_, "key": key, "summary": key, **kw}


def test_propose_new_item_after_two_occurrences():
    assert knowledge.find_proposals([_ev("spec-gap")], [], [], "2026-12-20") == []
    out = knowledge.find_proposals([_ev("spec-gap"), _ev("spec-gap")], [], [], "2026-12-20")
    assert [(p["kind"], p["key"], p["count"]) for p in out] == [("새 항목", "spec-gap", 2)]


def test_propose_escalation_only_for_recurrence_after_item():
    item = {"id": "K-001", "status": "active", "keys": "spec-gap, other", "created": "2026-12-14"}
    old = [_ev("spec-gap", "2026-12-10T10:00:00+09:00"), _ev("spec-gap", "2026-12-14T10:00:00+09:00")]
    assert knowledge.find_proposals(old, [item], [], "2026-12-20") == []           # 항목을 만들기 전 · 당일 일은 세지 않는다
    assert knowledge.find_proposals([_ev("spec-gap", backfill=True)] * 3, [item], [], "2026-12-20") == []  # 옮겨 적은 과거 기록
    out = knowledge.find_proposals(old + [_ev("spec-gap"), _ev("spec-gap")], [item], [], "2026-12-20")
    assert [(p["kind"], p["item"], p["count"]) for p in out] == [("강화", "K-001", 2)]


def test_no_duplicate_proposal_and_ignored_events():
    evs = [_ev("spec-gap"), _ev("spec-gap"), _ev("check-pass", type_="check"), _ev("check-pass", type_="check"), _ev("x", type_="note"), _ev("x", type_="note")]
    assert knowledge.find_proposals(evs, [], [{"key": "spec-gap", "kind": "새 항목", "status": "proposed"}], "2026-12-20") == []
    rejected = [{"key": "spec-gap", "kind": "새 항목", "status": "rejected", "created": "2026-12-20"}]
    assert knowledge.find_proposals(evs, [], rejected, "2026-12-21") == []      # 거절된 제안의 근거를 다시 세지 않는다
    later = [_ev("spec-gap", "2026-12-22T10:00:00+09:00"), _ev("spec-gap", "2026-12-23T10:00:00+09:00")]
    assert len(knowledge.find_proposals(evs + later, [], rejected, "2026-12-24")) == 1  # 그 뒤에 또 반복되면 다시 제안


def test_parse_doc_and_real_db_is_valid():
    meta, body = knowledge.parse_doc("---\nid: K-001\ntitle: 제목: 부제\n---\n본문\n")
    assert meta == {"id": "K-001", "title": "제목: 부제"} and body == "본문\n"
    assert knowledge.check(knowledge.load_docs("items"), knowledge.load_docs("proposals")) == []
    index = (knowledge.KDIR / "INDEX.md").read_text(encoding="utf-8")
    assert index == knowledge.build_index(knowledge.load_docs("items"), knowledge.load_docs("proposals")), "INDEX.md가 낡았다 — knowledge.py index 실행"


# ── 설정 파일 ──
def test_settings_hooks_point_to_existing_scripts():
    settings = json.loads((core.ROOT / ".claude" / "settings.json").read_text(encoding="utf-8"))
    cmds = [h["command"] for groups in settings["hooks"].values() for g in groups for h in g["hooks"]]
    assert cmds and all("scripts/review/hooks.py" in c for c in cmds)
    assert {c.split()[-1] for c in cmds} <= set(hooks.HANDLERS)
    assert "Stop" not in settings["hooks"], "Stop hook에 무거운 검사를 다시 넣지 않는다 (K-004)"
