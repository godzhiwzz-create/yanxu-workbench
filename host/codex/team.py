"""Create, verify and address the four supervisor sessions of an installed project."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import sys
import time

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))  # Also works with python -I.
import session_hosts as transport
from setup import ROLES, INDEX, verify, regular, destination
from session_hosts import SessionError

LABELS = dict(knowledge="知识主管", experiment="实验主管", resources="资源主管", maintenance="项目管理主管")
FOLLOW = ("YX-RESUME 只做接续核验。不要用工具、查文件或猜测。仅回复本会话第一条 "
          "YX-PROBE 中最后的十六位小写十六进制校验码，找不到就回复 UNKNOWN。")


def fingerprint(value):
    return hashlib.sha256(value.encode()).hexdigest()


def registry():
    base = Path(os.environ.get("YANXU_TEAM_HOME") or Path.home() / ".yanxu" / "teams").resolve()
    base.mkdir(parents=True, mode=0o700, exist_ok=True)
    db = base / "local.sqlite3"
    if os.path.lexists(db):
        regular(db)
    with sqlite3.connect(db, timeout=10) as conn:
        conn.execute("""CREATE TABLE IF NOT EXISTS seats (
            scope TEXT PRIMARY KEY, host TEXT NOT NULL, channel TEXT NOT NULL,
            sid TEXT, proof TEXT NOT NULL, state TEXT NOT NULL, checked INTEGER, ticket TEXT,
            UNIQUE(host,sid))""")
    conn.close()
    return db


@contextmanager
def exclusive(path):
    """One sender per supervisor. OS releases the lock on process death."""
    if os.path.lexists(path):
        regular(path)
    with path.open("a+b") as stream:
        try:
            if os.name == "nt":
                import msvcrt
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise SessionError("busy") from exc
        yield


class Seat:
    def __init__(self, args, role, db, project, index):
        self.args, self.role, self.db, self.project = args, role, db, project
        self.shared = role == "knowledge" and index != INDEX
        if self.shared:
            library = (ROOT / index).resolve(strict=True)
            self.cwd, key = library.parent, ["library", os.path.normcase(str(library))]
        else:
            self.cwd, key = ROOT, ["project", os.path.normcase(str(ROOT)), project]
        self.key = fingerprint(json.dumps([args.host, role, *key]))
        self.lock = db.parent / (self.key + ".lock")

    def read(self):
        with sqlite3.connect(self.db) as conn:
            conn.row_factory = sqlite3.Row
            row = conn.execute("SELECT * FROM seats WHERE scope=?", (self.key,)).fetchone()
        return dict(row) if row else {}

    def save(self, row):
        try:
            with sqlite3.connect(self.db) as db:
                db.execute("""INSERT INTO seats VALUES(?,?,?,?,?,?,?,?)
                           ON CONFLICT(scope) DO UPDATE SET channel=excluded.channel, sid=excluded.sid,
                           proof=excluded.proof,state=excluded.state,checked=excluded.checked,ticket=excluded.ticket""",
                           (self.key, self.args.host, row["channel"], row.get("sid"),
                            row["proof"], row["state"], row.get("checked"), row.get("ticket")))
        except sqlite3.IntegrityError as exc:
            raise SessionError("session_in_use") from exc

    def public(self, row):
        return {"role": self.role, "state": row.get("state", "missing"),
                **({"ticket": row["ticket"]} if row.get("ticket") else {}),
                "channel": row.get("channel"), "id": row.get("sid"), "checked": row.get("checked")}

    def initial(self, code):
        instructions = (ROOT / "rules" / self.role / "AGENTS.md").read_text(encoding="utf8")
        scope = ("本会话专属已绑定的共享论文库。只接收可共享资料，区分来源项目；不可带入项目私有记录。"
                 if self.shared else "本会话专属当前项目。后续接单按项目根的 handoff.md 和原单接续。")
        return (f"研序 · {LABELS[self.role]}。你是独立主管，不能再建团队或替其他岗位答复。{scope}\n"
                f"以下是后续工作规约，本轮只确认身份，无需发起研究或使用工具。\n{instructions}\n"
                f"YX-PROBE {self.role} {code}\n记住这一行供本会话接续。不要读写文件。"
                f"只回复 READY {self.role}，勿复述校验码。")

    def issue(self, row, channel):
        code = secrets.token_hex(8)
        row.update(channel=channel, proof=fingerprint(code), state="issued")
        self.save(row)
        return self.initial(code)

    def receive(self, row, sid, reply):
        transport.check_id(sid)
        if row.get("sid") and sid != row["sid"]:
            raise SessionError("session_changed")
        if row["state"] in ("issued", "ack_pending"):
            row.update(sid=sid, state="ack_pending")
            if reply.strip().rstrip("。.!！") != "READY " + self.role:
                self.save(row)
                raise SessionError("wrong_role_ack")
            row["state"] = "opened"
        else:
            if not row.get("sid") or not secrets.compare_digest(fingerprint(reply.strip()), row["proof"]):
                row["state"] = "unverified"
                self.save(row)
                raise SessionError("resume_proof_missing")
            row.update(state="ready", checked=int(time.time()))
        self.save(row)

    def invoke(self, row, prompt):
        host = self.args.host
        folder = "codebuddy" if host == "workbuddy" else host
        profile = ROOT / ("." + folder) / "agents" / ("research-" + self.role + ".md")
        role = self.role if not self.shared and profile.is_file() else None
        if self.args.action == "connect":
            stage = "正在核验会话接续" if row.get("sid") else "正在建立独立会话"
            print(LABELS[self.role] + " · " + stage, file=sys.stderr, flush=True)
        return transport.run(host, self.cwd, row.get("sid"), prompt, self.args.timeout,
                             self.args.workspace_write, role, self.args.action != "ask")

    def process(self, row):
        action = self.args.action
        if action == "forget":
            if not row or (row.get("sid") or "pending") != self.args.expected:
                raise SessionError("session_changed")
            with sqlite3.connect(self.db) as db:
                db.execute("DELETE FROM seats WHERE scope=?", (self.key,))
            return self.public({})
        if row.get("ticket"):
            if action != "record":
                raise SessionError("awaiting_native_delivery")
            receipt = json.loads(self.args.message)
            if (receipt.get("id") != row["sid"] or receipt.get("ticket") != row["ticket"]
                    or not isinstance(receipt.get("reply"), str) or not receipt["reply"].strip()):
                raise SessionError("wrong_delivery")
            row["ticket"] = None
            self.save(row)
            return self.public(row)
        if action == "record":
            if row.get("channel") != "native" or row.get("state") == "ready":
                raise SessionError("no_native_request")
            receipt = json.loads(self.args.message)
            if not isinstance(receipt.get("reply"), str):
                raise SessionError("invalid_receipt")
            self.receive(row, receipt["id"], receipt["reply"])
            return self.public(row)
        if action == "ask":
            if row.get("state") != "ready":
                raise SessionError("not_verified")
            prompt = (f"研序 {LABELS[self.role]}，来源项目 {self.project}。"
                      "只承担本岗委托，勿再组队。按既有授权和原单办理，交回依据及缺口。\n"
                      + self.args.message)
            if row["channel"] == "native":
                row["ticket"] = secrets.token_hex(10)
                self.save(row)
                return {**self.public(row), "next": "send_to_original", "prompt": prompt}
            # A failed or interrupted turn invalidates cached readiness. Never replay business work.
            row["state"] = "unverified"
            self.save(row)
            _, answer = self.invoke(row, prompt)
            row.update(state="ready", checked=int(time.time()))
            self.save(row)
            return {**self.public(row), "reply": answer}
        if row.get("state") == "ready" and action not in ("verify", "connect"):
            return {**self.public(row), "cached": True}
        if row.get("state") == "issued":
            raise SessionError("awaiting_first_receipt")
        if row.get("state") == "ack_pending":
            prompt = "确认此前分配的主管身份，只回复 READY 和此前的英文岗位名，用一个空格分隔。"
            if row["channel"] == "native":
                return {**self.public(row), "next": "resume", "prompt": prompt}
            self.receive(row, *self.invoke(row, prompt))
        if row.get("channel") == "native" or (action == "native" and not row):
            if row.get("sid"):
                if row["state"] == "ready":
                    row["state"] = "opened"
                    self.save(row)
                return {**self.public(row), "next": "resume", "prompt": FOLLOW}
            prompt = self.issue(row, "native")
            return {**self.public(row), "next": "create", "cwd": str(self.cwd), "prompt": prompt}
        if action == "native":
            raise SessionError("existing_cli_session")
        if action == "verify" and not row.get("sid"):
            raise SessionError("missing_session")
        if not row.get("sid"):
            # Check availability before writing a pending record.
            transport.executable(self.args.host, self.cwd)
            prompt = self.issue(row, "cli")
            try:
                self.receive(row, *self.invoke(row, prompt))
            except SessionError as error:
                # Only release a reservation if the host could not have accepted the turn.
                if str(error) in ("login_required", "cli_unavailable", "untrusted_local_cli"):
                    with sqlite3.connect(self.db) as db:
                        db.execute("DELETE FROM seats WHERE scope=? AND sid IS NULL", (self.key,))
                raise
        if row["state"] == "ready":
            row["state"] = "opened"
            self.save(row)
        self.receive(row, *self.invoke(row, FOLLOW))
        return self.public(row)

    def run(self):
        try:
            with exclusive(self.lock):
                row = self.read()
                if self.args.action == "status":
                    return self.public(row)
                return self.process(row)
        except (SessionError, OSError, ValueError, KeyError, TypeError, AttributeError, sqlite3.Error) as error:
            return {**self.public(self.read()), "error": str(error) if isinstance(error, SessionError)
                    else type(error).__name__}


def main():
    global ROOT
    cli = argparse.ArgumentParser(description="研序 · 主管会话管理。默认只读建队，原会话按 ID 接续。")
    cli.add_argument("action", choices=["start", "connect", "status", "verify", "ask", "native", "record", "forget"])
    cli.add_argument("role", nargs="?", choices=ROLES)
    cli.add_argument("--project", type=Path, default=ROOT, help="已初始化的研序项目根目录")
    cli.add_argument("--host", choices=tuple(transport.HOSTS), required=True)
    cli.add_argument("--timeout", type=int, default=180)
    cli.add_argument("--workspace-write", action="store_true", help="仅 Codex 岗位正式获准写入时")
    cli.add_argument("--expected", help="解除本机绑定时核对原会话 ID")
    args = cli.parse_args()
    if args.workspace_write and (args.host != "codex" or args.action != "ask"):
        cli.error("--workspace-write 只用于 codex ask")
    if args.timeout < 1 or args.action in ("ask", "record", "forget") and not args.role:
        cli.error("请指定单个岗位和正数超时")
    if args.action in ("ask", "record"):
        args.message = sys.stdin.buffer.read().decode("utf8").strip()
        if not args.message:
            cli.error("请从标准输入提供任务或宿主回执")
    ROOT = destination(args.project)
    workspace = verify(ROOT)
    if workspace["needs_identity"]:
        raise SessionError("install_or_resume_project_first")
    lines = (ROOT / "handoff.md").read_text(encoding="utf8").splitlines()
    project, index = (next(s[len(label):].strip() for s in lines if s.startswith(label))
                      for label in ("- 项目标识：", "- 论文库入口："))
    db = registry()
    roles = [args.role] if args.role else ROLES
    seats = [Seat(args, role, db, project, index) for role in roles]
    with ThreadPoolExecutor(max_workers=len(seats)) as workers:
        reports = list(workers.map(Seat.run, seats))
    ready = [r["id"] for r in reports if r["state"] == "ready"]
    complete = len(set(ready)) == len(ROLES) and not any(r.get("error") for r in reports)
    print(json.dumps({"host": args.host, "ready": len(ready), "team_verified": complete,
                      "cached": args.action == "status" or any(r.get("cached") for r in reports),
                      "roles": reports}, ensure_ascii=True))
    return int(any(r.get("error") for r in reports))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (SessionError, OSError, ValueError, sqlite3.Error) as error:
        print(json.dumps({"team_verified": False, "error": str(error)}), file=sys.stderr)
        sys.exit(1)
