import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from gemini_bridge import native_host


class TunnelRefreshTests(unittest.TestCase):
    def test_is_tailscale_origin(self):
        self.assertTrue(native_host.is_tailscale_origin("https://my-pc.tail12345.ts.net"))
        self.assertTrue(native_host.is_tailscale_origin("https://my-pc.tail12345.ts.net/mcp"))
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
                json.dumps({"origin": "https://demo-pc.tailabcde.ts.net", "port": 47645}),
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
