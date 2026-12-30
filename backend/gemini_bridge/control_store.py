"""Local owner control plane. SQLite write transactions arbitrate every approval decision."""

import json
import re
import secrets
import sqlite3
import time
import uuid
from contextlib import closing, contextmanager

from .command_policy import command_allow_options, command_prefix, valid_prefixes
from .note_routing import NoteRouting, Problem, stamp

MODES = {"allow", "ask", "deny"}
SESSION_MODES = {"inherit", "readonly", "ask", "disabled"}
KEYS = {"read", "write", "delete", "push", "power"}
TTL = 600


class Store(NoteRouting):
    def __init__(self, path, *, note_instance="", initialize=True):
        self.note_instance = note_instance
        self.path = path
        if initialize:
            self.initialize()

    def initialize(self):
        with self.tx() as db:
            # executescript commits any pending transaction before executing its SQL.
            db.executescript("""
                BEGIN IMMEDIATE;
                CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY,label TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS catalogs(instance TEXT PRIMARY KEY,data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS current_links(instance TEXT,cid TEXT,PRIMARY KEY(instance,cid));
                CREATE TABLE IF NOT EXISTS chat_sessions(
                    cid TEXT NOT NULL, chat_path TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
                    mode TEXT NOT NULL DEFAULT 'inherit', revision INTEGER NOT NULL DEFAULT 1,
                    PRIMARY KEY(cid,chat_path));
                CREATE TABLE IF NOT EXISTS policies(cid TEXT,project TEXT,revision INTEGER,data TEXT,
                    PRIMARY KEY(cid,project));
                CREATE TABLE IF NOT EXISTS approvals(
                    id TEXT PRIMARY KEY, instance TEXT, cid TEXT, project TEXT, action TEXT,
                    targets TEXT, impact TEXT, diff TEXT, args TEXT, snapshot TEXT, revision INTEGER,
                    created REAL, expires REAL, status TEXT, result TEXT);
                CREATE INDEX IF NOT EXISTS approvals_state ON approvals(instance,status);
                CREATE TABLE IF NOT EXISTS owner_notes(
                    id TEXT PRIMARY KEY, cid TEXT NOT NULL, text TEXT NOT NULL, mode TEXT NOT NULL,
                    status TEXT NOT NULL, created_at REAL NOT NULL, delivered_at REAL, delivered_tool TEXT,
                    sender TEXT NOT NULL DEFAULT 'owner');
                CREATE INDEX IF NOT EXISTS owner_notes_queue ON owner_notes(status,created_at);
                CREATE TABLE IF NOT EXISTS activity(
                    seq INTEGER PRIMARY KEY AUTOINCREMENT, aid TEXT, cid TEXT, project TEXT,
                    action TEXT, status TEXT, created REAL, summary TEXT, log TEXT,
                    est_tokens INTEGER, chat_path TEXT);
                CREATE TABLE IF NOT EXISTS active_tool_calls(
                    instance TEXT NOT NULL, id TEXT NOT NULL, project TEXT NOT NULL,
                    action TEXT NOT NULL, started REAL NOT NULL, summary TEXT, chat_path TEXT,
                    PRIMARY KEY(instance,id));
                CREATE TABLE IF NOT EXISTS local_job_controls(
                    instance TEXT, id TEXT, approval_id TEXT, cid TEXT, requested INTEGER DEFAULT 0,
                    finished REAL, outcome TEXT, PRIMARY KEY(instance,id));
                CREATE TABLE IF NOT EXISTS last_tool_calls(
                    instance TEXT PRIMARY KEY, id TEXT NOT NULL, project TEXT NOT NULL,
                    action TEXT NOT NULL, status TEXT NOT NULL, finished REAL NOT NULL, summary TEXT, chat_path TEXT);
                CREATE TABLE IF NOT EXISTS handles(
                    id TEXT, kind TEXT, cid TEXT, project TEXT, permission TEXT, target TEXT,
                    PRIMARY KEY(id,kind));
                CREATE TABLE IF NOT EXISTS window_captures(
                    path TEXT PRIMARY KEY, cid TEXT NOT NULL, project TEXT NOT NULL, expires REAL NOT NULL);
            """)
            self.migrate_notes(db)
            columns = {row["name"] for row in db.execute("PRAGMA table_info(connections)")}
            for name, kind in (("created_at", "REAL"), ("last_seen", "REAL"),
                               ("revoked_at", "REAL"), ("revocable", "INTEGER DEFAULT 0")):
                if name not in columns:
                    db.execute(f"ALTER TABLE connections ADD COLUMN {name} {kind}")
            cols = {row["name"] for row in db.execute("PRAGMA table_info(chat_sessions)").fetchall()}
            if "mode" not in cols:
                db.execute("ALTER TABLE chat_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'inherit'")
            if "revision" not in cols:
                db.execute("ALTER TABLE chat_sessions ADD COLUMN revision INTEGER NOT NULL DEFAULT 1")
            for tbl in ("active_tool_calls", "last_tool_calls"):
                tcols = {row["name"] for row in db.execute(f"PRAGMA table_info({tbl})").fetchall()}
                if "summary" not in tcols:
                    db.execute(f"ALTER TABLE {tbl} ADD COLUMN summary TEXT")
                if "chat_path" not in tcols:
                    db.execute(f"ALTER TABLE {tbl} ADD COLUMN chat_path TEXT")
                if "cid" not in tcols:
                    db.execute(f"ALTER TABLE {tbl} ADD COLUMN cid TEXT")
            act_cols = {row["name"] for row in db.execute("PRAGMA table_info(activity)").fetchall()}
            if "est_tokens" not in act_cols:
                db.execute("ALTER TABLE activity ADD COLUMN est_tokens INTEGER")
            if "chat_path" not in act_cols:
                db.execute("ALTER TABLE activity ADD COLUMN chat_path TEXT")
            if "last_seen" not in columns:
                db.execute("""UPDATE connections SET last_seen=(SELECT max(created) FROM activity
                            WHERE cid=connections.id AND action!='policy.save')""")
            db.execute("CREATE INDEX IF NOT EXISTS activity_session ON activity(chat_path,created)")
            for column in ("chat_path", "cid", "project"):
                db.execute(f"CREATE INDEX IF NOT EXISTS activity_{column}_seq ON activity({column},seq)")

    @contextmanager
    def read_tx(self):
        with closing(sqlite3.connect(self.path, timeout=2)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            yield db

    @contextmanager
    def current_view(self):
        with self.read_tx() as db:
            if not db.execute("SELECT 1 FROM approvals WHERE expires<=? AND status IN ('pending','approved') LIMIT 1",
                              (time.time(),)).fetchone():
                yield db
                return
        with self.tx() as db:
            self.expire(db)
            yield db

    @contextmanager
    def tx(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        try:
            with db:
                db.execute("BEGIN IMMEDIATE")
                yield db
        finally:
            db.close()

    @staticmethod
    def _generate_session_ticket() -> str:
        raw = secrets.token_hex(6).upper()
        return f"GB-{raw[0:4]}-{raw[4:8]}-{raw[8:12]}"

    def chat_ticket(self, instance, cid, path, draft_token=None, *, lookup_only=False):
        promotion = []
        result = self._chat_ticket(instance, cid, path, draft_token, lookup_only, promotion)
        if promotion:
            from pathlib import Path
            from .visual_queue import promote
            try:
                promote(Path(self.path).parent, cid, promotion[0], path)
            except Exception:
                import logging
                logging.getLogger(__name__).warning("Visual draft promotion deferred")
        return result

    def _chat_ticket(self, instance, cid, path, draft_token, lookup_only, promotion):
        """Local control plane only. The first registration opts this connection into ticket checks."""
        permanent = isinstance(path, str) and re.fullmatch(r"/(?:u/\d+/)?app/[\w-]{1,160}", path)
        if not permanent and not (isinstance(path, str) and re.fullmatch(r"draft:[0-9a-f-]{36}", path)):
            raise Problem("invalid_request", "无效的聊天路径。")
        if not isinstance(cid, str) or (draft_token is not None and not isinstance(draft_token, str)):
            raise Problem("invalid_request", "无效的连接或草稿凭证。")
        with self.tx() as db:
            if not db.execute("SELECT 1 FROM current_links WHERE instance=? AND cid=?", (instance, cid)).fetchone():
                raise Problem("not_found", "连接已失效，请重新选择连接。")
            row = db.execute(
                "SELECT token, mode, revision FROM chat_sessions WHERE cid=? AND chat_path=?", (cid, path)
            ).fetchone()
            if row:
                if draft_token and row["token"] != draft_token:
                    raise Problem("conflict", "当前草稿与本聊天的凭证不一致，请检查后再填入。")
                return {"sessionToken": row["token"], "mode": row["mode"], "revision": row["revision"]}
            if lookup_only:
                return {"sessionToken": None}
            if draft_token:
                draft = self.get_chat_session(db, cid, draft_token)
                if not draft or not draft["path"].startswith("draft:"):
                    raise Problem("conflict", "凭证与当前聊天不匹配。" if permanent else "草稿凭证不属于此连接的新聊天。")
                if permanent:
                    promotion.append(draft["path"])
                    db.execute("UPDATE chat_sessions SET chat_path=? WHERE cid=? AND token=?", (path, cid, draft_token))
                    db.execute("UPDATE activity SET chat_path=? WHERE cid=? AND chat_path=?", (path, cid, draft["path"]))
                    for tbl in ("active_tool_calls", "last_tool_calls"):
                        db.execute(f"UPDATE {tbl} SET chat_path=? WHERE instance=? AND chat_path=? AND cid=?",
                                   (path, instance, draft["path"], cid))
                return {"sessionToken": draft_token, "mode": draft["mode"], "revision": draft["revision"]}
            token = self._generate_session_ticket()
            db.execute(
                "INSERT INTO chat_sessions(cid,chat_path,token,mode,revision) VALUES (?,?,?,'inherit',1)",
                (cid, path, token),
            )
            return {"sessionToken": token, "mode": "inherit", "revision": 1}

    @staticmethod
    def get_chat_session(db, cid, token):
        if not isinstance(token, str):
            return None
        row = db.execute(
            "SELECT chat_path, token, mode, revision FROM chat_sessions WHERE cid=? AND token=?", (cid, token)
        ).fetchone()
        if not row:
            return None
        return {"path": row["chat_path"], "token": row["token"], "mode": row["mode"], "revision": row["revision"]}

    def check_chat_ticket(self, cid, token):
        with self.read_tx() as db:
            if token is None and not db.execute("SELECT 1 FROM chat_sessions WHERE cid=? LIMIT 1", (cid,)).fetchone():
                return None
            if session := self.get_chat_session(db, cid, token):
                return session
        raise PermissionError("会话凭证缺少或无效，本次工具未执行。请在当前聊天点「填入凭证」，亲自发送后再重试。")

    def set_chat_mode(self, instance, cid, path, mode):
        if not isinstance(cid, str) or not isinstance(path, str) or mode not in SESSION_MODES:
            raise Problem("invalid_request", "无效的会话权限参数。")
        with self.tx() as db:
            if not db.execute("SELECT 1 FROM current_links WHERE instance=? AND cid=?", (instance, cid)).fetchone():
                raise Problem("not_found", "连接已失效，请重新选择连接。")
            row = db.execute(
                "UPDATE chat_sessions SET mode=?, revision=revision+1 WHERE cid=? AND chat_path=? "
                "RETURNING token, mode, revision",
                (mode, cid, path),
            ).fetchone()
            if not row:
                raise Problem("not_found", "当前会话尚未登记凭证，请先点「填入凭证」。")
            token = row["token"]
            for apr in db.execute(
                "SELECT * FROM approvals WHERE cid=? AND status IN ('pending','approved')", (cid,)
            ).fetchall():
                try:
                    snap = json.loads(apr["snapshot"]) if apr["snapshot"] else None
                except ValueError:
                    snap = None
                if isinstance(snap, dict) and isinstance(snap.get("session"), dict) and snap["session"].get("token") == token:
                    self.finish(db, apr, "stale", "会话权限已更新，请重新发起请求。")
            return {"cid": cid, "path": path, "mode": row["mode"], "revision": row["revision"]}

    def list_chat_sessions(self, instance):
        with self.read_tx() as db:
            rows = db.execute(
                "SELECT cid, chat_path, mode, revision FROM chat_sessions "
                "WHERE cid IN (SELECT cid FROM current_links WHERE instance=?) "
                "AND chat_path NOT LIKE 'draft:%' ORDER BY rowid DESC LIMIT 50",
                (instance,),
            ).fetchall()
            return [
                {"cid": r["cid"], "path": r["chat_path"], "mode": r["mode"], "revision": r["revision"]}
                for r in rows
            ]

    def register_catalog(self, instance, config, links):
        with self.tx() as db:
            # A previous server could have exited during an invocation.
            db.execute("DELETE FROM active_tool_calls WHERE instance=?", (instance,))
            db.execute("DELETE FROM local_job_controls WHERE instance=?", (instance,))
            db.execute("DELETE FROM current_links WHERE instance<>?", (instance,))
            for row in db.execute(
                "SELECT * FROM approvals WHERE instance<>? AND status IN ('pending','approved')",
                (instance,),
            ).fetchall():
                self.finish(db, row, "stale", "连接地址已变，请在新连接下重新发起请求。")
            previous = db.execute("SELECT data FROM catalogs WHERE instance=?", (instance,)).fetchone()
            if previous:
                old = json.loads(previous["data"])
                if old.get("plugins", []) != config.get("plugins", []):
                    self.reset_plugin_grants(db, links)
                for project, spec in old["projects"].items():
                    if spec != config["projects"].get(project):
                        for cid in links:
                            policy = {key: "deny" for key in KEYS}
                            policy.update(connectionId=cid, tasks={}, plugins={})
                            db.execute(
                                "UPDATE policies SET revision=revision+1,data=? WHERE cid=? AND project=?",
                                (json.dumps(policy), cid, project),
                            )
                        rows = db.execute(
                            "SELECT * FROM approvals WHERE instance=? AND project=? AND status IN ('pending','approved')",
                            (instance, project),
                        ).fetchall()
                        for row in rows:
                            self.finish(db, row, "stale", "项目路径或任务配置已更新。")
            db.execute("INSERT OR REPLACE INTO catalogs VALUES (?,?)", (instance, json.dumps(config)))

    def reset_plugin_grants(self, db, links):
        for cid in links:
            for row in db.execute("SELECT * FROM policies WHERE cid=?", (cid,)).fetchall():
                policy = json.loads(row["data"])
                if policy.get("plugins"):
                    policy["plugins"] = {}
                    db.execute(
                        "UPDATE policies SET revision=revision+1,data=? WHERE cid=? AND project=?",
                        (json.dumps(policy), cid, row["project"]),
                    )
                    self.stale_approvals(db, cid, row["project"])

    def catalog(self, instance):
        with self.read_tx() as db:
            row = db.execute("SELECT data FROM catalogs WHERE instance=?", (instance,)).fetchone()
        if not row:
            raise Problem("unavailable", "无法读取正在运行的服务的项目清单。")
        return json.loads(row[0])

    def sync_links(self, instance, links, issued=None):
        if issued is None:
            issued = getattr(links, "issued", {})
        with self.tx() as db:
            db.execute("DELETE FROM current_links WHERE instance=?", (instance,))
            for cid, label in links.items():
                created = issued.get(cid) or time.time()
                # Keep activity and tombstones across restarts and stale worker snapshots.
                db.execute("""INSERT INTO connections(id,label,created_at,revocable) VALUES (?,?,?,?)
                           ON CONFLICT(id) DO UPDATE SET label=excluded.label,
                           created_at=coalesce(connections.created_at,excluded.created_at),
                           revocable=excluded.revocable""", (cid, label, created, cid in issued))
                db.execute("""INSERT INTO current_links SELECT ?,id FROM connections
                           WHERE id=? AND revoked_at IS NULL""", (instance, cid))

    @staticmethod
    def require_link(db, instance, cid):
        if not db.execute("SELECT 1 FROM current_links WHERE instance=? AND cid=?", (instance, cid)).fetchone():
            raise PermissionError("Connection expired or revoked. Reconnect Gemini Bridge.")

    def revoke_connection(self, auth, cid):
        with self.tx() as db:
            linked = db.execute("""SELECT 1 FROM current_links l JOIN connections c ON c.id=l.cid
                                WHERE l.instance=? AND l.cid=? AND c.revocable=1""", (auth.issuer, cid))
            if not linked.fetchone() or not auth.revoke_connection(db, cid):
                raise Problem("unknown_connection", "连接不存在、已失效或不支持单独吊销。")
            db.execute("UPDATE connections SET revoked_at=? WHERE id=?", (time.time(), cid))
            db.execute("DELETE FROM current_links WHERE cid=?", (cid,))
            for table in ("chat_sessions", "reply_bindings", "handles"):
                db.execute(f"DELETE FROM {table} WHERE cid=?", (cid,))
            db.execute("UPDATE local_job_controls SET requested=1 WHERE cid=? AND outcome IS NULL", (cid,))
            for row in db.execute("SELECT * FROM approvals WHERE cid=? AND status IN ('pending','approved')",
                                  (cid,)).fetchall():
                self.finish(db, row, "stale", "连接已吊销，请重新配对。")
            # Retain policies and audit history under the now unreachable connection ID.
            return {"connectionId": cid, "revoked": True}

    @staticmethod
    def policy(db, cid, project):
        row = db.execute(
            "SELECT revision,data FROM policies WHERE cid=? AND project=?", (cid, project)
        ).fetchone()
        return (row[0], json.loads(row[1])) if row else (0, {})

    def save(self, project, policy, revision, projects, plugins, *, commands=False):
        if not isinstance(project, str) or project not in projects or not isinstance(policy, dict):
            raise Problem("invalid_policy", "Unknown project or invalid policy.")
        tasks = policy.get("tasks")
        plugin_modes = policy.get("plugins")
        required = KEYS | {"tasks", "plugins", "connectionId"}
        allowed = required | ({"command", "commandAllowPrefixes"} if commands else set())
        if (
            not required <= set(policy) <= allowed
            or type(revision) is not int
            or not isinstance(policy["connectionId"], str)
            or any(policy[k] not in MODES for k in KEYS)
            or ("command" in policy and policy["command"] not in MODES)
            or ("commandAllowPrefixes" in policy and not valid_prefixes(policy["commandAllowPrefixes"]))
            or not isinstance(tasks, dict)
            or set(tasks) - set(projects[project]["tasks"])
            or any(v not in MODES for v in tasks.values())
            or not isinstance(plugin_modes, dict)
            or set(plugin_modes) - plugins
            or any(v not in MODES for v in plugin_modes.values())
        ):
            raise Problem("invalid_policy", "Invalid permission names, modes or revision.")
        cid = policy["connectionId"]
        with self.tx() as db:
            if not db.execute("SELECT 1 FROM current_links WHERE cid=?", (cid,)).fetchone():
                raise Problem("unknown_connection", "Unknown connection.")
            saved_revision, previous = self.policy(db, cid, project)
            if saved_revision != revision:
                raise Problem("revision_conflict", "权限已被修改，请刷新后再保存。")
            policy = dict(policy)
            if commands:
                policy.setdefault("command", previous.get("command", "ask"))
                policy.setdefault("commandAllowPrefixes", previous.get("commandAllowPrefixes", []))
            db.execute(
                "INSERT OR REPLACE INTO policies VALUES (?,?,?,?)",
                (cid, project, revision + 1, json.dumps(policy)),
            )
            self.event(
                db,
                None,
                cid,
                project,
                "policy.save",
                "succeeded",
                f"已保存项目权限，版本 {revision + 1}。",
            )
            self.stale_approvals(db, cid, project)
        return {"projectId": project, "policy": policy, "revision": revision + 1}

    def stale_approvals(self, db, cid, project, keep=None):
        for row in db.execute(
            """SELECT * FROM approvals
            WHERE cid=? AND project=? AND status IN ('pending','approved') AND id IS NOT ?""",
            (cid, project, keep),
        ).fetchall():
            self.finish(db, row, "stale", "项目权限已更新，请重新发起请求。")

    @staticmethod
    def touch_link(db, cid):
        db.execute("""UPDATE connections SET last_seen=max(?, coalesce((
                   SELECT max(coalesce(last_seen,created_at)) FROM connections
                   WHERE id IN (SELECT cid FROM current_links)),0)+0.000001) WHERE id=?""",
                   (time.time(), cid))

    @staticmethod
    def event(db, aid, cid, project, action, status, summary, log=None, *, est_tokens=None, chat_path=None):
        if status in ("pending", "denied"):
            now = time.time()
            Store.touch_link(db, cid)
            # Policy denials never enter start_tool_call / finish_tool_call.
            if status == "denied":
                db.execute("""INSERT OR REPLACE INTO last_tool_calls
                           (instance,id,project,action,status,finished,summary,chat_path,cid)
                           SELECT instance,?,?,?,'denied',?,?,?,cid FROM current_links WHERE cid=?""",
                           (aid or uuid.uuid4().hex, project or "", action, now, summary, chat_path, cid))
        tokens_val = int(est_tokens) if type(est_tokens) is int and 0 <= est_tokens < 2**63 else None
        path_val = str(chat_path).strip() if isinstance(chat_path, str) and chat_path.strip() else None
        db.execute(
            "INSERT INTO activity(aid,cid,project,action,status,created,summary,log,est_tokens,chat_path) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (aid, cid, project, action, status, time.time(), summary, log, tokens_val, path_val),
        )

    def finish(self, db, row, status, summary, result=None, log=None, *, est_tokens=None, chat_path=None):
        db.execute(
            "UPDATE approvals SET status=?,result=?,args=NULL,snapshot=NULL WHERE id=?",
            (status, result, row["id"]),
        )
        self.event(
            db, row["id"], row["cid"], row["project"], row["action"], status, summary, log,
            est_tokens=est_tokens, chat_path=chat_path,
        )

    def expire(self, db):
        for row in db.execute(
            "SELECT * FROM approvals WHERE expires<=? AND status IN ('pending','approved')",
            (time.time(),),
        ).fetchall():
            self.finish(db, row, "expired", "审批已过期。")

    def enqueue(
        self, db, instance, cid, project, action, targets, impact, diff, args, signature, revision,
        *, project_asks=True,
    ):
        self.expire(db)
        if (
            db.execute(
                "SELECT count(*) FROM approvals WHERE status IN ('pending','approved','running')"
            ).fetchone()[0]
            >= 64
        ):
            raise Problem("queue_full", "审批队列已满。")
        if isinstance(signature, dict) and signature.get("permissions"):
            options = []
            if project_asks:
                if action == "run_command":
                    _, policy = self.policy(db, cid, project)
                    options = command_allow_options(command_prefix(args["command"]), policy.get("commandAllowPrefixes", []))
                else:
                    options = [{"decision": "allow_all", "label": "允许全部", "hint": "将本项目对应的权限设为允许。"}]
            signature = dict(signature, allowOptions=options)
        aid, now = uuid.uuid4().hex, time.time()
        db.execute(
            "INSERT INTO approvals VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)",
            (
                aid,
                instance,
                cid,
                project,
                action,
                json.dumps(targets),
                impact,
                diff,
                json.dumps(args),
                json.dumps(signature),
                revision,
                now,
                now + TTL,
                "pending",
            ),
        )
        self.event(db, aid, cid, project, action, "pending", impact)
        return aid

    @staticmethod
    def item(row):
        item = {
            "id": row["id"],
            "connectionId": row["cid"],
            "source": row["label"],
            "action": row["action"],
            "projectId": row["project"],
            "targets": json.loads(row["targets"]),
            "diff": row["diff"],
            "impact": row["impact"],
            "createdAt": stamp(row["created"]),
            "expiresAt": stamp(row["expires"]),
            "status": "running" if row["status"] == "approved" else row["status"],
        }
        if row["status"] == "pending":
            item["allowOptions"] = json.loads(row["allow_options"] or "[]")
            if "operations" in row.keys() and row["operations"]:
                item["operations"] = json.loads(row["operations"])
        if row["action"] == "run_command" and row["args"]:
            command = json.loads(row["args"])["command"]
            item.update(command=command, cwd=item["targets"][0], risk="normal" if command_prefix(command) else "high")
            if row["reply_notice"]:
                item["impact"] += " · " + row["reply_notice"]
        return item

    def decide(self, aid, decision, cid=None, *, instance=None):
        state = {
            "allow_once": "approved",
            "allow_similar": "approved",
            "allow_all": "approved",
            "deny": "denied",
            "cancel": "cancelled",
        }.get(decision)
        if not state or (cid is not None and decision != "cancel"):
            raise Problem("invalid_decision", "Unknown decision.")
        with self.tx() as db:
            self.expire(db)
            query = "SELECT a.*,json_extract(a.snapshot,'$.replyNotice') AS reply_notice,c.label FROM approvals a JOIN connections c ON c.id=a.cid WHERE a.id=?"
            row = db.execute(query, (aid,)).fetchone()
            if not row or (cid is not None and row["cid"] != cid) or (
                instance is not None and row["instance"] != instance
            ):
                raise Problem("not_found", "Unknown approval.")
            if row["status"] != "pending" and not (
                state == "cancelled" and row["status"] == "approved"
            ):
                raise Problem("already_decided", "审批已处理或过期。")
            if decision in ("allow_all", "allow_similar"):
                self.allow_all(db, row, instance, decision)
            elif state == "approved":
                db.execute("UPDATE approvals SET status=? WHERE id=?", (state, aid))
                self.event(
                    db, aid, row["cid"], row["project"], row["action"], "approved",
                    "已批准（仅本次）。",
                )
            else:
                self.finish(db, row, state, "请求已拒绝。" if state == "denied" else "请求已取消。")
            return self.item(db.execute(query, (aid,)).fetchone())

    def allow_all(self, db, row, instance, decision="allow_all"):
        aid, cid, project = row["id"], row["cid"], row["project"]
        if row["instance"] != instance or not db.execute(
            "SELECT 1 FROM current_links WHERE instance=? AND cid=?", (instance, cid)
        ).fetchone():
            raise Problem("unknown_connection", "此审批的连接已不可用。")

        revision, policy = self.policy(db, cid, project)
        if revision != row["revision"]:
            raise Problem("revision_conflict", "项目权限已更新，请重新发起请求。")

        snapshot = json.loads(row["snapshot"])
        if not isinstance(snapshot, dict) or not snapshot.get("permissions"):
            raise Problem(
                "approval_refresh_required",
                "此审批由旧版本创建。可允许一次，或重新发起后再选择允许全部。",
            )
        if snapshot.get("allowOptions") == []:
            raise Problem("invalid_decision", "此审批只支持单次放行。")

        changed = []
        if row["action"] == "run_command":
            command = json.loads(row["args"])["command"]
            policy = {
                **dict.fromkeys(KEYS, "deny"), "connectionId": cid, "tasks": {},
                "plugins": {}, "command": "ask", "commandAllowPrefixes": [], **policy,
            }
            if policy["command"] != "ask":
                raise Problem("revision_conflict", "命令行权限已变化，请重新发起请求。")
            if decision == "allow_similar":
                prefix = command_prefix(command)
                prefixes = policy["commandAllowPrefixes"]
                if prefix is None or prefix in prefixes or len(prefixes) >= 64:
                    raise Problem("invalid_decision", "此命令不能加入同类放行。")
                policy["commandAllowPrefixes"] = [*prefixes, prefix]
                changed.append("同类命令 " + prefix)
            else:
                policy["command"] = "allow"
                changed.append("所有命令")
        elif decision == "allow_similar":
            raise Problem("invalid_decision", "同类放行只适用于简单命令。")
        else:
            for permission in dict.fromkeys(snapshot["permissions"]):
                if permission.startswith("task:"):
                    modes, key = policy["tasks"], permission[5:]
                elif permission.startswith("plugin:"):
                    modes, key = policy["plugins"], permission[7:]
                elif permission in KEYS:
                    modes, key = policy, permission
                else:
                    raise Problem("invalid_policy", "此审批包含未知权限。")
                mode = modes.get(key)
                if mode == "allow":
                    continue
                if mode != "ask":
                    raise Problem("revision_conflict", "此操作所需权限已变化，请重新发起请求。")
                modes[key] = "allow"
                changed.append(permission)
            if not changed:
                raise Problem("revision_conflict", "这些权限已更新，请重新发起请求。")

        revision += 1
        snapshot["decision"] = decision
        db.execute(
            "INSERT OR REPLACE INTO policies VALUES (?,?,?,?)",
            (cid, project, revision, json.dumps(policy)),
        )
        db.execute(
            "UPDATE approvals SET status='approved',revision=?,snapshot=? WHERE id=?",
            (revision, json.dumps(snapshot), aid),
        )
        self.event(
            db, aid, cid, project, "policy.save", "succeeded",
            f"已将 {', '.join(changed)} 设为允许，版本 {revision}。",
        )
        self.event(
            db, aid, cid, project, row["action"], "approved",
            "已允许全部并更新项目策略。" if decision == "allow_all" else "已加入同类放行。",
        )
        self.stale_approvals(db, cid, project, keep=aid)

    @staticmethod
    def start_tool_call(db, instance, project, action, summary=None, *, chat_path=None, cid=None):
        call_id = uuid.uuid4().hex
        if cid:
            Store.touch_link(db, cid)
        db.execute(
            "INSERT INTO active_tool_calls(instance,id,project,action,started,summary,chat_path,cid) VALUES (?,?,?,?,?,?,?,?)",
            (instance, call_id, project, action, time.time(), summary, chat_path, cid),
        )
        return call_id

    def bind_local_job(self, instance, call_id, approval_id, cid):
        with self.tx() as db:
            db.execute("INSERT INTO local_job_controls(instance,id,approval_id,cid) VALUES (?,?,?,?)",
                       (instance, call_id, approval_id, cid))

    def requested_stops(self, instance):
        with closing(sqlite3.connect(self.path)) as db:
            return {row[0] for row in db.execute(
                "SELECT id FROM local_job_controls WHERE instance=? AND requested=1 AND outcome IS NULL",
                (instance,),
            )}

    def stop_call(self, instance, call_id):
        if not isinstance(call_id, str) or len(call_id) != 32:
            raise Problem("invalid_request", "Invalid call ID.")
        with self.tx() as db:
            # Keep completed acknowledgements briefly for concurrent native callers.
            db.execute("DELETE FROM local_job_controls WHERE finished<?",
                       (time.time() - 60,))
            changed = db.execute(
                "UPDATE local_job_controls SET requested=1 WHERE instance=? AND id=? AND outcome IS NULL",
                (instance, call_id),
            ).rowcount
            if not changed:
                raise Problem("not_found", "This call is no longer stoppable.")
        deadline = time.monotonic() + 8
        with closing(sqlite3.connect(self.path)) as db:
            while time.monotonic() < deadline:
                row = db.execute("SELECT outcome FROM local_job_controls WHERE instance=? AND id=?",
                                 (instance, call_id)).fetchone()
                if row is None or row[0] is not None:
                    if row and row[0] == "interrupted":
                        return {"id": call_id, "stopped": True, "status": "interrupted"}
                    raise Problem("already_finished", "The job has already finished.")
                time.sleep(.04)
        raise Problem("stop_pending", "Stop requested; refresh to see the final state.")

    def finish_tool_call(self, instance, call_id, status, *, background=False):
        with self.tx() as db:
            row = db.execute(
                "SELECT project,action,summary,chat_path,cid FROM active_tool_calls WHERE instance=? AND id=?",
                (instance, call_id),
            ).fetchone()
            if row is not None:
                if background:
                    job = db.execute("SELECT approval_id,cid FROM local_job_controls WHERE instance=? AND id=?",
                                     (instance, call_id)).fetchone()
                    if job:
                        if job["approval_id"] and status == "interrupted":
                            # The earlier success receipt only returned a background job ID.
                            db.execute("UPDATE approvals SET status=?,result=NULL WHERE id=? AND status='succeeded'",
                                       (status, job["approval_id"]))
                        self.event(db, job["approval_id"], job["cid"], row["project"], row["action"],
                                   status, f"{row['action']} · {status}", est_tokens=0, chat_path=row["chat_path"])
                db.execute("DELETE FROM active_tool_calls WHERE instance=? AND id=?", (instance, call_id))
                db.execute("DELETE FROM local_job_controls WHERE instance=? AND id=? AND requested=0",
                           (instance, call_id))
                db.execute("UPDATE local_job_controls SET outcome=?,finished=? WHERE instance=? AND id=?",
                           (status, time.time(), instance, call_id))
                db.execute(
                    "INSERT OR REPLACE INTO last_tool_calls"
                    "(instance,id,project,action,status,finished,summary,chat_path,cid) VALUES (?,?,?,?,?,?,?,?,?)",
                    (instance, call_id, row["project"], row["action"], status, time.time(), row["summary"], row["chat_path"], row["cid"]),
                )

    def dashboard(self, instance):
        with self.current_view() as db:
            last = db.execute("SELECT * FROM last_tool_calls WHERE instance=?", (instance,)).fetchone()
            return {
                "activitySeq": db.execute("SELECT max(seq) FROM activity").fetchone()[0] or 0,
                "activeCalls": [
                    {
                        "id": row["id"], "action": row["action"], "projectId": row["project"],
                        "startedAt": stamp(row["started"]),
                        **({"summary": row["summary"]} if row["summary"] else {}),
                        "sessionPath": row["chat_path"], "connectionId": row["cid"],
                        "source": row["label"] or row["cid"] or "",
                        **({"stoppable": True} if row["stoppable"] else {}),
                        **({"approvalId": row["approval_id"]} if row["approval_id"] else {}),
                    }
                    for row in db.execute(
                        "SELECT a.*, c.label, j.id IS NOT NULL AS stoppable, j.approval_id FROM active_tool_calls a "
                        "LEFT JOIN local_job_controls j USING(instance,id) LEFT JOIN connections c ON c.id=a.cid "
                        "WHERE a.instance=? ORDER BY a.started DESC,a.id",
                        (instance,),
                    )
                ],
                "lastToolCall": {
                    "connectionId": last["cid"],
                    "id": last["id"], "action": last["action"], "projectId": last["project"],
                    "status": last["status"], "createdAt": stamp(last["finished"]),
                    **({"summary": last["summary"]} if last["summary"] else {}),
                    **({"sessionPath": last["chat_path"]} if last["chat_path"] else {}),
                } if last is not None else None,
                "connections": [
                    {"id": r["id"], "label": r["label"], "revocable": bool(r["revocable"]),
                     "createdAt": stamp(r["created_at"]) if r["created_at"] else None,
                     "lastSeenAt": stamp(r["last_seen"]) if r["last_seen"] else None,
                     "policyCount": r["policy_count"]}
                    for r in db.execute(
                        """SELECT c.*, (SELECT count(*) FROM policies WHERE cid=c.id) AS policy_count
                           FROM connections c JOIN current_links l ON c.id=l.cid
                           WHERE l.instance=? ORDER BY coalesce(last_seen,created_at,0) DESC,label,id""",
                        (instance,),
                    )
                ],
                "policies": [
                    {
                        "projectId": r["project"],
                        "policy": json.loads(r["data"]),
                        "revision": r["revision"],
                    }
                    for r in db.execute(
                        "SELECT * FROM policies WHERE cid IN (SELECT cid FROM current_links WHERE instance=?)", (instance,)
                    )
                ],
                "pendingCount": db.execute(
                    "SELECT count(*) FROM approvals WHERE status='pending'"
                ).fetchone()[0],
            }

    def approvals(self, cursor=None):
        bound = self.cursor_bound(cursor)
        items, size, last = [], 0, None
        with self.current_view() as db:
            rows = db.execute(
                """WITH recent AS (
                SELECT rowid AS seq,id,cid,project,action,targets,diff,impact,created,expires,status,
                       json_extract(snapshot,'$.replyNotice') AS reply_notice,
                       json_extract(snapshot,'$.allowOptions') AS allow_options,
                       json_extract(snapshot,'$.operations') AS operations,
                       CASE WHEN action='run_command' THEN args END AS args FROM approvals
                ORDER BY (status IN ('pending','approved','running')) DESC,created DESC LIMIT 80)
                SELECT r.*,c.label FROM recent r JOIN connections c ON c.id=r.cid
                WHERE r.seq<? ORDER BY r.seq DESC""",
                (bound,),
            )
            for row in rows:
                item = self.item(row)
                size += len(json.dumps(item))
                if size > 800_000 and items:
                    return {"items": items, "nextCursor": last}
                items.append(item)
                last = str(row["seq"])
        return {"items": items, "nextCursor": None}

    @staticmethod
    def cursor_bound(cursor):
        if cursor is not None and (
            not isinstance(cursor, str)
            or not cursor.isascii()
            or not cursor.isdigit()
            or len(cursor) > 18
        ):
            raise Problem("invalid_cursor", "Invalid cursor.")
        return int(cursor) if cursor else 2**63 - 1

    def activity(self, cursor, chat_path=None, since=None, *, session_path="", connection_id="",
                 project_id="", keyword="", record_totals=False):
        # chat_path/since control legacy context estimates, never record membership.
        conditions, values = [], []
        for column, value in (("chat_path", session_path), ("cid", connection_id), ("project", project_id)):
            if value:
                conditions.append(f"a.{column}=?")
                values.append(value)
        if keyword.strip():
            conditions.append("contains_text(a.action,a.summary,a.project,a.chat_path,a.cid,c.label,a.log)")
        where = " AND ".join(conditions) or "1"
        source = " FROM activity a LEFT JOIN connections c ON c.id=a.cid WHERE " + where
        bound = self.cursor_bound(cursor)
        with closing(sqlite3.connect(self.path, timeout=5)) as db:
            db.row_factory = sqlite3.Row
            db.execute("BEGIN")
            if keyword.strip():
                query = keyword.strip().lower()
                db.create_function("contains_text", 7, lambda *cols: any(query in str(v or "").lower() for v in cols))
            rows = db.execute("SELECT a.*,c.label" + source + " AND a.seq<? ORDER BY a.seq DESC LIMIT 31",
                              (*values, bound)).fetchall()
            group = None
            if record_totals:
                group = dict(db.execute("SELECT count(*) AS count, coalesce(sum(a.est_tokens),0) AS tokens" +
                                        source, values).fetchone())
            totals = None
            if chat_path is not None:
                if not isinstance(chat_path, str) or not re.fullmatch(
                    r"/(?:u/\d+/)?(?:app|gem/[\w-]{1,80})/[\w-]{1,160}", chat_path
                ):
                    raise ValueError("Invalid chat path")
                if type(since) is not int or not 0 < since < 2**53:
                    raise ValueError("Invalid start time")
                totals = dict(db.execute(
                    """SELECT count(*) AS calls, coalesce(sum(coalesce(est_tokens,850)),0) AS tokens,
                              count(est_tokens) AS estimated FROM activity
                       WHERE (chat_path=? OR (chat_path IS NULL AND created>=?))
                         AND action NOT IN ('policy.save','policy_save')
                         AND (est_tokens > 0 OR (est_tokens IS NULL AND status='succeeded'))""",
                    (chat_path, since / 1000),
                ).fetchone())
        return {
            **({"recordTotals": group} if group is not None else {}),
            **({"contextTotals": totals} if totals is not None else {}),
            "items": [
                {
                    "id": str(r["seq"]),
                    "approvalId": r["aid"],
                    "connectionId": r["cid"],
                    "source": r["label"] or r["cid"] or "",
                    "projectId": r["project"],
                    "action": r["action"],
                    "status": r["status"],
                    "createdAt": stamp(r["created"]),
                    "summary": r["summary"],
                    "log": r["log"],
                    "estTokens": r["est_tokens"],
                    "sessionPath": r["chat_path"],
                }
                for r in rows[:30]
            ],
            "nextCursor": str(rows[29]["seq"]) if len(rows) > 30 else None,
        }

    def has_plugin_grant(self, instance, keys=("machine", "machine_ops"), modes=("allow", "ask")):
        """判断当前实例是否存在至少一条活跃连接允许或询问指定全机插件权限。"""
        key_set = set(keys)
        mode_set = set(modes)
        with self.read_tx() as db:
            rows = db.execute(
                "SELECT p.data FROM policies p "
                "JOIN current_links l ON l.cid=p.cid "
                "WHERE l.instance=?",
                (instance,),
            ).fetchall()
        for row in rows:
            plugin_modes = json.loads(row["data"]).get("plugins") or {}
            if any(plugin_modes.get(key) in mode_set for key in key_set):
                return True
        return False
