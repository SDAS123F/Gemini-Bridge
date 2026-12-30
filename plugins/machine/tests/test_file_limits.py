from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from gemini_bridge_machine import ops_engine


class FileLimits(unittest.TestCase):
    def test_bounded_edit_and_expansion(self):
        with tempfile.TemporaryDirectory() as td, patch.object(ops_engine, "MAX_WRITE_BYTES", 10):
            target = Path(td) / "文"
            target.write_bytes(b"x"*11)
            with self.assertRaises(ValueError):
                ops_engine._bounded_read(target)
            with self.assertRaises(ValueError):
                ops_engine._apply_edit_in_memory("xxx", "x", "xxxx", replace_all=True)
