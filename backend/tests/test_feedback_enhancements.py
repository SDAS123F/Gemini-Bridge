"""Regression tests for community feedback enhancements (estTokens, per-chat isolation, session-ticket toggle)."""
from __future__ import annotations

import os
import uuid
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from mcp import types

from gemini_bridge import native_host, permission_engine, settings
from gemini_bridge.control_store import Store


class FeedbackEnhancementsTests(unittest.TestCase):
    def test_sampling_shapes_and_duplicate_structured_content(self):
        estimate = permission_engine.estimate_result_tokens
        text = "ab测试" * 100000
        blocks = [{"type": "text", "text": text}]
        for result in (text, blocks, (blocks, {"text": text}), {"content": blocks, "structuredContent": {"text": text}}):
            self.assertEqual(estimate(result), 200060)
        self.assertEqual(estimate("a" * 2000000), 500000)
        self.assertAlmostEqual(estimate({"structuredContent": {"text": text}}), 200060, delta=1000)
        self.assertEqual(estimate({"content": [{"type": "image"}]}), 320)

    def test_totals_across_pages_and_bound_draft(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "state.db")
            store.sync_links("local", {"c": "test"})
            draft = "draft:" + str(uuid.uuid4())
            ticket = store.chat_ticket("local", "c", draft)["sessionToken"]
            with store.tx() as db:
                for _ in range(65):
                    store.event(db, None, "c", "p", "read", "succeeded", "", est_tokens=10, chat_path=draft)
                store.event(db, None, "c", "p", "read", "succeeded", "", est_tokens=999, chat_path="/app/B")
                store.event(db, None, "c", "p", "read", "pending", "")
                store.event(db, None, "c", "p", "read", "succeeded", "")
            store.chat_ticket("local", "c", "/app/A", ticket)
            page = store.activity(None, "/app/A", 1)
            self.assertEqual(len(page["items"]), 30)
            self.assertEqual(page["contextTotals"], {"tokens": 1500, "calls": 66, "estimated": 65})
            self.assertEqual(store.activity(None, "/app/A", 2**52)["contextTotals"]["tokens"], 650)
            self.assertEqual(store.dashboard("local")["activitySeq"], 68)
            with store.tx() as db:
                job = store.start_tool_call(db, "local", "p", "run_command", chat_path="/app/A")
            store.bind_local_job("local", job, None, "c")
            store.finish_tool_call("local", job, "succeeded", background=True)
            self.assertEqual(store.activity(None, "/app/A", 1)["contextTotals"], page["contextTotals"])
            gem_page = store.activity(None, "/gem/my_gem/chat_1", 1)
            self.assertEqual(gem_page["contextTotals"]["calls"], 1)
            with self.assertRaises(ValueError):
                store.activity(None, "/gem/only_gem", 1)

    def test_preferences_precedence_lock_and_legacy_capability(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ, GEMINI_BRIDGE_DISABLE_SESSION_TICKETS="1"):
            base = Path(tmp)
            (base / settings.PREFERENCES_FILENAME).write_text("{")
            self.assertTrue(settings.session_tickets_disabled(base))
            caps, disabled = native_host._ticket_capabilities(base, {"sessionTicketsDefaultDisabled": False})
            self.assertFalse(disabled)
            settings.write_preferences({"other": 1}, base)
            with settings.state_lock(base / "preferences"), self.assertRaises(settings.StateBusy):
                settings.write_preferences({"other": 2}, base)
            settings.write_preferences({"disableSessionTickets": False}, base)
            self.assertEqual(settings.read_preferences(base)["other"], 1)
            self.assertFalse(settings.session_tickets_disabled(base))
            caps, _ = native_host._ticket_capabilities(base, {"sessionTickets": False})
            self.assertFalse(caps["sessionTickets"])
            self.assertFalse(caps["sessionTicketsToggle"])

    def test_estimate_result_tokens_handles_large_text_and_images(self):
        big_cn = "这是一段用于长篇写作测试的中文正文内容。" * 1000  # ~20000 CJK chars -> ~14400 tokens
        res = types.CallToolResult(
            content=[
                types.TextContent(type="text", text=big_cn),
                types.ImageContent(type="image", data="AAAA", mimeType="image/png"),
            ]
        )
        est = permission_engine.estimate_result_tokens(res)
        self.assertGreater(est, 14000)
        self.assertLess(est, 20000)
        self.assertEqual(permission_engine.estimate_result_tokens(None), 0)

    def test_describe_keeps_failure_stderr_and_omits_success_stdout(self):
        ok_res = types.CallToolResult(
            content=[types.TextContent(type="text", text="secret file content")],
            structuredContent={"exit_code": 0, "stdout": "secret file content"},
        )
        self.assertEqual(permission_engine.Permissions.describe(ok_res), ("succeeded", None))

        err_res = types.CallToolResult(
            content=[types.TextContent(type="text", text="boom")],
            structuredContent={"exit_code": 1, "stderr": "SyntaxError: bad line"},
        )
        self.assertEqual(permission_engine.Permissions.describe(err_res), ("failed", "SyntaxError: bad line"))

    def test_activity_persists_est_tokens_and_session_path_and_migrates_legacy_db(self):
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "control.sqlite3"
            # 先构造不含 est_tokens/chat_path 列的旧版库，验证平滑迁移
            conn = sqlite3.connect(db_path)
            conn.executescript(
                """
                CREATE TABLE connections(id TEXT PRIMARY KEY, label TEXT NOT NULL);
                CREATE TABLE activity(
                    seq INTEGER PRIMARY KEY AUTOINCREMENT, aid TEXT, cid TEXT, project TEXT,
                    action TEXT, status TEXT, created REAL, summary TEXT, log TEXT);
                INSERT INTO connections(id, label) VALUES ('c1', 'Gemini Web');
                INSERT INTO activity(aid, cid, project, action, status, created, summary, log)
                    VALUES (NULL, 'c1', 'demo', 'read_file', 'succeeded', 1700000000.0, 'legacy row', NULL);
                """
            )
            conn.commit()
            conn.close()

            store = Store(db_path)
            with store.tx() as db:
                store.event(
                    db, None, "c1", "demo", "machine_read", "succeeded", "big doc",
                    est_tokens=18500, chat_path="/app/chat-a",
                )
            feed = store.activity(None)["items"]
            self.assertEqual(len(feed), 2)
            newest, legacy = feed[0], feed[1]
            self.assertEqual(newest["estTokens"], 18500)
            self.assertEqual(newest["sessionPath"], "/app/chat-a")
            self.assertIsNone(legacy["estTokens"])
            self.assertIsNone(legacy["sessionPath"])

    def test_native_settings_set_persists_and_toggles_session_tickets(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            store = Store(d / "control.sqlite3", note_instance="https://demo.example")
            store.register_catalog(
                "https://demo.example",
                {"projects": {}, "default": None, "plugins": [], "capabilities": {"sessionTickets": True, "sessionModes": True, "sessionTicketsToggle": True}},
                {},
            )
            with mock.patch.object(native_host, "health", return_value=("https://demo.example", {"port": 47645, "origin": "https://demo.example"})):
                # 1. 默认开启会话编号（关闭开关为 False）
                d0 = native_host.dispatch({"v": 1, "op": "dashboard.get"}, directory=d)
                self.assertTrue(d0["ok"])
                self.assertTrue(d0["data"]["capabilities"]["sessionTickets"])
                self.assertTrue(d0["data"]["capabilities"]["sessionTicketsToggle"])
                self.assertFalse(d0["data"]["preferences"]["disableSessionTickets"])

                # 2. 通过 UI 开关关闭会话编号 -> 持久化到 preferences.json 且立即可见
                s1 = native_host.dispatch({"v": 1, "op": "settings.set", "disableSessionTickets": True}, directory=d)
                self.assertTrue(s1["ok"])
                self.assertTrue(s1["data"]["disableSessionTickets"])
                self.assertTrue(settings.session_tickets_disabled(d))

                d1 = native_host.dispatch({"v": 1, "op": "dashboard.get"}, directory=d)
                self.assertFalse(d1["data"]["capabilities"]["sessionTickets"])
                self.assertTrue(d1["data"]["preferences"]["disableSessionTickets"])

                # 3. 非布尔参数必须拒绝
                bad = native_host.dispatch({"v": 1, "op": "settings.set", "disableSessionTickets": "yes"}, directory=d)
                self.assertFalse(bad["ok"])
                self.assertEqual(bad["error"]["code"], "invalid_request")

                # 4. 重新开启会话编号 -> 恢复生效
                s2 = native_host.dispatch({"v": 1, "op": "settings.set", "disableSessionTickets": False}, directory=d)
                self.assertTrue(s2["ok"])
                self.assertFalse(settings.session_tickets_disabled(d))
                self.assertFalse(s2["data"]["requiresRestart"])

    def test_native_settings_set_works_offline_and_flags_legacy_restart(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            # 1. 服务离线（cli app 尚未点击启动）也能直接看到开关并持久化保存
            with mock.patch.object(native_host, "health", return_value=(None, {"port": 47645})):
                d_off = native_host.dispatch({"v": 1, "op": "dashboard.get"}, directory=d)
                self.assertTrue(d_off["ok"])
                self.assertTrue(d_off["data"]["capabilities"]["preferencesToggle"])
                self.assertFalse(d_off["data"]["preferences"]["disableSessionTickets"])

                s_off = native_host.dispatch({"v": 1, "op": "settings.set", "disableSessionTickets": True}, directory=d)
                self.assertTrue(s_off["ok"])
                self.assertTrue(s_off["data"]["disableSessionTickets"])
                self.assertTrue(s_off["data"]["serviceOffline"])
                self.assertFalse(s_off["data"]["requiresRestart"])
                self.assertTrue(settings.session_tickets_disabled(d))

                d_off2 = native_host.dispatch({"v": 1, "op": "dashboard.get"}, directory=d)
                self.assertTrue(d_off2["data"]["preferences"]["disableSessionTickets"])

            # 2. 旧版运行中服务（catalog 无 sessionTicketsToggle）同样允许保存并提示重启生效
            store = Store(d / "control.sqlite3", note_instance="https://legacy.example")
            store.register_catalog(
                "https://legacy.example",
                {"projects": {}, "default": None, "plugins": [], "capabilities": {"sessionTickets": True}},
                {},
            )
            with mock.patch.object(native_host, "health", return_value=("https://legacy.example", {"port": 47645, "origin": "https://legacy.example"})):
                s_leg = native_host.dispatch({"v": 1, "op": "settings.set", "disableSessionTickets": False}, directory=d)
                self.assertTrue(s_leg["ok"])
                self.assertFalse(s_leg["data"]["disableSessionTickets"])
                self.assertTrue(s_leg["data"]["requiresRestart"])
                self.assertFalse(s_leg["data"]["serviceOffline"])
                self.assertFalse(settings.session_tickets_disabled(d))


if __name__ == "__main__":
    unittest.main()
