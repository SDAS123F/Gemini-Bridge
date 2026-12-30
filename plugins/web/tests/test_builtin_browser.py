"""Unit and real-browser integration tests for the built-in visible browser."""
from __future__ import annotations

import asyncio
import http.server
import json
import os
from pathlib import Path
import socketserver
import tempfile
import threading
import unittest

from mcp.server.fastmcp import FastMCP

from gemini_bridge_web import agent_browser
from gemini_bridge_web.plugin import BUILTIN_TOOLS, WebPlugin


class _StubCtx:
    def __init__(self, state_dir: Path):
        self.mcp = FastMCP("test-web-schema")
        self.state = state_dir
        self.registered = None
        self.cleanup = []
        self.shutdown = []

    def register_tools(self, tools, resolve, **kwargs):
        self.registered = (tools, resolve, kwargs)

    def generated_downloads(self, key, output):
        pass

    def current_call(self):
        return ("cid_test", None, None)


def _walk_schema_for_refs(obj, path="") -> list[str]:
    bad = []
    if isinstance(obj, dict):
        if "$ref" in obj or "$defs" in obj:
            bad.append(f"{path}: found $ref/$defs")
        for k, v in obj.items():
            bad.extend(_walk_schema_for_refs(v, f"{path}.{k}"))
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            bad.extend(_walk_schema_for_refs(v, f"{path}[{i}]"))
    return bad


TEST_HTML = """<!doctype html>
<html>
<head><meta charset="utf-8"><title>内置浏览器测试页</title></head>
<body>
  <h1>交互测试</h1>
  <input id="kw" type="text" placeholder="输入关键词" />
  <button id="go" type="button" onclick="document.getElementById('out').textContent='结果:' + document.getElementById('kw').value">提交搜索</button>
  <div id="out">等待输入</div>
  <form id="searchForm" action="/search" method="get">
    <input id="q" name="q" type="search" placeholder="原生表单搜索" />
    <input id="q_submit" type="submit" style="display:none" />
    <label for="q_submit" aria-label="执行表单搜索">搜</label>
  </form>
  <a id="next" href="/gate">去验证页</a>
</body>
</html>"""

SEARCH_HTML = """<!doctype html>
<html>
<head><meta charset="utf-8"><title>搜索结果页</title></head>
<body><h1>已到达搜索结果页</h1></body>
</html>"""

GATE_HTML = """<!doctype html>
<html>
<head><meta charset="utf-8"><title>安全验证</title></head>
<body>
  <h2>人机验证</h2>
  <p>请完成安全验证：verify you are human</p>
  <div class="g-recaptcha">captcha</div>
  <input type="password" placeholder="密码" />
</body>
</html>"""


class _TestHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith("/gate"):
            html = GATE_HTML
        elif self.path.startswith("/search"):
            html = SEARCH_HTML
        else:
            html = TEST_HTML
        raw = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def log_message(self, format, *args):
        pass


class BuiltinBrowserTests(unittest.TestCase):
    def test_url_validation_blocks_dangerous_schemes(self) -> None:
        self.assertEqual(agent_browser.validate_public_url("https://example.com/a?b=1"), "https://example.com/a?b=1")
        self.assertEqual(agent_browser.validate_public_url("http://127.0.0.1:8080/"), "http://127.0.0.1:8080/")
        self.assertEqual(agent_browser.validate_public_url("github.com/trending"), "https://github.com/trending")
        for bad in (
            "file:///C:/Windows/win.ini",
            "chrome://settings",
            "javascript:alert(1)",
            "data:text/html,hi",
            "http://127.0.0.1:47645/mcp",
            "http://169.254.169.254/latest/meta-data/",
            "",
        ):
            with self.assertRaises(ValueError, msg=f"Should reject {bad}"):
                agent_browser.validate_public_url(bad)

    def test_action_summary_hides_input_values(self) -> None:
        summary = agent_browser.summarize_actions([
            {"action": "goto", "url": "https://example.com/login"},
            {"action": "fill", "ref": "e2", "value": "TOP_SECRET_PASSWORD_123"},
            {"action": "click", "ref": "e3"},
        ])
        self.assertNotIn("TOP_SECRET_PASSWORD_123", summary)
        self.assertIn("输入值已隐藏", summary)
        self.assertIn("example.com", summary)

    def test_builtin_tools_google_schema_compatible(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ctx = _StubCtx(Path(tmp))
            WebPlugin().register_tools(ctx)
            tools = asyncio.run(ctx.mcp.list_tools())
            by_name = {t.name: t for t in tools}
            for name in BUILTIN_TOOLS:
                self.assertIn(name, by_name, f"Missing tool {name}")
                issues = _walk_schema_for_refs(by_name[name].inputSchema, name)
                self.assertEqual(issues, [], f"Schema not Gemini-safe for {name}: {issues}")
                if name in {"browser_open", "browser_snapshot", "browser_act"}:
                    schema = by_name[name].inputSchema
                    key = schema["properties"]["tab_key"]
                    self.assertEqual((key["type"], key["default"]), ("string", ""))
                    self.assertNotIn("tab_key", schema.get("required", []))
                    self.assertNotIn("$ref", str(schema))

    def test_real_browser_open_act_tabs_and_gate_detection(self) -> None:
        binary = agent_browser.find_local_browser_binary()
        if not binary and not os.environ.get("GEMINI_BRIDGE_WEB_BROWSER_BIN"):
            self.skipTest("No local Chrome/Edge binary found for real browser test.")

        server = socketserver.TCPServer(("127.0.0.1", 0), _TestHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base_url = f"http://127.0.0.1:{port}"

        async def scenario():
            with tempfile.TemporaryDirectory() as tmp:
                mgr = agent_browser.BuiltinBrowserManager(Path(tmp))
                try:
                    # 1. Open test page in headless mode for CI stability
                    snap, webp = await mgr.open_url(cid="c1", url=base_url, headless=True, include_screenshot=True)
                    self.assertEqual(snap["title"], "内置浏览器测试页")
                    self.assertTrue(webp and len(webp) > 200)
                    self.assertFalse(snap["needs_human_action"])

                    by_kind = {el["kind"]: el["ref"] for el in snap["elements"]}
                    input_ref = next(el["ref"] for el in snap["elements"] if el["kind"].startswith("input"))
                    btn_ref = next(el["ref"] for el in snap["elements"] if el["kind"] == "button")
                    link_ref = next(el["ref"] for el in snap["elements"] if el["kind"] == "a")

                    # 2. Batch fill + click + extract via @e refs with AI cursor trace enabled for test
                    mgr._cursor_force_in_headless = True
                    snap2, webp2 = await mgr.run_actions(
                        cid="c1",
                        steps=[
                            {"action": "fill", "ref": input_ref, "value": "Antigravity"},
                            {"action": "click", "ref": btn_ref},
                            {"action": "scroll", "direction": "down", "amount": 200},
                            {"action": "extract", "selector": "#out"},
                        ],
                        include_screenshot=True,
                    )
                    self.assertTrue(webp2 and len(webp2) > 200)
                    self.assertEqual(snap2["extracted"][0]["text"], "结果:Antigravity")
                    cursor_state = await mgr._active_page.evaluate(
                        """() => ({
                            hasRoot: Boolean(document.getElementById('__gb_agent_hl_root')),
                            hasCanvas: Boolean(document.getElementById('__gb_agent_trail')),
                            hasCursor: Boolean(document.getElementById('__gb_agent_cursor_el')),
                            visibility: document.getElementById('__gb_agent_hl_root')?.style?.visibility || 'visible',
                            lastAction: window.__gb_agent_cursor?.lastAction || '',
                            lastLabel: window.__gb_agent_cursor?.lastLabel || '',
                            lastX: window.__gb_agent_cursor?.lastX || 0,
                            lastY: window.__gb_agent_cursor?.lastY || 0,
                        })"""
                    )
                    self.assertTrue(cursor_state["hasRoot"])
                    self.assertTrue(cursor_state["hasCanvas"])
                    self.assertTrue(cursor_state["hasCursor"])
                    self.assertEqual(cursor_state["visibility"], "visible")
                    self.assertEqual(cursor_state["lastAction"], "scroll")
                    self.assertGreater(cursor_state["lastX"], 0)
                    self.assertGreater(cursor_state["lastY"], 0)

                    # 2.1 Verify text-locator click also moves virtual cursor (no css selector needed)
                    await mgr.run_actions(
                        cid="c1",
                        steps=[{"action": "click", "text": "提交搜索"}],
                        include_screenshot=False,
                    )
                    text_click_state = await mgr._active_page.evaluate(
                        "() => ({ lastAction: window.__gb_agent_cursor?.lastAction || '', lastLabel: window.__gb_agent_cursor?.lastLabel || '' })"
                    )
                    self.assertEqual(text_click_state["lastAction"], "click")
                    self.assertIn("提交搜索", text_click_state["lastLabel"])

                    # 2.2 Verify cursor_settings.json dynamically disables/enables cursor without restart
                    cursor_cfg = mgr.profile_dir / agent_browser.CURSOR_SETTINGS_FILE
                    cursor_cfg.write_text('{"enabled": false}', encoding="utf-8")
                    self.assertFalse(mgr.is_cursor_enabled())
                    await mgr.snapshot(cid="c1", include_screenshot=False)
                    self.assertFalse(await mgr._active_page.evaluate("() => !!document.getElementById('__gb_agent_hl_root')"))
                    cursor_cfg.write_text('{"enabled": true}', encoding="utf-8")
                    self.assertTrue(mgr.is_cursor_enabled())
                    mgr._cursor_force_in_headless = False

                    # 2.5 Native HTML <form> submit=True navigates cleanly even without JS submit handlers
                    form_input_ref = next(el["ref"] for el in snap2["elements"] if el["kind"] == "input:search")
                    label_refs = [el["ref"] for el in snap2["elements"] if el["kind"] == "label"]
                    self.assertTrue(label_refs, "Should index clickable <label for=submit>")
                    snap_search, _ = await mgr.run_actions(
                        cid="c1",
                        steps=[{"action": "fill", "ref": form_input_ref, "value": "Gemini MCP", "submit": True}],
                        include_screenshot=False,
                    )
                    self.assertEqual(snap_search["title"], "搜索结果页")
                    self.assertIn("/search?q=Gemini+MCP", snap_search["url"])
                    # Go back to main test page before continuing
                    snap_back, _ = await mgr.run_actions(cid="c1", steps=[{"action": "back"}], include_screenshot=False)
                    link_ref = next(el["ref"] for el in snap_back["elements"] if el["kind"] == "a")

                    # 3. Navigate to CAPTCHA + password gate page and verify human handoff detection
                    snap3, _ = await mgr.run_actions(
                        cid="c1",
                        steps=[{"action": "click", "ref": link_ref}],
                        include_screenshot=False,
                    )
                    self.assertTrue(snap3["needs_human_action"])
                    self.assertTrue(snap3["gates"]["captcha"])
                    self.assertTrue(snap3["gates"]["password_login"])

                    # 4. Multi-tab management
                    tabs_new = await mgr.manage_tabs(cid="c1", action="new", url=base_url)
                    self.assertEqual(len(tabs_new["tabs"]), 2)
                    tabs_sw = await mgr.manage_tabs(cid="c1", action="switch", index=0)
                    self.assertTrue(tabs_sw["tabs"][0]["active"])
                    tabs_cl = await mgr.manage_tabs(cid="c1", action="close", index=1)
                    self.assertEqual(len(tabs_cl["tabs"]), 1)

                    # 4.5 Synced cookies import & clear marker applied to real browser context
                    sync_file = mgr.profile_dir / "synced_cookies.json"
                    sync_file.write_text(
                        json.dumps({
                            "version": 1,
                            "syncedAt": 1700000000,
                            "count": 1,
                            "cookies": [{
                                "name": "gb_inherited_cookie",
                                "value": "ok_value",
                                "domain": "127.0.0.1",
                                "path": "/",
                                "httpOnly": False,
                                "secure": False,
                            }],
                        }),
                        encoding="utf-8",
                    )
                    await mgr.snapshot(cid="c1", include_screenshot=False)
                    cookies_after = await mgr._context.cookies()
                    self.assertTrue(any(c["name"] == "gb_inherited_cookie" and c["value"] == "ok_value" for c in cookies_after))
                    self.assertFalse(sync_file.exists(), "Plaintext synced_cookies.json should be burned after import")

                    (mgr.profile_dir / "cookies_clear_marker.json").write_text('{"clearedAt": 1700000001}', encoding="utf-8")
                    sync_file.unlink(missing_ok=True)
                    await mgr.snapshot(cid="c1", include_screenshot=False)
                    cookies_cleared = await mgr._context.cookies()
                    self.assertFalse(any(c["name"] == "gb_inherited_cookie" for c in cookies_cleared))

                    # 5. Close & wipe temp profile
                    closed = await mgr.close(clear_profile=True)
                    self.assertTrue(closed["closed"])
                finally:
                    await mgr.shutdown()

        try:
            asyncio.run(scenario())
        finally:
            server.shutdown()
            server.server_close()


class BrowserPolicies(unittest.IsolatedAsyncioTestCase):
    async def test_real_keyed_tabs_popup_close_and_recovery(self):
        with tempfile.TemporaryDirectory() as td:
            mgr = agent_browser.BuiltinBrowserManager(Path(td))
            opts = dict(cid="shared", include_screenshot=False)

            async def open_tab(key):
                return await mgr.open_url(**opts, tab_key=key, headless=True)

            async def fill(key):
                await mgr.run_actions(**opts, tab_key=key, steps=[
                    {"action": "fill", "selector": "input", "value": key}])

            try:
                await asyncio.gather(open_tab("chat_a"), open_tab("chat_b"))
                a, b = (mgr._key_pages[k] for k in ("chat_a", "chat_b"))
                self.assertIs(a.context, b.context)
                self.assertEqual(len(a.context.pages), 2)
                for page, name in ((a, "first"), (b, "second")):
                    await page.set_content(f"<title>{name}</title><input>")
                await a.evaluate("console.error('first only')")
                await asyncio.gather(fill("chat_b"), fill("chat_a"))
                for key, name, page in (("chat_a", "first", a), ("chat_b", "second", b)):
                    self.assertEqual(await page.input_value("input"), key)
                    snap, _ = await mgr.snapshot(**opts, tab_key=key)
                    self.assertEqual(snap["title"], name)
                    self.assertEqual(len(snap["tabs"]), 1)
                    self.assertEqual("first only" in snap["console_errors"], page is a)
                with self.assertRaises(ValueError):
                    await mgr.run_actions(**opts, tab_key="chat_b", steps=[{"action": "switch_tab", "index": 1}])
                # A keyboard key must never replace the group key of later steps.
                await mgr.run_actions(**opts, tab_key="chat_b", steps=[
                    {"action": "press", "key": "Escape"}, {"action": "new_tab"},
                    {"action": "switch_tab", "index": 0}, {"action": "close_tab", "index": 1}])
                self.assertIs(mgr._key_pages["chat_b"], b)
                self.assertEqual(set(mgr._key_pages), {"chat_a", "chat_b"})
                await open_tab("")
                legacy = mgr._active_page
                async with a.expect_popup() as event:
                    await a.evaluate("() => { window.open('about:blank'); }")
                popup = await event.value
                self.assertIs(mgr._key_pages["chat_a"], popup)
                self.assertIs(mgr._active_page, legacy)
                await mgr.run_actions(**opts, tab_key="chat_a", steps=[{"action": "close_tab"}])
                self.assertIs(mgr._key_pages["chat_a"], a)
                await a.close()
                self.assertNotIn("chat_a", mgr._key_pages)
                self.assertNotIn(id(a), mgr._page_keys)
                with self.assertRaises(ValueError):
                    await mgr.snapshot(**opts, tab_key="chat_a")
                await open_tab("chat_a")
                self.assertIsNot(mgr._key_pages["chat_a"], b)
                self.assertIs(mgr._active_page, legacy)
                self.assertEqual(await b.input_value("input"), "chat_b")
                with self.assertRaises(ValueError):
                    await mgr.snapshot(**opts, tab_key="x" * 129)
                await b.context.close()
                await open_tab("chat_a")
                self.assertNotIn("chat_b", mgr._key_pages)
            finally:
                await mgr.shutdown()
            self.assertFalse(mgr._page_keys or mgr._key_pages or mgr._hooked_pages)

    async def test_no_replay_after_click_or_submit(self):
        from unittest.mock import AsyncMock
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as td:
            mgr = agent_browser.BuiltinBrowserManager(Path(td))
            page = SimpleNamespace(url="about:blank", frames=[])
            loc = AsyncMock()
            loc.page = page
            loc.click.side_effect = TimeoutError
            with self.assertRaises(TimeoutError):
                await mgr._safe_click(loc)
            loc.click.assert_awaited_once()
            mgr._wait_after_possible_navigation = AsyncMock(return_value=False)
            await mgr._submit_form(page, loc, page.url)
            loc.evaluate.assert_awaited_once()
            loc.press.assert_not_awaited()

    async def test_owner_and_frozen_animation(self):
        from unittest.mock import AsyncMock
        with tempfile.TemporaryDirectory() as td:
            mgr = agent_browser.BuiltinBrowserManager(Path(td))
            mgr._owner_cid = "owner"
            with self.assertRaises(ValueError):
                await mgr.manage_tabs(cid="other")
            with self.assertRaises(ValueError):
                await mgr.close(cid="other", clear_profile=True)
            async def frozen(*args):
                await asyncio.sleep(30)
            page = AsyncMock()
            page.evaluate.side_effect = frozen
            async with asyncio.timeout(2):
                await mgr._animate_scroll(page, "down", 100)
            page.evaluate.assert_awaited()
            self.assertNotIn("innerHTML", agent_browser.AGENT_CURSOR_JS)

    async def test_clear_failure_and_next_cookie_generation(self):
        from unittest.mock import AsyncMock
        from gemini_bridge.state_io import clear_pending, publish_cookies
        with tempfile.TemporaryDirectory() as td:
            mgr = agent_browser.BuiltinBrowserManager(Path(td))
            mgr._context = AsyncMock()
            clear_pending(mgr.profile_dir)
            publish_cookies(mgr.profile_dir, {"cookies": [{"name": "a", "domain": "example.org", "value": "b"}]})
            mgr._context.clear_cookies.side_effect = OSError
            with self.assertRaises(OSError):
                await mgr._sync_imported_cookies()
            mgr._context.add_cookies.assert_not_awaited()
            mgr._context.clear_cookies.side_effect = None
            self.assertEqual(await mgr._sync_imported_cookies(), 1)
            self.assertEqual(await mgr._sync_imported_cookies(), 0)
            self.assertFalse(list(mgr.profile_dir.glob(".import-*")))

    async def test_protected_frame_and_final_cookie_filter(self):
        from types import SimpleNamespace
        from unittest.mock import AsyncMock
        from gemini_bridge.safety import EXCLUDED_COOKIE_DOMAINS
        import json
        with tempfile.TemporaryDirectory() as td:
            page = SimpleNamespace(url="about:blank", frames=[SimpleNamespace(url="https://accounts.google.com/")])
            self.assertTrue(agent_browser.google_read_only(page))
            mgr = agent_browser.BuiltinBrowserManager(Path(td))
            mgr._context = AsyncMock()
            mgr.profile_dir.mkdir()
            blocked = [prefix + domain + suffix for prefix in ("", ".sub.")
                       for domain in EXCLUDED_COOKIE_DOMAINS for suffix in ("", ".")]
            data = [{"name": "test", "value": "sample", "domain": host} for host in blocked + ["example.org"]]
            (mgr.profile_dir / "synced_cookies.json").write_text(json.dumps({"cookies": data}))
            self.assertEqual(await mgr._sync_imported_cookies(), 1)
            self.assertEqual(mgr._context.add_cookies.await_args.args[0][0]["domain"], "example.org")


if __name__ == "__main__":
    unittest.main()
