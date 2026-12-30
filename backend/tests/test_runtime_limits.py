import sqlite3
from pathlib import Path
import tempfile
import unittest
from gemini_bridge import native_host, auto_memory, service
from gemini_bridge.control_store import Store


class RuntimeLimits(unittest.TestCase):
    def test_strict_native_types(self):
        with tempfile.TemporaryDirectory() as td:
            for value in (False, "12", {}, [], -1, 2**60):
                result = native_host.dispatch({"v": 1, "op": "subagent.list", "limit": value}, Path(td))
                self.assertEqual(result["error"]["code"], "invalid_request")

    def test_read_tx_and_log_rotation(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "control.sqlite3"
            Store(path)
            with Store(path, initialize=False).read_tx() as db:
                with self.assertRaises(sqlite3.OperationalError):
                    db.execute("CREATE TABLE invalid(n)")
            log = Path(td) / "trace.log"
            log.write_bytes(b"x" * (2 * 1024 * 1024))
            service._McpTraceMiddleware(None, log)._append_trace("new")
            self.assertEqual(log.read_text().strip(), "new")
            self.assertTrue(log.with_suffix(".log.1").exists())

    def test_pipeline_ledger_and_counts(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            args = {"steps": [{"action": "edit"}, {"action": "exec", "command": "test"}]}
            result = {"results": [{"index": 0, "action": "edit", "ok": True, "result": {"path": "edited"}},
                                  {"index": 1, "action": "exec", "ok": False}]}
            self.assertIn("machine_edit", auto_memory.WRITE_TOOLS)
            self.assertEqual(auto_memory._extract_modified_paths("machine_pipeline", args, result), ["edited"])
            self.assertFalse(auto_memory._extract_command_entries("machine_pipeline", args, result)[0]["ok"])
            db = auto_memory._open_vault_db(root, create=True)
            try:
                for i in range(85):
                    db.execute("INSERT INTO memories(id,project,project_display,kind,title,content,refs_json,tags,importance,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                               (str(i), "other" if i else "project", "p", "pin", str(i), "body", "[]", "", 8, i, i))
                db.commit()
            finally:
                db.close()
            rows, count, pins = auto_memory._query_memories(root, "project")
            self.assertEqual((rows[0]["id"], count, pins), ("0", 85, 85))
