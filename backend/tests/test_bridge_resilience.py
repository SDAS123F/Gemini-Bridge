import asyncio
import io
import json
import os
from pathlib import Path
import sqlite3
import struct
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch
import zipfile

from starlette.requests import ClientDisconnect
from gemini_bridge import command_runtime as commands, files, native_host as host, self_updater as updater
from gemini_bridge.control_store import Store
from gemini_bridge.settings import state_lock


class ResilienceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.target = self.root / "data.bin"
        self.req = SimpleNamespace(path_params={"ticket": "test"}, headers={}, method="GET")

    def ticket(self, _):
        return {"path": str(self.target), "overwrite": True}

    async def test_upload_disconnect_and_form_cleanup(self):
        async def stream():
            yield b"partial"
            raise ClientDisconnect()

        self.target.write_bytes(b"old")
        upload = files.make_upload_handler(self.ticket)
        self.req.stream = stream
        self.assertEqual((await upload(self.req)).status_code, 499)
        self.req.headers["content-type"] = "multipart/form-data"
        self.req.form = AsyncMock(side_effect=ClientDisconnect())
        self.assertEqual((await upload(self.req)).status_code, 499)
        form = Mock()
        form.values.return_value = []
        form.close = AsyncMock(side_effect=OSError())
        self.req.form = AsyncMock(return_value=form)
        with self.assertRaises(OSError):
            await upload(self.req)
        self.assertEqual(self.target.read_bytes(), b"old")
        self.assertEqual(list(self.root.iterdir()), [self.target])

    async def test_download_closes_on_disconnect_before_and_during_body(self):
        download = files.make_download_handler(self.ticket)
        self.target.write_bytes(b"x" * 300000)
        for stage in ("http.response.start", "http.response.body"):
            async def send(event):
                if event["type"] == stage:
                    raise OSError("disconnect")

            response = await download(self.req)
            await response({"type": "http", "asgi": {"spec_version": "2.4"}}, AsyncMock(), send)
            self.target.rename(self.root / "renamed")
            (self.root / "renamed").rename(self.target)
        with patch.object(files.mimetypes, "guess_type", side_effect=ValueError()):
            with self.assertRaises(ValueError):
                await download(self.req)
        self.target.unlink()

    def test_short_frames_invalid_json_truncated_tail_and_pipe_close(self):
        class Short(io.BytesIO):
            def read(self, n):
                return super().read(min(n, 2))

            def write(self, data):
                return super().write(data[:3])

        def frame(data):
            return struct.pack("=I", len(data)) + data

        output = Short()
        data = frame(b"!") + frame(b"{}") + frame(b"null")[:-1]
        host.serve_frames(Short(data), output)
        result = io.BytesIO(output.getvalue())
        for code in ("invalid_json", "version"):
            length, = struct.unpack("=I", result.read(4))
            self.assertEqual(json.loads(result.read(length))["error"]["code"], code)
        self.assertFalse(result.read())
        host.serve_frames(Short(data), Mock(write=Mock(side_effect=BrokenPipeError())))
        output.close()
        host.serve_frames(Short(data), output)

    def test_refresh_lock_and_failed_reconnect(self):
        with state_lock(self.root / "tunnel-refresh"):
            with self.assertRaises(host.Problem) as err:
                host.refresh_tailscale_tunnel(self.root)
            self.assertEqual(err.exception.code, "tunnel_busy")
        with (patch.object(host, "read_json", return_value={"origin": "test", "port": 12345}),
              patch.object(host, "is_tailscale_origin", return_value=True),
              patch.object(host, "_find_tailscale_bin", return_value="tailscale"),
              patch.object(host.subprocess, "run") as run):
            for failure in (Mock(returncode=1), OSError(), subprocess.TimeoutExpired("up", 1)):
                run.side_effect = [Mock(returncode=0), failure]
                with self.assertRaisesRegex(host.Problem, "已断开.*重新连接"):
                    host.refresh_tailscale_tunnel(self.root)
            self.assertEqual(run.call_count, 6)

    def test_schema_and_migration_rollback_together(self):
        path = self.root / "control.db"
        with patch.object(Store, "migrate_notes", side_effect=RuntimeError()):
            with self.assertRaises(RuntimeError):
                Store(path)
        db = sqlite3.connect(path)
        try:
            self.assertIsNone(db.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchone())
        finally:
            db.close()
        store = Store(path)
        with store.tx() as db:
            self.assertEqual(db.execute("PRAGMA busy_timeout").fetchone()[0], 5000)
        with self.assertRaises(sqlite3.ProgrammingError):
            db.execute("SELECT 1")

    async def test_windows_termination_and_close_errors_release_waiters(self):
        handle = Mock()
        handle.terminate.side_effect = OSError("terminate")
        handle.close.side_effect = OSError("close")
        proc = Mock(returncode=None, stdout=asyncio.StreamReader(), stderr=asyncio.StreamReader())
        proc.kill.side_effect = lambda: setattr(proc, "returncode", 1)
        job = commands.Job("job", "cid", "proj", self.root, proc, windows_job=handle)
        jobs = commands.CommandJobs()
        watcher = asyncio.create_task(jobs.watch(job))
        result = await jobs.stop(job)
        await watcher
        proc.kill.assert_called_once()
        self.assertEqual(result.state, "failed")
        self.assertIn("close", result.stderr_tail)
        if os.name == "nt":
            job.stdout.extend("你好\n".encode() + "中文".encode("gbk"))
            self.assertEqual(job.result().stdout_tail, "你好\n中文")

    def test_update_source_proxy_and_zip_validation(self):
        for url in ("https://codeload.github.com/other/repo/zip/main",
                    "https://objects.githubusercontent.com/pkg.zip",
                    updater.ALLOWED_DOWNLOAD_PREFIXES[0] + "%2e%2e/pkg.zip"):
            with self.assertRaises(ValueError):
                updater.apply_plus_update(self.root, url, downloader=Mock())
        with self.assertRaises(ValueError):
            updater._PinnedRedirect().redirect_request(None, None, 302, "", {}, "https://example.invalid/")
        for fetch in (Mock(side_effect=OSError("proxy-detail")), lambda: []):
            reply = updater.check_plus_update(self.root, force=True, fetcher=fetch)
            self.assertFalse(reply["ok"])
            self.assertNotIn("proxy-detail", reply["error"])
        for names in (("a", "A"), ("../bad",), ("a:b",)):
            with zipfile.ZipFile(self.target, "w") as archive:
                for name in names:
                    archive.writestr(name, "x")
            with self.assertRaises(ValueError):
                updater._safe_extract_zip(self.target, self.root / "out")

    @unittest.skipUnless(os.name == "nt", "Windows job handles")
    def test_process_exit_signal_can_lag_accounting(self):
        from gemini_bridge import windows_jobs as win
        handle = win.PowerShellJob(Mock(), Mock())
        child = Mock()
        handle.exiting[1] = child
        with (patch.object(win.win32job, "QueryInformationJobObject", return_value={"ActiveProcesses": 0}),
              patch.object(win.win32event, "WaitForSingleObject", side_effect=[win.win32event.WAIT_TIMEOUT, 0])):
            self.assertEqual(handle.active_processes(), 1)
            self.assertEqual(handle.active_processes(), 0)
        handle.close()
        child.Close.assert_called_once()
        handle.stopping.Close.assert_called_once()

    def test_updater_payload_and_failed_rollback_preserves_backup(self):
        for sub in ("backend", "plugins"):
            (self.root / "source" / sub).mkdir(parents=True)
        self.assertEqual(updater._locate_payload_roots(self.root)[0], self.root / "source")
        (self.root / "other/source/backend").mkdir(parents=True)
        with self.assertRaises(ValueError):
            updater._locate_payload_roots(self.root)
        journal = updater._Journal(self.root / "source")
        self.target.write_bytes(b"old")
        new = self.root / "new"
        new.write_bytes(b"new")
        journal.write(self.target, new)
        with patch.object(updater, "_replace_file", side_effect=PermissionError()):
            with self.assertRaises(updater.RollbackError):
                journal.rollback()
        self.assertEqual(next(self.root.glob("recovery-*/*")).read_bytes(), b"old")

    def test_update_rollback_on_locked_extension_and_metadata_failure(self):
        source = self.root / "src"
        old = source / "backend" / "module.py"
        old.parent.mkdir(parents=True)
        old.write_bytes(b"old")
        ext = self.root / "extension-chromium"
        ext.mkdir()
        locked = ext / "main.js"
        locked.write_bytes(b"old")
        cache = self.root / "update-cache.json"
        cache.write_text('{"latestVersion":"2"}')

        def download(_, dest):
            with zipfile.ZipFile(dest, "w") as archive:
                archive.writestr("source/backend/module.py", "new")
                archive.writestr("source/backend/new.py", "new")
                archive.writestr("extension-chromium/main.js", "new")

        replace = os.replace
        for blocked in (locked, cache):
            def replace_except_locked(src, dst):
                if Path(dst) == blocked:
                    raise PermissionError()
                return replace(src, dst)

            with patch.object(os, "replace", replace_except_locked), self.assertRaises(PermissionError):
                updater.apply_plus_update(self.root, updater.ALLOWED_DOWNLOAD_PREFIXES[0] + "v1/pkg.zip",
                                          source_root=source, downloader=download, target_version="1")
            self.assertEqual(locked.read_bytes(), b"old")
            self.assertEqual(old.read_bytes(), b"old")
            self.assertEqual(list(old.parent.iterdir()), [old])
            self.assertFalse((self.root / "plus-version.json").exists())
