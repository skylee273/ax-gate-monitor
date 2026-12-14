"""테스트 공통 준비: `scripts/`를 가져오기 경로에 넣어 `from agents import ...`가 되게 한다."""

import sys
from pathlib import Path

import pytest

SCRIPTS_DIR = Path(__file__).resolve().parents[2]
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


@pytest.fixture(scope="session")
def repo_root() -> Path:
    return SCRIPTS_DIR.parent
