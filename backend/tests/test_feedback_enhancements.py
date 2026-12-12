"""Regression tests for community feedback enhancements (estTokens, per-chat isolation, session-ticket toggle)."""
from __future__ import annotations

import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from mcp import types

from gemini_bridge import native_host, permission_engine, settings
from gemini_bridge.control_store import Store


class FeedbackEnhancementsTests(unittest.TestCase):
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
                {"projects": {}, "default": None, "plugins": [], "capabilities": {"sessionTickets": True, "sessionModes": True}},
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


if __name__ == "__main__":
    unittest.main()
