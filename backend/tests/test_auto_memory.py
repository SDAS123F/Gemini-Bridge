import json
import os
import sqlite3
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from gemini_bridge import auto_memory, native_host, settings


class AutoMemoryAndCustomDirTests(unittest.TestCase):
    def setUp(self):
        auto_memory.reset_session_anchor_cache()
        self._env_backup = {
            k: os.environ.get(k)
            for k in ("GEMINI_BRIDGE_MEMORY_DIR", "GEMINI_BRIDGE_CHECKPOINT_DIR", "GEMINI_BRIDGE_STATE_DIR", "GEMINI_BRIDGE_AUTO_MEMORY")
        }
        for k in self._env_backup:
            os.environ.pop(k, None)

    def tearDown(self):
        auto_memory.reset_session_anchor_cache()
        for k, v in self._env_backup.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def _seed_memory_db(self, state_dir: Path, project_root: str):
        mdir = settings.memory_dir(state_dir)
        db = mdir / "memory.sqlite3"
        conn = sqlite3.connect(str(db))
        try:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS memories (
                    id TEXT PRIMARY KEY,
                    project TEXT NOT NULL DEFAULT 'global',
                    project_display TEXT NOT NULL DEFAULT 'global',
                    kind TEXT NOT NULL,
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    refs_json TEXT NOT NULL DEFAULT '[]',
                    tags TEXT NOT NULL DEFAULT '',
                    importance INTEGER NOT NULL DEFAULT 3,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                )
                """
            )
            now = time.time()
            conn.execute(
                "INSERT INTO memories VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                (
                    "MEM-PIN-1",
                    auto_memory.normalize_workspace_key(project_root),
                    project_root,
                    "pin",
                    "禁止修改启动脚本",
                    "永远不要覆盖用户本地的 start-bridge.ps1。",
                    "[]",
                    "safety",
                    10,
                    now,
                    now,
                ),
            )
            conn.commit()
        finally:
            conn.close()

    def test_ledger_rolling_snapshot_and_anchor_injection(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp) / "state"
            state_dir.mkdir()
            proj_root = str((Path(tmp) / "proj").resolve())
            self._seed_memory_db(state_dir, proj_root)

            # 4 substantive write calls trigger a rolling automatic snapshot
            for i in range(4):
                auto_memory.record_tool_activity(
                    state_dir,
                    tool_name="machine_edit_batch",
                    args={"edits": [{"path": str(Path(proj_root) / f"file_{i}.py")}]},
                    raw_result={"ok": True},
                    project_root=proj_root,
                    project_id="proj",
                )
            auto_memory.record_tool_activity(
                state_dir,
                tool_name="machine_exec",
                args={"command": "pytest -q"},
                raw_result={"exit_code": 0},
                project_root=proj_root,
                project_id="proj",
            )

            mdir = settings.memory_dir(state_dir)
            cdir = settings.checkpoint_dir(state_dir)
            self.assertTrue((mdir / auto_memory.LEDGER_FILENAME).is_file())
            self.assertTrue((mdir / auto_memory.LEDGER_MD_FILENAME).is_file())
            index_rows = json.loads((cdir / "index.json").read_text(encoding="utf-8"))
            self.assertEqual(len(index_rows), 1)
            self.assertTrue(index_rows[0]["auto"])
            self.assertRegex(index_rows[0]["id"], r"^CKPT-\d{4}-\d{4}-[A-F0-9]{4,32}$")

            # New session first call receives compact anchor with pinned rule + modified files + snapshot id
            first_anchor = auto_memory.build_anchor_if_due(
                state_dir,
                cid="conn_1",
                session_key="sess_new",
                tool_name="machine_read",
                project_root=proj_root,
                project_id="proj",
            )
            self.assertIsNotNone(first_anchor)
            self.assertEqual(first_anchor["mode"], "new_chat_handoff")
            self.assertTrue(any("禁止修改启动脚本" in r for r in first_anchor["pinned_rules"]))
            self.assertTrue(any("file_3.py" in f for f in first_anchor["recent_modified_files"]))
            self.assertEqual(first_anchor["latest_checkpoint_id"], index_rows[0]["id"])

            # Calls 2..5 stay silent; call 6 refreshes periodic anchor
            for _ in range(4):
                self.assertIsNone(
                    auto_memory.build_anchor_if_due(
                        state_dir,
                        cid="conn_1",
                        session_key="sess_new",
                        tool_name="machine_read",
                        project_root=proj_root,
                        project_id="proj",
                    )
                )
            sixth = auto_memory.build_anchor_if_due(
                state_dir,
                cid="conn_1",
                session_key="sess_new",
                tool_name="machine_read",
                project_root=proj_root,
                project_id="proj",
            )
            self.assertIsNotNone(sixth)
            self.assertEqual(sixth["mode"], "periodic_refresh")

            # Disabling autoMemoryAnchor suppresses anchor injection immediately
            settings.write_preferences({"autoMemoryAnchor": False}, state_dir)
            self.assertIsNone(
                auto_memory.build_anchor_if_due(
                    state_dir,
                    cid="conn_1",
                    session_key="sess_other",
                    tool_name="machine_read",
                    project_root=proj_root,
                    project_id="proj",
                )
            )

    def test_native_host_custom_memory_dir_migration_and_open_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp) / "state"
            state_dir.mkdir()
            custom_target = (Path(tmp) / "MyCustomMemory").resolve()
            self._seed_memory_db(state_dir, str(Path(tmp) / "proj"))

            # Toggle autoMemoryAnchor via settings.set
            res_toggle = native_host.dispatch({"v": 1, "op": "settings.set", "autoMemoryAnchor": False}, directory=state_dir)
            self.assertTrue(res_toggle["ok"])
            self.assertFalse(res_toggle["data"]["autoMemoryAnchor"])

            # Reject relative or drive root paths
            bad_rel = native_host.dispatch({"v": 1, "op": "settings.set", "customMemoryDir": "relative/path"}, directory=state_dir)
            self.assertFalse(bad_rel["ok"])
            self.assertEqual(bad_rel["error"]["code"], "invalid_request")

            # Set valid customMemoryDir -> safely copies existing memory.sqlite3 and updates dashboard memoryInfo
            res_dir = native_host.dispatch(
                {"v": 1, "op": "settings.set", "customMemoryDir": str(custom_target)},
                directory=state_dir,
            )
            self.assertTrue(res_dir["ok"])
            self.assertEqual(Path(res_dir["data"]["customMemoryDir"]).resolve(), custom_target)
            self.assertGreaterEqual(res_dir["data"]["migratedFiles"], 1)
            self.assertTrue((custom_target / "memory.sqlite3").is_file())
            self.assertTrue((custom_target / auto_memory.MEMORY_MIRROR_MD_FILENAME).is_file())

            dash = native_host.dispatch({"v": 1, "op": "dashboard.get"}, directory=state_dir)
            self.assertTrue(dash["ok"])
            mem_info = dash["data"]["memoryInfo"]
            self.assertEqual(Path(mem_info["memoryDir"]).resolve(), custom_target)
            self.assertTrue(mem_info["isCustomDir"])
            self.assertEqual(mem_info["memoryCount"], 1)
            self.assertEqual(mem_info["pinnedCount"], 1)

            # memory.open_dir calls show_target on the custom directory
            with mock.patch.object(native_host, "show_target", return_value={"path": str(custom_target), "kind": "dir", "revealed": True}) as m_show:
                res_open = native_host.dispatch({"v": 1, "op": "memory.open_dir", "kind": "memory"}, directory=state_dir)
                self.assertTrue(res_open["ok"])
                m_show.assert_called_once()
                self.assertEqual(Path(m_show.call_args[0][0]["path"]).resolve(), custom_target)

            # Reset to default via empty string
            res_reset = native_host.dispatch({"v": 1, "op": "settings.set", "customMemoryDir": ""}, directory=state_dir)
            self.assertTrue(res_reset["ok"])
            self.assertEqual(res_reset["data"]["customMemoryDir"], "")
            self.assertFalse(res_reset["data"]["memoryInfo"]["isCustomDir"])

    def test_native_host_memory_vault_crud_and_checkpoints(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp) / "state"
            state_dir.mkdir()
            saved = native_host.dispatch(
                {
                    "v": 1,
                    "op": "memory.save",
                    "title": "网页版可视化记忆规范",
                    "content": "新建对话可一键注入记忆正文。",
                    "kind": "pin",
                    "project": "DemoProj",
                    "tags": "web,ui",
                },
                directory=state_dir,
            )
            self.assertTrue(saved["ok"])
            mid = saved["data"]["item"]["id"]

            listed = native_host.dispatch(
                {"v": 1, "op": "memory.list", "query": "可视化", "project": "DemoProj", "kind": "pin"},
                directory=state_dir,
            )
            self.assertTrue(listed["ok"])
            self.assertEqual(len(listed["data"]["memories"]), 1)
            self.assertEqual(listed["data"]["memories"][0]["id"], mid)
            self.assertEqual(listed["data"]["projects"], [{"name": "DemoProj", "count": 1}])

            # Seed checkpoint & verify read + delete
            cdir = settings.checkpoint_dir(state_dir)
            cdir.mkdir(parents=True, exist_ok=True)
            ckpt_file = cdir / "CKPT-web1.md"
            ckpt_file.write_text("# 交接\n网页版测试进度 100%", encoding="utf-8")
            (cdir / "index.json").write_text(
                json.dumps(
                    [
                        {
                            "id": "CKPT-web1",
                            "title": "网页交接快照",
                            "workspace": "D:\\DemoProj",
                            "created_at": "2026-12-20 23:55:00",
                            "chars": 20,
                            "path": str(ckpt_file),
                            "preview": "网页版测试进度 100%",
                            "auto": False,
                        }
                    ],
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            ck_read = native_host.dispatch({"v": 1, "op": "memory.checkpoint_read", "id": "CKPT-web1"}, directory=state_dir)
            self.assertTrue(ck_read["ok"])
            self.assertIn("网页版测试进度 100%", ck_read["data"]["body"])

            ck_del = native_host.dispatch({"v": 1, "op": "memory.checkpoint_delete", "id": "CKPT-web1"}, directory=state_dir)
            self.assertTrue(ck_del["ok"])
            self.assertTrue(ck_del["data"]["deleted"])
            self.assertFalse(ckpt_file.exists())

            deleted = native_host.dispatch({"v": 1, "op": "memory.delete", "id": mid}, directory=state_dir)
            self.assertTrue(deleted["ok"])
            self.assertTrue(deleted["data"]["deleted"])
            after = native_host.dispatch({"v": 1, "op": "memory.list"}, directory=state_dir)
            self.assertEqual(after["data"]["memories"], [])

    def test_default_os_state_dir_env_does_not_split_memory_dir(self):
        default_os = settings._default_os_state_dir()
        with mock.patch.dict(os.environ, {"GEMINI_BRIDGE_STATE_DIR": str(default_os)}, clear=False):
            m_with_env = settings.memory_dir(default_os)
            c_with_env = settings.checkpoint_dir(default_os)
        with mock.patch.dict(os.environ, {"GEMINI_BRIDGE_STATE_DIR": ""}, clear=False):
            m_without_env = settings.memory_dir(default_os)
            c_without_env = settings.checkpoint_dir(default_os)
        self.assertEqual(m_with_env.resolve(), m_without_env.resolve())
        self.assertEqual(c_with_env.resolve(), c_without_env.resolve())

    def test_anchor_emits_active_workspace_even_without_prior_memories(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_dir = Path(tmp) / "state"
            state_dir.mkdir()
            ws_root = str((Path(tmp) / "rp1").resolve())
            anchor = auto_memory.build_anchor_if_due(
                state_dir,
                cid="conn_1",
                session_key="sess_ws_fresh",
                tool_name="machine_list_dir",
                project_root=ws_root,
                project_id="rp1",
            )
            self.assertIsNotNone(anchor)
            self.assertEqual(anchor["mode"], "new_chat_handoff")
            self.assertEqual(
                anchor["active_workspace"],
                {
                    "id": "rp1",
                    "root": ws_root,
                    "priority": "prefer_workspace_allow_external",
                },
            )
            self.assertIn("优先", anchor["hint"])
            self.assertIn("工作区以外", anchor["hint"])


if __name__ == "__main__":
    unittest.main()
