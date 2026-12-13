"""Tests for native desktop alert popup, sound WAV generation, and Native Host dispatch."""
from __future__ import annotations

import json
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from gemini_bridge import desktop_alert, native_host


class DesktopAlertTests(unittest.TestCase):
    def test_build_chime_wav_valid_riff(self) -> None:
        normal = desktop_alert.build_chime_wav("normal")
        high = desktop_alert.build_chime_wav("high")
        self.assertTrue(normal.startswith(b"RIFF"))
        self.assertIn(b"WAVE", normal[:16])
        self.assertGreater(len(high), len(normal))

    def test_trigger_clear_and_consume_focus_lifecycle(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            spawned: list[list[str]] = []
            with mock.patch.object(desktop_alert, "_spawn_helper", side_effect=lambda a: spawned.append(a) or True):
                with mock.patch.object(sys, "platform", "win32"):
                    res = desktop_alert.trigger_desktop_alert(
                        root,
                        title="测试审批",
                        message="写入桌面测试文件",
                        level="high",
                        sound=True,
                        duration=10,
                    )
            self.assertTrue(res["shown"])
            token = res["token"]
            self.assertTrue(token)
            self.assertEqual(len(spawned), 1)
            state_data = json.loads((root / desktop_alert.STATE_FILE).read_text(encoding="utf-8"))
            self.assertEqual(state_data["token"], token)
            self.assertEqual(state_data["level"], "high")
            self.assertTrue(state_data["sound"])
            self.assertFalse(state_data["dismiss"])

            # Simulate user clicking "切回 Gemini"
            (root / desktop_alert.FOCUS_FILE).write_text(
                json.dumps({"token": token, "at": time.time()}),
                encoding="utf-8",
            )
            mismatch = desktop_alert.consume_focus_request(root, expected_token="wrong_token")
            self.assertFalse(mismatch["focus"])
            matched = desktop_alert.consume_focus_request(root, expected_token=token)
            self.assertTrue(matched["focus"])
            # Consumed once -> second read is False
            again = desktop_alert.consume_focus_request(root, expected_token=token)
            self.assertFalse(again["focus"])

            # Clear sets dismiss=True and invalidates token
            cleared = desktop_alert.clear_desktop_alert(root)
            self.assertTrue(cleared["cleared"])
            after = json.loads((root / desktop_alert.STATE_FILE).read_text(encoding="utf-8"))
            self.assertTrue(after["dismiss"])
            self.assertNotEqual(after["token"], token)

    def test_native_host_dispatch_ui_alert_ops(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with mock.patch.object(desktop_alert, "_spawn_helper", return_value=True):
                with mock.patch.object(sys, "platform", "win32"):
                    r1 = native_host.dispatch(
                        {
                            "v": 1,
                            "op": "ui.desktop_alert",
                            "title": "等待授权",
                            "message": "允许 machine_write 吗",
                            "level": "normal",
                            "sound": True,
                            "duration": 12,
                        },
                        directory=root,
                    )
                    self.assertTrue(r1["ok"])
                    self.assertTrue(r1["data"]["shown"])

                    r_bad = native_host.dispatch(
                        {
                            "v": 1,
                            "op": "ui.desktop_alert",
                            "title": "bad",
                            "message": "bad",
                            "level": "evil",
                        },
                        directory=root,
                    )
                    self.assertFalse(r_bad["ok"])
                    self.assertEqual(r_bad["error"]["code"], "invalid_request")

                    r_snd = native_host.dispatch(
                        {"v": 1, "op": "ui.alert_sound", "level": "high"},
                        directory=root,
                    )
                    self.assertTrue(r_snd["ok"])
                    self.assertTrue(r_snd["data"]["played"])

                    r_clr = native_host.dispatch({"v": 1, "op": "ui.desktop_alert_clear"}, directory=root)
                    self.assertTrue(r_clr["ok"])
                    self.assertTrue(r_clr["data"]["cleared"])

                    # Volume validation and muted chime
                    r_vol = native_host.dispatch(
                        {"v": 1, "op": "ui.alert_sound", "level": "normal", "volume": 0},
                        directory=root,
                    )
                    self.assertTrue(r_vol["ok"])
                    self.assertTrue(r_vol["data"].get("muted"))
                    r_bad_vol = native_host.dispatch(
                        {"v": 1, "op": "ui.alert_sound", "level": "normal", "volume": 150},
                        directory=root,
                    )
                    self.assertFalse(r_bad_vol["ok"])

                    # Chunked cookie sync begin -> chunk -> commit -> status -> clear
                    bid = "batch_test_1"
                    self.assertTrue(native_host.dispatch({"v": 1, "op": "ui.browser_cookies_sync", "phase": "begin", "batchId": bid}, directory=root)["ok"])
                    r_ck = native_host.dispatch(
                        {
                            "v": 1,
                            "op": "ui.browser_cookies_sync",
                            "phase": "chunk",
                            "batchId": bid,
                            "cookies": [
                                {"name": "sid", "value": "abc123", "domain": ".example.com", "path": "/", "secure": True, "sameSite": "no_restriction"},
                                {"name": "SAPISID", "value": "should_skip_google", "domain": ".google.com", "path": "/", "secure": True},
                                {"name": "", "value": "skip", "domain": ".example.com"},
                            ],
                        },
                        directory=root,
                    )
                    self.assertTrue(r_ck["ok"])
                    self.assertEqual(r_ck["data"]["accepted"], 1)
                    r_cm = native_host.dispatch({"v": 1, "op": "ui.browser_cookies_sync", "phase": "commit", "batchId": bid}, directory=root)
                    self.assertTrue(r_cm["ok"])
                    self.assertEqual(r_cm["data"]["count"], 1)
                    r_st = native_host.dispatch({"v": 1, "op": "ui.browser_cookies_sync", "phase": "status"}, directory=root)
                    self.assertTrue(r_st["data"]["hasSynced"])
                    self.assertEqual(r_st["data"]["count"], 1)
                    r_cl = native_host.dispatch({"v": 1, "op": "ui.browser_cookies_sync", "phase": "clear"}, directory=root)
                    self.assertTrue(r_cl["data"]["cleared"])
                    self.assertTrue((root / "browser-profile" / native_host.COOKIE_CLEAR_MARKER).is_file())


if __name__ == "__main__":
    unittest.main()
