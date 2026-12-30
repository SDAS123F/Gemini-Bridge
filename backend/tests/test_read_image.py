import base64
import json
from pathlib import Path
import shlex
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock

import httpx
from mcp.types import ImageContent
from starlette.applications import Starlette
from starlette.routing import Route

from gemini_bridge.control_store import KEYS
from gemini_bridge.files import MAX_IMAGE_BYTES, add_file_tools, image_result, make_download_handler
from gemini_bridge.owner_auth import OwnerAuth
from gemini_bridge.permission_engine import Permissions, ProtectedMCP
from gemini_bridge.plugins import PluginContext
from gemini_bridge.project_registry import Projects

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jDrsAAAAASUVORK5CYII=")


class Owner(OwnerAuth):
    def connections(self):
        return {"fixture-link": "Fixture"}


class ReadImageTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.project = root / "project"
        self.project.mkdir()
        state = root / "state"
        state.mkdir()
        outside = root / "unregistered.png"
        outside.write_bytes(PNG)
        (self.project / "escape.png").symlink_to(outside)
        (self.project / "ok.png").write_bytes(PNG)
        (self.project / "fake.png").write_text("not an image")
        registry = {"default": "demo", "projects": {
            "demo": {"root": str(self.project), "instructions": [], "tasks": {}},
        }}
        config = state / "projects.json"
        config.write_text(json.dumps(registry))
        self.projects = Projects(config, root, state)
        self.state = state
        self.auth = Owner(state / "owner.sqlite3", "https://demo.example.invalid", "fixture")

    def make_engine(self, issuer=None, ticket_factory=None):
        mcp = ProtectedMCP("image fixture")
        add_file_tools(mcp, self.state.parent, self.state, upload_issuer=issuer,
                       create_download_ticket=ticket_factory, projects=self.projects)
        engine = Permissions(mcp, self.projects, self.auth, self.state / "control.sqlite3",
                             PluginContext(mcp, self.projects, self.state, self.auth))
        policy = dict.fromkeys(KEYS, "deny")
        policy.update(connectionId="fixture-link", read="allow", tasks={}, plugins={})
        engine.store.save("demo", policy, 0, self.projects.config["projects"], set())
        return engine

    async def test_project_png_is_a_native_image_block(self):
        engine = self.make_engine(self.auth.issuer)
        result = await engine.call("fixture-link", "read_image", {"path": "ok.png"})
        meta, image = result.content
        self.assertEqual(json.loads(meta.text), {"path": str(self.project / "ok.png"),
                         "format": "png", "mime_type": "image/png", "bytes": len(PNG)})
        self.assertIsInstance(image, ImageContent)
        self.assertEqual(image.mimeType, "image/png")
        self.assertEqual(base64.b64decode(image.data), PNG)

    async def test_download_ticket_and_native_image_return_the_same_bytes(self):
        path = self.project / "图 'one'.png"
        path.write_bytes(PNG)
        issue = Mock(wraps=self.auth.create_download_ticket)
        engine = self.make_engine(self.auth.issuer, issue)
        result = await engine.call("fixture-link", "read_image", {"path": path.name})
        meta_block, image = result.content
        meta = json.loads(meta_block.text)
        issue.assert_called_once_with(str(path), 600)
        self.assertEqual(meta["expires_in_seconds"], 600)
        url = meta["download_url"]
        self.assertTrue(url.startswith(f"{self.auth.issuer}/download/"))
        self.assertEqual(shlex.split(meta["example_curl"]), ["curl", "-fsSL", "-o", path.name, url])
        self.assertIsInstance(image, ImageContent)
        self.assertEqual(base64.b64decode(image.data), PNG)
        handle = make_download_handler(self.auth.consume_download_ticket, authorize=engine.verify_ticket)
        app = Starlette(routes=[Route("/download/{ticket}", handle)])
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app)) as client:
            response = await client.get(url)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.content, PNG)
            self.assertEqual((await client.get(url)).status_code, 404)

    async def test_visual_hook_isolated_from_memory_and_capture_failures(self):
        from unittest.mock import patch
        from PIL import Image
        from gemini_bridge import permission_engine as pe
        from gemini_bridge.visual_queue import list_visual_items
        Image.new("RGB", (8,8)).save(self.project / "ok.png")
        engine = self.make_engine()
        args = {"path": "ok.png"}
        with patch.dict(pe._last_diagnostic, clear=True), self.assertLogs(pe.logger, "WARNING") as logs:
            with patch.object(pe, "record_tool_activity", side_effect=OSError("private-message")):
                normal = await engine.call("fixture-link", "read_image", args)
            row, = list_visual_items(self.state)["items"]
            self.assertTrue(row["callId"])
            self.assertEqual(row["sourceKind"], "original")
            self.assertEqual(row["connectionId"], "fixture-link")
            self.assertEqual(row["projectId"], "demo")
            with patch.object(pe, "capture_from_tool_result", side_effect=OSError("private-message")) as capture:
                for _ in range(2):
                    other = await engine.call("fixture-link", "read_image", args)
                    self.assertEqual(other.content, normal.content)
                self.assertEqual(capture.call_count, 2)
                await engine.call("fixture-link", "read_file", {"path":"fake.png"})
                self.assertEqual(capture.call_count, 2)
        self.assertEqual(len(logs.output), 2)
        self.assertNotIn("private-message", str(logs.output))

    async def test_approved_image_captured_once_including_receipt_replay(self):
        from PIL import Image
        from gemini_bridge.visual_queue import list_visual_items
        Image.new("RGB", (4,4)).save(self.project / "ok.png")
        engine = self.make_engine()
        engine.approval_wait = 0
        cid = "fixture-link"
        policy = dict.fromkeys(KEYS, "deny")
        policy.update(connectionId=cid, read="ask", tasks={}, plugins={})
        with engine.store.tx() as db:
            revision, _ = engine.store.policy(db, cid, "demo")
        engine.store.save("demo", policy, revision, self.projects.config["projects"], set())
        receipt = await engine.call(cid, "read_image", {"path":"ok.png"})
        aid = receipt.structuredContent["id"]
        self.assertFalse(list_visual_items(self.state)["items"])
        engine.store.decide(aid, "allow_once", instance=engine.instance)
        with engine.store.tx() as db:
            row = db.execute("SELECT * FROM approvals WHERE id=?", (aid,)).fetchone()
        await engine.run_approved(row)
        for _ in range(2):
            result = await engine.call(cid, "approval_status", {"id":aid})
            self.assertEqual([b.type for b in result.content], ["text","text","image"])
        image, = list_visual_items(self.state)["items"]
        self.assertEqual(image["count"], 1)

    async def test_missing_issuer_skips_ticket_creation(self):
        issue = Mock(wraps=self.auth.create_download_ticket)
        engine = self.make_engine(ticket_factory=issue)
        result = await engine.call("fixture-link", "read_image", {"path": "ok.png"})
        meta, image = result.content
        self.assertEqual(set(json.loads(meta.text)), {"path", "format", "mime_type", "bytes"})
        self.assertEqual(base64.b64decode(image.data), PNG)
        issue.assert_not_called()

    async def test_outside_project_and_symlink_are_denied(self):
        engine = self.make_engine()
        for path in ("escape.png", str(self.project.parent / "unregistered.png")):
            with self.subTest(path=path), self.assertRaises(PermissionError):
                await engine.call("fixture-link", "read_image", {"path": path})

    async def test_extension_spoof_and_size_limits(self):
        issue = Mock(wraps=self.auth.create_download_ticket)
        engine = self.make_engine(self.auth.issuer, issue)
        with self.assertRaisesRegex(Exception, "Expected a PNG"):
            await engine.call("fixture-link", "read_image", {"path": "fake.png"})
        with self.assertRaisesRegex(Exception, "byte limit"):
            await engine.call("fixture-link", "read_image", {"path": "ok.png", "max_bytes": 1})
        issue.assert_not_called()
        large = self.project / "large.png"
        with large.open("wb") as stream:
            stream.write(PNG)
            stream.truncate(MAX_IMAGE_BYTES + 1)
        with self.assertRaisesRegex(ValueError, "byte limit"):
            image_result(large, MAX_IMAGE_BYTES)


if __name__ == "__main__":
    unittest.main()
