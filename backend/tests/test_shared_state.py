import sqlite3
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from gemini_bridge import subagent_queue as queue, settings, auto_memory, state_io


class SharedState(unittest.TestCase):
    def test_concurrent_writers_and_replace_retry(self):
        with tempfile.TemporaryDirectory() as td:
            code = ("from gemini_bridge.subagent_queue import enqueue_task; import sys; "
                    "[enqueue_task(sys.argv[1], title='task', instructions='work') for _ in range(8)]")
            jobs = [subprocess.Popen([sys.executable, "-B", "-c", code, td]) for _ in range(4)]
            self.assertEqual([p.wait(timeout=20) for p in jobs], [0] * 4)
            self.assertEqual(queue.list_tasks(td)["counts"]["total"], 32)
            real = os.replace
            attempts = []
            def busy(src, dst):
                attempts.append(src)
                if len(attempts) < 3:
                    raise PermissionError
                real(src, dst)
            with patch.object(os, "replace", busy):
                state_io.cursor_state(Path(td) / "cursor.json", False)
            self.assertEqual(len(attempts), 3)
            self.assertFalse(list(Path(td).glob("*.tmp")))

    def test_single_claim_terminal_and_paths(self):
        with tempfile.TemporaryDirectory() as td:
            path = "文" * 501
            task = queue.enqueue_task(td, title="x"*140, instructions="work", workspace_path=path)["task"]
            self.assertEqual(task["workspacePath"], path)
            self.assertEqual(len(task["title"]), 120)
            tid = task["id"]
            self.assertTrue(queue.claim_task(td, task_id=tid)["claimed"])
            self.assertFalse(queue.claim_task(td, task_id=tid)["claimed"])
            queue.report_task(td, task_id=tid, summary="done", artifacts=[path])
            self.assertEqual(queue.get_task(td, tid)["artifacts"], [path])
            with self.assertRaises(ValueError):
                queue.report_task(td, task_id=tid, summary="stale")

    def test_revision_and_anchor_invalidation(self):
        with tempfile.TemporaryDirectory() as td:
            cfg = queue.set_subagent_settings(td, {"orchestratorEnabled": True})
            kwargs = dict(cid="revision", session_key=td, tool_name="machine_read")
            self.assertTrue(auto_memory.build_anchor_if_due(td, **kwargs)["subagent_routing"]["enabled"])
            queue.set_subagent_settings(td, {"orchestratorEnabled": False})
            with self.assertRaises(ValueError):
                queue.set_subagent_settings(td, cfg)
            self.assertFalse(auto_memory.build_anchor_if_due(td, **kwargs)["subagent_routing"]["enabled"])

    def test_wal_backup_and_rollback(self):
        with tempfile.TemporaryDirectory() as td:
            source = Path(td)
            dest = source / "new"
            db = sqlite3.connect(source / "memory.sqlite3")
            try:
                db.execute("PRAGMA journal_mode=WAL")
                db.execute("CREATE TABLE items(value)")
                db.execute("INSERT INTO items VALUES(42)")
                db.commit()
                args = source, dest, source / "old", dest / "ckpt"
                with self.assertRaises(ZeroDivisionError):
                    settings.migrate_memory_files(*args, commit=lambda: 1/0)
                self.assertFalse((dest / "memory.sqlite3").exists())
                settings.migrate_memory_files(*args)
                copy = sqlite3.connect(dest / "memory.sqlite3")
                try:
                    self.assertEqual(copy.execute("SELECT value FROM items").fetchone(), (42,))
                finally:
                    copy.close()
            finally:
                db.close()
