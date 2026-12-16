"""Exercise the installed team's CLI offline, with a fresh interpreter per command."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import TemporaryDirectory
import uuid

HERE = Path(__file__).resolve()
KIT = HERE.parents[1] / "workflow"
ROLES = ("knowledge", "experiment", "resources", "maintenance")
PROBE = re.compile(r"YX-PROBE (\w+) ([0-9a-f]{16})\b")
TASK = "请核对原单 甲-1"


class FakeCLI:
    """Only replace process execution. Exercise each real argv builder and parser."""
    returncode = 0

    def __init__(self, args, cwd, **kwargs):
        self.args, self.cwd = args, str(cwd)

    def communicate(self, data, timeout):
        host, *args = self.args
        prompt = data.decode()
        assert sys.argv[1] not in ("status", "native", "record")
        assert prompt and not any(token in " ".join(args) for token in ("YX-PROBE", "YX-RESUME", TASK))
        if host == "codex":
            assert args[args.index("--sandbox") + 1] == "read-only"
        elif sys.argv[1] != "ask":
            assert args[args.index("--tools") + 1] == ""
            if host in ("claude", "workbuddy"):
                assert "--strict-mcp-config" in args
        resume = "resume" if host == "codex" else "--resume"
        store = Path(os.environ["YANXU_TEAM_HOME"])
        fault = os.environ["FIXTURE_FAULT"]
        if resume in args:
            sid = args[args.index(resume) + 1]
            owner, cwd, role, proof = json.loads((store / sid).read_bytes())
            assert (owner, cwd) == (host, self.cwd)
            if "YX-RESUME" in prompt:
                assert proof not in prompt
                if role == "experiment" and fault == "id":
                    sid = str(uuid.uuid4())
                answer = "UNKNOWN" if role == "experiment" and fault == "proof" else proof
            else:
                assert TASK in prompt
                answer = "ACK " + role
        else:
            role, proof = PROBE.search(prompt).groups()
            if fault == "profile" and role == "resources" and "--agent" in args:
                self.returncode = 1
                return b"", b"--agent 'research-resources' not found. Available agents: general-purpose"
            if fault == "profile" and role == "resources":
                assert "--agent" not in args
            elif Path(self.cwd) != Path.cwd():
                assert role == "knowledge" and "--agent" not in args
            elif host != "codex":
                assert args[args.index("--agent") + 1] == "research-" + role
            if role == "experiment" and fault == "offline":
                self.returncode = 1
                return b"", b"login required"
            sid = str(uuid.uuid4())
            (store / sid).write_bytes(json.dumps([host, self.cwd, role, proof]).encode())
            answer = "READY " + role
        if host == "codex":
            events = [{"type": "thread.started", "thread_id": sid},
                      {"type": "item.completed", "item": {"type": "agent_message", "text": answer}},
                      {"type": "turn.completed"}]
            return "\n".join(map(json.dumps, events)).encode(), b""
        result = {"type": "result", "subtype": "success", "is_error": False,
                  "session_id": sid, "result": answer}
        return json.dumps([result] if host == "workbuddy" else result).encode(), b""


def command(directory, *args, message="", fault="", error=False):
    env = dict(os.environ, YANXU_TEAM_HOME=str(directory.parent / "本机 会话"),
               PATH=str(directory.parent), FIXTURE_FAULT=fault)
    proc = subprocess.run([sys.executable, "-I", "-B", "-X", "utf8", *map(str, args)],
                          cwd=directory, env=env, input=message.encode(), capture_output=True, timeout=30)
    assert proc.returncode == int(error) and proc.stdout, (args, proc.stdout, proc.stderr.decode())
    return json.loads(proc.stdout)


def install(base, name, *options):
    project = base / name
    project.mkdir()
    result = command(project, KIT / "setup.py", "init", project, *options)
    assert Path(result["project"]) == project
    return project


def team(project, host, action, *roles, **kwargs):
    data = command(project, HERE, "--fixture", action, *roles, "--host", host, **kwargs)
    rows = {row["role"]: row for row in data["roles"]}
    assert data["host"] == host and set(rows) == set(roles or ROLES)
    ready = [r["id"] for r in rows.values() if r["state"] == "ready"]
    assert all(ready) and len(ready) == len(set(ready)) == data["ready"], data
    assert data["team_verified"] == (len(ready) == 4), data
    return rows


def ids(rows):
    assert all(row["state"] == "ready" for row in rows.values()), rows
    return {role: row["id"] for role, row in rows.items()}


def check_hosts(project):
    for host in ("codex", "claude", "qoder", "workbuddy"):
        def run(action, *roles, **kwargs):
            return team(project, host, action, *roles, **kwargs)

        assert all(r["state"] == "missing" for r in run("status").values())
        partial = run("start", fault="offline", error=True)
        assert partial.pop("experiment")["error"] == "login_required"
        first = ids(run("start"))
        assert ids(partial).items() <= first.items()
        for action in ("status", "start", "verify", "connect"):
            assert ids(run(action)) == first
        for fault, reason in (("id", "session_changed"), ("proof", "resume_proof_missing")):
            failed = run("verify", fault=fault, error=True)
            bad = failed.pop("experiment")
            assert bad["error"] == reason and bad["id"] == first["experiment"]
            assert bad["state"] != "ready" and ids(failed).items() <= first.items()
            blocked = run("ask", "experiment", message=TASK, error=True)
            assert blocked["experiment"]["error"] == "not_verified"
            assert ids(run("verify")) == first
        reply = run("ask", "experiment", message=TASK)["experiment"]
        assert reply["id"] == first["experiment"] and reply["reply"] == "ACK experiment"


def check_sharing(base, local):
    library = base / "共享 论文库"
    library.mkdir()
    (library / "README.md").write_bytes(b"index")
    a, b = [install(base, name, "--library", library) for name in ("研究 甲", "研究 乙")]
    own, left, right = [ids(team(p, "claude", "start")) for p in (local, a, b)]
    assert set(own.values()).isdisjoint(set(left.values()) | set(right.values()))
    assert set(left.values()) & set(right.values()) == {left["knowledge"]} == {right["knowledge"]}
    assert ids(team(a, "claude", "verify")) == left


def check_native(project):
    def run(action, *roles, **kwargs):
        return team(project, "codex", action, *roles, **kwargs)

    expected = {}
    for role in ROLES:
        create = run("native", role)[role]
        assert create["next"] == "create" and create["state"] != "ready"
        name, proof = PROBE.search(create["prompt"]).groups()
        assert name == role
        sid = expected[role] = str(uuid.uuid4())

        def record(value, answer, error=False):
            receipt = json.dumps({"id": value, "reply": answer})
            return run("record", role, message=receipt, error=error)[role]

        if role == "experiment":
            retry = run("native", role, error=True)[role]
            assert retry["error"] == "awaiting_first_receipt" and "prompt" not in retry
            assert record(expected["knowledge"], "READY " + role, True)["error"] == "session_in_use"
        assert record(sid, "READY " + role)["state"] == "opened"
        follow = run("native", role)[role]
        assert follow["next"] == "resume" and follow["id"] == sid and proof not in follow["prompt"]
        assert record(sid, proof)["state"] == "ready"
    assert ids(run("status")) == expected
    request = run("ask", "resources", message=TASK)["resources"]
    assert request["next"] == "send_to_original" and request["id"] == expected["resources"]
    retry = run("ask", "resources", message=TASK, error=True)["resources"]
    assert retry["error"] == "awaiting_native_delivery" and retry["ticket"] == request["ticket"]
    receipt = dict(id=request["id"], ticket=request["ticket"], reply="已核对")
    for change in (dict(id=expected["knowledge"]), dict(ticket="stale"), dict(reply=" ")):
        invalid = json.dumps(dict(receipt, **change))
        failed = run("record", "resources", message=invalid, error=True)["resources"]
        assert failed["error"] == "wrong_delivery" and failed["ticket"] == request["ticket"]
    done = run("record", "resources", message=json.dumps(receipt))["resources"]
    assert done["id"] == request["id"] and "ticket" not in done
    replay = run("record", "resources", message=json.dumps(receipt), error=True)
    assert replay["resources"]["error"] == "no_native_request"


if __name__ == "__main__":
    if sys.argv[1:2] == ["--fixture"]:
        del sys.argv[1]
        assert Path(os.environ["YANXU_TEAM_HOME"]) == Path.cwd().parent / "本机 会话"
        sys.path.insert(0, str(Path.cwd()))
        import team as installed
        installed.transport.executable = lambda host, root: host
        installed.transport.subprocess.Popen = FakeCLI
        sys.exit(installed.main())
    with TemporaryDirectory(prefix="研序 班底 ") as temp:
        root = Path(temp).resolve()
        study = install(root, "本地 项目")
        fallback = install(root, "首次加载")
        assert ids(team(fallback, "claude", "connect", fault="profile"))
        check_hosts(study)
        check_sharing(root, study)
        check_native(install(root, "宿主 委派"))
    print("通过 · 四宿主模拟会话、接续核验、单岗失败恢复、共享库与项目隔离、原生委派回执。")
