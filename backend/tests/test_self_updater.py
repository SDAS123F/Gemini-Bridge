"""Tests for SDAS123F-Plus exclusive update checker and safe self-updater."""
from __future__ import annotations

import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from gemini_bridge import native_host, self_updater
from gemini_bridge.control_store import Store
from gemini_bridge.settings import write_json


class SelfUpdaterTests(unittest.TestCase):
    def test_plus_version_comparison_orders_enhanced_tags_above_base(self):
        self.assertEqual(self_updater.compare_plus_versions("0.1.6-plus.1", "0.1.6"), 1)
        self.assertEqual(self_updater.compare_plus_versions("v0.1.6-plus.2", "0.1.6-plus.1"), 1)
        self.assertEqual(self_updater.compare_plus_versions("0.1.7", "0.1.6-plus.9"), 1)
        self.assertEqual(self_updater.compare_plus_versions("0.1.6-rc1", "0.1.6"), -1)
        self.assertEqual(self_updater.compare_plus_versions("v0.1.6-plus.1", "0.1.6-plus.1"), 0)

    def test_mixed_version_and_bad_cache(self):
        self.assertLess(self_updater.compare_plus_versions("1-plus.2", "1-plus.beta"), 0)
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            for data in ("[", "[]", '{"checkedAt":"bad"}'):
                (directory / "update-cache.json").write_text(data, encoding="utf8")
                result = self_updater.check_plus_update(directory, fetcher=lambda: {"tag_name": "v1.2.3"})
                self.assertEqual(result["latestVersion"], "1.2.3")

    def test_check_update_rejects_upstream_and_uses_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp)
            # 拒绝任何伪装成原版 Sword-New-New 的返回
            with self.assertRaisesRegex(ValueError, "SDAS123F"):
                self_updater.check_plus_update(
                    state_dir,
                    force=True,
                    fetcher=lambda: {
                        "tag_name": "v9.9.9",
                        "html_url": "https://github.com/Sword-New-New/Gemini-Bridge/releases/tag/v9.9.9",
                    },
                )

            calls = 0

            def fake_fetch():
                nonlocal calls
                calls += 1
                return {
                    "tag_name": "v0.1.6-plus.99",
                    "name": "Plus 99",
                    "html_url": "https://github.com/SDAS123F/Gemini-Bridge/releases/tag/v0.1.6-plus.99",
                    "assets": [
                        {
                            "name": "Gemini-Bridge-Antigravity-v0.1.6-plus.99.zip",
                            "browser_download_url": "https://github.com/SDAS123F/Gemini-Bridge/releases/download/v0.1.6-plus.99/pkg.zip",
                        }
                    ],
                }

            res1 = self_updater.check_plus_update(state_dir, force=True, fetcher=fake_fetch)
            self.assertTrue(res1["ok"])
            self.assertTrue(res1["hasUpdate"])
            self.assertEqual(res1["repoSlug"], "SDAS123F/Gemini-Bridge")
            self.assertIn("非 Sword-New-New 原版", res1["editionLabel"])

            res2 = self_updater.check_plus_update(state_dir, force=False, fetcher=fake_fetch)
            self.assertTrue(res2.get("fromCache"))
            self.assertEqual(calls, 1)

    def test_apply_update_preserves_user_config_and_rejects_untrusted_url(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            state_dir = root / "state"
            state_dir.mkdir()
            source_root = root / "source"
            (source_root / "backend" / "gemini_bridge").mkdir(parents=True)
            (source_root / "backend" / "gemini_bridge" / "service.py").write_text("OLD", encoding="utf-8")
            # 模拟用户私有脚本与数据文件，更新期间绝对不能丢失
            user_ps1 = state_dir / "start-bridge.ps1"
            user_ps1.write_text("# USER_KEEP", encoding="utf-8")
            ext_dest = state_dir / "extension-chromium"
            ext_dest.mkdir()
            (ext_dest / "bridge_overlay.js").write_text("OLD_EXT", encoding="utf-8")

            with self.assertRaisesRegex(ValueError, "白名单"):
                self_updater.apply_plus_update(
                    state_dir,
                    "https://evil.example.invalid/bad.zip",
                    source_root=source_root,
                    ext_dest=ext_dest,
                )

            def fake_download(_url: str, dest: Path) -> None:
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, "w") as zf:
                    zf.writestr("Gemini-Bridge-Antigravity-v0.1.6-plus.99/source/backend/gemini_bridge/service.py", "NEW_SRV")
                    zf.writestr("Gemini-Bridge-Antigravity-v0.1.6-plus.99/extension-chromium/bridge_overlay.js", "NEW_EXT")
                dest.write_bytes(buf.getvalue())

            applied = self_updater.apply_plus_update(
                state_dir,
                "https://github.com/SDAS123F/Gemini-Bridge/releases/download/v0.1.6-plus.99/pkg.zip",
                target_version="0.1.6-plus.99",
                source_root=source_root,
                ext_dest=ext_dest,
                downloader=fake_download,
            )
            self.assertTrue(applied["updated"])
            self.assertTrue(applied["reloadExtension"])
            self.assertEqual((source_root / "backend" / "gemini_bridge" / "service.py").read_text(encoding="utf-8"), "NEW_SRV")
            self.assertEqual((ext_dest / "bridge_overlay.js").read_text(encoding="utf-8"), "NEW_EXT")
            self.assertEqual(user_ps1.read_text(encoding="utf-8"), "# USER_KEEP")

            # 更新后再次缓存检查，版本号已升至 0.1.6-plus.99，不应再误报有更新
            after = self_updater.check_plus_update(state_dir, force=False)
            self.assertEqual(after["currentVersion"], "0.1.6-plus.99")
            self.assertFalse(after["hasUpdate"])

    def test_native_dispatch_wires_check_and_apply_update(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp)
            cfg = {"projects": {}, "default": None}
            write_json(state_dir / "projects.json", cfg)
            store = Store(state_dir / "control.sqlite3")
            store.register_catalog("fixture", cfg, {})
            with patch.object(native_host, "health", return_value=("fixture", {"port": 47645})):
                dash = native_host.dispatch({"v": 1, "op": "dashboard.get"}, directory=state_dir)
                self.assertTrue(dash["data"]["capabilities"]["repoUpdate"])
                self.assertEqual(dash["data"]["capabilities"]["plusRepo"], "SDAS123F/Gemini-Bridge")
                with patch.object(native_host, "check_plus_update", return_value={"ok": True, "hasUpdate": True}) as chk:
                    res = native_host.dispatch({"v": 1, "op": "repo.check_update", "force": True}, directory=state_dir)
                    self.assertTrue(res["ok"])
                    chk.assert_called_once()


if __name__ == "__main__":
    unittest.main()
