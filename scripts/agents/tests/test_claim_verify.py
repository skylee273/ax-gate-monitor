"""⑥-2 문구 검증: skill 파일의 형식 검사(`lint_skill`, 부분별 규칙 포함)와 `verdict.json`의 형식 검사.

문구 판단의 정답을 맞히는 테스트가 아니다. skill이 실제로 실행되는지도 여기서 보지 않는다.
"""

import json
import re
import subprocess
import sys

import pytest

from agents import check_output, lint_skill, workdir
from agents.pipeline import load_pipeline

AGENT = "06-verify-report"
PART = "claim-verify"
SKILL = ".claude/skills/claim-verify"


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


def make_skill(tmp_path, body: str, name: str = "claim-verify"):
    d = tmp_path / name
    d.mkdir(parents=True, exist_ok=True)
    (d / "SKILL.md").write_text(f"---\nname: {name}\ndescription: 문구 검증\n---\n{body}", encoding="utf-8")
    return d


GOOD_BODY = """# 문구 검증
`in/analysis.claims.json`과 `in/facts.json`을 읽고 `out/verdict.json`을 쓴다.

## 하지 말 것
- 문구를 직접 고쳐 쓰지 않는다.
"""


# ── 부분별 규칙 (workdir.PARTS) ───────────────────────────


def test_part_inputs_and_writes(p):
    assert workdir.part_inputs(p, AGENT, "claim-verify") == {"analysis.claims.json", "facts.json"}
    assert workdir.part_inputs(p, AGENT, "report-write") == {"analysis.json", "facts.json"}
    assert workdir.part_writes(p, AGENT, "verify-numbers") == ("facts.json",)
    assert workdir.part_writes(p, AGENT, "claim-verify") == ("verdict.json",)
    assert workdir.part_writes(p, AGENT, "report-write") == ("report.json",)


def test_parts_together_write_everything_the_agent_writes(p):
    """부분들이 쓰는 파일을 모으면 pipeline.json의 writes와 같다 (빠지거나 겹치는 파일이 없다)."""
    names = [n for part in workdir.PARTS[AGENT] for n in workdir.part_writes(p, AGENT, part)]
    assert sorted(names) == sorted(p.agents[AGENT].writes)


def test_part_writes_without_parts_is_all_writes(p):
    assert workdir.part_writes(p, "05-root-cause") == ("analysis.json",)
    assert "voc.samples.json" in workdir.part_inputs(p, "05-root-cause")


@pytest.mark.parametrize("agent, part", [(AGENT, None), (AGENT, "nobody"), ("05-root-cause", "claim-verify"), ("99-nobody", None)])
def test_part_rule_rejects_unknown_part(p, agent, part):
    with pytest.raises(workdir.WorkdirError):
        workdir.part_writes(p, agent, part)
    with pytest.raises(workdir.WorkdirError):
        workdir.part_inputs(p, agent, part)


# ── lint_skill: 부분별 검사 ───────────────────────────────


def test_forbidden_names_for_claim_verify(p):
    names = lint_skill.forbidden_names(p, AGENT, PART)
    for name in ("analysis.json", "congestion.json", "signals.json", "forecast.json", "voc.classified.json",
                 "voc.masked.json", "bills.summary.json", "report.json"):
        assert name in names, name
    for name in ("facts.json", "verdict.json", "context.json", "analysis.claims.json"):
        assert name not in names, name


def test_forbidden_names_for_report_write(p):
    names = lint_skill.forbidden_names(p, AGENT, "report-write")
    assert "verdict.json" in names and "congestion.json" in names
    assert "analysis.json" not in names and "facts.json" not in names and "report.json" not in names


def test_forbidden_names_without_part_is_unchanged(p):
    names = lint_skill.forbidden_names(p, AGENT)
    assert names == ["bills.summary.json", "voc.masked.json"]


def test_lint_part_good_sample(tmp_path, p):
    assert lint_skill.lint(make_skill(tmp_path, GOOD_BODY), AGENT, p, PART) == []


def test_lint_part_requires_only_its_own_output(tmp_path, p):
    """부분을 주면 그 부분의 출력만 요구한다. 부분 없이 보면 ⑥의 출력 세 개를 모두 요구한다."""
    d = make_skill(tmp_path, GOOD_BODY)
    out = lint_skill.lint(d, AGENT, p)
    assert has(out, "report.json") and not has(out, "verdict.json")
    out = lint_skill.lint(make_skill(tmp_path, GOOD_BODY.replace("verdict.json", "result.json")), AGENT, p, PART)
    assert has(out, "verdict.json", f"{AGENT}/{PART}")
    assert len(out) == 1


@pytest.mark.parametrize("name", ["analysis.json", "forecast.json", "report.json"])
def test_lint_part_catches_files_outside_the_part(tmp_path, p, name):
    """⑥ 전체로는 읽을 수 있어도 문구 검증 부분에는 주어지지 않는 파일."""
    d = make_skill(tmp_path, GOOD_BODY + f"- `{name}`도 참고한다.\n")
    assert not has(lint_skill.lint(d, AGENT, p), name, "볼 수 없는")
    out = lint_skill.lint(d, AGENT, p, PART)
    assert has(out, name, "볼 수 없는")
    assert len(out) == 1


def test_lint_part_negation_is_ok(tmp_path, p):
    d = make_skill(tmp_path, GOOD_BODY + "- `analysis.json` · `forecast.json`은 주어지지 않는다.\n")
    assert lint_skill.lint(d, AGENT, p, PART) == []


def test_lint_claims_file_is_not_mistaken_for_analysis(tmp_path, p):
    """`analysis.claims.json`을 읽으라는 줄이 `analysis.json` 언급으로 잡히지 않는다."""
    assert not has(lint_skill.lint(make_skill(tmp_path, GOOD_BODY), AGENT, p, PART), "analysis.json")


def test_lint_unknown_part(tmp_path, p):
    d = make_skill(tmp_path, GOOD_BODY)
    assert has(lint_skill.lint(d, AGENT, p, "nobody"), "nobody")
    assert has(lint_skill.lint(d, "05-root-cause", p, PART), "05-root-cause")


# ── skill 파일 ────────────────────────────────────────────


def test_claim_verify_skill_passes_lint(repo_root, p):
    assert lint_skill.lint(repo_root / SKILL, AGENT, p) == []


def test_claim_verify_skill_passes_part_lint(repo_root, p):
    assert lint_skill.lint(repo_root / SKILL, AGENT, p, PART) == []


@pytest.mark.parametrize("extra", [[], ["--part", PART]])
def test_lint_cli_passes(repo_root, extra):
    script = repo_root / "scripts" / "agents" / "lint_skill.py"
    r = subprocess.run([sys.executable, str(script), SKILL, "--agent", AGENT, *extra], cwd=repo_root, capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


def test_lint_cli_part_fails_for_other_part(repo_root):
    """문구 검증 skill을 보고 문장 부분으로 검사하면 걸린다 (report.json을 쓰지 않으므로)."""
    script = repo_root / "scripts" / "agents" / "lint_skill.py"
    r = subprocess.run([sys.executable, str(script), SKILL, "--agent", AGENT, "--part", "report-write"], cwd=repo_root, capture_output=True, text=True)
    assert r.returncode == 1
    assert "verdict.json" in r.stdout


def test_frontmatter(skill):
    meta, _ = lint_skill.split_frontmatter(skill)
    assert meta is not None
    assert meta["name"] == "claim-verify"
    assert set(meta) == {"name", "description"}


def test_skill_names_every_input_and_the_output(skill):
    for name in ("in/shared/context.json", "glossary.md", "clusters.json", "in/analysis.claims.json", "in/facts.json", "out/verdict.json"):
        assert name in skill, name


def test_skill_says_reasoning_and_raw_numbers_are_not_given(skill):
    part = section(skill, "볼 수 없는 것")
    for word in ("`alternatives`", "`analysis.json`", "`congestion.json`", "`forecast.json`", "찾지 않는다"):
        assert word in part, word


def test_skill_does_not_read_forbidden_files(skill, p):
    names = lint_skill.forbidden_names(p, AGENT, PART)
    for line in skill.splitlines():
        for name in names:
            if re.search(rf"(?<![\w.\-]){re.escape(name)}", line):
                assert any(w in line for w in lint_skill.NEGATIONS), line


def test_skill_has_five_checks_with_example_pairs(skill):
    """지침서 6-2의 확인 항목 1~5가 각각 절로 있고, 항목마다 통과 예와 지적 예가 한 쌍씩 있다."""
    part = section(skill, "확인 항목")
    heads = re.findall(r"^### (\d)\. ", part, flags=re.M)
    assert heads == ["1", "2", "3", "4", "5"]
    for item in re.split(r"^### \d\. ", part, flags=re.M)[1:]:
        title = item.splitlines()[0]
        assert item.count("**통과 예**") == 1, title
        assert item.count("**지적 예**") == 1, title


def test_skill_covers_guide_checks(skill):
    part = section(skill, "확인 항목")
    for word in ("때문", "함께 일어났다", "`confidence`", "창구", "인력", "`requests`", "추정", "부풀", "빠뜨"):
        assert word in part, word


def test_skill_pass_rule(skill):
    part = section(skill, "판정 기준")
    for word in ("현장 판단을 그르칠 수 있는", "`pass: false`", "`pass: true`", "다듬"):
        assert word in part, word


def test_skill_issue_fields(skill):
    part = section(skill, "출력")
    for word in ("`where`", "`problem`", "`fix`", "findings[0].cause"):
        assert word in part, word


def test_skill_compares_claims_with_facts(skill):
    """수치 대조 스크립트가 놓칠 수 있는 '숫자는 있으나 다른 대상의 값'을 사실표와 직접 견준다."""
    assert "`facts[]`" in skill
    assert "`value`" in skill and "`path`" in skill


def test_skill_donts(repo_root, skill):
    part = skill.split("## 하지 말 것", 1)[1]
    assert "문구를 직접 고쳐 쓰지 않는다" in part
    assert "사실표에 없는 내용으로 반박하지 않는다" in part
    guide = (repo_root / "agents" / AGENT / "GUIDE.md").read_text(encoding="utf-8")
    donts = [line.strip() for line in guide.split("## 하지 말 것", 1)[1].splitlines() if line.strip().startswith("- ")]
    assert len(donts) >= 2
    for line in donts:
        assert line in part, line


def test_skill_does_not_copy_cause_table(repo_root, skill):
    """원인 분석 skill의 판별 기준표를 옮기지 않는다 (같은 기준으로 다시 추론하면 같은 결론을 따라간다)."""
    root_cause = (repo_root / ".claude/skills/root-cause/SKILL.md").read_text(encoding="utf-8")
    table = section(root_cause, "원인 판별 기준표")
    rows = [line for line in table.splitlines() if line.startswith("|") and not set(line) <= set("|- :")]
    assert len(rows) >= 6
    for row in rows:
        assert row not in skill, row
        for cell in (c.strip() for c in row.strip("|").split("|")):
            if len(cell) >= 20:
                assert cell not in skill, cell
    assert "판별 기준표" not in skill
    assert "신호 읽는 법" not in skill


def test_skill_never_tells_to_calculate(skill):
    lines = [line for line in skill.splitlines() if "계산" in line]
    assert lines
    for line in lines:
        assert any(w in line for w in ("않는다", "없다", "말")), line


def test_skill_uses_only_known_ids(repo_root, skill):
    ids = check_output.cluster_ids_from(json.loads((repo_root / "agents/shared/clusters.json").read_text(encoding="utf-8")))
    for cid in re.findall(r"`((?:g[A-Z]|t2g|s2g|shop|tcenter)\w*)`", skill):
        assert cid in ids, cid


def test_skill_json_examples_pass_format_check(skill):
    """skill에 실은 출력 예시(pass가 있는 JSON 블록)는 그대로 형식 검사를 통과한다."""
    blocks = [json.loads(b) for b in re.findall(r"```json\n(.*?)```", skill, flags=re.S)]
    outputs = [b for b in blocks if isinstance(b, dict) and "pass" in b]
    assert len(outputs) >= 2
    assert {b["pass"] for b in outputs} == {True, False}
    for b in outputs:
        assert chk(b) == [], b
        assert "issues" in b
        assert bool(b["issues"]) == (b["pass"] is False)


# ── verdict 형식 ──────────────────────────────────────────


def chk(data):
    return check_output.check("verdict", data, cluster_ids=set())


def issue(**over):
    return {"where": "findings[0].cause", "problem": "배차 간격은 추정값인데 단정", "fix": "'추정'을 붙이고 confidence에 맞게 완화", **over}


def test_verdict_pass_is_ok():
    assert chk({"pass": True, "issues": []}) == []


def test_verdict_fail_with_issue_is_ok():
    assert chk({"pass": False, "issues": [issue()]}) == []


def test_verdict_as_file(tmp_path):
    out = tmp_path / "verdict.json"
    out.write_text(json.dumps({"pass": False, "issues": [issue()]}, ensure_ascii=False), encoding="utf-8")
    assert check_output.kind_of(out) == "verdict"
    assert check_output.check_file("verdict", out) == []


def test_verdict_fail_with_empty_issues_is_caught():
    out = chk({"pass": False, "issues": []})
    assert has(out, "issues", "1개 이상")
    assert len(out) == 1


def test_verdict_fail_without_issues_is_caught():
    assert has(chk({"pass": False}), "issues", "1개 이상")


@pytest.mark.parametrize("value", ["false", 0, None])
def test_verdict_pass_must_be_boolean(value):
    assert has(chk({"pass": value, "issues": [issue()]}), "pass")


def test_verdict_without_pass_is_caught():
    assert has(chk({"issues": [issue()]}), "pass")


@pytest.mark.parametrize("key", ["where", "problem", "fix"])
def test_verdict_issue_needs_every_field(key):
    bad = issue()
    del bad[key]
    assert has(chk({"pass": False, "issues": [bad]}), "issues[0]", key)
    assert has(chk({"pass": False, "issues": [issue(**{key: " "})]}), "issues[0]", key)


def test_verdict_issues_must_be_a_list():
    assert has(chk({"pass": False, "issues": "배차 간격 단정"}), "issues")
