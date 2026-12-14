"""Test the same template a researcher gets through a link or release archive."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch
import zipfile

ROOT = Path(__file__).resolve().parents[1]
KIT = "yanxu-kit.json"


def run(source, target, *options, command="init", ok=True):
    p = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", str(source / "setup.py"), command,
                        str(target), *map(str, options)], capture_output=True,
                       timeout=30)
    assert (p.returncode == 0) == ok, (p.stdout, p.stderr)
    return json.loads(p.stdout) if ok else p.stderr.decode()


def snapshot(directory):
    return {f.relative_to(directory): f.read_bytes() for f in directory.rglob("*") if f.is_file()}


with TemporaryDirectory() as temp:
    root = Path(temp).resolve()
    kit = root / "release"
    with zipfile.ZipFile(ROOT / "dist" / "研序-跨宿主科研班底.zip") as archive:
        archive.extractall(kit)
    paths = json.loads((kit / KIT).read_bytes())["files"]
    assert set(paths) | {KIT} == {p.as_posix() for p in snapshot(kit)}
    for path, sha in paths.items():
        data = (ROOT / "workflow" / path).read_bytes().replace(b"\r\n", b"\n")
        assert hashlib.sha256(data).hexdigest() == sha
    target = root / "我的 研究"
    target.mkdir()
    (target / ".git").mkdir()
    first = run(kit, target)
    assert Path(first["project"]) == target and first["library"] == "project"
    assert first["codex_definitions"] == 4 and first["delegation"] == "not_probed"
    assert first["customized"] == [] and run(target, target, command="check") == first
    assert "待分配" not in (target / "handoff.md").read_text(encoding="utf-8")
    for name in ["orders/README.md", "templates/paper.md", "templates/order.md",
                 "templates/experiment.md", "workspace/README.md"]:
        assert (target / name).is_file()
    # An existing study can customize roles and keep the same work through re-entry.
    for path in ["handoff.md", "team.md", "experiments/README.md", "knowledge/README.md",
                 "AGENTS.md", "orders/A3/experiment.md", "orders/A3/resources.md", "workspace/draft"]:
        f = target / path
        f.parent.mkdir(parents=True, exist_ok=True)
        with f.open("ab") as stream:
            stream.write(b"\nproject-specific\n")
    before = snapshot(target)
    assert run(kit, target)["customized"] == ["AGENTS.md"]
    assert snapshot(target) == before
    run(kit, target / "orders/A3", ok=False)
    assert snapshot(target) == before
    (target / "handoff.md").write_bytes("- 论文库入口：knowledge/README.md\n".encode())
    assert "项目标识" in run(kit, target, command="check", ok=False)
    (target / "handoff.md").write_bytes(before[Path("handoff.md")])
    (target / "knowledge/README.md").unlink()
    assert "knowledge/README.md" in run(kit, target, ok=False)
    assert not (target / "knowledge/README.md").exists()
    other = root / "existing"
    (other / ".codex").mkdir(parents=True)
    (other / ".codex/config.toml").write_bytes(b"# keep me")
    (other / "AGENTS.md").write_bytes(b"existing")
    library = root / "shared"
    library.mkdir()
    index = library / "README.md"
    index.write_bytes(b"existing")
    nested = other / "yanxu-research"
    second = run(kit, other, "--library", library)
    assert Path(second["project"]) == nested and second["library"] == "linked"
    assert run(kit, other) == second
    assert str(index) in (nested / "handoff.md").read_text(encoding="utf-8")
    assert (other / "AGENTS.md").read_bytes() == b"existing"
    assert (other / ".codex/config.toml").read_bytes() == b"# keep me"
    assert index.read_bytes() == b"existing"
    run(kit, other, "--library", other / "AGENTS.md", ok=False)
    index.unlink()
    run(kit, other, ok=False)
    assert not index.exists()
    # Model a pre-existing partial install without touching any real research.
    partial = root / "partial"
    partial.mkdir()
    pending = partial / ".yanxu-installing.json"
    pending.write_text(json.dumps(dict(kit=hashlib.sha256((kit / KIT).read_bytes().replace(b"\r\n", b"\n")).hexdigest(),
                                       project="abc", index="knowledge/README.md")), encoding="utf-8")
    protected = partial / ".codex"
    protected.write_bytes(b"private")
    run(kit, partial, ok=False)
    assert protected.read_bytes() == b"private" and not (partial / KIT).exists()
    protected.unlink()
    if os.name != "nt":
        protected.symlink_to(library, target_is_directory=True)
        run(kit, partial, ok=False)
        assert not list(library.iterdir())
        protected.unlink()
        alias = root / "alias"
        alias.symlink_to(library, target_is_directory=True)
        run(kit, alias / "new", ok=False)
        assert not list(library.iterdir())
    shutil.copyfile(kit / "AGENTS.md", partial / "AGENTS.md")
    run(kit, partial)
    assert not pending.exists() and "abc" in (partial / "handoff.md").read_text(encoding="utf-8")
    # Deny just host bindings on the first pass. Resume after real project edits.
    spec = importlib.util.spec_from_file_location("installer", kit / "setup.py")
    installer = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(installer)
    original = installer.create

    def deny_codex(path, data):
        if ".codex" in path.parts:
            raise PermissionError("host protects its own config")
        original(path, data)

    blocked = root / "blocked"
    with patch.object(installer, "create", deny_codex):
        outcome = installer.install(blocked, None)
    assert outcome["codex_definitions"] == 0 and len(outcome["missing_bindings"]) == 4
    assert run(kit, blocked, command="check") == outcome
    with (blocked / "handoff.md").open("ab") as page:
        page.write(b"new research\n")
    assert run(kit, blocked)["codex_definitions"] == 4
    assert (blocked / "handoff.md").read_bytes().endswith(b"new research\n")
    assert not (blocked / ".yanxu-installing.json").exists()
    # Fresh installs reject drift before touching a target.
    corrupt = root / "corrupt"
    shutil.copytree(kit, corrupt)
    (corrupt / "rules/director/AGENTS.md").write_bytes(b"mixed revision")
    never = root / "never"
    run(corrupt, never, ok=False)
    assert not never.exists()
    payload = json.loads((kit / KIT).read_bytes())
    payload["files"]["../outside"] = "0" * 64
    (corrupt / KIT).write_text(json.dumps(payload), encoding="utf-8")
    run(corrupt, never, ok=False)
    assert not never.exists()

print("通过 · 启动包完整性、空目录、已有配置、外库、重入、断点续装与异常路径保护。")
