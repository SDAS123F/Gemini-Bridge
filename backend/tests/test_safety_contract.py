import unittest
import tempfile
from pathlib import Path
from gemini_bridge.schema_guard import check_input_schema
from gemini_bridge.safety import checkpoint_path


class Safety(unittest.TestCase):
    def test_nested_and_recursive_schema(self):
        with tempfile.TemporaryDirectory():
            link = {"$ref": "#/$defs/one"}
            for child in ({"anyOf": [link]}, link):
                with self.assertRaises(ValueError):
                    check_input_schema("demo", {"items": child, "$defs": {"one": child}})

    def test_all_operations_visible(self):
        from gemini_bridge.approval_detail import machine_operations
        with tempfile.TemporaryDirectory() as td:
            rows = machine_operations("machine_exec_batch", {"commands": [
                {"name": "caption", "command": f"echo {i}"} for i in range(6)]}, lambda value: td)
            self.assertEqual(len(rows), 6)
            self.assertEqual(rows[-1], {"action":"exec", "command":"echo 5", "cwd":td})

    def test_invalid_checkpoint_id(self):
        with tempfile.TemporaryDirectory() as td:
            for key in ("../bad", "CKPT-../bad", "CKPT-:bad"):
                with self.assertRaises(ValueError):
                    checkpoint_path(Path(td), key)
