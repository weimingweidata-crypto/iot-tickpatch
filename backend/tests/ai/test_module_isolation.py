"""SC-003 / FR-004 模块独立性与依赖门禁测试。

域+应用+testing+examples 目录禁止：
- import 宿主代码（app. 除 app.ai 外）
- import fastapi / sqlalchemy / httpx / starlette（adapters/llm 除外，其为模块自带防腐层）
"""
from __future__ import annotations

import ast
from pathlib import Path

MODULE_DIR = Path(__file__).resolve().parents[2] / "app" / "ai"

GUARDED_DIRS = [MODULE_DIR / "domain", MODULE_DIR / "application", MODULE_DIR / "testing", MODULE_DIR / "examples"]
FORBIDDEN_MODULES = {"fastapi", "sqlalchemy", "starlette", "httpx", "uvicorn", "pydantic"}


def _imports_of(path: Path) -> set[tuple[str, bool]]:
    """返回 (顶层模块名, 是否相对导入) 集合。"""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found: set[tuple[str, bool]] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                found.add((a.name.split(".")[0], False))
        elif isinstance(node, ast.ImportFrom):
            if node.level and node.level > 0:
                found.add(("", True))  # 包内相对导入，安全
            elif node.module:
                found.add((node.module.split(".")[0], False))
    return found


def test_guarded_dirs_exist():
    for d in GUARDED_DIRS:
        assert d.is_dir(), f"缺少目录: {d}"


def test_no_host_imports_in_domain_application_testing_examples():
    files = [p for d in GUARDED_DIRS for p in d.rglob("*.py")]
    assert files, "未扫描到任何文件"
    for p in files:
        src = p.read_text(encoding="utf-8")
        for line in src.splitlines():
            stripped = line.strip()
            if stripped.startswith(("from app.", "import app.")):
                mod = stripped.split("app.", 1)[1].split(".")[0].split(" ")[0].rstrip(",;")
                assert mod == "ai", f"{p.relative_to(MODULE_DIR.parent.parent)} 引用了宿主模块 app.{mod}"


def test_no_framework_imports_in_guarded_dirs():
    files = [p for d in GUARDED_DIRS for p in d.rglob("*.py")]
    for p in files:
        for top, is_relative in _imports_of(p):
            if is_relative:
                continue
            assert top not in FORBIDDEN_MODULES, f"{p.relative_to(MODULE_DIR.parent.parent)} 依赖了 {top}"


def test_minimal_host_runs_full_turn(capsys):
    """SC-004：examples/minimal_host.py 跑通并输出完整事件序列。"""
    import asyncio
    import importlib.util

    path = MODULE_DIR / "examples" / "minimal_host.py"
    spec = importlib.util.spec_from_file_location("minimal_host", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    asyncio.run(mod.main())
    out = capsys.readouterr().out
    for expected in ("message.start", "content.delta", "tool.call", "tool.result", "done"):
        assert expected in out, f"示例输出缺少事件 {expected}"
