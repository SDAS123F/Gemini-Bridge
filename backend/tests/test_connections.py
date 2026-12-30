"""Connection identity, migration and single-grant revocation."""
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from gemini_bridge import native_host
from gemini_bridge.control_store import Store, KEYS
from gemini_bridge.owner_auth import OwnerAuth
from gemini_bridge.permission_engine import Permissions


class Connections(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.instance = "https://bridge.example.invalid"
        self.path = self.root / "control.sqlite3"
        self.owner = self.root / "owner.sqlite3"

    def test_migration_activity_order_and_approval_denial(self):
        old, new = "link-" + "a"*24 + "12255919", "link-" + "b"*24 + "801884cb"
        labels = {k: "Gemini · " + k[-8:] for k in (old, new)}
        db = sqlite3.connect(self.path)
        with db:
            db.execute("CREATE TABLE connections(id TEXT PRIMARY KEY,label TEXT NOT NULL)")
            db.executemany("INSERT INTO connections VALUES (?,?)", labels.items())
        db.close()
        store = Store(self.path)
        store.sync_links(self.instance, labels, {old: 100, new: 200})
        self.assertEqual(store.dashboard(self.instance)["connections"][0]["id"], new)
        with store.tx() as db:
            job = store.start_tool_call(db, self.instance, "demo", "read_file", cid=old)
        store.finish_tool_call(self.instance, job, "succeeded")
        self.assertEqual(store.dashboard(self.instance)["connections"][0]["id"], old)
        with store.tx() as db:
            aid = store.enqueue(db, self.instance, new, "demo", "write_file", [], "write", "", {}, {}, 0)
        store.decide(aid, "deny")
        store.sync_links(self.instance, labels, {old: 100, new: 200})
        dash = Store(self.path).dashboard(self.instance)
        self.assertEqual(dash["connections"][0]["id"], new)
        self.assertTrue(dash["connections"][0]["lastSeenAt"])
        self.assertEqual((dash["lastToolCall"]["connectionId"], dash["lastToolCall"]["status"]), (new, "denied"))

    def test_legacy_owner_grant_migration_and_non_oauth_link(self):
        import time
        import secrets

        db = sqlite3.connect(self.owner)
        key = secrets.token_hex(32)
        with db:
            db.execute("""CREATE TABLE records(kind TEXT,k TEXT,client TEXT,expiry INTEGER,data TEXT,
                       PRIMARY KEY(kind,k))""")
            db.execute("INSERT INTO records VALUES (?,?,?,?,?)", ("refresh", key, "client",
                       int(time.time()) + 3600, json.dumps({"resource": self.instance + "/mcp"})))
        db.close()
        secret_link = "link-" + secrets.token_hex(16)
        auth = OwnerAuth(self.owner, self.instance, "", extra_connections={secret_link: "Local"})
        store = Store(self.path)
        store.sync_links(self.instance, auth.connections())
        rows = {c["id"]: c for c in store.dashboard(self.instance)["connections"]}
        self.assertTrue(rows[auth.connection_id(key)]["revocable"])
        self.assertFalse(rows[secret_link]["revocable"])
        self.assertFalse(self.send(connectionId=secret_link, confirmed=True)["ok"])
        self.assertEqual(len(auth.connections()), 2)

    def pair(self):
        self.auth = OwnerAuth(self.owner, self.instance, "")
        with self.auth.tx() as db:
            self.one = self.auth.issue(db, "same-client")
            self.two = self.auth.issue(db, "same-client")
        before = self.auth.connections().issued
        with self.auth.tx() as db:
            self.auth.issue(db, "same-client", self.one.refresh_token)
        self.assertEqual(before, self.auth.connections().issued)
        self.store = Store(self.path)
        self.links = self.auth.connections()
        self.issued = self.links.issued
        self.store.sync_links(self.instance, self.links, self.issued)
        return sorted(self.links, key=self.issued.get)

    def send(self, **data):
        with patch.object(native_host, "health", return_value=(self.instance, {})):
            return native_host.dispatch(dict(v=1, op="connections.revoke", **data), self.root)

    async def test_revoke_one_grant_and_reject_stale_sync(self):
        old, new = self.pair()
        for cid, mode in ((old, "deny"), (new, "allow")):
            policy = dict(dict.fromkeys(KEYS, "deny"), connectionId=cid, tasks={}, plugins={}, read=mode)
            self.store.save("demo", policy, 0, {"demo": {"tasks": {}}}, set())
        dash = self.store.dashboard(self.instance)
        self.assertEqual(dash["connections"][0]["id"], new)
        self.assertTrue(all(c["policyCount"] == 1 for c in dash["connections"]))
        for token in (self.one, self.two):
            self.assertNotIn(token.refresh_token, json.dumps(dash))
            self.assertNotIn(token.access_token, json.dumps(dash))
        with self.store.tx() as db:
            self.assertEqual(self.store.policy(db, old, "demo")[1]["read"], "deny")
            aid = self.store.enqueue(db, self.instance, old, "demo", "write_file", [], "write", "", {}, {}, 1)
        self.store.chat_ticket(self.instance, old, "/app/chat")
        self.assertTrue(self.send(connectionId=old, confirmed=True)["ok"])
        self.assertEqual(list(self.auth.connections()), [new])
        self.assertIsNone(await self.auth.load_access_token(self.one.access_token))
        self.assertIsNotNone(await self.auth.load_access_token(self.two.access_token))
        self.assertEqual(self.send(connectionId=old, confirmed=True)["error"]["code"], "unknown_connection")
        self.store.sync_links(self.instance, self.links, self.issued)
        with self.store.read_tx() as db:
            self.assertEqual([r[0] for r in db.execute("SELECT cid FROM current_links")], [new])
            self.assertFalse(db.execute("SELECT 1 FROM chat_sessions WHERE cid=?", (old,)).fetchone())
            self.assertEqual(db.execute("SELECT status FROM approvals WHERE id=?", (aid,)).fetchone()[0], "stale")
            self.assertEqual(self.store.policy(db, old, "demo")[0], 1)
        dash = self.store.dashboard(self.instance)
        self.assertEqual([c["id"] for c in dash["connections"]], [new])
        self.assertEqual([p["policy"]["read"] for p in dash["policies"]], ["allow"])
        engine = object.__new__(Permissions)
        engine.instance, engine.auth, engine.store, engine.links = self.instance, self.auth, self.store, self.links
        with self.assertRaisesRegex(PermissionError, "revoked"):
            await engine.call(old, "read_file", {})
        with self.assertRaisesRegex(PermissionError, "revoked"):
            await engine._wait_for_approval(old, aid, 1)
        with self.assertRaisesRegex(PermissionError, "revoked"):
            engine.status(old, aid)
        engine.identity(new)

    def test_revoke_validation_and_atomic_rollback(self):
        old, new = self.pair()
        for cid in (None, True, 1, [], "link-short", old + " ", old.upper()):
            self.assertEqual(self.send(connectionId=cid, confirmed=True)["error"]["code"], "invalid_request")
        for value in (False, 1, "true", None):
            self.assertFalse(self.send(connectionId=old, confirmed=value)["ok"])
        self.assertFalse(self.send(connectionId=old)["ok"])
        self.assertFalse(self.send(connectionId=old, confirmed=True, extra=1)["ok"])
        with self.store.tx() as db:
            db.execute("""CREATE TRIGGER fail BEFORE DELETE ON current_links
                       BEGIN SELECT RAISE(ABORT,'test rollback'); END""")
        self.assertFalse(self.send(connectionId=old, confirmed=True)["ok"])
        self.assertEqual(set(self.auth.connections()), {old, new})
        self.assertEqual(len(self.store.dashboard(self.instance)["connections"]), 2)
