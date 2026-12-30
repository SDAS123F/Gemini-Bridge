import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from gemini_bridge import auto_memory, subagent_queue as queue
from gemini_bridge.state_io import read_state_json


class SharedRecoveryTests(unittest.TestCase):
    def test_queue_busy_retry_duplicate_preserved_and_recovery(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            queue.enqueue_task(root, title="one", instructions="read")
            path = root / queue.QUEUE_FILENAME
            good = path.read_bytes()
            original = Path.open
            attempts = []

            def busy(self, *args, **kwargs):
                if self == path:
                    attempts.append(True)
                    if len(attempts) <= 2:
                        raise PermissionError
                return original(self, *args, **kwargs)

            with patch.object(Path, "open", busy):
                self.assertEqual(len(queue.list_tasks(root)["tasks"]), 1)
            self.assertEqual(len(attempts), 3)
            payload = json.loads(good)
            payload["tasks"] *= 2
            damaged = json.dumps(payload).encode()
            path.write_bytes(damaged)
            with self.assertRaises(ValueError):
                queue.enqueue_task(root, title="two", instructions="read")
            self.assertEqual(path.read_bytes(), damaged)
            path.write_bytes(good)
            queue.enqueue_task(root, title="two", instructions="read")
            self.assertEqual(len(queue.list_tasks(root)["tasks"]), 2)

    def test_ledger_corruption_and_sharing_violation_never_reset_history(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)

            def record():
                return auto_memory.record_tool_activity(
                    root, tool_name="machine_exec", args={"command": "echo ok"},
                    raw_result={"exit_code": 0}, project_id="example")

            self.assertIsNotNone(record())
            path = auto_memory._ledger_path(root)
            original = path.read_bytes()
            with self.assertLogs(auto_memory.__name__, level="WARNING"):
                with patch.object(auto_memory, "read_state_json", side_effect=PermissionError):
                    self.assertIsNone(record())
                self.assertEqual(path.read_bytes(), original)
                path.write_bytes(b"{")
                self.assertIsNone(record())
                self.assertEqual(path.read_bytes(), b"{")
            path.write_bytes(original)
            self.assertIsNotNone(record())
            self.assertTrue(read_state_json(path)["workspaces"])
