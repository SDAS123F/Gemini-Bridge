from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from gemini_bridge_machine import ops_engine as ops


class BatchRollbackTests(unittest.TestCase):
    def test_late_failure_restores_original_bytes_and_preserves_external_change(self):
        with tempfile.TemporaryDirectory() as temp:
            a, b = Path(temp) / "a", Path(temp) / "b"
            edits = [{"path": str(p), "old_text": "OLD", "new_text": "NEW"} for p in (a, b)]
            write = ops._atomic_write_bytes
            for concurrent in (True, False):
                a.write_text("OLD", encoding="utf-8-sig")
                b.write_bytes(b"OLD")
                original = a.read_bytes()

                def fail_second(path, data):
                    if path == b:
                        raise PermissionError()
                    write(path, data)
                    if concurrent:
                        b.write_bytes(b"external")

                with patch.object(ops, "_atomic_write_bytes", fail_second), self.assertRaises(OSError):
                    ops.edit_machine_files_batch(edits)
                self.assertEqual(a.read_bytes(), original)
                self.assertEqual(b.read_bytes(), b"external" if concurrent else b"OLD")
                self.assertEqual(set(Path(temp).iterdir()), {a, b})
