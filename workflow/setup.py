"""Install the portable research kit using Python 3.8+ and no network access."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import uuid

SOURCE = Path(__file__).resolve().parent
MANIFEST = "yanxu-kit.json"
PENDING = ".yanxu-installing.json"
INDEX = "knowledge/README.md"
EDITABLE = {"handoff.md", "team.md", INDEX, "experiments/README.md",
            "orders/README.md", "workspace/README.md"}
ROLES = ("knowledge", "experiment", "resources", "maintenance")
REQUIRED = EDITABLE | {"AGENTS.md", "rules/AGENTS.md", "rules/director/AGENTS.md",
                       "README.md", "guide.md", "host-guide.md", "templates/order.md",
                       "templates/experiment.md", "templates/paper.md",
                       "setup.py", "rules/knowledge/paper-reading-workflow.md"}
REQUIRED.update("rules/%s/AGENTS.md" % role for role in ROLES)
CODEX = {".codex/agents/research-%s.toml" % role for role in ROLES}
REQUIRED.update(CODEX)
NATIVE = CODEX | {".%s/agents/research-%s.md" % (host, role)
                  for host in ("claude", "qoder", "codebuddy") for role in ROLES}
NATIVE.update({"CLAUDE.md", ".codebuddy/CODEBUDDY.md"})


def require(value, reason):
    if not value:
        raise ValueError(reason)


def regular(path, directory=False):
    # lstat also guards existing Windows junctions before descending.
    meta = path.lstat()
    require(not getattr(meta, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
            and (stat.S_ISDIR if directory else stat.S_ISREG)(meta.st_mode),
            "需要普通目录或文件，已保留原件 " + str(path))


def local(root, name):
    current = root
    for part in Path(name).parts[:-1]:
        current /= part
        if os.path.lexists(current):
            regular(current, directory=True)
    path = root / name
    if os.path.lexists(path):
        regular(path)
    return path


def destination(directory):
    path = Path(os.path.abspath(directory))
    if sys.platform == "darwin" and path.parts[1:2] in (("var",), ("tmp",)):
        path = Path("/private", *path.parts[1:])
    for parent in reversed(path.parents):
        if os.path.lexists(parent):
            regular(parent, directory=True)
            require(not any((parent / name).exists() for name in (MANIFEST, PENDING)),
                    "请从已有项目根目录接续 " + str(parent))
    return path


def content(path):
    return path.read_bytes().replace(b"\r\n", b"\n")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def manifest(root):
    raw = content(local(root, MANIFEST))
    kit = json.loads(raw)
    require(kit["format"] == "yanxu-workflow/1", "无法识别工作区版本")
    files = kit["files"]
    require(REQUIRED | NATIVE <= files.keys(), "缺少工作区入口或岗位")
    for name, checksum in files.items():
        require(re.fullmatch(r"[\w./-]+", name, re.ASCII)
                and all(p not in ("", ".", "..") and not p.endswith(".")
                        for p in name.split("/"))
                and (not name.startswith(".") or name in NATIVE)
                and name not in (MANIFEST, PENDING)
                and re.fullmatch(r"[a-f0-9]{64}", checksum), "无效的工作区清单项")
    require(len({n.lower() for n in files}) == len(files), "存在同名路径")
    return raw, files


def binding(library):
    if not library:
        return INDEX
    path = Path(library).resolve(strict=True)
    if path.is_dir():
        path /= "README.md"
    require(path.is_file() and not re.search(r"[\r\n]", str(path)), "请指定已有论文库索引")
    with path.open("rb") as stream:
        require(stream.read(1), "共享库入口为空")
    return str(path)


def verify(root, expected=None, library=None):
    regular(root, directory=True)
    raw, files = manifest(root)
    require(expected is None or raw == expected, "已是另一版工作区，保留原项目。请从原入口接续")
    missing, changed, unavailable = [], [], []
    for name, checksum in files.items():
        path = local(root, name)
        if name in NATIVE and not path.exists():
            unavailable.append(name)
        elif not path.is_file() or not path.stat().st_size:
            missing.append(name)
        elif name not in EDITABLE and digest(content(path)) != checksum:
            changed.append(name)
    require(not missing, "缺少或为空，先核对备份和原件 " + ", ".join(missing))
    handoff = local(root, "handoff.md").read_text(encoding="utf-8")
    ids = [line.split("：", 1)[1].strip() for line in handoff.splitlines()
           if line.startswith("- 项目标识：")]
    require(len(ids) == 1 and ids[0], "请核对 handoff.md 的项目标识")
    entries = [line.split("：", 1)[1].strip() for line in handoff.splitlines()
               if line.startswith("- 论文库入口：")]
    require(len(entries) == 1 and entries[0], "请核对 handoff.md 的论文库入口")
    require(not library or library == entries[0], "已有论文库绑定，未改动")
    if entries[0] != INDEX:
        index = Path(entries[0])
        binding(index if index.is_absolute() else root / index)
    return {"project": str(root), "files": len(files) - len(unavailable), "customized": changed,
            "needs_identity": ids[0] == "待分配", "missing_bindings": unavailable,
            "codex_definitions": len(CODEX.difference(unavailable)), "delegation": "not_probed",
            "library": "project" if entries[0] == INDEX else "linked"}


def select_project(root):
    if os.path.lexists(root):
        regular(root, directory=True)
        if any(os.path.lexists(root / m) for m in (MANIFEST, PENDING)):
            return root
        if all((root / name).is_file() for name in ("team.md", "rules/director/AGENTS.md", "AGENTS.md")):
            raise ValueError("识别到旧版班底。请从原入口接续，保留原库、授权、工单与配置")
        if any(p.name not in (".git", ".DS_Store", "desktop.ini") for p in root.iterdir()):
            root /= "yanxu-research"
            if os.path.lexists(root):
                regular(root, directory=True)
                require(not any(root.iterdir()) or any(os.path.lexists(root / m)
                        for m in (MANIFEST, PENDING)), "子目录已有其他内容，未写入 " + str(root))
    return root


def create(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as out:
        out.write(data)


def install(target, library):
    root = select_project(target)
    if root.resolve() == SOURCE:
        return verify(root, library=binding(library) if library else None)
    raw, files = manifest(SOURCE)
    payload = {name: content(local(SOURCE, name)) for name in files}
    for name, data in payload.items():
        require(digest(data) == files[name], "源文件与清单不符 " + name)
    pending = local(root, PENDING)
    installed = os.path.lexists(root / MANIFEST)
    if installed:
        current = verify(root, raw, binding(library) if library else None)
        if not pending.exists():
            return current
    if pending.exists():
        record = json.loads(content(pending))
        require(record["kit"] == digest(raw), "请用原版继续未完成的安装")
        if library:
            require(record["index"] == binding(library), "续装的论文库绑定与原记录不一致")
    else:
        record = {"kit": digest(raw), "project": uuid.uuid4().hex,
                  "index": binding(library)}
        create(pending, json.dumps(record).encode("utf-8"))
    if record["index"] != INDEX:
        binding(record["index"])
    page = payload["handoff.md"].decode("utf-8")
    page = page.replace("项目标识：待分配", "项目标识：" + record["project"], 1)
    payload["handoff.md"] = page.replace("论文库入口：" + INDEX,
                                         "论文库入口：" + record["index"], 1).encode("utf-8")

    # An interrupted install may have created a strict subset of the files.
    remaining = []
    for name, data in payload.items():
        if installed and name not in current["missing_bindings"]:
            continue
        path = local(root, name)
        if path.exists():
            require(content(path) == data, "续装遇到已有改动，保留文件 " + name)
        else:
            remaining.append((name, path, data))
    # Try protected host paths last so the project can work with generic subagents.
    for name, path, data in sorted(remaining, key=lambda item: item[0] in NATIVE):
        try:
            create(path, data)
        except PermissionError:
            if name not in NATIVE:
                raise
    if not installed:
        create(root / MANIFEST, raw)
    result = verify(root, raw)
    if not result["missing_bindings"]:
        pending.unlink()
    return result


def main():
    parser = argparse.ArgumentParser(description="研序 · 创建科研工作区或核查已有项目")
    parser.add_argument("command", choices=["init", "check"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("--library", help="研究者已指定的共享论文库目录或索引文件")
    parser.add_argument("--host", choices=("codex", "claude", "qoder", "workbuddy"),
                        help="初始化后在指定宿主建队或接续原会话")
    args = parser.parse_args()
    if args.host and args.command != "init":
        parser.error("check 只核对文件，不能启动会话")
    try:
        root = destination(args.directory)
        result = (install(root, args.library) if args.command == "init"
                  else verify(root, library=binding(args.library) if args.library else None))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        print("未完成核对 · " + str(error), file=sys.stderr)
        return 1
    if args.host:
        if result["needs_identity"]:
            print("请把模板安装到独立研究目录后再建队", file=sys.stderr)
            return 1
        proc = subprocess.run([sys.executable, "-I", "-B", str(SOURCE / "team.py"), "connect",
                               "--host", args.host, "--project", result["project"]],
                              stdout=subprocess.PIPE)
        if proc.stdout:
            result["team"] = json.loads(proc.stdout)
            result["delegation"] = "verified" if result["team"]["team_verified"] else "incomplete"
        print(json.dumps(result))
        return proc.returncode or int(result["delegation"] != "verified")
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
