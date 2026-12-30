"""Tests for shared Visual Attach queue (bypassing Gemini Desktop dropping MCP ImageContent)."""
from __future__ import annotations

import base64
import json
from pathlib import Path
import tempfile
import unittest
import hashlib
from unittest.mock import patch
from gemini_bridge import visual_contract as vc, visual_queue as v

from mcp import types

from gemini_bridge.visual_queue import capture_from_tool_result, list_visual_items

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
)


class VisualQueueTests(unittest.TestCase):
    def test_captures_disk_image_and_memory_screenshot_without_altering_result(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            state = root / "state"
            state.mkdir()
            img_file = root / "render.png"
            img_file.write_bytes(PNG_1X1)

            # 1. File-backed image (read_image / machine_read_image): keeps original high-res path
            res1 = types.CallToolResult(
                content=[
                    types.TextContent(type="text", text=json.dumps({"path": str(img_file), "format": "png"})),
                    types.ImageContent(type="image", data=base64.b64encode(PNG_1X1).decode(), mimeType="image/png"),
                ]
            )
            digest = hashlib.sha256(PNG_1X1).hexdigest()
            authorized = dict(path=img_file, original=digest, transmitted=digest)
            before = res1.model_dump_json()
            c1 = capture_from_tool_result(state, tool_name="machine_read_image", result=res1, authorized=authorized)
            self.assertEqual(res1.model_dump_json(), before)
            self.assertEqual(len(c1), 1)
            self.assertEqual(Path(c1[0]["path"]).resolve(), img_file.resolve())
            self.assertFalse(c1[0]["managedCapture"])
            self.assertEqual(len(res1.content), 2)

            # 2. In-memory screenshot (browser_open / browser_act): persists managed capture under visual_captures/
            res2 = types.CallToolResult(
                content=[
                    types.TextContent(type="text", text=json.dumps({"url": "https://example.com"})),
                    types.ImageContent(type="image", data=base64.b64encode(PNG_1X1).decode(), mimeType="image/png"),
                ]
            )
            c2 = capture_from_tool_result(state, tool_name="browser_act", result=res2)
            self.assertEqual(len(c2), 1)
            self.assertTrue(c2[0]["managedCapture"])
            self.assertTrue(Path(c2[0]["path"]).is_file())
            self.assertEqual(Path(c2[0]["path"]).parent.name, "visual_captures")

            listed = list_visual_items(state)
            self.assertEqual(listed["pendingCount"], 2)
            self.assertEqual(len(listed["items"]), 2)
            self.assertEqual(listed["items"][0]["tool"], "browser_act")
            self.assertEqual(listed["items"][1]["tool"], "machine_read_image")


    def setUp(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.root = Path(td.name)
        self.state = self.root / "state"
        self.state.mkdir()
        self.block = types.ImageContent(type="image", data=base64.b64encode(PNG_1X1).decode(), mimeType="image/png")
        self.result = types.CallToolResult(content=[self.block])

    def capture(self, **kw):
        return capture_from_tool_result(self.state, tool_name="read_image", result=self.result, **kw)

    def test_untrusted_paths_and_replacements(self):
        p = self.root / "source.png"
        p.write_bytes(PNG_1X1)
        self.result.content.insert(0, types.TextContent(type="text", text=json.dumps({"path": str(p)})))
        item, = self.capture()
        self.assertTrue(item["managedCapture"])
        digest = hashlib.sha256(PNG_1X1).hexdigest()
        for bad in (self.state / "private.png", self.root / "bad.txt", self.root / "link.png"):
            if bad.name == "link.png":
                bad.symlink_to(p)
            else:
                bad.write_bytes(PNG_1X1)
            result, = self.capture(authorized=dict(path=bad, original=digest, transmitted=digest))
            self.assertTrue(result["managedCapture"])
        target = Path(item["path"])
        target.unlink()
        target.write_bytes(b"invalid")
        with self.assertLogs(vc.LOG, level="WARNING"):
            vc.cleanup(self.state, [item])
        self.assertTrue(target.exists())

    def test_invalid_mime_base64_size_and_pixel_budget(self):
        for data, mime in (("AAAA", "image/png"), (self.block.data + "!", "image/png"),
                           (self.block.data, "image/jpeg"), (self.block.data, "image/svg+xml")):
            self.result.content[0] = types.ImageContent(type="image", data=data, mimeType=mime)
            self.assertFalse(self.capture())
        self.result.content = [self.block]
        with patch.object(v, "MAX_CALL_BYTES", 8), patch.object(v.base64, "b64decode", side_effect=AssertionError):
            self.assertFalse(self.capture())
        with patch.object(v, "MAX_CALL_BYTES", len(PNG_1X1)):
            self.result.content = [self.block] * 4
            self.assertEqual(len(self.capture()), 1)
        with patch("PIL.Image.open") as opened:
            im = opened.return_value.__enter__.return_value
            im.size = (20000, 1)
            with self.assertRaises(ValueError):
                vc.image_type(PNG_1X1)
            im.load.assert_not_called()

    def test_draft_promoted_only_for_own_connection(self):
        from gemini_bridge.control_store import Store
        import uuid
        db = Store(self.state / "control.sqlite3")
        db.sync_links("instance", {"one":"desktop", "two":"web"})
        draft = "draft:" + str(uuid.uuid4())
        ticket = db.chat_ticket("instance", "one", draft)["sessionToken"]
        for connection in ("one", "two"):
            self.capture(connection_id=connection, session_path=draft, tab_key="a", project_id="p")
        db.chat_ticket("instance", "one", "/app/final", ticket)
        items = list_visual_items(self.state)["items"]
        self.assertEqual([i["sessionPath"] for i in items], [draft, "/app/final"])
        self.assertNotIn(ticket, vc.queue_path(self.state).read_text())

    def test_junction_or_directory_link_never_redirects_capture_or_cleanup(self):
        import os
        item, = self.capture()
        capture = vc.capture_dir(self.state)
        outside = self.root / "other"
        capture.rename(outside)
        if os.name == "nt":
            import _winapi
            _winapi.CreateJunction(str(outside), str(capture))
        else:
            capture.symlink_to(outside, target_is_directory=True)
        victim = outside / Path(item["path"]).name
        vc.save(vc.queue_path(self.state), [])
        with self.assertLogs(vc.LOG, level="WARNING"):
            vc.cleanup(self.state, [item])
        self.assertEqual(victim.read_bytes(), PNG_1X1)
        with self.assertRaises(ValueError):
            self.capture()
        self.assertEqual(list(outside.iterdir()), [victim])

    def test_capture_dir_reparse_rejected(self):
        (self.state / "visual_captures").symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(ValueError):
            self.capture()


    def test_corruption_and_read_error_never_overwrite_queue(self):
        row, = self.capture()
        q = vc.queue_path(self.state)
        for bad in (b"{", b"null", b"{}", b'{"version":true}', *(
                json.dumps(dict(version=1, updatedAt=1, items=payload)).encode()
                for payload in ([row,row], [dict(row, managedCapture="false")],
                                [dict(row,status="unknown")], [dict(row, bytes=-1)],
                                [dict(row,createdAt=float("nan"))], [dict(row,leaseUntil=True)]))):
            q.write_bytes(bad)
            with self.assertRaises(ValueError):
                self.capture()
            self.assertEqual(q.read_bytes(), bad)
        with patch.object(vc, "read_state_json", side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                self.capture()
        self.assertEqual(len(list(vc.capture_dir(self.state).iterdir())), 1)

    def test_rollback_then_retry_deferred_cleanup(self):
        with patch.object(v, "save", side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                self.capture()
        self.assertFalse(list(vc.capture_dir(self.state).iterdir()))
        item, = self.capture()
        vc.save(vc.queue_path(self.state), [])
        with patch.object(vc, "unlink_verified", side_effect=PermissionError), self.assertLogs(vc.LOG, "WARNING"):
            vc.cleanup(self.state, [item])
        self.assertTrue(Path(item["path"]).exists())
        list_visual_items(self.state)
        self.assertFalse(Path(item["path"]).exists())

    def test_concurrent_publish_and_leased_eviction(self):
        from concurrent.futures import ThreadPoolExecutor
        import time
        first, = self.capture(project_id="protected")
        first.update(leaseUntil=time.time()+60, status="attaching")
        vc.save(vc.queue_path(self.state), [first])
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda i: self.capture(project_id=str(i)), range(18)))
        items = list_visual_items(self.state)["items"]
        self.assertEqual(len({i["id"] for i in items}), 16)
        self.assertIn(first, items)
        self.assertEqual(len(list(vc.capture_dir(self.state).iterdir())), 16)


    def test_repeat_counts_status_group_and_prefer_processed_eviction(self):
        first, = self.capture(connection_id="a", session_path="/app/a")
        with patch.object(v, "_stage", side_effect=AssertionError):
            again, = self.capture(connection_id="a", session_path="/app/a")
        self.assertEqual((again["id"], again["count"]), (first["id"], 2))
        other, = self.capture(connection_id="a", session_path="/app/b")
        self.assertNotEqual(first["id"], other["id"])
        q = vc.queue_path(self.state)
        rows = vc.load(q)
        rows[0]["status"] = "attached"
        vc.save(q, rows)
        repeated, = self.capture(connection_id="a", session_path="/app/b")
        self.assertEqual(repeated["status"], "attached")
        for i in range(15):
            self.capture(connection_id=str(i))
        self.assertFalse(Path(repeated["path"]).exists())
        self.assertTrue(Path(first["path"]).exists())

    def test_original_file_version_and_actual_mime(self):
        from PIL import Image
        path = self.root / "原图.jpg"
        def capture(color):
            if color:
                Image.new("RGB", (8,8), color).save(path)
            item, = self.capture(authorized=dict(path=path,
                original=hashlib.sha256(path.read_bytes()).hexdigest(),
                transmitted=hashlib.sha256(PNG_1X1).hexdigest()))
            return item
        first = capture("red")
        self.assertEqual(first["sourceKind"], "original")
        self.assertEqual(first["mimeType"], "image/jpeg")
        self.assertEqual(first["bytes"], path.stat().st_size)
        self.assertEqual(first["id"], capture(None)["id"])
        self.assertNotEqual(first["id"], capture("blue")["id"])
        with path.open("wb") as file:
            file.truncate(vc.MAX_IMAGE_BYTES+1)
        self.assertEqual(capture(None)["sourceKind"], "optimized")

    def test_cross_process_visual_publication(self):
        import subprocess
        import sys
        script = """
import sys
from types import SimpleNamespace
from gemini_bridge.visual_queue import capture_from_tool_result
block = SimpleNamespace(data=sys.argv[2],type="image",mimeType="image/png")
for i in range(4):
    capture_from_tool_result(sys.argv[1],tool_name="browser_snapshot",
        result=SimpleNamespace(content=[block]),connection_id=sys.argv[3],tab_key=str(i))
"""
        workers = [subprocess.Popen([sys.executable, "-B", "-c", script, str(self.state),
                                     self.block.data, name], cwd=self.root) for name in ("one", "two")]
        try:
            for proc in workers:
                self.assertEqual(proc.wait(25), 0)
        finally:
            for proc in workers:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
        self.assertEqual(len(list_visual_items(self.state)["items"]), 8)


if __name__ == "__main__":
    unittest.main()
