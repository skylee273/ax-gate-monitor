"""⑥-3 보고 문장: skill 파일의 형식 검사(`lint_skill`)와 `report.json`의 형식 검사.

문장이 잘 쓰였는지를 맞히는 테스트가 아니다. skill이 실제로 실행되는지도 여기서 보지 않는다.
skill에 실은 예시(사실표 · 출력 · 좋은 예)가 skill 스스로 정한 규칙을 지키는지는 본다.
"""

import json
import re
import subprocess
import sys

import pytest

from agents import check_output, lint_skill, workdir
from agents.pipeline import load_pipeline
from agents.verify_numbers import extract_numbers

AGENT = "06-verify-report"
PART = "report-write"
SKILL = ".claude/skills/report-write"
LINE_MAX = 60
NO_ISSUE_LINE = "앞으로 3시간 특이사항 없음"


def has(out: list[str], *words: str) -> bool:
    return any(all(w in m for w in words) for m in out)


@pytest.fixture(scope="module")
def p(repo_root):
    return load_pipeline(repo_root / "agents" / "pipeline.json")


@pytest.fixture(scope="module")
def skill(repo_root) -> str:
    return (repo_root / SKILL / "SKILL.md").read_text(encoding="utf-8")


def section(text: str, title: str) -> str:
    """`## 제목`부터 다음 `## ` 앞까지."""
    rest = text.split(f"## {title}", 1)[1]
    return rest.split("\n## ", 1)[0]


def json_blocks(text: str) -> list:
    return [json.loads(b) for b in re.findall(r"```json\n(.*?)```", text, flags=re.S)]


def examples(text: str, label: str) -> list[str]:
    """`**좋은 예** — `문장`` 꼴에서 문장만."""
    return re.findall(rf"\*\*{label}\*\* — `([^`]+)`", text)


def report_examples(text: str) -> list[dict]:
    return [b for b in json_blocks(text) if isinstance(b, dict) and "gate" in b]


def facts_example(text: str) -> dict:
    found = [b for b in json_blocks(text) if isinstance(b, dict) and "facts" in b]
    assert len(found) == 1
    return found[0]


def chk(data, refs=None):
    return check_output.check("report", data, cluster_ids=set(), refs=refs)


def report(**over):
    d = {
        "gate": ["17:00 T2 인도장 예상 대기 19분, 창구 4개 운영 (현재 2개)"],
        "hq": ["통물→T2 정체, 배차 간격 최근 45분 · 평시 22분(추정)", "요청: 물류센터에 통물→T2 배차 간격 확인"],
        "source": "agents",
        "runId": "20261214-152000",
    }
    d.update(over)
    return d


# ── lint_skill ────────────────────────────────────────────


def test_part_rule(p):
    assert workdir.part_inputs(p, AGENT, PART) == {"analysis.json", "facts.json"}
    assert workdir.part_writes(p, AGENT, PART) == ("report.json",)


def test_report_write_skill_passes_lint(repo_root, p):
    assert lint_skill.lint(repo_root / SKILL, AGENT, p) == []


def test_report_write_skill_passes_part_lint(repo_root, p):
    assert lint_skill.lint(repo_root / SKILL, AGENT, p, PART) == []


@pytest.mark.parametrize("extra", [[], ["--part", PART]])
def test_lint_cli_passes(repo_root, extra):
    script = repo_root / "scripts" / "agents" / "lint_skill.py"
    r = subprocess.run([sys.executable, str(script), SKILL, "--agent", AGENT, *extra], cwd=repo_root, capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def test_lint_cli_part_fails_for_other_part(repo_root):
    """보고 문장 skill을 문구 검증 부분으로 검사하면 걸린다 (그 부분에는 `analysis.json`이 주어지지 않는다)."""
    script = repo_root / "scripts" / "agents" / "lint_skill.py"
    r = subprocess.run([sys.executable, str(script), SKILL, "--agent", AGENT, "--part", "claim-verify"], cwd=repo_root, capture_output=True, text=True)
    assert r.returncode == 1
    assert "analysis.json" in r.stdout


# ── skill 파일 ────────────────────────────────────────────


def test_frontmatter(skill):
    meta, _ = lint_skill.split_frontmatter(skill)
    assert meta is not None
    assert meta["name"] == "report-write"
    assert set(meta) == {"name", "description"}


def test_skill_names_every_input_and_the_output(skill):
    for name in ("in/shared/context.json", "glossary.md", "clusters.json", "in/analysis.json", "in/facts.json", "out/report.json"):
        assert name in skill, name


def test_skill_does_not_read_forbidden_files(skill, p):
    names = lint_skill.forbidden_names(p, AGENT, PART)
    assert "verdict.json" in names
    for line in skill.splitlines():
        for name in names:
            if re.search(rf"(?<![\w.\-]){re.escape(name)}", line):
                assert any(w in line for w in lint_skill.NEGATIONS), line


def test_skill_says_what_is_not_given(skill):
    part = section(skill, "볼 수 없는 것")
    for word in ("`verdict.json`", "`congestion.json`", "`forecast.json`", "찾지 않는다"):
        assert word in part, word


def test_skill_gate_rules(skill):
    part = section(skill, "인도장 관리자용 `gate`")
    for word in ("3줄 이내", "언제", "어디", "대기 몇 분", "창구 몇 개", NO_ISSUE_LINE, "급한 순"):
        assert word in part, word


def test_skill_hq_rules(skill):
    part = section(skill, "본사 운영용 `hq`")
    for word in ("5줄 이내", "원인", "근거", "요청", "주의", "추정", "수집 지연"):
        assert word in part, word


def test_skill_sentence_rules(skill):
    part = section(skill, "문장 규칙")
    for word in ("60자 이내", "`facts.json`", "그대로", "\"추정\"", "0.5 미만", "\"가능성\"", "꾸밈말", "이모지"):
        assert word in part, word


def test_skill_has_three_example_pairs(skill):
    part = section(skill, "좋은 예 · 나쁜 예")
    good, bad = examples(part, "좋은 예"), examples(part, "나쁜 예")
    assert len(good) == 3 and len(bad) == 3
    assert part.count("**좋은 예**") == 3 and part.count("**나쁜 예**") == 3
    for g, b in zip(good, bad):
        assert g != b


def test_good_examples_keep_the_skill_rules(skill):
    """좋은 예와 출력 예시의 문장은 60자 이내이고, 숫자는 모두 skill에 실은 예시 사실표에 있는 것이다."""
    facts = facts_example(skill)
    assert check_output.check("facts", facts, cluster_ids=set()) == []
    assert facts["ok"] is True
    known: set[float] = set()
    for f in facts["facts"]:
        if isinstance(f["value"], (int, float)) and not isinstance(f["value"], bool):
            known.add(float(f["value"]))
        known.update(v for _, v in extract_numbers(f.get("text", "")))
    assert known

    lines = examples(skill, "좋은 예")
    for r in report_examples(skill):
        lines += r["gate"] + r["hq"]
    assert len(lines) >= 8
    for line in lines:
        assert len(line) <= LINE_MAX, line
        assert "!" not in line, line
        if line == NO_ISSUE_LINE:
            continue   # 정해진 한 줄. 그 안의 '3시간'은 사실표의 값이 아니다
        for token, value in extract_numbers(line):
            assert value in known, (line, token)


def test_skill_json_examples_pass_format_check(skill):
    """skill에 실은 출력 예시는 그대로 형식 검사를 통과한다. 조치가 없는 경우의 예시도 있다."""
    outputs = report_examples(skill)
    assert len(outputs) >= 2
    for r in outputs:
        assert chk(r) == [], r
        assert r["source"] == "agents"
    assert any(r["gate"] == [NO_ISSUE_LINE] for r in outputs)


def test_skill_takes_run_id_from_context(skill):
    part = section(skill, "출력")
    for word in ("`runId`", "`context.json`", "`source`", "\"agents\""):
        assert word in part, word


def test_skill_donts(repo_root, skill):
    part = skill.split("## 하지 말 것", 1)[1]
    assert "분석에 없는 원인 · 조치를 덧붙이지 않는다" in part
    assert "숫자를 반올림하거나 바꿔 쓰지 않는다" in part
    guide = (repo_root / "agents" / AGENT / "GUIDE.md").read_text(encoding="utf-8")
    donts = [line.strip() for line in guide.split("## 하지 말 것", 1)[1].splitlines() if line.strip().startswith("- ")]
    assert len(donts) >= 2
    for line in donts:
        assert line in part, line


def test_skill_never_allows_new_numbers(skill):
    """새 숫자 · 계산 · 반올림을 말하는 줄은 모두 금지하는 줄이다 (발행 직전 수치 대조에서 막힌다)."""
    lines = [line for line in skill.splitlines() if any(w in line for w in ("새 숫자", "새 수치", "계산", "반올림"))]
    assert len(lines) >= 3
    for line in lines:
        assert any(w in line for w in ("않는다", "없다", "말", "막힌다")), line


def test_skill_does_not_copy_cause_table(repo_root, skill):
    """원인 분석 skill의 판별 기준표를 옮기지 않는다 (이 단계는 원인을 다시 따지지 않는다)."""
    root_cause = (repo_root / ".claude/skills/root-cause/SKILL.md").read_text(encoding="utf-8")
    table = section(root_cause, "원인 판별 기준표")
    rows = [line for line in table.splitlines() if line.startswith("|") and not set(line) <= set("|- :")]
    assert len(rows) >= 6
    for row in rows:
        assert row not in skill, row
    assert "판별 기준표" not in skill


def test_skill_uses_only_known_ids(repo_root, skill):
    ids = check_output.cluster_ids_from(json.loads((repo_root / "agents/shared/clusters.json").read_text(encoding="utf-8")))
    for cid in re.findall(r"`((?:g[A-Z]|t2g|s2g|shop|tcenter)\w*)`", skill):
        assert cid in ids, cid


# ── report 형식 ───────────────────────────────────────────


def test_report_sample_is_ok():
    assert chk(report()) == []
    assert chk(report(gate=[NO_ISSUE_LINE], hq=[])) == []


def test_report_gate_of_four_lines_is_caught():
    out = chk(report(gate=["한 줄", "두 줄", "세 줄", "네 줄"]))
    assert has(out, "gate", "4줄", "3줄 이내")
    assert len(out) == 1


def test_report_gate_must_not_be_empty():
    assert has(chk(report(gate=[])), "gate", "1줄 이상")


def test_report_hq_of_six_lines_is_caught():
    out = chk(report(hq=[f"{i}번째" for i in range(6)]))
    assert has(out, "hq", "6줄", "5줄 이내")


def test_report_missing_source_is_caught():
    d = report()
    del d["source"]
    out = chk(d)
    assert has(out, "source")
    assert len(out) == 1


def test_report_wrong_source_is_caught():
    assert has(chk(report(source="rule")), "source", "agents")


def test_report_run_id_must_match_context():
    assert chk(report(), {"context": {"runId": "20261214-152000"}}) == []
    assert has(chk(report(), {"context": {"runId": "20261214-155000"}}), "runId")
    d = report()
    del d["runId"]
    assert has(chk(d), "runId")


def test_report_line_break_cannot_hide_extra_lines():
    assert has(chk(report(gate=["한 줄\n두 줄"])), "gate[0]")
