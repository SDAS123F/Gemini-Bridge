import json
import uuid
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from gemini_bridge import native_host


class TunnelRefreshTests(unittest.TestCase):
    def test_incomplete_runtime_metadata_reports_offline(self):
        with tempfile.TemporaryDirectory() as tmp:
            for data in ("[", "[]", '{"origin":"https://example.org"}', '{"port":99999}'):
                (Path(tmp) / "runtime.json").write_text(data, encoding="utf8")
                self.assertEqual(native_host.health(Path(tmp)), (None, {}))

    def test_origin_port_and_authority(self):
        from gemini_bridge.settings import validate_origin
        for authority in ("host:bad", "host:65536", "host:0", "host:", "bad host", "@host", "host?"):
            with self.assertRaises(ValueError):
                validate_origin("https://" + authority, 47645)
        self.assertEqual(validate_origin("https://[::1]:443/", 47645), "https://[::1]:443")

    def test_is_tailscale_origin(self):
        self.assertTrue(native_host.is_tailscale_origin("https://" + uuid.uuid4().hex + ".ts.net"))
        self.assertTrue(native_host.is_tailscale_origin("https://" + uuid.uuid4().hex + ".ts.net/mcp"))
        self.assertFalse(native_host.is_tailscale_origin("https://foo.trycloudflare.com"))
        self.assertFalse(native_host.is_tailscale_origin("https://ts.net"))
        self.assertFalse(native_host.is_tailscale_origin(""))

    def test_rejects_non_tailscale_origin(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            (d / "runtime.json").write_text(
                json.dumps({"origin": "https://demo.trycloudflare.com", "port": 47645}),
                encoding="utf-8",
            )
            with self.assertRaises(native_host.Problem) as ctx:
                native_host.refresh_tailscale_tunnel(d)
            self.assertEqual(ctx.exception.code, "not_tailscale")

    def test_runs_exact_three_tailscale_steps_without_shell(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            (d / "runtime.json").write_text(
                json.dumps({"origin": "https://" + uuid.uuid4().hex + ".ts.net", "port": 47645}),
                encoding="utf-8",
            )
            calls = []

            def fake_run(argv, **kwargs):
                self.assertFalse(kwargs.get("shell", False))
                calls.append(argv)
                return subprocess.CompletedProcess(argv, 0, stdout="ok", stderr="")

            with mock.patch.object(native_host, "_find_tailscale_bin", return_value="tailscale"), mock.patch.object(
                native_host.subprocess, "run", side_effect=fake_run
            ):
                res = native_host.refresh_tailscale_tunnel(d)

            self.assertTrue(res["refreshed"])
            self.assertEqual(res["port"], 47645)
            self.assertEqual(
                calls,
                [
                    ["tailscale", "down"],
                    ["tailscale", "up", "--timeout=15s"],
                    ["tailscale", "funnel", "--bg", "47645"],
                ],
            )


if __name__ == "__main__":
    unittest.main()
