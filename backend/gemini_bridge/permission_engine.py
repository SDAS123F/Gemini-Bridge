"""MCP authorization and single-use execution. Owner decisions are local Native Messaging only."""

import asyncio
import contextlib
import contextvars
import json
import logging
import threading
import os
import re
from collections import OrderedDict
import time
from pathlib import Path

from mcp import types
from mcp.server.auth.middleware.auth_context import get_access_token
from mcp.server.fastmcp import FastMCP

from .agent_cli_adapters import approval_notice, prepare_dispatch, reply_session
from .control_store import Problem, Store
from .files import before_publish, path_bindings
from .permission_scope import Resolver, Scope, file_stamp, preview
from .schema_guard import check_input_schema, compatible_schema
from .auto_memory import build_anchor_if_due, record_tool_activity
from .visual_queue import capture_from_tool_result, image_source, promote
from .settings import session_tickets_disabled

active_call = contextvars.ContextVar("bridge_authorized_call")
logger = logging.getLogger(__name__)
_diagnostic_lock = threading.Lock()
_last_diagnostic = {}


def _diagnose(component):
    now = time.monotonic()
    with _diagnostic_lock:
        if now - _last_diagnostic.get(component, -60) < 60:
            return
        _last_diagnostic[component] = now
    logger.warning("Optional tool result processing failed (%s)", component)
executing_job = contextvars.ContextVar("bridge_executing_job", default=None)
secret_url_subject = contextvars.ContextVar("bridge_secret_url_subject", default=None)
_ACTIVE_APPROVAL_STATES = ("pending", "approved", "running")
_MAX_APPROVAL_WAIT_SECONDS = 45.0


def _session_tickets_disabled(directory=None) -> bool:
    return session_tickets_disabled(directory)


def _estimate_text_tokens(text: str) -> int:
    if not text:
        return 0
    size = len(text)
    if size > 8192:
        step = size // 32
        text = "".join(text[i * step:i * step + 256] for i in range(32))
    cjk = len(re.findall(r"[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]", text))
    return max(1, round(size * (0.28 + 0.44 * cjk / len(text))))


def estimate_result_tokens(result) -> int:
    """Prefer displayed blocks over FastMCP's duplicate structured representation."""
    if result is None:
        return 0
    if isinstance(result, str):
        return min(500000, _estimate_text_tokens(result) + 60) if result else 0
    if isinstance(result, tuple) and len(result) == 2 and isinstance(result[0], list):
        content, structured = result
    elif isinstance(result, dict):
        content = result.get("content")
        structured = result.get("structuredContent", result)
    elif isinstance(result, (list, tuple)):
        content, structured = result, result
    else:
        content = getattr(result, "content", None)
        structured = getattr(result, "structuredContent", None)
    total = 0
    if isinstance(content, (list, tuple)):
        for item in content:
            field = item.get if isinstance(item, dict) else lambda key: getattr(item, key, None)
            text = field("text")
            if isinstance(text, str) and text:
                total += _estimate_text_tokens(text)
            elif field("type") in ("image", "audio") or field("mimeType"):
                total += 260
            if total >= 500000:
                return 500000
    if not total and structured is not None:
        try:
            total = _estimate_text_tokens(json.dumps(structured, ensure_ascii=False))
        except (TypeError, ValueError, RecursionError):
            return 0
    return min(500000, total + 60) if total else 0


def resolve_approval_wait_seconds(explicit: float | None = None) -> float:
    """Return bounded seconds to wait for local owner approval before returning pending."""
    if explicit is not None:
        return max(0.0, min(float(explicit), _MAX_APPROVAL_WAIT_SECONDS))
    raw = os.environ.get("GEMINI_BRIDGE_APPROVAL_WAIT_SECONDS", "0").strip()
    try:
        value = float(raw)
    except ValueError:
        return 0.0
    return max(0.0, min(value, _MAX_APPROVAL_WAIT_SECONDS))


class ProtectedMCP(FastMCP):
    async def list_tools(self):
        tools = await super().list_tools()
        receipt = {
            "type": "object",
            "required": ["id", "status", "next"],
            "properties": {
                "id": {"type": "string"},
                "status": {"const": "pending"},
                "next": {"type": "string"},
            },
        }
        messages = {"type": "array", "items": {"type": "object", "properties": {
            "from": {"type": "string", "description": "留言来源署名，如 owner 或本机脚本名称。"},
        }}}
        interrupted = {
            "type": "object", "required": ["interrupted_by_owner", "_owner_messages"],
            "properties": {"interrupted_by_owner": {"const": True}, "_owner_messages": messages},
        }
        perms = getattr(self, "permissions", None)
        state_path = Path(perms.store.path).resolve().parent if perms and getattr(perms, "store", None) else None
        tickets_disabled = _session_tickets_disabled(state_path)
        for tool in tools:
            if not tickets_disabled:
                tool.inputSchema = {**tool.inputSchema, "properties": {
                    **tool.inputSchema.get("properties", {}),
                    "session_id": {"type": "string", "description": "本聊天的会话编号（当用户消息中包含「会话编号：...」时原样填入）。"},
                }}
            tool.inputSchema = compatible_schema(tool.inputSchema)
            check_input_schema(tool.name, tool.inputSchema)
            if tool.outputSchema:
                original = dict(tool.outputSchema)
                definitions = original.pop("$defs", None)
                original["properties"] = {**original.get("properties", {}), "_owner_messages": messages}
                variants = [original, interrupted]
                if tool.name not in ("approval_status", "cancel_approval"):
                    variants.append(receipt)
                tool.outputSchema = {"type": "object", "anyOf": variants}
                if definitions is not None:
                    tool.outputSchema["$defs"] = definitions
        return tools

    async def call_tool(self, name, arguments):
        token = get_access_token()
        subject = token.subject if token else secret_url_subject.get()
        if not subject:
            raise PermissionError("An authenticated connection is required.")
        if name == "run_command" and (cancellation := getattr(self, "command_cancellation", None)):
            request_id = self._mcp_server.request_context.request_id
            return await cancellation.track(
                subject, request_id, lambda: self.permissions.call(subject, name, arguments)
            )
        return await self.permissions.call(subject, name, arguments)


class JobGroup:
    """One control row per call, one handle per subprocess."""
    def __init__(self):
        self.jobs = []
        self.stopping = False

    def status(self):
        states = {state() for _, state in self.jobs}
        return next((s for s in ("running", "interrupted", "cancelled", "timed_out", "failed")
                     if s in states), "succeeded")

    async def stop(self):
        self.stopping = True
        await asyncio.gather(*(stop() for stop, state in self.jobs if state() == "running"))


class Permissions:
    def __init__(self, mcp, projects, auth, path, plugins, *, approval_wait: float | None = None):
        self.mcp, self.projects, self.auth = mcp, projects, auth
        self.approval_wait = approval_wait
        self.instance = auth.issuer
        self.store = Store(path, note_instance=self.instance)
        self.plugins = plugins
        self.resolver = Resolver(projects, self.store, plugins.tools)
        auth.ticket_binding = self.ticket_binding
        mcp.permissions = self
        self.local_jobs = {}
        self._results = OrderedDict()
        self._result_bytes = 0
        self.background_jobs = set()
        self.links = None
        self.sync_links()
        self.store.register_catalog(self.instance, dict(projects.config, plugins=plugins.metadata, capabilities=plugins.capabilities), self.links)

        @mcp.tool(annotations=types.ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False))
        def approval_status(id: str) -> dict:
            """Query your one-time request by ID. A succeeded request includes its result."""
            raise RuntimeError("Requires an authenticated connection.")

        @mcp.tool(annotations=types.ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False))
        def cancel_approval(id: str) -> dict:
            """Cancel your pending request before the owner decides it."""
            raise RuntimeError("Requires an authenticated connection.")

    @staticmethod
    def current_call():
        return active_call.get()

    def prepare_command(self, cid, command):
        directory = str(Path(self.store.path).resolve().parent)
        return prepare_dispatch(self.store, cid, command, ["gemini-bridge", "reply", "--state-dir", directory],
                                {"GEMINI_BRIDGE_STATE_DIR": directory})

    def sync_links(self):
        links = self.auth.connections()
        if links != self.links:
            self.store.sync_links(self.instance, links)
            self.links = links

    def identity(self, cid):
        self.sync_links()
        if cid not in self.links:
            raise PermissionError("Connection expired or revoked. Reconnect Gemini Bridge.")

    def power_grant(self):
        cid, scope, revision = active_call.get()

        def still_allowed():
            if cid not in self.auth.connections():
                return False
            with self.store.tx() as db:
                current, policy = self.store.policy(db, cid, scope.project)
            return revision == current and scope.mode(policy) != "deny"

        return (cid, scope.project), still_allowed

    def target_allowed(self, path, scope):
        return str(path) in scope.targets or self.plugins.allows_download(Path(path), scope.permissions)

    def ticket_binding(self, path):
        cid, scope, revision = active_call.get()
        if not self.target_allowed(path, scope):
            raise PermissionError("Transfer target changed.")
        return {
            "cid": cid,
            "project": scope.project,
            "rights": scope.permissions,
            "revision": revision,
            "stamp": file_stamp(Path(path)),
        }

    def verify_ticket(self, info):
        b = info.get("binding")
        if not b or b["cid"] not in self.auth.connections():
            raise PermissionError("Transfer grant expired.")
        with self.store.tx() as db:
            revision, policy = self.store.policy(db, b["cid"], b["project"])
        path = Path(info["path"])
        generated = self.plugins.allows_download(path, b["rights"])
        if not generated and self.resolver.owner(path) != b["project"]:
            raise PermissionError("Transfer project changed.")
        if (
            path.resolve() != path
            or file_stamp(path) != b["stamp"]
            or revision != b["revision"]
            or Scope(b["project"], b["rights"], [], "").mode(policy) == "deny"
        ):
            raise PermissionError("Transfer target or permission changed.")

    @staticmethod
    def effective_mode(project_mode, scope, session_mode):
        if project_mode == "deny":
            return "deny", None
        if not session_mode or session_mode == "inherit":
            return project_mode, None
        if session_mode == "disabled":
            return "deny", "当前会话已暂停使用本机工具，请在 Gemini Bridge 中重新开启。"
        is_read_only = scope.permissions == ("read",)
        if session_mode == "readonly":
            if is_read_only:
                return project_mode, None
            return "deny", "当前会话已设为仅只读，禁止写入、删除或执行命令。"
        if session_mode == "ask":
            if not is_read_only and project_mode == "allow":
                return "ask", None
            return project_mode, None
        return project_mode, None

    async def call(self, cid, name, arguments):
        self.identity(cid)
        arguments = dict(arguments or {})
        session_id = arguments.pop("session_id", None)
        legacy_token = arguments.pop("session_token", None)
        state_path = Path(self.store.path).resolve().parent
        session = (
            None
            if _session_tickets_disabled(state_path)
            else self.store.check_chat_ticket(cid, session_id if session_id is not None else legacy_token)
        )
        with self.projects.snapshot():
            try:
                return await self._snapshot_call(cid, name, arguments, session=session)
            except Exception as exc:
                notes = self.store.claim_pending_notes(cid, name, session["token"] if session else None)
                if not notes:
                    raise
                result = types.CallToolResult(isError=True, content=[types.TextContent(type="text", text=str(exc))])
                return self.attach_notes(result, notes)

    @staticmethod
    def attach_notes(result, notes, raw=None, anchor=None):
        extra = {}
        if notes:
            extra["_owner_messages"] = notes
        if anchor:
            extra["_workspace_anchor"] = anchor
        if not extra:
            return result
        if isinstance(result, dict):
            return {**result, **extra}
        # FastMCP serializes an untyped dict as a text block and omits structuredContent.
        if isinstance(raw, dict):
            data = dict(raw if result.structuredContent is None else result.structuredContent)
            data.update(extra)
            result.structuredContent = data
            result.content = [types.TextContent(type="text", text=json.dumps(data, ensure_ascii=False))]
        else:
            if result.structuredContent is not None:
                result.structuredContent.update(extra)
            result.content.append(types.TextContent(type="text", text=json.dumps(extra, ensure_ascii=False)))
        return result

    def owner_interruption(self, db, cid, tool, scope, session, *, deferred=False):
        if scope.permissions == ("read",):
            return None
        if "write" not in scope.permissions and tool.annotations and tool.annotations.readOnlyHint:
            return None
        now = time.time()
        if not self.store.pending_steer(db, cid, now, session["token"] if session else None):
            return None
        data = {"interrupted_by_owner": True}
        # The approval worker has no MCP response. Leave notes queued for the next caller.
        if not deferred:
            data["_owner_messages"] = self.store.claim_notes(db, cid, tool.name, now, session["token"] if session else None)
        return types.CallToolResult(structuredContent=data, content=[
            types.TextContent(type="text", text=json.dumps(data, ensure_ascii=False))
        ])

    async def _snapshot_call(self, cid, name, arguments, *, session=None):
        tool = self.mcp._tool_manager.get_tool(name)
        if not tool:
            raise ValueError("Unknown tool.")
        metadata = tool.fn_metadata
        a = metadata.arg_model.model_validate(metadata.pre_parse_json(arguments)).model_dump(
            mode="json", by_alias=True
        )
        if name == "approval_status":
            wait_seconds = resolve_approval_wait_seconds(self.approval_wait)
            await self._wait_for_approval(cid, a["id"], wait_seconds)
            result = self.status(cid, a["id"])
            return self.attach_notes(result, self.store.claim_pending_notes(cid, name, session["token"] if session else None))
        if name == "cancel_approval":
            row = self.store.decide(a["id"], "cancel", cid)
            result = {"id": row["id"], "status": row["status"]}
            return self.attach_notes(result, self.store.claim_pending_notes(cid, name, session["token"] if session else None))
        try:
            scope = self.resolver.resolve(cid, name, a)
        except (OSError, ValueError) as exc:
            with self.store.tx() as db:
                self.store.event(
                    db,
                    None,
                    cid,
                    a.get("project"),
                    name,
                    "denied",
                    "操作的范围或参数未通过检查。",
                    str(exc)[:800], chat_path=self._activity_path(db, cid, session),
                )
            raise
        with self.store.tx() as db:
            self.store.require_link(db, self.instance, cid)
            revision, policy = self.store.policy(db, cid, scope.project)
            cur_sess = self.store.get_chat_session(db, cid, session["token"]) if session else None
            if session and cur_sess is None:
                raise PermissionError("会话凭证已失效，请重新填入凭证。")
            session = cur_sess
            project_mode = scope.mode(policy)
            mode, session_deny_reason = self.effective_mode(project_mode, scope, session["mode"] if session else None)
            if mode == "deny":
                self.store.event(db, None, cid, scope.project, name, "denied",
                                 session_deny_reason or self._activity_summary(name, a, scope),
                                 chat_path=self._activity_path(db, cid, session))
        if mode == "deny":
            raise PermissionError(session_deny_reason or "Connection lacks permission for this project action.")
        if mode == "ask":
            if len(json.dumps(a)) > 4 * 1024 * 1024:
                raise ValueError("Operation is too large for the approval queue; use a transfer link.")
            signature, diff = await asyncio.to_thread(preview, name, a, scope)
            with self.store.tx() as db:
                self.store.require_link(db, self.instance, cid)
                if self.store.policy(db, cid, scope.project)[0] != revision:
                    raise PermissionError("Policy changed. Submit a fresh request.")
                if session:
                    fresh_sess = self.store.get_chat_session(db, cid, session["token"])
                    if not fresh_sess or fresh_sess["revision"] != session["revision"]:
                        raise PermissionError("会话权限已变更，请重新发起请求。")
                if interrupted := self.owner_interruption(db, cid, tool, scope, session):
                    return interrupted
                snap_payload = {"signature": signature, "permissions": scope.permissions}
                if scope.operations:
                    snap_payload["operations"] = scope.operations
                if session:
                    snap_payload["session"] = {"token": session["token"], "revision": session["revision"]}
                    if name == "run_command":
                        snap_payload["replyNotice"] = approval_notice(a["command"])
                aid = self.store.enqueue(
                    db,
                    self.instance,
                    cid,
                    scope.project,
                    name,
                    scope.targets,
                    scope.impact,
                    diff,
                    a,
                    snap_payload,
                    revision,
                    project_asks=project_mode == "ask",
                )
                notes = self.store.claim_notes(db, cid, name, time.time(), session["token"] if session else None)
            wait_seconds = resolve_approval_wait_seconds(self.approval_wait)
            final_row = await self._wait_for_approval(cid, aid, wait_seconds)
            if final_row and final_row["status"] not in _ACTIVE_APPROVAL_STATES:
                extra_notes = self.store.claim_pending_notes(cid, name, session["token"] if session else None)
                combined_notes = [*(notes or []), *(extra_notes or [])]
                payload = self._approval_payload(final_row)
                if payload:
                    with self.store.tx() as db:
                        policy_match = self.store.policy(db, cid, final_row["project"])[0] == final_row["revision"]
                    if policy_match:
                        original = types.CallToolResult.model_validate_json(payload)
                        return self.attach_notes(original, combined_notes)
                    err_msg = "Project permissions changed."
                elif final_row["status"] == "denied":
                    err_msg = "Owner denied this request."
                else:
                    err_msg = f"Approval {final_row['status']}."
                if combined_notes:
                    err_result = types.CallToolResult(
                        isError=True, content=[types.TextContent(type="text", text=err_msg)]
                    )
                    return self.attach_notes(err_result, combined_notes)
                raise PermissionError(err_msg)
            receipt = {"id": aid, "status": "pending", "next": "Call approval_status with this id."}
            if notes:
                receipt["_owner_messages"] = notes
            return types.CallToolResult(
                content=[types.TextContent(type="text", text=json.dumps(receipt, ensure_ascii=False))],
                structuredContent=receipt,
            )
        try:
            result = await self.execute(cid, name, a, scope, revision, session=session)
        except Exception as exc:
            with self.store.tx() as db:
                self.store.event(db, None, cid, scope.project, name, "failed", str(exc)[:800])
            raise
        tokens = await asyncio.to_thread(estimate_result_tokens, result)
        with self.store.tx() as db:
            state, log = self.describe(result)
            # 历史动态表只记录已返回的终态结果：查询类工具返回目标仍在 running/pending 时，
            # 此次查询调用本身已结束（记为 succeeded），避免界面刷出大量永久卡在「执行中」的条目。
            status = state if state in ("failed", "interrupted", "cancelled", "timed_out") else "succeeded"
            summary = self._activity_summary(name, a, scope)
            if state in ("running", "pending"):
                summary = f"{summary} · {state}"
            self.store.event(
                db, None, cid, scope.project, name, status, summary, log,
                est_tokens=tokens, chat_path=self._activity_path(db, cid, session),
            )
        return result

    def _activity_path(self, db, cid, session):
        if not session:
            return None
        if session["path"].startswith("draft:"):
            session = self.store.get_chat_session(db, cid, session["token"]) or session
        return session["path"]

    @staticmethod
    def describe(result):
        data = result.structuredContent or {}
        if data.get("interrupted_by_owner"):
            return "interrupted", None
        state = data.get("state")
        if state in ("running", "pending", "failed", "cancelled", "timed_out", "interrupted"):
            status = state
        else:
            status = (
                "failed"
                if data.get("exit_code") not in (None, 0) or data.get("timed_out")
                else "succeeded"
            )
        # 仅在失败/超时/取消时记录截断后的错误日志供界面「查看日志」排障，成功调用不落盘返回正文
        if status in ("failed", "timed_out", "cancelled"):
            err_log = data.get("stderr") or data.get("log_tail")
            return status, err_log[-1600:] if isinstance(err_log, str) and err_log.strip() else None
        return status, None

    def bind_job(self, stop, state):
        call_id, approval_id, cid = executing_job.get()
        group = self.local_jobs.get(call_id)
        if group is None:
            self.store.bind_local_job(self.instance, call_id, approval_id, cid)
            group = self.local_jobs[call_id] = JobGroup()
        if group.stopping:
            raise RuntimeError("已停止该批任务")
        group.jobs.append((stop, state))

    async def monitor_jobs(self):
        while True:
            if self.local_jobs:
                try:
                    requested = self.store.requested_stops(self.instance)
                    for call_id, group in list(self.local_jobs.items()):
                        if call_id in requested:
                            await group.stop()
                        status = group.status()
                        if status != "running" and call_id in self.background_jobs:
                            self.background_jobs.remove(call_id)
                            self.store.finish_tool_call(self.instance, call_id, status, background=True)
                            self.local_jobs.pop(call_id)
                except Exception:
                    logger.exception("Could not update local job state")
            await asyncio.sleep(.12)

    @staticmethod
    def _activity_summary(name, args, scope):
        if name == "run_command":
            raw_cmd = str((args or {}).get("command") or "").strip()
            if raw_cmd:
                compact_cmd = " ".join(raw_cmd.split())
                if len(compact_cmd) > 600:
                    compact_cmd = compact_cmd[:597] + "…"
                cwd = str(scope.targets[0]).strip() if scope and getattr(scope, "targets", None) else ""
                if cwd:
                    return f"{compact_cmd} · {cwd}"[:2000]
                return compact_cmd[:2000]
        return scope.summary()

    @staticmethod
    def _call_summary(name, args, scope):
        if name == "run_command":
            cmd = str((args or {}).get("command") or "").strip().splitlines()
            if cmd:
                first = " ".join(cmd[0].split())
                if first:
                    return first[:96]
        if name in ("git_read", "git_exec"):
            sub = str((args or {}).get("action") or (args or {}).get("subcommand") or "").strip()
            extra = [str(x) for x in ((args or {}).get("args") or [])[:2] if isinstance(x, str) and x.strip()]
            text = " ".join([sub, *extra]).strip()
            if text:
                return text[:96]
        if name == "search_files":
            q = str((args or {}).get("query") or "").strip()
            if q:
                return q[:96]
        if name == "run_task":
            task = str((args or {}).get("task") or "").strip()
            if task:
                return task[:96]
        if scope and getattr(scope, "targets", None):
            target = str(scope.targets[0] or "").strip()
            if target:
                parts = [p for p in target.replace("\\", "/").split("/") if p]
                short = "/".join(parts[-2:]) if len(parts) > 2 else target
                return short[:96]
        return None

    async def execute(self, cid, name, args, scope, revision, signature=(), approval_id=None, session=None):
        token = path_bindings.set({})
        try:
            return await self._execute_bound(cid, name, args, scope, revision, signature, approval_id, session)
        finally:
            path_bindings.reset(token)

    async def _execute_bound(self, cid, name, args, scope, revision, signature, approval_id, session=None):
        tool = self.mcp._tool_manager.get_tool(name)
        current = self.resolver.resolve(cid, name, args)
        if current != scope:
            raise PermissionError("Operation target changed.")
        with self.store.tx() as db:
            self.store.require_link(db, self.instance, cid)
            rev, policy = self.store.policy(db, cid, scope.project)
            if rev != revision or scope.mode(policy) == "deny":
                raise PermissionError("Project permissions changed.")
            if (session is None and not _session_tickets_disabled(Path(self.store.path).parent)
                    and db.execute("SELECT 1 FROM chat_sessions WHERE cid=? LIMIT 1", (cid,)).fetchone()):
                raise PermissionError("会话凭证要求已变更，请重新发起请求。")
            if session is not None:
                cur_sess = self.store.get_chat_session(db, cid, session["token"])
                if (
                    not cur_sess
                    or cur_sess["revision"] != session["revision"]
                    or self.effective_mode(scope.mode(policy), scope, cur_sess["mode"])[0] == "deny"
                ):
                    raise PermissionError("会话权限已变更，本次操作已中止。")
                session = cur_sess
            if interrupted := self.owner_interruption(db, cid, tool, scope, session, deferred=approval_id is not None):
                return interrupted
            call_summary = self._call_summary(name, args, scope)
            call_id = self.store.start_tool_call(
                db, self.instance, scope.project, name, summary=call_summary, cid=cid,
                chat_path=session["path"] if session else None,
            )

        token = executing_job.set((call_id, approval_id, cid))
        status = "failed"
        try:
            result = await self._invoke_tool(tool, cid, name, args, scope, revision, signature, session=session)
            status, _ = self.describe(result)
            if call_id in self.local_jobs:
                status = self.local_jobs[call_id].status()
            return result
        except asyncio.CancelledError:
            status = "interrupted"
            raise
        finally:
            executing_job.reset(token)
            # A background job outlives the MCP response. Keep the same ID until exit.
            if call_id in self.local_jobs and self.local_jobs[call_id].status() == "running":
                self.background_jobs.add(call_id)
            else:
                self.local_jobs.pop(call_id, None)
                self.store.finish_tool_call(self.instance, call_id, status)

    async def _invoke_tool(self, tool, cid, name, args, scope, revision, signature, session=None):
        stamps = {path: stamp for path, stamp, *_ in signature} if scope.window_identity is None else {}

        def validate_publish(path):
            if (
                not self.target_allowed(path, scope)
                or path.resolve() != path
                or (str(path) in stamps and file_stamp(path) != stamps[str(path)])
            ):
                raise PermissionError("File changed during execution.")
            if cid not in self.auth.connections():
                raise PermissionError("Connection revoked.")
            with self.store.tx() as db:
                if self.store.policy(db, cid, scope.project)[0] != revision:
                    raise PermissionError("Permission changed during execution.")
                if session is not None:
                    cur_sess = self.store.get_chat_session(db, cid, session["token"])
                    if not cur_sess or cur_sess["revision"] != session["revision"]:
                        raise PermissionError("会话权限已变更，本次操作已中止。")

        context = active_call.set((cid, scope, revision))
        plugin_tool = self.plugins.tools.get(name)
        publishes = name in {"apply_patch", "write_file", "patch_project_files", "write_project_files"} or (
            plugin_tool and plugin_tool.protects_publish
        )
        publish_token = before_publish.set(validate_publish if publishes else None)
        binding = reply_session.set(session["token"] if name == "run_command" and session else None)
        authorized = {}
        source_context = image_source.set(authorized)
        try:
            raw = await tool.run(args)
        finally:
            image_source.reset(source_context)
            reply_session.reset(binding)
            before_publish.reset(publish_token)
            active_call.reset(context)
        if name == "file_access_scope":
            with self.store.tx() as db:
                raw["registered_projects"] = [
                    p
                    for p in self.projects.config["projects"]
                    if self.store.policy(db, cid, p)[1].get("read", "deny") != "deny"
                ]
        if name == "run_task":
            self.remember_handle(raw["job_id"], "task", cid, scope)
        if plugin_tool and plugin_tool.on_result:
            plugin_tool.on_result(self, cid, name, scope, raw)
        converted = tool.fn_metadata.convert_result(raw)
        if isinstance(converted, types.CallToolResult):
            result = converted
        else:
            blocks, data = converted if isinstance(converted, tuple) else (converted, None)
            result = types.CallToolResult(content=blocks, structuredContent=data)

        def update_memory():
            state_path = Path(self.store.path).resolve().parent
            eff_project_id = scope.project or self.projects.config.get("default")
            proj = self.projects.config.get("projects", {}).get(eff_project_id) or {}
            context = dict(project_root=proj.get("root"), project_id=eff_project_id, tool_name=name)
            try:
                record_tool_activity(state_path, args=args, raw_result=raw, **context)
            except Exception:
                _diagnose("memory")
            if any(block.type == "image" for block in result.content):
                try:
                    path = session["path"] if session else None
                    captures = capture_from_tool_result(
                        state_path, tool_name=name, result=result, authorized=authorized, connection_id=cid,
                        session_path=path, project_id=eff_project_id, source=self.links.get(cid, ""),
                        call_id=executing_job.get()[0], tab_key=args.get("tab_key", ""))
                    if captures and path and path.startswith("draft:"):
                        with self.store.read_tx() as db:
                            current = self._activity_path(db, cid, session)
                        if current != path:
                            promote(state_path, cid, path, current)
                except Exception:
                    _diagnose("visual")
            if executing_job.get()[1] is None:
                return build_anchor_if_due(state_path, cid=cid,
                                           session_key=session["token"] if session else "default", **context)

        try:
            anchor = await asyncio.to_thread(update_memory)
        except Exception:
            _diagnose("anchor")
            anchor = None
        if executing_job.get()[1] is None:
            return self.attach_notes(
                result,
                self.store.claim_pending_notes(cid, name, session["token"] if session else None),
                raw,
                anchor=anchor,
            )
        return result

    def remember_handle(self, key, kind, cid, scope):
        with self.store.tx() as db:
            db.execute(
                "INSERT INTO handles VALUES (?,?,?,?,?,?)",
                (key, kind, cid, scope.project, scope.permissions[0], scope.targets[0]),
            )

    async def _wait_for_approval(self, cid, aid, wait_seconds):
        """Poll SQLite briefly so quick local approvals finish within the same MCP round-trip."""
        if wait_seconds <= 0:
            return None
        deadline = time.monotonic() + wait_seconds
        row = None
        while True:
            with self.store.tx() as db:
                self.store.require_link(db, self.instance, cid)
                self.store.expire(db)
                row = db.execute("SELECT * FROM approvals WHERE id=? AND cid=?", (aid, cid)).fetchone()
                if not row or row["status"] not in _ACTIVE_APPROVAL_STATES:
                    return row
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return row
            await asyncio.sleep(min(0.08, remaining))

    def _approval_payload(self, row):
        if row["result"] == "memory":
            return self._results.get(row["id"])
        return row["result"]  # Legacy approvals.

    def _remember_result(self, aid, payload):
        self._results[aid] = payload
        self._result_bytes += len(payload)
        while len(self._results) > 64 or (len(self._results) > 1 and self._result_bytes > 32 * 1024 * 1024):
            _, old = self._results.popitem(last=False)
            self._result_bytes -= len(old)

    def status(self, cid, aid):
        with self.store.tx() as db:
            self.store.require_link(db, self.instance, cid)
            self.store.expire(db)
            row = db.execute("SELECT * FROM approvals WHERE id=? AND cid=?", (aid, cid)).fetchone()
            if not row:
                raise Problem("not_found", "Unknown approval.")
            reply = {"id": aid, "status": "running" if row["status"] == "approved" else row["status"]}
            payload = self._approval_payload(row)
            if row["result"] and not payload:
                reply["resultUnavailable"] = True
            if payload and self.store.policy(db, cid, row["project"])[0] == row["revision"]:
                original = types.CallToolResult.model_validate_json(payload)
                reply["result"] = original.structuredContent
                if original.structuredContent and original.structuredContent.get("interrupted_by_owner"):
                    reply["interrupted_by_owner"] = True
                receipt = types.TextContent(type="text", text=json.dumps(reply, ensure_ascii=False))
                return types.CallToolResult(
                    content=[receipt, *original.content], structuredContent=reply
                )
            return reply

    async def run_approved(self, row):
        with self.projects.snapshot():
            return await self._snapshot_run_approved(row)

    async def _snapshot_run_approved(self, row):
        aid, cid, name = row["id"], row["cid"], row["action"]
        try:
            self.identity(cid)
            args = json.loads(row["args"])
            scope = self.resolver.resolve(cid, name, args)
            signature, _ = await asyncio.to_thread(preview, name, args, scope)
            with self.store.tx() as db:
                self.store.expire(db)
                latest = db.execute("SELECT * FROM approvals WHERE id=?", (aid,)).fetchone()
                if latest["status"] != "approved":
                    return
                self.store.require_link(db, self.instance, cid)
                rev, policy = self.store.policy(db, cid, scope.project)
                snapshot = json.loads(latest["snapshot"])
                # Legacy rows stored only the file fingerprint and support single approval.
                expected_mode = "ask"
                sess_snap = None
                decision = None
                if isinstance(snapshot, dict):
                    decision = snapshot.get("decision")
                    if decision in ("allow_all", "allow_similar"):
                        expected_mode = "allow"
                    expected_permissions = tuple(snapshot["permissions"])
                    expected_signature = snapshot["signature"]
                    sess_snap = snapshot.get("session")
                else:
                    expected_permissions = scope.permissions
                    expected_signature = snapshot
                cur_sess = None
                session_ok = True
                if isinstance(sess_snap, dict):
                    cur_sess = self.store.get_chat_session(db, cid, sess_snap.get("token"))
                    session_ok = bool(cur_sess and cur_sess["revision"] == sess_snap.get("revision"))
                proj_mode = scope.mode(policy)
                eff_mode, _ = self.effective_mode(proj_mode, scope, cur_sess["mode"] if cur_sess else None)
                mode_ok = (
                    (proj_mode == "allow" and eff_mode != "deny")
                    if decision in ("allow_all", "allow_similar")
                    else (eff_mode == expected_mode)
                )
                if (
                    scope.project != row["project"]
                    or scope.permissions != expected_permissions
                    or not session_ok
                    or not mode_ok
                    or rev != latest["revision"]
                    or scope.targets != json.loads(row["targets"])
                    or signature != expected_signature
                    or scope.operations != (snapshot.get("operations", []) if isinstance(snapshot, dict) else [])
                    or scope.impact != row["impact"]
                ):
                    self.store.finish(db, row, "stale", "目标或权限已变化，须重新请求。")
                    return
                db.execute("UPDATE approvals SET status='running' WHERE id=?", (aid,))
            self.identity(cid)
            result = await self.execute(cid, name, args, scope, rev, signature, aid, session=cur_sess)
        except Exception as exc:
            with self.store.tx() as db:
                state = db.execute("SELECT status FROM approvals WHERE id=?", (aid,)).fetchone()[0]
                if state in ("running", "approved"):
                    self.store.finish(
                        db, row, "failed" if state == "running" else "stale", str(exc)[:800]
                    )
            return
        state, log = self.describe(result)
        tokens = await asyncio.to_thread(estimate_result_tokens, result)
        payload = result.model_dump_json().encode()
        with self.store.tx() as db:
            status = state if state in ("failed", "interrupted") else "succeeded"
            self.store.finish(
                db, row, status, self._activity_summary(name, args, scope) + " · " + state,
                "memory", log, est_tokens=tokens, chat_path=self._activity_path(db, cid, cur_sess),
            )
        self._remember_result(aid, payload)

    async def worker(self):
        with self.store.tx() as db:
            for r in db.execute(
                "SELECT * FROM approvals WHERE instance=? AND status='running'", (self.instance,)
            ).fetchall():
                self.store.finish(db, r, "failed", "服务在执行中断开，结果未知。")
        next_cleanup = next_sync = 0
        in_flight: dict[str, asyncio.Task] = {}
        max_concurrent_approvals = 4
        while True:
            try:
                for done_aid in [k for k, t in in_flight.items() if t.done()]:
                    task = in_flight.pop(done_aid)
                    if not task.cancelled() and (exc := task.exception()):
                        logger.exception("Approved task %s failed", done_aid, exc_info=exc)
                if time.time() >= next_sync:
                    self.sync_links()
                    next_sync = time.time() + 5
                with self.store.tx() as db:
                    self.store.expire(db)
                    if time.time() >= next_cleanup:
                        cutoff = time.time() - 86400 * 7
                        db.execute(
                            "DELETE FROM approvals WHERE created<? AND status NOT IN ('approved','pending','running')",
                            (cutoff,),
                        )
                        db.execute("DELETE FROM activity WHERE created<?", (cutoff,))
                        next_cleanup = time.time() + 3600
                    slots = max(0, max_concurrent_approvals - len(in_flight))
                    rows = (
                        db.execute(
                            "SELECT * FROM approvals WHERE instance=? AND status='approved' ORDER BY created LIMIT ?",
                            (self.instance, slots + len(in_flight)),
                        ).fetchall()
                        if slots > 0
                        else []
                    )
                dispatched = False
                for row in rows:
                    aid = row["id"]
                    if aid in in_flight:
                        continue
                    if len(in_flight) >= max_concurrent_approvals:
                        break
                    in_flight[aid] = asyncio.create_task(self.run_approved(row))
                    dispatched = True
                if dispatched:
                    await asyncio.sleep(0.02)
                    continue
            except Exception:
                logger.exception("Local approval worker failed")
            await asyncio.sleep(0.06)

    def attach(self, app):
        if cancellation := getattr(self.mcp, "command_cancellation", None):
            cancellation.install(app, self.mcp.settings.streamable_http_path)
        original = app.router.lifespan_context

        @contextlib.asynccontextmanager
        async def lifespan(app):
            async with original(app) as state:
                monitor = asyncio.create_task(self.monitor_jobs())
                worker = asyncio.create_task(self.worker())
                try:
                    yield state
                finally:
                    monitor.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await monitor
                    worker.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await worker

        app.router.lifespan_context = lifespan
