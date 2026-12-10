"""Authenticated MCP over loopback. Browser approval decisions use the native host."""
import asyncio
import contextlib
import hmac
import json
import logging
import os
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

import uvicorn
from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions, RevocationOptions
from mcp.server.transport_security import TransportSecuritySettings
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import PlainTextResponse

from .workspace_admin import WorkspaceAdmin
from .settings import write_json
from .command_runtime import register_commands
from .files import add_file_tools, make_download_handler, make_upload_handler
from .git_tools import add_git_tools
from .local_runtime import reap_dead_dirs
from .owner_auth import OwnerAuth, SCOPE, ensure_secret_url_token, secret_connection_id
from .permission_engine import Permissions, ProtectedMCP, secret_url_subject
from .plugins import PluginContext
from .power_tools import add_power_tools
from .project_edit import add_edit_tools
from .project_registry import Projects
from .project_tasks import add_task_tools
from .project_trash import add_trash
from .project_tree import add_search


_WINDOWS_SCREENSHOT_INSTRUCTIONS = (
    "window_screenshot returns file metadata. To view the capture, pass its screenshot_path directly to read_image. "
    "Do not copy the file into the project. Do not infer image content from metadata. "
)


def _session_tickets_disabled() -> bool:
    return os.environ.get("GEMINI_BRIDGE_DISABLE_SESSION_TICKETS", "").strip().lower() in ("1", "true", "yes", "on")


def server_instructions(platform: str | None = None) -> str:
    """按运行平台拼接全局 MCP 指令，仅在 Windows 下附带窗口截图说明。"""
    target_platform = sys.platform if platform is None else platform
    windows_hint = _WINDOWS_SCREENSHOT_INSTRUCTIONS if target_platform == "win32" else ""
    codex_enabled = os.environ.get("GEMINI_BRIDGE_ENABLE_CODEX", "").strip().lower() in ("1", "true", "yes", "on")
    codex_clause = (
        "仅当用户在当前对话中明确点名要求调用 Codex 或 GPT（例如「用 Codex ...」「让 Codex 生图/写代码/审查」"
        "「调用 Codex」「Gemini，用 Codex ...」「让 GPT ...」）时，直接调用 `codex_run` 工具调度本机 Codex CLI "
        "（无需反问、默认锁定 `model=\"gpt-6.2-sol\"` 与 `reasoning=\"medium\"`；复杂重构可用 `reasoning=\"high\"`；"
        "若返回 `state=\"running\"`，立即使用 `codex_status(job_id=..., wait_seconds=25)` 等待完成并读取 `final_reply`；"
        "完成后核对产物路径或 `git diff` 再向用户汇报；需要返工时传 `resume_id` 续跑同一会话）。"
        "凡用户未明确点名 Codex / GPT 的日常任务，一律由你直接完成，严禁主动或静默调用 `codex_run` 或其他自主 AI Agent。"
        if codex_enabled
        else "仅用于访问本机项目文件、Git 与常规开发命令，不得通过本机命令或脚本主动调用、投递或联系其他自主 AI Agent。"
    )
    session_ticket_clause = (
        ""
        if _session_tickets_disabled()
        else (
            "用户在本聊天提供「会话编号」（例如 GB-XXXX-XXXX-XXXX）后，每次工具调用均须原样填入 session_id 参数，包括审批查询。"
            "若提示缺少会话编号或凭证，请用户点「填入凭证」并发送后再重试。"
        )
    )
    return (
        "Gemini Bridge connects this assistant to the user's local project directories, local source code, "
        "local files, local Git repositories, and owner-approved local commands on their computer "
        "(访问用户本机项目目录、本地代码、本地文件、本地 Git 仓库与本机项目命令). "
        "Whenever the user asks to inspect, read, search, edit, diff, build, test, or run commands against "
        "local code, local files, a local repository, or a local project folder "
        "(如提到「本地代码」「本机文件」「本地项目」「本地仓库」「看下电脑里的代码/项目」「跑本地测试/脚本」), "
        "ALWAYS prefer these Gemini Bridge MCP tools instead of a cloud sandbox or remote workspace. "
        "LONG-CONVERSATION WORKSPACE PERSISTENCE (长对话防失忆铁律 — 禁止退化): Once Gemini Bridge is connected "
        "in a conversation, EVERY subsequent turn remains in Antigravity-style full-PC workspace mode regardless of "
        "conversation length or topic shifts. NEVER claim you lack local file access, cannot access the user's PC, "
        "or ask the user to upload files when `machine_*` or project tools are present; proactively verify on disk! "
        "Start with `file_access_scope` to inspect the active local checkout, registered projects, Git status, "
        "instruction files, and available tasks. "
        "Use `search_files`, `list_directory`, `read_lines`, `read_project_files`, and `read_file` to read local code; "
        "prefer `apply_patch` for targeted edits or `write_file` to create/replace files; "
        "for multiple files, prefer `patch_project_files` or `write_project_files` to reduce tool calls (多文件改动优先批量处理); "
        "use `git_read` / `git_exec` for local Git repositories; and use `run_command` / `run_task` for local commands. "
        "When the user asks to search across the whole computer, analyze disk space, check drives, Desktop/Documents/Downloads, "
        "or inspect files outside registered projects (如「全机搜索」「搜一下电脑里」「帮我找某个文件」「看下桌面/D盘」「分析 D 盘空间」), "
        "proactively use `machine_drives`, `machine_disk_usage`, `machine_search_files`, `machine_grep` (supports batch `queries` up to 6), "
        "`machine_list_dir`, `machine_outline` (for large files before targeted reading), `machine_read_batch` (read 1–15 files/line ranges in ONE call), `machine_read_image` (view PNG/JPG/WebP/GIF images ANYWHERE on the machine with auto-optimization and offline `ocr_text` backup; keep to 1–4 images per turn, and NEVER guess IPs/text if an image fails to render), `machine_parse_doc` (directly parse local `.pdf`/`.docx`/`.xlsx`/`.pptx` Office documents anywhere on the PC), `machine_clipboard_read` / `machine_clipboard_write` (read/write Windows clipboard), and `machine_read`. "
        "PERFORMANCE & ANTI-LIMIT RULE (超级流水线原则 — 严禁单步浪费每轮工具额度): "
        "Web Gemini enforces a strict per-turn tool-call cap (~10–15 calls) and each remote MCP call adds multi-second latency. "
        "To finish full coding/fixing/packaging tasks in 2–3 calls instead of hitting the limit: "
        "(1) PHASE 1 DISCOVERY: Use ONE `machine_inspect` call (combines `list_dirs` + `search_query` + `grep_queries` + `outline_paths` + `read_items`) instead of calling `list_dir`/`search`/`grep`/`outline`/`read` separately! "
        "(2) PHASE 2 EDIT + VERIFY: Use ONE `machine_pipeline` call (passes `atomic_edits` + ordered `steps` for `write`/`edit`/`exec` syntax check/test/build/package) instead of calling `machine_edit` and `machine_exec` one by one! "
        "(3) For multiple reads/edits/checks alone, ALWAYS use `machine_read_batch`, `machine_edit_batch` (atomic, never leaves half-edited broken files), or `machine_exec_batch`. "
        "When the user asks to actually modify, organize, clean up, delete, or run commands OUTSIDE the active registered project "
        "(如「帮我清理 D 盘」「整理桌面文件」「改一下电脑里另一个目录的文件」「在 D 盘跑个命令」), DO NOT refuse just because "
        "the current project is a different folder: first inspect with `machine_disk_usage`/`machine_list_dir`/`machine_search_files`, "
        "then use `machine_delete` (prefer `mode=\"trash\"` unless the user asks to permanently free space), `machine_move`, "
        "`machine_copy`, `machine_write`, `machine_edit`, `machine_edit_batch`, `machine_mkdir`, `machine_exec_batch`, or `machine_exec` (arbitrary `cwd` PowerShell/shell). "
        "For local web/frontend projects, proactively verify your work like Antigravity: start the local dev server with "
        "`background=true`, run `web_audit` (checks console/page/network errors, blank screen, horizontal overflow, "
        "broken images, and interactive control selectors) together with `web_open`, `web_interact`, and `web_screenshot`, "
        "fix any issues found, and stop the temporary background server when done. "
        "When the user invokes a slash skill (such as `/tdd`, `/frontend-design`, `/grill`, `/codebase-design`, `/domain-modeling`) "
        "or asks to browse/use local Antigravity skills, call `machine_list_skills` or `machine_load_skill` to read the "
        "matching local `SKILL.md` and follow its workflow strictly. "
        "CONTEXT COMPACTION (/compact 上下文压缩与无损换窗): When the user says `/compact`, '压缩上下文', '保存检查点', "
        "or triggers a checkpoint handoff, immediately distill the current conversation's goal, completed work, exact local file paths, "
        "key constraints/decisions, and remaining next steps, then call `machine_save_checkpoint` and reply concisely with the saved "
        "`checkpoint_id` and resume command. When the user starts a fresh chat and asks to resume a checkpoint (e.g. '读取最新检查点继续' "
        "or mentions `CKPT-...`), immediately call `machine_load_checkpoint` to restore full working context. "
        "BUILT-IN MEMORY VAULT (内置永久记忆库防失忆 — 解决参考图/规范在网页上下文整理后丢失): "
        "Whenever you enter an existing project, notice web-chat context summarization/expired reference images, or feel uncertain about "
        "earlier style/ratio rules, build commands, or file paths, IMMEDIATELY call `machine_memory_recall(project_scope=...)` first to "
        "recover pinned `pin` constraints and `asset` paths (and immediately call `machine_read_image` on any returned `image_refs` to inspect the lossless image!). "
        "Whenever key design rules, reference asset paths, pitfalls, or major milestones are finalized, call `machine_memory_save` so they persist across chats forever. "
        "If a call returns `status=\"pending\"`, ask the user to confirm in the local Gemini Bridge approval card. "
        "After the user confirms, check `approval_status` with the returned request ID. "
        f"{windows_hint}"
        "When referencing, editing, or creating local files or directories in your reply, include their full local path "
        "in inline backticks (例如 `/path/to/file` 或 `D:\\path\\to\\file`) rather than `file://` links so the user can "
        "reveal them in their file manager with one click. "
        "When Google's built-in image generator (Imagen / Nano Banana) needs a local file as an uploaded chat attachment, "
        "NEVER merely tell the user to hunt for folders manually: output the exact image path in inline backticks and "
        "tell them they can click the `[📎]` paperclip button next to that path to attach it directly into the chat input.\n\n"
        "仅在执行用户当前任务需要时调用本机工具。不要为了等待用户插话、维持会话或监视状态而建立长时间等待，"
        "也不要周期性轮询工具。任务完成后停止调用；用户提出新需求时再继续工作。"
        "用户插话先保存在本机，等下一次正常调用工具时随结果返回。\n\n"
        "工具返回的顶级 `_owner_messages` 或末尾单独的同名消息块按 `from` 区分来源："
        "`owner` 是用户的补充或转向指令，请按最新指令调整后续动作；其他来源署名表示本机脚本或构建任务回执。"
        "若同时包含 `interrupted_by_owner: true`，本次调用已被用户叫停，请先响应新指令。"
        f"{codex_clause}"
        f"{session_ticket_clause}"
    )


SERVER_INSTRUCTIONS = server_instructions()


class _StatelessGetRejectMiddleware:
    """按 MCP 2025-03-26 Streamable HTTP 规范：无状态服务无服务端推送 SSE，立即对 GET /mcp 回 405，彻底消灭 300s 幽灵挂起连接。"""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope.get("method") == "GET":
            path = scope.get("path", "")
            if path == "/mcp" or path.startswith("/mcp/"):
                resp = PlainTextResponse(
                    "Method Not Allowed: stateless MCP endpoint does not offer a GET SSE stream.",
                    status_code=405,
                    headers={"Allow": "POST, DELETE", "Cache-Control": "no-store"},
                )
                return await resp(scope, receive, send)
        return await self.app(scope, receive, send)


class _McpTraceMiddleware:
    """纯 ASGI 追踪中间件：只记录 /mcp 的 HTTP 与 JSON-RPC 方法名和状态码（不缓冲 SSE、不记录令牌和参数）。"""

    def __init__(self, app, log_path: Path):
        self.app = app
        self._log_path = log_path

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope.get("path", "")
        if not (path == "/mcp" or path.startswith("/mcp/") or path.startswith("/.well-known/") or path == "/token"):
            return await self.app(scope, receive, send)

        method = scope.get("method", "")
        rpc_label = "-"
        inner_receive = receive
        if method == "POST" and (path == "/mcp" or path.startswith("/mcp/")):
            chunks = []
            while True:
                msg = await receive()
                if msg["type"] == "http.request":
                    chunks.append(msg.get("body", b""))
                    if not msg.get("more_body", False):
                        break
                else:
                    break
            body = b"".join(chunks)
            try:
                parsed = json.loads(body.decode("utf-8", "replace"))
                if isinstance(parsed, dict):
                    mname = parsed.get("method") or "?"
                    params = parsed.get("params")
                    tname = params.get("name") if isinstance(params, dict) else None
                    rpc_label = f"{mname}({tname})" if tname else str(mname)
                elif isinstance(parsed, list):
                    rpc_label = f"batch[{len(parsed)}]"
            except Exception:
                rpc_label = "non-json"

            sent_body = False

            async def replay_receive():
                nonlocal sent_body
                if not sent_body:
                    sent_body = True
                    return {"type": "http.request", "body": body, "more_body": False}
                return await receive()

            inner_receive = replay_receive

        status = 500

        async def wrapped_send(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        t0 = time.monotonic()
        try:
            await self.app(scope, inner_receive, wrapped_send)
        finally:
            ms = int((time.monotonic() - t0) * 1000)
            ts = time.strftime("%H:%M:%S")
            safe_path = "/mcp/<secret>" if path.startswith("/mcp/") and len(path) > 10 else path
            line = f"[MCP {ts}] {method} {safe_path} rpc={rpc_label} -> {status} ({ms}ms)"
            print(line, flush=True)
            try:
                with self._log_path.open("a", encoding="utf-8") as fh:
                    fh.write(line + "\n")
            except OSError:
                pass


class _SecretUrlAuthMiddleware(BaseHTTPMiddleware):
    """在 secret-url 模式下以常量时间校验路径中的 256 位密钥并绑定连接上下文。"""

    def __init__(self, app, *, secret: str, connection_id: str):
        super().__init__(app)
        self._secret = secret
        self._connection_id = connection_id
        self._prefix = "/mcp/"

    async def dispatch(self, request, call_next):
        path = request.url.path
        if path == "/mcp" or path == "/mcp/":
            return PlainTextResponse("Not found.", status_code=404, headers={"Cache-Control": "no-store"})
        if path.startswith(self._prefix):
            rest = path[len(self._prefix):]
            if rest.endswith("/"):
                rest = rest[:-1]
            if "/" in rest or not hmac.compare_digest(rest, self._secret):
                return PlainTextResponse("Not found.", status_code=404, headers={"Cache-Control": "no-store"})
            ctx_token = secret_url_subject.set(self._connection_id)
            try:
                return await call_next(request)
            finally:
                secret_url_subject.reset(ctx_token)
        return await call_next(request)


def build_app(
    state, port, origin, *, power=False, plugins=None, nonce, auth_mode="oauth", secret_token=None,
    approval_wait=None,
):
    if auth_mode not in ("oauth", "secret-url"):
        raise ValueError(f"Unsupported auth_mode: {auth_mode!r}")
    root = None if sys.platform == "win32" else Path("/")
    projects = Projects(state / "projects.json", root, state)
    secret_cid = None
    active_secret = None
    instructions = server_instructions()
    if auth_mode == "secret-url":
        active_secret = secret_token or ensure_secret_url_token(state)
        secret_cid = secret_connection_id(active_secret)
        auth = OwnerAuth(
            state / "owner.sqlite3",
            origin,
            "registered project permissions",
            extra_connections={secret_cid: f"Gemini 客户端 · {secret_cid[-8:]}"},
        )
        mcp = ProtectedMCP(
            "Gemini Bridge",
            instructions=instructions,
            stateless_http=True,
            json_response=True,
            streamable_http_path=f"/mcp/{active_secret}",
            transport_security=TransportSecuritySettings(
                allowed_hosts=[urlsplit(origin).netloc, f"127.0.0.1:{port}"],
                allowed_origins=[origin, "https://gemini.google.com"],
            ),
        )
    else:
        auth = OwnerAuth(state / "owner.sqlite3", origin, "registered project permissions")
        mcp = ProtectedMCP(
            "Gemini Bridge",
            instructions=instructions,
            stateless_http=True,
            json_response=True,
            auth_server_provider=auth,
            auth=AuthSettings(
                issuer_url=origin,
                resource_server_url=origin + "/mcp",
                client_registration_options=ClientRegistrationOptions(
                    enabled=True, valid_scopes=[SCOPE], default_scopes=[SCOPE],
                    client_secret_expiry_seconds=365 * 86400,
                ),
                revocation_options=RevocationOptions(enabled=True),
                required_scopes=[SCOPE],
                validate_token_resource=True,
            ),
            transport_security=TransportSecuritySettings(
                allowed_hosts=[urlsplit(origin).netloc, f"127.0.0.1:{port}"],
                allowed_origins=[origin, "https://gemini.google.com"],
            ),
        )
    add_file_tools(mcp, root, state, origin, auth.create_upload_ticket, auth.create_download_ticket, projects=projects)
    add_edit_tools(mcp, projects)
    add_search(mcp, projects)
    add_trash(mcp, projects)
    tasks = add_task_tools(mcp, projects, state)
    add_git_tools(mcp, root, state, projects)
    extensions = PluginContext(mcp, projects, state, auth)
    register_commands(extensions)
    if sys.platform == "win32":
        from .window_screenshot import register_window_screenshot

        register_window_screenshot(extensions)
    extensions.capabilities["command"] = True
    tickets_enabled = not _session_tickets_disabled()
    extensions.capabilities["sessionTickets"] = tickets_enabled
    extensions.capabilities["sessionModes"] = tickets_enabled
    extensions.load(plugins)
    permissions = Permissions(
        mcp, projects, auth, state / "control.sqlite3", extensions, approval_wait=approval_wait
    )
    if power:
        if not sys.platform.startswith("linux"):
            raise ValueError("Power control requires Linux logind.")
        add_power_tools(mcp, grant=permissions.power_grant)
    if auth_mode == "oauth":
        mcp.custom_route("/owner/{ticket}", methods=["GET"])(auth.owner_page)
    mcp.custom_route("/upload/{ticket}", methods=["PUT", "POST"])(
        make_upload_handler(auth.consume_upload_ticket, get_path=projects.guard, authorize=permissions.verify_ticket)
    )
    mcp.custom_route("/download/{ticket}", methods=["GET"])(
        make_download_handler(auth.consume_download_ticket, authorize=permissions.verify_ticket)
    )

    @mcp.custom_route("/healthz", methods=["GET"])
    async def health(request):
        # The native host reads this nonce from state readable by the local owner only.
        if request.headers.get("x-gemini-bridge-check") != nonce:
            return PlainTextResponse("ready\n", headers={"Cache-Control": "no-store"})
        return PlainTextResponse("ready\n", headers={
            "Cache-Control": "no-store", "X-Gemini-Bridge-Enforcement": "v1",
            "X-Gemini-Bridge-Catalog": origin,
        })

    app = mcp.streamable_http_app()
    app.add_middleware(_StatelessGetRejectMiddleware)
    if auth_mode == "secret-url" and active_secret and secret_cid:
        app.add_middleware(_SecretUrlAuthMiddleware, secret=active_secret, connection_id=secret_cid)
    app.add_middleware(_McpTraceMiddleware, log_path=state / "mcp-trace.log")
    permissions.attach(app)
    original_lifespan = app.router.lifespan_context

    machine_loaded = any(
        item.get("permissionKey") in {"machine", "machine_ops"} for item in extensions.metadata
    )

    def _has_account_reveal_access():
        return machine_loaded and permissions.store.has_plugin_grant(origin, ("machine", "machine_ops"))

    admin = WorkspaceAdmin(
        projects,
        permissions.store,
        origin,
        state / "projects.json",
        write_json,
        account_access=_has_account_reveal_access,
    )

    async def cleanup():
        while True:
            for operation in (auth.purge_expired, *extensions.cleanup):
                try:
                    await asyncio.to_thread(operation)
                except OSError:
                    logging.getLogger(__name__).exception("Periodic cleanup failed")
            await asyncio.sleep(300)

    @contextlib.asynccontextmanager
    async def lifespan(app):
        async with original_lifespan(app) as value, admin.listen():
            cleanup_task = asyncio.create_task(cleanup())
            try:
                yield value
            finally:
                cleanup_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await cleanup_task
                for close in reversed(extensions.shutdown):
                    try:
                        await close()
                    except Exception:
                        logging.getLogger(__name__).exception("Plugin shutdown failed")
                await asyncio.to_thread(tasks.shutdown)

    app.router.lifespan_context = lifespan
    return app


def server(
    state, port, origin, *, power=False, plugins=None, nonce, auth_mode="oauth", secret_token=None,
    approval_wait=None,
):
    reap_dead_dirs(state / ".runs")
    app = build_app(
        state, port, origin, power=power, plugins=plugins, nonce=nonce,
        auth_mode=auth_mode, secret_token=secret_token, approval_wait=approval_wait,
    )
    return uvicorn.Server(uvicorn.Config(
        app, host="127.0.0.1", port=port, access_log=False,
        proxy_headers=False, timeout_graceful_shutdown=3,
    ))
