"""Headless transports. Never guess the most recent session or grant permissions."""
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess

HOSTS = {"codex": ("codex",), "claude": ("claude",),
         "qoder": ("qodercli", "qoder"), "workbuddy": ("codebuddy", "cbc")}


class SessionError(Exception):
    pass


def check_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.:/@-]{0,199}", value):
        raise SessionError("invalid_session_id")
    return value


def executable(host, root):
    for name in HOSTS[host]:
        path = shutil.which(name)
        if path:
            binary = Path(path).resolve()
            if root == binary.parent or root in binary.parents:
                raise SessionError("untrusted_local_cli")
            return str(Path(path).absolute())
    raise SessionError("cli_unavailable")


def invocation(host, binary, sid, message, write=False, role=None, probe=False):
    if sid:
        check_id(sid)
    if host == "codex":
        args = [binary, "exec", "--skip-git-repo-check", "--sandbox",
                "workspace-write" if write else "read-only", "--json"]
        if sid:
            args.extend(["resume", sid])
        return args + ["-"], message
    args = [binary, "--output-format", "json"]
    if sid:
        args.extend(["--resume", sid])
    elif role:
        args.extend(["--agent", "research-" + role])
    if probe:
        args.extend(["--tools", ""])
        if host in ("claude", "workbuddy"):
            args.append("--strict-mcp-config")
    # Keep all research text out of process listings and Windows command shims.
    return args + ["-p"], message


def parse(host, output, expected):
    try:
        if host == "codex":
            events = [json.loads(row) for row in output.splitlines() if row.strip()]
            ids = [e["thread_id"] for e in events if e.get("type") == "thread.started"]
            messages = [e["item"]["text"] for e in events if e.get("type") == "item.completed"
                        and e.get("item", {}).get("type") == "agent_message"]
            if len(ids) != 1 or not messages or events[-1].get("type") != "turn.completed":
                raise SessionError("incomplete_turn")
            sid, answer = ids[0], messages[-1]
        else:
            result = json.loads(output)
            if isinstance(result, list):
                finals = [e for e in result if isinstance(e, dict) and e.get("type") == "result"]
                if len(finals) != 1:
                    raise SessionError("incomplete_turn")
                result = finals[0]
            if result.get("is_error") or result.get("subtype", "success") != "success":
                raise SessionError("provider_error")
            sid = result.get("session_id") or result.get("sessionId")
            answer = result.get("result")
        if not isinstance(answer, str) or not answer.strip():
            raise SessionError("empty_reply")
        check_id(sid)
        if expected and sid != expected:
            raise SessionError("session_changed")
        return sid, answer.strip()
    except (ValueError, KeyError, AttributeError, TypeError) as exc:
        raise SessionError("invalid_host_response") from exc


def run(host, cwd, sid, message, timeout, write=False, role=None, probe=False):
    if sid and not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}", sid):
        raise SessionError("invalid_session_id")
    args, stdin = invocation(host, executable(host, cwd), sid, message, write, role, probe)
    try:
        proc = subprocess.Popen(args, cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, start_new_session=os.name != "nt")
    except OSError as exc:
        raise SessionError("cli_unavailable") from exc
    try:
        stdout, stderr = proc.communicate(stdin.encode(), timeout=timeout)
    except (subprocess.TimeoutExpired, KeyboardInterrupt) as exc:
        if os.name == "nt":
            proc.kill()
        else:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        proc.wait()
        raise SessionError("timeout_or_interrupt_check_before_retry") from exc
    if proc.returncode or not stdout.strip():
        # Raw stderr may contain project details or credentials.
        failure = (stderr + stdout).decode("utf8", "replace").lower()
        if (role and not sid and probe and not stdout.strip() and
                re.search(r"--agent ['\"]?research-[a-z]+['\"]? not found", failure)):
            # A missing declaration was rejected before a turn started. The same first
            # prompt contains the role contract, so create a dedicated generic session.
            return run(host, cwd, None, message, timeout, probe=True)
        if re.search(r"no conversation found|session not found|unknown session", failure):
            raise SessionError("missing_session")
        if re.search(r"not logged in|unauthorized|login required|authentication|api key|请先登录", failure):
            raise SessionError("login_required")
        if proc.returncode == 127:
            raise SessionError("cli_unavailable")
        if not proc.returncode:
            raise SessionError("empty_reply")
        raise SessionError("cli_exit_%d" % proc.returncode)
    return parse(host, stdout.decode("utf8", "replace"), sid)
