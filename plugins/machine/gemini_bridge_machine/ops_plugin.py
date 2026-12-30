"""Gemini Bridge high-risk plugin for Antigravity-grade whole-machine file operations & arbitrary-cwd shell execution."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from pathlib import Path
import time
from typing import Annotated, Literal

import anyio
from mcp.types import ToolAnnotations
from pydantic import BaseModel, Field

from gemini_bridge.approval_detail import machine_operations, redact
from gemini_bridge.command_runtime import CommandJobs, CommandResult, LOG_LIMIT
from gemini_bridge.permission_scope import Scope

from .clipboard_engine import write_clipboard
from .codex_engine import (
    DEFAULT_CODEX_MODEL,
    DEFAULT_CODEX_REASONING,
    format_codex_result,
    is_codex_enabled,
    prepare_codex_command,
)
from .ops_engine import (
    assert_mutable_path,
    copy_machine_path,
    delete_machine_paths,
    edit_machine_file,
    edit_machine_files_batch,
    mkdir_machine,
    move_machine_items,
    write_machine_file,
)
from .search_engine import is_blocked_path, normalize_input_path
from gemini_bridge.subagent_queue import (
    claim_task as sa_claim_task,
    enqueue_task as sa_enqueue_task,
    get_task as sa_get_task,
    list_tasks as sa_list_tasks,
    report_task as sa_report_task,
)

RIGHT = "plugin:machine_ops"
TOOLS = {
    "machine_write",
    "machine_edit",
    "machine_edit_batch",
    "machine_mkdir",
    "machine_move",
    "machine_copy",
    "machine_delete",
    "machine_exec",
    "machine_exec_batch",
    "machine_exec_status",
    "machine_exec_stop",
    "machine_pipeline",
    "machine_clipboard_write",
    "subagent_dispatch",
    "subagent_report",
    "subagent_status",
}
CODEX_TOOLS = {
    "codex_run",
    "codex_status",
    "codex_stop",
}


def _short(text: str, limit: int = 160) -> str:
    clean = " ".join(str(text).split())
    return clean if len(clean) <= limit else clean[:limit] + "…"


class MoveItem(BaseModel, extra="forbid"):
    source: Annotated[str, Field(min_length=1, max_length=1024)]
    destination: Annotated[str, Field(min_length=1, max_length=1024)]


class EditItem(BaseModel, extra="forbid"):
    path: Annotated[str, Field(min_length=1, max_length=1024)]
    old_text: Annotated[str, Field(min_length=1)]
    new_text: str
    replace_all: bool = False


class ExecBatchItem(BaseModel, extra="forbid"):
    name: str | None = None
    command: Annotated[str, Field(min_length=1, max_length=4000)]
    cwd: str | None = None
    timeout_seconds: Annotated[float, Field(ge=2, le=30)] = 20


class PipelineStep(BaseModel, extra="forbid"):
    action: Literal["mkdir", "write", "edit", "exec"]
    name: str = ""
    path: str = ""
    content: str = ""
    overwrite: bool = True
    encoding: Literal["utf-8", "gb18030"] = "utf-8"
    old_text: str = ""
    new_text: str = ""
    replace_all: bool = False
    command: str = ""
    cwd: str = ""
    timeout_seconds: Annotated[float, Field(ge=2, le=30)] = 20


@dataclass(frozen=True)
class MachineOpsPlugin:
    id: str = "machine_ops"
    name: str = "全机文件操控与任意目录命令"
    description: str = (
        "突破项目目录限制，像 Antigravity 一样在电脑任意位置写入/编辑/移动/复制/批量清理（回收站或永久删除）"
        "以及在任意磁盘目录运行 PowerShell 终端命令（硬性保护系统盘根目录、Windows 目录与 Bridge 凭据）。"
    )
    permission_key: str = "machine_ops"
    risk: str = "high"

    def register_tools(self, ctx) -> None:
        mcp = ctx.mcp
        blocked_roots = (ctx.state.resolve(),)
        jobs = CommandJobs()
        codex_meta_by_job: dict[str, dict] = {}
        codex_enabled = is_codex_enabled()

        mutating = ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=False)
        exec_annot = ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=True)
        read_only = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)

        def resolve_cwd(raw_cwd: str | None, project) -> Path:
            if not raw_cwd or not str(raw_cwd).strip():
                return ctx.projects.select(project)[2]
            cwd = normalize_input_path(raw_cwd)
            if is_blocked_path(cwd, blocked_roots):
                raise PermissionError("Refused: cannot run commands inside Gemini Bridge internal state directory.")
            if not cwd.is_dir():
                raise ValueError(f"Working directory does not exist: {cwd}")
            return cwd

        def resolve(resolver, cid, action, args):
            if action in ("machine_exec_status", "machine_exec_stop", "codex_status", "codex_stop"):
                job = jobs.lookup(args["job_id"], cid)
                return Scope(job.project, (), [], f"{action} {job.id}")

            project, _, project_root = resolver.projects.select(args.get("project"))

            if action == "machine_write":
                target = assert_mutable_path(args["path"], blocked_roots, allow_nonexistent=True)
                tag = "覆写" if args.get("overwrite") else "写入"
                detail = f"全机{tag}文件：{target}"
            elif action == "machine_edit":
                target = assert_mutable_path(args["path"], blocked_roots, allow_nonexistent=False)
                detail = f"全机精准编辑：{target}"
            elif action == "machine_edit_batch":
                edits = args.get("edits") or []
                for it in edits:
                    assert_mutable_path(it["path"], blocked_roots, allow_nonexistent=False)
                preview = "、".join(str(it["path"]) for it in edits[:3])
                if len(edits) > 3:
                    preview += f" 等共 {len(edits)} 处"
                detail = f"全机批量精准编辑（{len(edits)} 处）：{_short(preview, 220)}"
            elif action == "machine_mkdir":
                target = assert_mutable_path(args["path"], blocked_roots, allow_nonexistent=True)
                detail = f"全机新建目录：{target}"
            elif action == "machine_move":
                items = args.get("items") or []
                for it in items:
                    assert_mutable_path(it["source"], blocked_roots, allow_nonexistent=False)
                    assert_mutable_path(it["destination"], blocked_roots, allow_nonexistent=True)
                preview = "；".join(f"{it['source']} → {it['destination']}" for it in items[:3])
                if len(items) > 3:
                    preview += f" 等共 {len(items)} 项"
                detail = f"全机移动/重命名（{len(items)} 项）：{_short(preview, 220)}"
            elif action == "machine_copy":
                src = normalize_input_path(args["source"])
                if is_blocked_path(src, blocked_roots):
                    raise PermissionError("Refused: cannot copy from Gemini Bridge internal state directory.")
                dst = assert_mutable_path(args["destination"], blocked_roots, allow_nonexistent=True)
                detail = f"全机复制：{src} → {dst}"
            elif action == "machine_delete":
                paths = args.get("paths") or []
                for p in paths:
                    assert_mutable_path(p, blocked_roots, allow_nonexistent=False)
                mode = args.get("mode", "trash")
                prefix = "⚠️ 全机永久删除" if mode == "permanent" else "全机移入回收站"
                preview = "、".join(str(p) for p in paths[:4])
                if len(paths) > 4:
                    preview += f" 等共 {len(paths)} 项"
                detail = f"{prefix}（{len(paths)} 项）：{_short(preview, 220)}"
            elif action == "machine_exec":
                cmd = args.get("command", "")
                if not cmd.strip() or "\0" in cmd:
                    raise ValueError("Provide a non-empty shell command without NUL characters.")
                cwd = resolve_cwd(args.get("cwd"), project)
                detail = f"全机终端命令（目录 {cwd}）：{_short(cmd, 240)}"
            elif action == "machine_exec_batch":
                cmds = args.get("commands") or []
                for item in cmds:
                    c = item.get("command", "")
                    if not c.strip() or "\0" in c:
                        raise ValueError("Every batch command must be non-empty without NUL characters.")
                    resolve_cwd(item.get("cwd") or args.get("cwd"), project)
                preview = " ; ".join(_short(item.get("name") or item.get("command", ""), 50) for item in cmds[:3])
                detail = f"并发执行 {len(cmds)} 条终端命令：{_short(preview, 220)}"
            elif action == "machine_pipeline":
                atomic_edits = args.get("atomic_edits") or []
                steps = args.get("steps") or []
                if not atomic_edits and not steps:
                    raise ValueError("Provide at least one item in atomic_edits or steps.")
                labels = []
                if atomic_edits:
                    for ed in atomic_edits:
                        assert_mutable_path(ed.get("path") or "", blocked_roots, allow_nonexistent=False)
                    labels.append(f"原子编辑×{len(atomic_edits)}")
                for st in steps:
                    act = st.get("action")
                    if act == "mkdir":
                        assert_mutable_path(st.get("path") or "", blocked_roots, allow_nonexistent=True)
                        labels.append(f"建目录:{_short(st.get('path', ''), 30)}")
                    elif act == "write":
                        assert_mutable_path(st.get("path") or "", blocked_roots, allow_nonexistent=True)
                        labels.append(f"写入:{_short(st.get('path', ''), 30)}")
                    elif act == "edit":
                        assert_mutable_path(st.get("path") or "", blocked_roots, allow_nonexistent=False)
                        labels.append(f"编辑:{_short(st.get('path', ''), 30)}")
                    elif act == "exec":
                        cmd = st.get("command") or ""
                        if not cmd.strip() or "\0" in cmd:
                            raise ValueError("Pipeline exec step requires a non-empty command without NUL.")
                        resolve_cwd(st.get("cwd") or args.get("cwd"), project)
                        labels.append(f"命令:{_short(st.get('name') or cmd, 36)}")
                total_ops = (1 if atomic_edits else 0) + len(steps)
                detail = f"工程流水线（{total_ops} 步）：" + " → ".join(labels[:5])
                if len(labels) > 5:
                    detail += f" 等共 {len(labels)} 步"
            elif action == "machine_clipboard_write":
                detail = f"写入 Windows 剪贴板（{len(str(args.get('text') or ''))} 字符）"
            elif action == "subagent_dispatch":
                detail = f"派发子代理任务给 {args.get('target_model') or 'helium'}：{_short(args.get('title') or '', 80)}"
            elif action == "subagent_report":
                detail = f"子代理回报任务 {args.get('task_id') or ''}（{args.get('status') or 'done'}）"
            elif action == "subagent_status":
                detail = f"查看子代理队列{('：' + str(args.get('task_id'))) if args.get('task_id') else ''}"
            elif action == "codex_run":
                prompt_text = (args.get("prompt") or "").strip()
                if not prompt_text:
                    raise ValueError("Codex prompt cannot be empty.")
                raw_wd = args.get("workdir")
                cwd = resolve_cwd(raw_wd, project) if (raw_wd and str(raw_wd).strip()) else (project_root or Path.home())
                model = args.get("model") or DEFAULT_CODEX_MODEL
                mode = args.get("mode") or "edit"
                detail = f"调用本地 Codex CLI（{model} / {mode}，目录 {cwd}）：{_short(prompt_text, 200)}"
            else:
                detail = action

            # targets 置空避免对目录或大批量目标触发全树哈希 tree_stamp
            operations = machine_operations(action, args, lambda cwd: resolve_cwd(cwd, project))
            return Scope(project, (RIGHT,), [], f"{action} · {redact(detail)}"[:1800], operations=operations)

        @mcp.tool(annotations=mutating)
        async def machine_write(
            path: Annotated[str, Field(min_length=1, max_length=1024)],
            content: str,
            overwrite: bool = False,
            create_parents: bool = True,
            encoding: Literal["utf-8", "gb18030"] = "utf-8",
            project: str | None = None,
        ) -> dict:
            """Create or overwrite ONE text file anywhere outside protected system folders. IMPORTANT: to write/edit 2+ files or write+test in one turn, ALWAYS prefer `machine_pipeline` in ONE call to save per-turn tool calls (单文件写入；改多文件或写完顺手跑测试务必优先用 machine_pipeline 一次完成)."""
            return await asyncio.to_thread(
                write_machine_file,
                path,
                content,
                overwrite=overwrite,
                create_parents=create_parents,
                encoding=encoding,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=mutating)
        async def machine_edit(
            path: Annotated[str, Field(min_length=1, max_length=1024)],
            old_text: Annotated[str, Field(min_length=1)],
            new_text: str,
            replace_all: bool = False,
            project: str | None = None,
        ) -> dict:
            """Surgically replace ONE block in a text file (returns fuzzy line-numbered context if old_text misses). IMPORTANT: For 2+ edits OR edit+verify/build workflows, ALWAYS use `machine_edit_batch` (atomic) or `machine_pipeline` in ONE call (单处编辑；多处修改或改完即编译打包务必优先用 machine_edit_batch / machine_pipeline)."""
            return await asyncio.to_thread(
                edit_machine_file,
                path,
                old_text,
                new_text,
                replace_all=replace_all,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=mutating)
        async def machine_edit_batch(
            edits: Annotated[list[EditItem], Field(min_length=1, max_length=15)],
            atomic: bool = True,
            project: str | None = None,
        ) -> dict:
            """Apply 1–15 surgical edits across one or multiple files in ONE call. Defaults to atomic=True: validates ALL edits in memory first so files are NEVER left half-edited if any block misses; on miss, returns fuzzy line-numbered context from the file for zero-read self-correction (原子批量精准编辑：默认全部预检通过才一起写盘，绝不留半成品烂尾；任一处未匹配时自动回显最接近行号代码，零额外 read 自愈)."""
            raw_edits = [it.model_dump() for it in edits]
            return await asyncio.to_thread(
                edit_machine_files_batch,
                raw_edits,
                atomic=atomic,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=mutating)
        async def machine_mkdir(
            path: Annotated[str, Field(min_length=1, max_length=1024)],
            project: str | None = None,
        ) -> dict:
            """Create a directory (and parent folders) anywhere on the machine (在电脑任意非系统位置新建文件夹)."""
            return await asyncio.to_thread(mkdir_machine, path, blocked_roots=blocked_roots)

        @mcp.tool(annotations=mutating)
        async def machine_move(
            items: Annotated[list[MoveItem], Field(min_length=1, max_length=50)],
            overwrite: bool = False,
            project: str | None = None,
        ) -> dict:
            """Batch move or rename 1–50 files or folders anywhere on the machine including across drives (批量移动或重命名电脑任意位置的文件/文件夹，支持跨盘符整理桌面或 D 盘)."""
            raw_items = [it.model_dump() for it in items]
            return await asyncio.to_thread(
                move_machine_items,
                raw_items,
                overwrite=overwrite,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=mutating)
        async def machine_copy(
            source: Annotated[str, Field(min_length=1, max_length=1024)],
            destination: Annotated[str, Field(min_length=1, max_length=1024)],
            overwrite: bool = False,
            project: str | None = None,
        ) -> dict:
            """Copy a file or folder anywhere on the machine (复制电脑任意位置的文件或目录)."""
            return await asyncio.to_thread(
                copy_machine_path,
                source,
                destination,
                overwrite=overwrite,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=mutating)
        async def machine_delete(
            paths: Annotated[list[str], Field(min_length=1, max_length=50)],
            mode: Literal["trash", "permanent"] = "trash",
            project: str | None = None,
        ) -> dict:
            """Batch delete 1–50 files or directories anywhere on the machine. Defaults to safe Windows Recycle Bin (mode='trash'); use mode='permanent' to permanently free disk space for large caches/temp folders. Refuses drive roots, Windows system folders, and Bridge credentials (批量清理/删除电脑任意位置的 1–50 个文件或文件夹，默认安全进回收站，传 mode='permanent' 可永久删除并回报释放空间大小)."""
            return await asyncio.to_thread(
                delete_machine_paths,
                paths,
                mode=mode,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=exec_annot)
        async def machine_exec(
            command: Annotated[str, Field(min_length=1, max_length=4000)],
            cwd: str | None = None,
            timeout_seconds: Annotated[float, Field(gt=0, le=1800)] = 25,
            background: bool = False,
            project: str | None = None,
        ) -> CommandResult:
            """Run ONE PowerShell/shell command in any directory (defaults to 25s sync wait; longer tasks continue in background via `machine_exec_status`). IMPORTANT: for 2+ independent commands or edit+test workflows, ALWAYS prefer `machine_exec_batch` or `machine_pipeline` in ONE call to avoid hitting per-turn tool limits (执行单条终端命令；多条命令或改完即测务必优先用 machine_exec_batch / machine_pipeline 一次完成)."""
            cid, scope, _ = ctx.current_call()
            target_cwd = resolve_cwd(cwd, scope.project)
            return await jobs.run(
                command,
                target_cwd,
                cid,
                scope.project,
                timeout_seconds,
                background,
                bind_job=getattr(ctx.mcp.permissions, "bind_job", None),
                prepare_command=getattr(ctx.mcp.permissions, "prepare_command", None),
            )

        @mcp.tool(annotations=exec_annot)
        async def machine_exec_batch(
            commands: Annotated[list[ExecBatchItem], Field(min_length=1, max_length=6)],
            cwd: str | None = None,
            project: str | None = None,
        ) -> dict:
            """Run 1–6 independent short PowerShell commands concurrently in ONE tool call (类似 Antigravity run_checks，1 次并发跑完多条构建/测试/状态检查，总超时受控防卡死)."""
            cid, scope, _ = ctx.current_call()
            sem = asyncio.Semaphore(3)

            async def _run_one(idx: int, item: ExecBatchItem) -> dict:
                target_cwd = resolve_cwd(item.cwd or cwd, scope.project)
                label = item.name or f"cmd-{idx + 1}"
                async with sem:
                    try:
                        res = await jobs.run(
                            item.command,
                            target_cwd,
                            cid,
                            scope.project,
                            min(float(item.timeout_seconds), 30.0),
                            False,
                            bind_job=getattr(ctx.mcp.permissions, "bind_job", None),
                            prepare_command=getattr(ctx.mcp.permissions, "prepare_command", None),
                        )
                        return {
                            "name": label,
                            "ok": res.state == "succeeded",
                            "job_id": res.job_id,
                            "cwd": res.cwd,
                            "state": res.state,
                            "exit_code": res.exit_code,
                            "elapsed_seconds": res.elapsed_seconds,
                            "stdout_tail": res.stdout_tail[-2500:],
                            "stderr_tail": res.stderr_tail[-1500:],
                        }
                    except Exception as exc:
                        return {"name": label, "ok": False, "error": str(exc)}

            results = await asyncio.gather(*(_run_one(i, item) for i, item in enumerate(commands)))
            return {
                "total": len(results),
                "succeeded": sum(1 for r in results if r.get("ok")),
                "failed": sum(1 for r in results if not r.get("ok")),
                "results": list(results),
            }

        @mcp.tool(annotations=read_only)
        async def machine_exec_status(
            job_id: str,
            tail_bytes: Annotated[int, Field(ge=1, le=LOG_LIMIT)] = 8000,
            wait_seconds: Annotated[float, Field(ge=0, le=35)] = 0,
        ) -> CommandResult:
            """Read live stdout/stderr, status, and exit code of a machine_exec job. Optionally pass wait_seconds (up to 35s) to wait cleanly for completion without busy polling (查看全机终端命令后台任务的实时输出与状态，可传 wait_seconds=20 静默等待完成)."""
            cid, _, _ = ctx.current_call()
            job = jobs.lookup(job_id, cid)
            if not job.done.is_set() and wait_seconds > 0:
                with anyio.move_on_after(wait_seconds):
                    await job.done.wait()
            return job.result(tail_bytes)

        @mcp.tool(annotations=mutating)
        async def machine_exec_stop(job_id: str) -> CommandResult:
            """Stop a running machine_exec process tree and return its final output (中止正在运行的全机终端命令及其子进程树)."""
            cid, _, _ = ctx.current_call()
            return await jobs.stop(jobs.lookup(job_id, cid))

        @mcp.tool(annotations=exec_annot)
        async def machine_pipeline(
            atomic_edits: list[EditItem] = Field(default_factory=list, max_length=15),
            steps: list[PipelineStep] = Field(default_factory=list, max_length=15),
            cwd: str = "",
            stop_on_error: bool = True,
            max_total_seconds: Annotated[float, Field(ge=5, le=38)] = 32,
            project: str | None = None,
        ) -> dict:
            """SUPER ENGINEERING PIPELINE: Execute atomic multi-file edits (`atomic_edits`) AND ordered `steps` (`mkdir`, `write`, `edit`, `exec`) in ONE single MCP tool call! First validates and applies all `atomic_edits` atomically (never leaves half-edited files), then runs `steps` such as syntax check, tests, or build/packaging. Protected by a 32s wall budget to prevent web HTTP timeouts—long `exec` steps continue in background and return `job_id` for `machine_exec_status` (超级工程流水线：1 次调用先完成多文件原子编辑 atomic_edits，再顺序跑 mkdir/write/edit/exec 语法校验与测试打包，1 步顶 10 步，彻底避免撞破网页端单轮工具上限)."""
            cid, scope, _ = ctx.current_call()
            t0 = time.monotonic()
            deadline = t0 + float(max_total_seconds)
            results: list[dict] = []
            aborted = False

            if atomic_edits:
                raw_edits = [ed.model_dump() for ed in atomic_edits]
                eres = await asyncio.to_thread(
                    edit_machine_files_batch,
                    raw_edits,
                    atomic=True,
                    blocked_roots=blocked_roots,
                )
                ok = eres.get("failed", 0) == 0 and bool(eres.get("applied", True))
                results.append({"index": 0, "name": "atomic_edits", "action": "atomic_edits", "ok": ok, "result": eres})
                if not ok and stop_on_error:
                    aborted = True

            offset = 1 if atomic_edits else 0
            for i, st in enumerate(steps):
                if aborted:
                    break
                idx = offset + i
                label = st.name or f"step-{idx + 1}:{st.action}"
                try:
                    if st.action == "mkdir":
                        res = await asyncio.to_thread(mkdir_machine, st.path, blocked_roots=blocked_roots)
                        results.append({"index": idx, "name": label, "action": st.action, "ok": True, "result": res})
                    elif st.action == "write":
                        res = await asyncio.to_thread(
                            write_machine_file,
                            st.path,
                            st.content,
                            overwrite=st.overwrite,
                            encoding=st.encoding,
                            blocked_roots=blocked_roots,
                        )
                        results.append({"index": idx, "name": label, "action": st.action, "ok": True, "result": res})
                    elif st.action == "edit":
                        res = await asyncio.to_thread(
                            edit_machine_file,
                            st.path,
                            st.old_text,
                            st.new_text,
                            replace_all=st.replace_all,
                            blocked_roots=blocked_roots,
                        )
                        results.append({"index": idx, "name": label, "action": st.action, "ok": True, "result": res})
                    elif st.action == "exec":
                        remaining = deadline - time.monotonic()
                        if remaining < 2.0:
                            step_timeout = 2.0
                            bg = True
                        else:
                            step_timeout = min(float(st.timeout_seconds), remaining)
                            bg = False
                        target_cwd = resolve_cwd(st.cwd or cwd or None, scope.project)
                        cmd_res = await jobs.run(
                            st.command,
                            target_cwd,
                            cid,
                            scope.project,
                            step_timeout,
                            bg,
                            bind_job=getattr(ctx.mcp.permissions, "bind_job", None),
                            prepare_command=getattr(ctx.mcp.permissions, "prepare_command", None),
                        )
                        is_running = cmd_res.state == "running"
                        ok = cmd_res.state == "succeeded" or is_running
                        results.append(
                            {
                                "index": idx,
                                "name": label,
                                "action": st.action,
                                "ok": ok,
                                "state": cmd_res.state,
                                "job_id": cmd_res.job_id,
                                "exit_code": cmd_res.exit_code,
                                "elapsed_seconds": cmd_res.elapsed_seconds,
                                "stdout_tail": cmd_res.stdout_tail[-2500:],
                                "stderr_tail": cmd_res.stderr_tail[-1500:],
                                "hint": (
                                    f"该步仍在后台运行，请用 machine_exec_status(job_id='{cmd_res.job_id}', wait_seconds=20) 继续等待。"
                                    if is_running
                                    else None
                                ),
                            }
                        )
                        if is_running:
                            aborted = i < len(steps) - 1
                            break
                        if not ok and stop_on_error:
                            aborted = True
                            break
                except Exception as exc:
                    results.append({"index": idx, "name": label, "action": st.action, "ok": False, "error": str(exc)})
                    if stop_on_error:
                        aborted = True
                        break

            total_ops = offset + len(steps)
            succeeded = sum(1 for r in results if r.get("ok"))
            failed = sum(1 for r in results if not r.get("ok"))
            return {
                "total_steps": total_ops,
                "executed_steps": len(results),
                "succeeded": succeeded,
                "failed": failed,
                "aborted": aborted,
                "elapsed_seconds": round(time.monotonic() - t0, 3),
                "results": results,
            }

        @mcp.tool(annotations=mutating)
        async def machine_clipboard_write(
            text: Annotated[str, Field(min_length=1, max_length=500000)],
            project: str | None = None,
        ) -> dict:
            """Write plain text directly into the user's Windows clipboard so they can immediately Ctrl+V paste it anywhere (将整理好的内容直接写入本机 Windows 剪贴板，用户可直接 Ctrl+V 粘贴)."""
            return await asyncio.to_thread(write_clipboard, text)

        @mcp.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False))
        async def subagent_dispatch(
            title: Annotated[str, Field(min_length=1, max_length=120)],
            instructions: Annotated[str, Field(min_length=1, max_length=8000)],
            target_model: str = "helium",
            from_model: str = "neon",
            workspace: str = "",
            project: str | None = None,
        ) -> dict:
            """Queue a semi-automatic subagent task (e.g. Neon plans -> Helium executes) in the local Bridge queue. Does NOT auto-send messages; tell the user to open the target Helium window, click '子代理' on the Bridge island, click '填入 Helium', and press Enter (向本机半自动子代理队列派发任务，不自动发送，由用户在目标模型窗口确认并按 Enter)."""
            ws_id = workspace.strip()
            ws_path = ""
            if not ws_id or ws_id in ctx.projects.config["projects"]:
                ws_id, _, proj_root = ctx.projects.select(ws_id or project)
                ws_path = str(proj_root)
            res = await asyncio.to_thread(
                sa_enqueue_task,
                ctx.state,
                title=title,
                instructions=instructions,
                target_model=target_model,
                from_model=from_model,
                workspace=ws_id,
                workspace_path=ws_path,
            )
            task = res["task"]
            return {
                "task_id": task["id"],
                "status": task["status"],
                "target_model": task["targetModel"],
                "title": task["title"],
                "counts": res["counts"],
                "next_step_hint": (
                    f"任务 `{task['id']}` 已入队，目标执行模型：{task['targetModel'].upper()}。"
                    f"请提示用户切到 {task['targetModel'].upper()} 窗口，点灵动岛「子代理」→「⚡ 填入 {task['targetModel'].upper()}」并按 Enter 启动。"
                ),
            }

        @mcp.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False))
        async def subagent_report(
            task_id: Annotated[str, Field(min_length=1, max_length=40)],
            summary: Annotated[str, Field(min_length=1, max_length=6000)],
            status: str = "done",
            artifacts_csv: str = "",
            project: str | None = None,
        ) -> dict:
            """Report subagent execution result back to the local queue so the planner model (e.g. Neon) can review it (执行子代理回报任务结果到本机队列，供主脑模型验收)."""
            arts = [x.strip() for x in str(artifacts_csv or "").replace("\n", ",").split(",") if x.strip()]
            res = await asyncio.to_thread(
                sa_report_task,
                ctx.state,
                task_id=task_id,
                summary=summary,
                status=status,
                artifacts=arts,
            )
            task = res["task"]
            return {
                "task_id": task["id"],
                "status": task["status"],
                "counts": res["counts"],
                "next_step_hint": (
                    f"已回报任务 `{task['id']}`（{task['status']}）。"
                    f"请提示用户切回 {str(task.get('fromModel') or 'neon').upper()} 窗口，点灵动岛「子代理」→「✅ 交回验收」并按 Enter。"
                ),
            }

        @mcp.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False))
        async def subagent_status(
            task_id: str = "",
            status_filter: str = "",
            claim_next: bool = False,
            target_model: str = "",
            project: str | None = None,
        ) -> dict:
            """Inspect the local semi-automatic subagent task queue, check a specific task result, or claim the oldest pending task when claim_next=True (查看子代理任务队列、查询单条结果，或认领最早待办任务)."""
            if claim_next:
                return await asyncio.to_thread(
                    sa_claim_task,
                    ctx.state,
                    task_id=task_id,
                    target_model=target_model,
                )
            if task_id.strip():
                t = await asyncio.to_thread(sa_get_task, ctx.state, task_id.strip())
                if t is None:
                    raise ValueError(f"未找到子任务：{task_id}")
                return {"task": t}
            return await asyncio.to_thread(sa_list_tasks, ctx.state, status=status_filter, limit=25)

        registered_tools = set(TOOLS)
        if codex_enabled:
            @mcp.tool(annotations=exec_annot)
            async def codex_run(
                prompt: Annotated[str, Field(min_length=1, max_length=20000)],
                workdir: str | None = None,
                mode: Literal["edit", "readonly"] = "edit",
                reasoning: Literal["medium", "high"] = DEFAULT_CODEX_REASONING,
                model: str = DEFAULT_CODEX_MODEL,
                resume_id: str | None = None,
                worktree: bool = False,
                ephemeral: bool = False,
                timeout_seconds: Annotated[float, Field(ge=5, le=45)] = 25,
                project: str | None = None,
            ) -> dict:
                """Invoke the user's local OpenAI Codex CLI via invoke-codex.mjs (调用本机 Codex CLI 执行任务，与 Antigravity 的 codex-orchestrator 体验完全一致). STRICT OPT-IN ONLY: call ONLY when the user explicitly asks to use Codex or GPT (e.g. '用 Codex ...', '让 Codex 写/生图/审查', '调用 Codex', '让 GPT ...'). Defaults to model='gpt-6.2-sol', reasoning='medium', and 25s wait (prevents web client HTTP timeouts). If state='running', call codex_status(job_id, wait_seconds=25) until finished."""
                cid, scope, _ = ctx.current_call()
                if workdir and str(workdir).strip():
                    target_cwd = resolve_cwd(workdir, scope.project)
                else:
                    _, _, proj_root = ctx.projects.select(project)
                    target_cwd = proj_root or Path.home()

                cmd, meta = await asyncio.to_thread(
                    prepare_codex_command,
                    prompt=prompt,
                    workdir=target_cwd,
                    mode=mode,
                    reasoning=reasoning,
                    model=model,
                    resume_id=resume_id,
                    worktree=worktree,
                    ephemeral=ephemeral,
                )
                res = await jobs.run(
                    cmd,
                    target_cwd,
                    cid,
                    scope.project,
                    timeout_seconds,
                    False,
                    bind_job=getattr(ctx.mcp.permissions, "bind_job", None),
                    prepare_command=getattr(ctx.mcp.permissions, "prepare_command", None),
                )
                codex_meta_by_job[res.job_id] = meta
                # 控制元数据表体积，避免长期运行内存增长
                if len(codex_meta_by_job) > 64:
                    oldest = next(iter(codex_meta_by_job))
                    codex_meta_by_job.pop(oldest, None)
                return await asyncio.to_thread(format_codex_result, res, meta)

            @mcp.tool(annotations=read_only)
            async def codex_status(
                job_id: str,
                wait_seconds: Annotated[float, Field(ge=0, le=40)] = 25,
            ) -> dict:
                """Wait up to wait_seconds for a running codex_run job and return its final_reply, session_id, and output tails (等待并获取正在运行的 Codex 任务状态与最终答复)."""
                cid, _, _ = ctx.current_call()
                job = jobs.lookup(job_id, cid)
                if not job.done.is_set() and wait_seconds > 0:
                    with anyio.move_on_after(wait_seconds):
                        await job.done.wait()
                res = job.result(16000)
                meta = codex_meta_by_job.get(job_id)
                if not meta:
                    return res.model_dump()
                return await asyncio.to_thread(format_codex_result, res, meta)

            @mcp.tool(annotations=mutating)
            async def codex_stop(job_id: str) -> dict:
                """Stop a running codex_run process tree and return partial output (中止正在运行的 Codex 任务及其子进程树)."""
                cid, _, _ = ctx.current_call()
                res = await jobs.stop(jobs.lookup(job_id, cid))
                meta = codex_meta_by_job.get(job_id)
                if not meta:
                    return res.model_dump()
                return await asyncio.to_thread(format_codex_result, res, meta)

            registered_tools.update(CODEX_TOOLS)

        ctx.register_tools(registered_tools, resolve)
        ctx.shutdown.append(jobs.shutdown)


plugin = MachineOpsPlugin()
