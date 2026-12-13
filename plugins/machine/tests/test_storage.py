import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from gemini_bridge_machine import checkpoint_engine as checkpoints, memory_engine as memory


class StorageTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, GEMINI_BRIDGE_STATE_DIR=str(self.root),
                                     GEMINI_BRIDGE_CHECKPOINT_DIR="", GEMINI_BRIDGE_MEMORY_DIR=""))

    def test_checkpoint_parallel_writes(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            saved = list(pool.map(lambda n: checkpoints.save_checkpoint(title=str(n), summary="ok"), range(12)))
        rows = checkpoints.list_checkpoints()["checkpoints"]
        self.assertEqual({r["id"] for r in rows}, {r["checkpoint_id"] for r in saved})

    def test_moved_checkpoints_and_retention(self):
        saved = checkpoints.save_checkpoint(title="old", summary="first")
        folder = self.root / "checkpoints"
        index = folder / "index.json"
        rows = json.loads(index.read_text("utf8"))
        previous = self.root / "previous.md"
        previous.write_text("previous", "utf8")
        rows[0]["path"] = str(previous)
        index.write_text(json.dumps(rows), "utf8")
        self.assertIn("first", checkpoints.load_checkpoint()["content"])
        with patch.object(checkpoints, "MAX_CHECKPOINTS", 1):
            checkpoints.save_checkpoint(title="new", summary="second")
        self.assertTrue(previous.is_file())
        self.assertFalse(Path(saved["path"]).exists())

    def test_failed_index_publish_preserves_previous_checkpoint(self):
        saved = checkpoints.save_checkpoint(title="old", summary="first")
        with patch.object(checkpoints, "MAX_CHECKPOINTS", 1), patch.object(checkpoints, "write_json", side_effect=OSError):
            with self.assertRaises(OSError):
                checkpoints.save_checkpoint(title="new", summary="second")
        self.assertEqual(checkpoints.load_checkpoint()["checkpoint_id"], saved["checkpoint_id"])
        self.assertEqual(len(list((self.root / "checkpoints").glob("*.md"))), 1)

    def test_broken_index_preserved(self):
        folder = self.root / "checkpoints"
        folder.mkdir()
        index = folder / "index.json"
        index.write_text("[", "utf8")
        with self.assertRaises(ValueError):
            checkpoints.save_checkpoint(title="new", summary="second")
        self.assertEqual(index.read_text("utf8"), "[")

    def test_recall_newest_first_and_global_filter(self):
        for i, scope in enumerate(("global", "global", "demo")):
            with patch.object(memory.time, "time", return_value=1700000000 + i):
                memory.save_memory(title=str(i), content="same", project_scope=scope)
        result = memory.recall_memories(project_scope="global")
        self.assertEqual([r["title"] for r in result["memories"]], ["1", "0"])
        self.assertEqual(memory.recall_memories()["count"], 3)

    def test_memory_id_collision_does_not_replace(self):
        with patch.object(memory.uuid, "uuid4") as generate:
            generate.side_effect = [type("Id", (), {"hex": v * 32}) for v in "aab"]
            for title in ("one", "two"):
                memory.save_memory(title=title, content="ok")
        self.assertEqual(memory.manage_memories()["total"], 2)
