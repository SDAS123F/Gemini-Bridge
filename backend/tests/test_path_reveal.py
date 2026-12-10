"""Owner-only reveal protocol, containment, and desktop dispatch."""
import asyncio
import io
import json
import os
from pathlib import Path, PureWindowsPath
import struct
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

from gemini_bridge import native_host, path_reveal
from gemini_bridge.control_store import Store
from gemini_bridge.project_registry import Projects
from gemini_bridge.settings import write_json
from gemini_bridge.workspace_admin import WorkspaceAdmin


class RevealTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.workspace = self.root / "demo"
        self.workspace.mkdir()
        self.state = self.root / "state"
        self.state.mkdir()
        self.file = self.workspace / "图 1,2.sh"
        self.file.write_text("content")
        self.outside = self.root / "outside.txt"
        self.outside.touch()
        config = {"projects":{"demo":{"root":str(self.workspace),"tasks":{},"instructions":[]}}, "default":"demo"}
        registry = self.state / "projects.json"
        write_json(registry, config)
        projects = Projects(registry, self.root, self.state)
        store = Store(self.state / "control.sqlite3")
        store.register_catalog("fixture", config, {})
        self.admin = WorkspaceAdmin(projects, store, "fixture", registry, write_json)
        await self.enterAsyncContext(self.admin.listen())

    async def frame(self, op, **kwargs):
        msg = json.dumps(dict(v=1, op=op, **kwargs)).encode()
        out = io.BytesIO()
        with patch.object(native_host, "health", return_value=("fixture", {})), patch.object(
                native_host, "state_dir", return_value=self.state):
            await asyncio.to_thread(native_host.serve_frames, io.BytesIO(struct.pack("=I",len(msg))+msg), out)
        packet = out.getvalue()
        self.assertEqual(struct.unpack("=I",packet[:4])[0], len(packet)-4)
        return json.loads(packet[4:])

    async def test_native_frames(self):
        with patch.object(native_host, "desktop_available", return_value=True), patch.object(
                native_host, "show_target", side_effect=lambda d: dict(d, revealed=True)) as show:
            self.assertTrue((await self.frame("dashboard.get"))["data"]["capabilities"]["pathReveal"])
            for value, params, kind, target in [
                (self.file.name, {}, "file", self.file), (str(self.file), {}, "file", self.file),
                (".", {"projectId":"demo"}, "directory", self.workspace),
            ]:
                result = await self.frame("path.reveal", path=value, **params)
                self.assertEqual(result["data"], {"path":str(target), "kind":kind, "revealed":True})
            show.reset_mock()
            for value, code in [("", "invalid_path"), ("a\x00b", "invalid_path"), ("http://x", "invalid_path"),
                                ("file:///etc", "invalid_path"), ("missing", "not_found"),
                                (str(self.outside), "outside_workspace"), (str(self.state), "invalid_path")]:
                self.assertEqual((await self.frame("path.reveal", path=value))["error"]["code"], code)
            if os.name != "nt":
                (self.workspace / "link").symlink_to(self.outside)
                os.mkfifo(self.workspace / "pipe")
                for value, code in [("link","outside_workspace"), ("pipe","invalid_path")]:
                    self.assertEqual((await self.frame("path.reveal", path=value))["error"]["code"], code)
            show.assert_not_called()
            self.admin.account_access = lambda: True
            self.assertTrue((await self.frame("path.reveal",path=str(self.outside)))["ok"])
            self.assertEqual((await self.frame("path.reveal",path=str(self.state)))["error"]["code"], "invalid_path")

    async def test_relative_path_falls_back_to_unique_other_workspace(self):
        other = self.root / "bridge"
        other.mkdir()
        unique_file = other / "only_in_bridge.js"
        unique_file.write_text("ok")
        shared_a = self.workspace / "README.md"
        shared_b = other / "README.md"
        shared_a.write_text("demo")
        shared_b.write_text("bridge")
        third = self.root / "third"
        third.mkdir()
        (other / "dup.txt").write_text("1")
        (third / "dup.txt").write_text("2")

        self.admin.add(str(other), "bridge")
        self.admin.add(str(third), "third")

        with patch.object(native_host, "desktop_available", return_value=True), patch.object(
                native_host, "show_target", side_effect=lambda d: dict(d, revealed=True)):
            # 当前选中 demo，但相对路径仅在 bridge 中唯一存在 -> 自动定位
            res = await self.frame("path.reveal", path="only_in_bridge.js", projectId="demo")
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["data"]["path"], str(unique_file))
            # 当前选中 demo 且 demo 自身存在 README.md -> 优先命中当前工作区
            res_primary = await self.frame("path.reveal", path="README.md", projectId="demo")
            self.assertEqual(res_primary["data"]["path"], str(shared_a))
            # demo 不存在 dup.txt，但 bridge 和 third 同时存在 -> 不瞎猜，报 not_found
            res_amb = await self.frame("path.reveal", path="dup.txt", projectId="demo")
            self.assertFalse(res_amb["ok"])
            self.assertEqual(res_amb["error"]["code"], "not_found")

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux desktop launcher")
    async def test_linux_fallback_opens_parent_only(self):
        with patch.dict(os.environ, DISPLAY=":fixture"), patch.object(path_reveal.shutil, "which",
                side_effect=lambda n: "/usr/bin/"+n), patch.object(path_reveal.subprocess, "run") as bus, patch.object(
                path_reveal.subprocess,"Popen") as launch:
            bus.return_value.returncode = 0
            self.assertTrue(path_reveal.show_target({"path":str(self.file),"kind":"file"})["revealed"])
            args = bus.call_args.args[0]
            self.assertIn("org.freedesktop.FileManager1.ShowItems",args)
            self.assertIn(self.file.as_uri(),args[-2])
            launch.assert_not_called()
            bus.return_value.returncode = 1
            path_reveal.show_target({"path":str(self.file),"kind":"file"})
            self.assertEqual(launch.call_args.args[0], ["/usr/bin/xdg-open", str(self.workspace)+"/."])
            path_reveal.show_target({"path":str(self.workspace),"kind":"directory"})
            self.assertIn("org.freedesktop.FileManager1.ShowFolders",bus.call_args.args[0])

    def test_windows_shell_handles_comma_paths_and_errors(self):
        class ComError(Exception):
            pass

        com = Mock()
        shell = Mock()
        dispatch = Mock()
        modules = {
            "pythoncom": com,
            "pywintypes": Mock(com_error=ComError, error=OSError),
            "win32com.client": Mock(Dispatch=dispatch),
            "win32com.shell": Mock(shell=shell),
        }
        with patch.dict(sys.modules, modules):
            for value in (r"D:\项目\只有,逗号.txt", r"D:\项目\成片 中文,第 3 版.txt"):
                target = PureWindowsPath(value)
                item = object()
                shell.SHILCreateFromPath.return_value = (item, 0)
                path_reveal.reveal_windows(target, "file")
                shell.SHILCreateFromPath.assert_called_with(value, 0)
                shell.SHOpenFolderAndSelectItems.assert_called_with(item, ())
            dispatch.assert_not_called()

            folder = r"D:\项目\目录,无空格"
            path_reveal.reveal_windows(PureWindowsPath(folder), "directory")
            dispatch.assert_called_once_with("Shell.Application")
            dispatch.return_value.Explore.assert_called_once_with(folder)

            shell.SHOpenFolderAndSelectItems.side_effect = ComError()
            with self.assertRaises(path_reveal.RevealError) as failure:
                path_reveal.reveal_windows(target, "file")
            self.assertEqual(failure.exception.code, "unavailable")
            self.assertEqual(com.CoInitializeEx.call_count, 4)
            self.assertEqual(com.CoUninitialize.call_count, 4)

    async def test_machine_plugin_grant_unlocks_outside_workspace_reveal(self):
        with self.admin.store.tx() as db:
            db.execute("INSERT OR REPLACE INTO current_links VALUES (?, ?)", ("fixture", "conn-1"))
            db.execute("INSERT OR REPLACE INTO connections VALUES (?, ?)", ("conn-1", "Gemini"))
            db.execute(
                "INSERT OR REPLACE INTO policies VALUES (?, ?, ?, ?)",
                ("conn-1", "demo", 1, json.dumps({"plugins": {"machine": "deny", "machine_ops": "deny"}})),
            )

        self.admin.account_access = lambda: self.admin.store.has_plugin_grant("fixture", ("machine", "machine_ops"))
        self.assertFalse(self.admin.account_access())
        with patch.object(native_host, "desktop_available", return_value=True), patch.object(
                native_host, "show_target", side_effect=lambda d: dict(d, revealed=True)):
            denied = await self.frame("path.reveal", path=str(self.outside))
            self.assertFalse(denied["ok"])
            self.assertEqual(denied["error"]["code"], "outside_workspace")

            with self.admin.store.tx() as db:
                db.execute(
                    "UPDATE policies SET revision=2, data=? WHERE cid=? AND project=?",
                    (json.dumps({"plugins": {"machine": "allow", "machine_ops": "deny"}}), "conn-1", "demo"),
                )
            self.assertTrue(self.admin.account_access())
            allowed = await self.frame("path.reveal", path=str(self.outside))
            self.assertTrue(allowed["ok"], allowed)
            self.assertEqual(allowed["data"]["path"], str(self.outside.resolve()))

            blocked_state = await self.frame("path.reveal", path=str(self.state))
            self.assertFalse(blocked_state["ok"])
            self.assertEqual(blocked_state["error"]["code"], "invalid_path")

    async def test_path_read_attachment_chunks_and_safety_filters(self):
        img = self.workspace / "idle.png"
        payload = (b"\x89PNG\r\n\x1a\n" + b"ABCD" * 1200)
        img.write_bytes(payload)
        bad_exe = self.workspace / "tool.exe"
        bad_exe.write_bytes(b"MZ")

        c1 = await self.frame("path.read_attachment", path=img.name, offset=0, length=2000)
        self.assertTrue(c1["ok"], c1)
        self.assertEqual(c1["data"]["fileName"], "idle.png")
        self.assertEqual(c1["data"]["mimeType"], "image/png")
        self.assertFalse(c1["data"]["eof"])

        import base64
        buf = bytearray(base64.b64decode(c1["data"]["dataB64"]))
        nxt = c1["data"]["nextOffset"]
        while not c1["data"]["eof"]:
            c1 = await self.frame("path.read_attachment", path=img.name, offset=nxt, length=2000)
            self.assertTrue(c1["ok"], c1)
            buf.extend(base64.b64decode(c1["data"]["dataB64"]))
            nxt = c1["data"]["nextOffset"]
        self.assertEqual(bytes(buf), payload)

        disallowed = await self.frame("path.read_attachment", path=bad_exe.name)
        self.assertFalse(disallowed["ok"])
        self.assertEqual(disallowed["error"]["code"], "invalid_path")

        outside_img = self.root / "outside.png"
        outside_img.write_bytes(payload)
        denied = await self.frame("path.read_attachment", path=str(outside_img))
        self.assertFalse(denied["ok"])
        self.assertEqual(denied["error"]["code"], "outside_workspace")

        self.admin.account_access = lambda: True
        allowed = await self.frame("path.read_attachment", path=str(outside_img))
        self.assertTrue(allowed["ok"], allowed)
