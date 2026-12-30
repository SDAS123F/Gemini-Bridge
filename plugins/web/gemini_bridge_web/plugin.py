"""MCP web tools, project scopes, and temporary image publishing."""
import asyncio
from dataclasses import dataclass
from functools import partial
import json
from pathlib import Path
import time
from typing import Annotated, Literal
from urllib.parse import urlsplit
import uuid

from mcp.server.fastmcp import Image
from mcp.types import ToolAnnotations
from pydantic import BaseModel, Field, model_validator

from gemini_bridge.permission_scope import Scope

from .agent_browser import BuiltinBrowserManager, summarize_actions, validate_public_url
from .browser import BrowserPool
from .network import Origin

RIGHT = "plugin:web"
NEW_SESSION = {"web_screenshot", "web_open"}
BUILTIN_TOOLS = {"browser_open", "browser_snapshot", "browser_act", "browser_tabs", "browser_close"}
TOOLS = NEW_SESSION | {"web_interact", "web_audit", "web_close"} | BUILTIN_TOOLS
WIDTH = Annotated[int, Field(ge=240, le=1920)]
HEIGHT = Annotated[int, Field(ge=200, le=1600)]
URL = Annotated[str, Field(min_length=1, max_length=4096)]
SELECTOR = Annotated[str, Field(min_length=1, max_length=500)]
SCHEME = Literal["light", "dark", "no-preference"]
TTL = 600
STEP_LABELS = {
    "click": "点击",
    "fill": "填表",
    "press": "按键",
    "hover": "悬停",
    "scroll": "滚动",
    "wait": "等待",
    "goto": "跳转",
    "set_viewport": "改变视口",
    "set_color_scheme": "切换配色",
    "text": "读取文字",
}


def approval_target(value):
    safe = "".join(char if char.isprintable() else " " for char in value)
    if len(safe) > 48:
        safe = safe[:48] + "…"
    return json.dumps(safe, ensure_ascii=False)


def interaction_summary(steps):
    entries = []
    for index, step in enumerate(steps, start=1):
        action = step["action"]
        label = STEP_LABELS[action]
        if step.get("selector"):
            label += " " + approval_target(step["selector"])
        if action == "fill":
            label += "（输入值已隐藏）"
        elif action == "goto":
            label += " " + approval_target(urlsplit(step["url"]).path or "/")
        elif action == "set_viewport":
            label += f" {step['width']}×{step['height']}"
        elif action == "set_color_scheme":
            label += " " + step["color_scheme"]
        entries.append(f"{index}. {label}")
    return f"共 {len(steps)} 步 · " + " · ".join(entries)


class WebStep(BaseModel, extra="forbid"):
    action: Literal["click", "fill", "press", "hover", "scroll", "wait", "goto",
                    "set_viewport", "set_color_scheme", "text"]
    selector: SELECTOR | None = None
    text: Annotated[str, Field(max_length=4096)] | None = None
    key: Annotated[str, Field(min_length=1, max_length=80)] | None = None
    url: URL | None = None
    width: WIDTH | None = None
    height: HEIGHT | None = None
    color_scheme: SCHEME | None = None
    ms: Annotated[int, Field(ge=0, le=3000)] | None = None
    x: Annotated[int, Field(ge=-3000, le=3000)] = 0
    y: Annotated[int, Field(ge=-3000, le=3000)] = 0

    @model_validator(mode="after")
    def require_payload(self):
        required = {
            "click": ("selector",), "fill": ("selector", "text"), "press": ("key",),
            "hover": ("selector",), "wait": ("ms",), "goto": ("url",),
            "set_viewport": ("width", "height"), "set_color_scheme": ("color_scheme",),
            "text": ("selector",),
        }
        for field in required.get(self.action, ()):
            if getattr(self, field) is None:
                raise ValueError(f"{self.action} requires {field}.")
        return self


async def run_steps(session, steps):
    page = session.page
    values = []
    for step in steps:
        session.origin.require(page.url)
        locator = page.locator(step.selector) if step.selector else None
        match step.action:
            case "click":
                await locator.click()
            case "fill":
                await locator.fill(step.text)
            case "press":
                if any(k in step.key.lower() for k in ("enter", "return", "\r", "\n")):
                    raise ValueError("请手动确认发送")
                await (locator.press(step.key) if locator else page.keyboard.press(step.key))
            case "hover":
                await locator.hover()
            case "scroll":
                await page.mouse.wheel(step.x, step.y)
            case "wait":
                await asyncio.sleep(step.ms / 1000)
            case "goto":
                await session.goto(step.url)
            case "set_viewport":
                await page.set_viewport_size({"width": step.width, "height": step.height})
            case "set_color_scheme":
                await page.emulate_media(color_scheme=step.color_scheme)
            case "text":
                values.append({"selector": step.selector, "text": (await locator.inner_text())[:2000]})
    return values


def cleanup_captures(output):
    cutoff = time.time() - 900
    for file in output.glob("screenshot-*.webp"):
        try:
            if file.stat().st_mtime < cutoff:
                file.unlink(missing_ok=True)
        except FileNotFoundError:
            continue


@dataclass(frozen=True)
class WebPlugin:
    id: str = "web"
    name: str = "内置浏览器与 Web 预览"
    description: str = "提供独立可视化内置浏览器（隔离 Profile、@e1 元素操控、多标签页）以及本机前端开发验页与截图。"
    permission_key: str = "web"
    risk: str = "normal"

    def register_tools(self, ctx):
        mcp = ctx.mcp
        pool = BrowserPool()
        builtin_browser = BuiltinBrowserManager(ctx.state)
        output = ctx.state / "web-captures"

        def parse_actions_json(raw: str) -> list[dict]:
            try:
                parsed = json.loads(raw)
            except Exception as exc:
                raise ValueError(f"actions_json 不是合法 JSON：{exc}") from exc
            if not isinstance(parsed, list) or not (1 <= len(parsed) <= 15):
                raise ValueError("actions_json 必须是包含 1–15 个动作对象的 JSON 数组。")
            for item in parsed:
                if not isinstance(item, dict) or not str(item.get("action") or "").strip():
                    raise ValueError("每个动作项必须是包含 `action` 字段的 JSON 对象。")
                act = str(item["action"]).strip().lower()
                if act in ("goto", "new_tab") and str(item.get("url") or "").strip():
                    validate_public_url(str(item["url"]))
            return parsed

        def resolve(resolver, cid, action, args):
            if action in BUILTIN_TOOLS:
                requested_project = args.get("project")
                project, _, checkout = resolver.projects.select(requested_project)
                if resolver.owner(checkout) != project:
                    raise PermissionError("Built-in browser requires one registered project.")
                if action == "browser_open":
                    raw_url = str(args.get("url") or "").strip()
                    detail = validate_public_url(raw_url) if raw_url else "内置浏览器起始页"
                elif action == "browser_act":
                    steps = parse_actions_json(str(args.get("actions_json") or ""))
                    detail = summarize_actions(steps)
                elif action == "browser_tabs":
                    tab_act = str(args.get("action") or "list")
                    raw_url = str(args.get("url") or "").strip()
                    if raw_url:
                        validate_public_url(raw_url)
                    detail = f"标签页 {tab_act}" + (f" {raw_url}" if raw_url else "")
                elif action == "browser_close":
                    detail = "关闭内置浏览器" + ("（清空缓存）" if args.get("clear_profile") else "")
                else:
                    detail = "读取内置浏览器当前页面快照"
                operations = []
                if action == "browser_act":
                    for step in steps:
                        op = {"action": str(step["action"]), "target": str(step.get("ref") or step.get("selector") or "")}
                        if step.get("url"):
                            op["host"] = urlsplit(validate_public_url(step["url"])).hostname
                        if step.get("submit"):
                            op["submit"] = True
                        if step.get("key"):
                            op["key"] = str(step["key"])
                        operations.append(op)
                return Scope(project, (RIGHT,), [], f"{action} {detail}"[:1800], operations=operations)

            if action in NEW_SESSION or (action == "web_audit" and not args.get("browser_session_id")):
                url = args.get("url")
                if not url:
                    raise ValueError("Provide either `url` or `browser_session_id`.")
                Origin.parse(url)
                requested_project = args.get("project")
            else:
                session = pool.lookup(args["browser_session_id"], cid)
                requested_project = session.project
                url = f"http://{session.origin.authority}/"
                for step in args.get("steps", ()):
                    if step["action"] == "goto":
                        session.origin.require(step["url"])
            project, _, checkout = resolver.projects.select(requested_project)
            if resolver.owner(checkout) != project:
                raise PermissionError("Web preview requires one registered project.")
            detail = url
            if action == "web_interact":
                detail += " · " + interaction_summary(args["steps"])
            if args.get("save_path"):
                target = resolver.projects.path(checkout, args["save_path"])
                return resolver.target_scope(project, (RIGHT, "write"), [target], action, detail)
            return Scope(project, (RIGHT,), [], f"{action} {detail}"[:1800])

        def active_grant():
            cid, scope, _ = ctx.current_call()

            def authorized():
                if cid not in ctx.auth.connections():
                    return False
                store = ctx.mcp.permissions.store
                with store.tx() as db:
                    _, policy = store.policy(db, cid, scope.project)
                return policy.get("plugins", {}).get("web") in {"ask", "allow"}

            return cid, scope.project, authorized

        async def save_capture(data, project, save_path):
            if save_path:
                _, _, checkout = ctx.projects.select(project)
                target = ctx.projects.path(checkout, save_path)
            else:
                output.mkdir(mode=0o700, parents=True, exist_ok=True)
                target = output / f"screenshot-{uuid.uuid4().hex}.webp"
            await asyncio.to_thread(ctx.write_bytes, target, data, False)
            ticket = ctx.auth.create_download_ticket(str(target), TTL)
            return {"screenshot_path": str(target), "download_url": f"{ctx.auth.issuer}/download/{ticket}",
                    "expires_in_seconds": TTL}

        async def result(session, full_page, save_path, **extra):
            summary, data = await session.capture(full_page)
            summary.update(await save_capture(data, session.project, save_path), **extra)
            return [json.dumps(summary, ensure_ascii=False), Image(data=data, format="webp")]

        async def open_page(url, width, height, wait_for, full_page, save_path, color_scheme, keep):
            cid, project, authorized = active_grant()
            session = await pool.create(Origin.parse(url), cid, project, authorized, width, height, color_scheme)
            kept = False
            try:
                async with asyncio.timeout(30):
                    await session.goto(url, wait_for)
                    extra = {"browser_session_id": session.id} if keep else {}
                    reply = await result(session, full_page, save_path, **extra)
                if keep:
                    pool.keep(session)
                    kept = True
                return reply
            finally:
                if not kept:
                    await pool.close(session)

        browser_action = ToolAnnotations(readOnlyHint=False, openWorldHint=False)

        @mcp.tool(annotations=browser_action)
        async def web_screenshot(
            url: URL, project: str | None = None, width: WIDTH = 1280, height: HEIGHT = 800,
            wait_for: SELECTOR | None = None, full_page: bool = False,
            save_path: str | None = None, color_scheme: SCHEME = "light",
        ) -> list:
            """Inspect a registered project's local web app in one call. Prefer this over cloud or built-in browsers for local UI checks. Returns a WebP screenshot and browser errors. Use project to select the registered project, or omit it for the default. save_path requires write permission and must be a new file."""
            return await open_page(url, width, height, wait_for, full_page, save_path, color_scheme, False)

        @mcp.tool(annotations=browser_action)
        async def web_open(
            url: URL, project: str | None = None, width: WIDTH = 1280, height: HEIGHT = 800,
            wait_for: SELECTOR | None = None, full_page: bool = False,
            save_path: str | None = None, color_scheme: SCHEME = "light",
        ) -> list:
            """Open a private session for a local app. Prefer this over cloud or built-in browsers for local UI checks. Returns a WebP screenshot, diagnostics, and browser_session_id for web_interact."""
            return await open_page(url, width, height, wait_for, full_page, save_path, color_scheme, True)

        @mcp.tool(annotations=browser_action)
        async def web_interact(
            browser_session_id: str, steps: Annotated[list[WebStep], Field(min_length=1, max_length=12)],
            full_page: bool = False, save_path: str | None = None,
        ) -> list:
            """Run up to 12 ordered actions in the same local browser session and return one WebP screenshot. Prefer this over cloud or built-in browsers for local UI checks. Use CSS or Playwright text selectors. For goto, the URL must use the session's original loopback host and port."""
            cid, _, _ = ctx.current_call()
            async with pool.use(browser_session_id, cid) as session, asyncio.timeout(40):
                values = await run_steps(session, steps)
                return await result(session, full_page, save_path, browser_session_id=browser_session_id, text_results=values)

        @mcp.tool(annotations=browser_action)
        async def web_audit(
            url: URL | None = None,
            browser_session_id: str | None = None,
            project: str | None = None,
            width: WIDTH = 1280,
            height: HEIGHT = 800,
            wait_for: SELECTOR | None = None,
            color_scheme: SCHEME = "light",
        ) -> dict:
            """Run a structured live UI & layout self-check on a local web app (pass either `url` for a one-shot check or an existing `browser_session_id`). Returns console/page/network errors, blank-screen detection, horizontal overflow elements, broken images, rendered text preview, headings, and clickable/fillable selector hints (前端项目自动验收体检：检测报错、白屏、横向溢出、裂图并返回可交互元素选择器，即使不看图片也能精准发现 UI 问题)."""
            if browser_session_id:
                cid, _, _ = ctx.current_call()
                async with pool.use(browser_session_id, cid) as session, asyncio.timeout(30):
                    out = await session.audit()
                    out["browser_session_id"] = browser_session_id
                    return out
            if not url:
                raise ValueError("Provide either `url` or `browser_session_id`.")
            cid, resolved_project, authorized = active_grant()
            session = await pool.create(Origin.parse(url), cid, resolved_project, authorized, width, height, color_scheme)
            try:
                async with asyncio.timeout(30):
                    await session.goto(url, wait_for)
                    return await session.audit()
            finally:
                await pool.close(session)

        @mcp.tool(annotations=browser_action)
        async def web_close(browser_session_id: str) -> dict:
            """Close a private local web session and discard its browser state."""
            cid, _, _ = ctx.current_call()
            session = pool.lookup(browser_session_id, cid)
            if session.lock.locked():
                raise ValueError("Wait for the active browser operation before closing this session.")
            await pool.close(session)
            return {"browser_session_id": browser_session_id, "closed": True}

        # ---------- Antigravity-style Built-in Visible Browser Tools (flat Gemini-safe schema) ----------
        agent_browser_write = ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=True)
        agent_browser_read = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)

        async def format_builtin_reply(summary: dict, webp: bytes | None) -> list:
            if webp is not None:
                return [json.dumps(summary, ensure_ascii=False), Image(data=webp, format="webp")]
            return [json.dumps(summary, ensure_ascii=False)]

        @mcp.tool(annotations=agent_browser_write)
        async def browser_open(
            url: Annotated[str, Field(max_length=4096)] = "",
            headless: bool = False,
            width: WIDTH = 1280,
            height: HEIGHT = 860,
            include_screenshot: bool = True,
            project: str | None = None,
            tab_key: Annotated[str, Field(max_length=128)] = "",
        ) -> list:
            """Open or reuse the dedicated built-in visible browser window (isolated persistent profile, never touches the user's main Chrome). Navigate to any http/https URL (or leave empty for the welcome page), and return numbered interactive elements (@e1, @e2...), readable text preview, tab list, and a WebP screenshot (打开专属内置浏览器窗口并访问任意网页，返回 @e1/@e2 编号元素清单、正文摘要与实时截图)."""
            cid, _, _ = ctx.current_call()
            async with asyncio.timeout(35):
                summary, webp = await builtin_browser.open_url(
                    cid=cid,
                    tab_key=tab_key,
                    url=url,
                    headless=headless,
                    width=width,
                    height=height,
                    include_screenshot=include_screenshot,
                )
            return await format_builtin_reply(summary, webp)

        @mcp.tool(annotations=agent_browser_read)
        async def browser_snapshot(
            include_screenshot: bool = True,
            max_elements: Annotated[int, Field(ge=10, le=200)] = 100,
            text_chars: Annotated[int, Field(ge=200, le=12000)] = 2500,
            full_page: bool = False,
            project: str | None = None,
            tab_key: Annotated[str, Field(max_length=128)] = "",
        ) -> list:
            """Inspect the active tab of the built-in browser without performing actions. Returns fresh @e1/@e2 element refs, page text preview, tab list, human-handoff gate status (CAPTCHA/login/payment), and optional WebP screenshot (查看内置浏览器当前页面最新状态，适合用户手动登录或过完验证码后继续接力)."""
            cid, _, _ = ctx.current_call()
            async with asyncio.timeout(25):
                summary, webp = await builtin_browser.snapshot(
                    cid=cid,
                    tab_key=tab_key,
                    include_screenshot=include_screenshot,
                    max_elements=max_elements,
                    text_chars=text_chars,
                    full_page=full_page,
                )
            return await format_builtin_reply(summary, webp)

        @mcp.tool(annotations=agent_browser_write)
        async def browser_act(
            actions_json: Annotated[str, Field(min_length=2, max_length=24000)],
            include_screenshot: bool = True,
            project: str | None = None,
            tab_key: Annotated[str, Field(max_length=128)] = "",
        ) -> list:
            """Execute 1 to 15 batched actions in the built-in browser in ONE call and return fresh @e1/@e2 refs + screenshot. ALWAYS batch sequential fill/click/scroll/wait/extract/tab steps together instead of calling `browser_act` one step at a time (saves per-turn tool limits). Pass a JSON array string in `actions_json`, e.g. `[{"action":"fill","ref":"e3","value":"hello","submit":true},{"action":"wait","ms":1000}]`. Supported actions: goto(url), click(ref|selector|text, double?), fill(ref|selector|text, value, submit?), type(ref|selector|text, value, submit?), press(key, ref?), select(ref|selector, value), hover(ref|selector|text), scroll(direction=down|up|top|bottom, amount?), wait(ms|text), back, forward, reload, new_tab(url?), switch_tab(index), close_tab(index?), extract(selector?, max_chars?). Pause and ask the user if `needs_human_action` is true (内置浏览器批量动作流水线：务必把连续点击/填表/滚动/提取合并成 1 次调用以省步数)."""
            cid, _, _ = ctx.current_call()
            steps = parse_actions_json(actions_json)
            async with asyncio.timeout(45):
                summary, webp = await builtin_browser.run_actions(
                    cid=cid,
                    tab_key=tab_key,
                    steps=steps,
                    include_screenshot=include_screenshot,
                )
            return await format_builtin_reply(summary, webp)

        @mcp.tool(annotations=agent_browser_write)
        async def browser_tabs(
            action: Literal["list", "switch", "new", "close"] = "list",
            index: Annotated[int, Field(ge=0, le=50)] = 0,
            url: Annotated[str, Field(max_length=4096)] = "",
            project: str | None = None,
        ) -> dict:
            """List, switch, open, or close tabs in the built-in browser (管理内置浏览器多标签页)."""
            cid, _, _ = ctx.current_call()
            async with asyncio.timeout(25):
                return await builtin_browser.manage_tabs(cid=cid, action=action, index=index, url=url)

        @mcp.tool(annotations=agent_browser_write)
        async def browser_close(
            clear_profile: bool = False,
            project: str | None = None,
        ) -> dict:
            """Close the built-in browser window. Keeps the isolated persistent profile (logins/cookies) by default; pass clear_profile=true to wipe it (关闭内置浏览器窗口，默认保留独立登录态)."""
            async with asyncio.timeout(20):
                return await builtin_browser.close(clear_profile=clear_profile, cid=ctx.current_call()[0])

        ctx.register_tools(
            TOOLS,
            resolve,
            protects_publish=TOOLS - {"web_close", "web_audit", "browser_tabs", "browser_close"},
        )
        ctx.generated_downloads(self.permission_key, output)
        ctx.cleanup.append(partial(cleanup_captures, output))
        ctx.shutdown.append(pool.shutdown)
        ctx.shutdown.append(builtin_browser.shutdown)


plugin = WebPlugin()
