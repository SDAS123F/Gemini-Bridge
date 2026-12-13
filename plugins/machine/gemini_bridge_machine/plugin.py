"""Gemini Bridge native plugin for Antigravity-grade whole-machine search & read-only exploration."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Annotated, Literal

from mcp.types import ToolAnnotations
from pydantic import BaseModel, Field

from gemini_bridge.files import MAX_IMAGE_BYTES
from gemini_bridge.permission_scope import Scope

from .checkpoint_engine import list_checkpoints, load_checkpoint, save_checkpoint
from .clipboard_engine import read_clipboard
from .doc_engine import parse_machine_doc
from .image_engine import DEFAULT_MAX_DIMENSION, load_machine_image
from .memory_engine import manage_memories, recall_memories, save_memory
from .search_engine import (
    analyze_disk_usage,
    find_rg_binary,
    grep_machine,
    inspect_machine_bundle,
    list_drives,
    list_machine_dir,
    outline_machine_files,
    read_machine_file,
    read_machine_files_batch,
    search_machine_files,
    user_known_dirs,
)
from .skills_engine import list_local_skills, load_local_skill

RIGHT = "plugin:machine"
TOOLS = {
    "machine_drives",
    "machine_disk_usage",
    "machine_search_files",
    "machine_grep",
    "machine_list_dir",
    "machine_read",
    "machine_read_batch",
    "machine_read_image",
    "machine_parse_doc",
    "machine_clipboard_read",
    "machine_inspect",
    "machine_outline",
    "machine_list_skills",
    "machine_load_skill",
    "machine_save_checkpoint",
    "machine_list_checkpoints",
    "machine_load_checkpoint",
    "machine_memory_save",
    "machine_memory_recall",
    "machine_memory_manage",
}


class ReadSliceItem(BaseModel, extra="forbid"):
    path: Annotated[str, Field(min_length=1, max_length=1024)]
    start_line: Annotated[int, Field(ge=1)] = 1
    max_lines: Annotated[int, Field(ge=1, le=400)] = 160
    encoding: Literal["auto", "utf-8", "gb18030"] = "auto"


def _short(text: str, limit: int = 160) -> str:
    clean = " ".join(str(text).split())
    return clean if len(clean) <= limit else clean[:limit] + "…"


@dataclass(frozen=True)
class MachineSearchPlugin:
    id: str = "machine"
    name: str = "全机搜索与只读探索"
    description: str = (
        "像 Antigravity 一样跨磁盘与任意目录极速搜索文件名/正文内容、列举目录、"
        "提取代码符号大纲并只读查看文件（自动保护 Bridge 凭据目录）。"
    )
    permission_key: str = "machine"
    risk: str = "normal"

    def register_tools(self, ctx) -> None:
        mcp = ctx.mcp
        blocked_roots = (ctx.state.resolve(),)
        read_only = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)

        def project_roots() -> list[str]:
            return [
                str(spec["root"])
                for spec in ctx.projects.config.get("projects", {}).values()
                if spec.get("root")
            ]

        def resolve(resolver, cid, action, args):
            project, _, _ = resolver.projects.select(args.get("project"))
            if action == "machine_drives":
                detail = "查看本机磁盘分区与常用目录"
            elif action == "machine_disk_usage":
                detail = f"分析磁盘/目录空间占用 {_short(args.get('path', ''))}"
            elif action == "machine_search_files":
                scope = args.get("scope", "auto")
                roots = args.get("roots")
                where = ", ".join(roots[:3]) if roots else scope
                detail = f"全机搜文件名 {_short(args.get('query', ''))}（范围：{where}）"
            elif action == "machine_grep":
                qs = list(args.get("queries") or [])
                if args.get("query"):
                    qs.insert(0, args["query"])
                roots = args.get("roots")
                where = ", ".join(roots[:3]) if roots else "常用目录与全部项目"
                detail = f"全机搜内容 {_short(' | '.join(qs))}（范围：{where}）"
            elif action == "machine_list_dir":
                detail = f"列举目录 {_short(args.get('path', ''))}"
            elif action == "machine_read":
                detail = f"只读文件 {_short(args.get('path', ''))}（第 {args.get('start_line', 1)} 行起）"
            elif action == "machine_read_batch":
                its = args.get("items") or []
                preview = ", ".join(str(x.get("path", "")) for x in its[:3])
                detail = f"批量只读 {len(its)} 个文件/片段（{_short(preview)}）"
            elif action == "machine_read_image":
                detail = f"查看本机任意位置图片 {_short(args.get('path', ''))}"
            elif action == "machine_parse_doc":
                detail = f"解析办公文档 {_short(args.get('path', ''))}"
            elif action == "machine_clipboard_read":
                detail = "读取本机 Windows 剪贴板"
            elif action == "machine_inspect":
                parts = []
                if args.get("list_dirs"):
                    parts.append(f"列目录×{len(args['list_dirs'])}")
                if args.get("search_query"):
                    parts.append(f"搜文件名:{_short(args['search_query'], 30)}")
                if args.get("grep_queries"):
                    parts.append(f"搜正文×{len(args['grep_queries'])}")
                if args.get("outline_paths"):
                    parts.append(f"大纲×{len(args['outline_paths'])}")
                if args.get("read_items"):
                    parts.append(f"读文件×{len(args['read_items'])}")
                detail = "超级探针复合只读：" + (" + ".join(parts) or "空查询")
            elif action == "machine_outline":
                ps = args.get("paths") or []
                detail = f"提取大纲（{len(ps)} 个文件：{_short(', '.join(ps[:3]))}）"
            elif action == "machine_list_skills":
                q = args.get("query")
                detail = f"列出本机可用 Skills" + (f"（筛选：{_short(q, 60)}）" if q else "")
            elif action == "machine_load_skill":
                sub = args.get("subpath")
                detail = f"加载本地技能 {_short(args.get('name', ''), 80)}" + (f" / {sub}" if sub else "")
            elif action == "machine_save_checkpoint":
                detail = f"压缩并保存上下文检查点：{_short(args.get('title', ''), 80)}"
            elif action == "machine_list_checkpoints":
                detail = "列出已保存的上下文检查点"
            elif action == "machine_load_checkpoint":
                detail = f"恢复上下文检查点：{_short(args.get('checkpoint_id', 'latest'), 60)}"
            elif action == "machine_memory_save":
                detail = f"写入本地记忆库 [{args.get('kind', 'pin')}]：{_short(args.get('title', ''), 80)}"
            elif action == "machine_memory_recall":
                q = args.get("query") or args.get("project_scope")
                detail = "检索本地记忆库" + (f"：{_short(q, 70)}" if q else "")
            elif action == "machine_memory_manage":
                detail = f"管理本地记忆库（{args.get('action', 'list')}）"
            else:
                detail = action
            # targets 置空避免 preview() 对整盘目录执行全树哈希（tree_stamp）导致卡顿
            return Scope(project, (RIGHT,), [], f"{action} · {detail}"[:1800])

        @mcp.tool(annotations=read_only)
        async def machine_drives(project: str | None = None) -> dict:
            """List local filesystem drives, user folders (Desktop/Documents/Downloads), registered projects, and available search engines (查看本机所有磁盘、桌面/文档/下载目录与可用搜索引擎)."""
            return await asyncio.to_thread(
                lambda: {
                    "drives": list_drives(),
                    "user_dirs": user_known_dirs(),
                    "registered_projects": {
                        name: spec.get("root")
                        for name, spec in ctx.projects.config.get("projects", {}).items()
                    },
                    "engines": {
                        "ripgrep": bool(find_rg_binary()),
                        "windows_search": True,
                    },
                }
            )

        @mcp.tool(annotations=read_only)
        async def machine_disk_usage(
            path: Annotated[str, Field(min_length=1, max_length=1024)],
            max_depth: Annotated[int, Field(ge=1, le=4)] = 2,
            top_dirs: Annotated[int, Field(ge=1, le=60)] = 25,
            top_files: Annotated[int, Field(ge=1, le=60)] = 25,
            min_file_mb: Annotated[float, Field(ge=0.0, le=10240.0)] = 10.0,
            include_system: bool = False,
            timeout_seconds: Annotated[float, Field(ge=3.0, le=25.0)] = 18.0,
            project: str | None = None,
        ) -> dict:
            """Analyze disk and folder space usage anywhere on the machine to find the largest directories and files (分析磁盘或任意目录空间占用，快速定位占空间最多的文件夹和大文件，常用于清理 C/D 盘前摸底)."""
            return await asyncio.to_thread(
                analyze_disk_usage,
                path,
                max_depth=max_depth,
                top_dirs=top_dirs,
                top_files=top_files,
                min_file_mb=min_file_mb,
                include_system=include_system,
                timeout_seconds=timeout_seconds,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=read_only)
        async def machine_search_files(
            query: Annotated[str, Field(min_length=1, max_length=256)],
            scope: Literal["auto", "all_drives", "user_dirs", "custom"] = "auto",
            roots: list[str] | None = None,
            mode: Literal["auto", "substring", "glob", "regex"] = "auto",
            extensions: list[str] | None = None,
            case_sensitive: bool = False,
            include_system: bool = False,
            sort_by: Literal["mtime", "path"] = "mtime",
            limit: Annotated[int, Field(ge=1, le=120)] = 50,
            timeout_seconds: Annotated[float, Field(ge=2.0, le=25.0)] = 15.0,
            project: str | None = None,
        ) -> dict:
            """Fast whole-machine file/folder name search across drives, Desktop/Documents/Downloads, and all projects. NOTE: if you also need dir listing, grep, or file reading in the same turn, pack them into ONE `machine_inspect` call to avoid hitting the per-turn tool cap (全机搜索文件名；若同时需列目录/搜正文/读文件，优先用 machine_inspect 一次完成省步数)."""
            return await asyncio.to_thread(
                search_machine_files,
                query,
                scope=scope,
                roots=roots,
                mode=mode,
                extensions=extensions,
                case_sensitive=case_sensitive,
                include_system=include_system,
                sort_by=sort_by,
                limit=limit,
                timeout_seconds=timeout_seconds,
                project_roots=project_roots(),
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=read_only)
        async def machine_grep(
            query: Annotated[str, Field(min_length=1, max_length=512)] | None = None,
            queries: Annotated[list[str], Field(min_length=1, max_length=6)] | None = None,
            roots: list[str] | None = None,
            glob: str | None = None,
            regex: bool = False,
            case_sensitive: bool = False,
            context_lines: Annotated[int, Field(ge=0, le=5)] = 0,
            include_system: bool = False,
            max_matches: Annotated[int, Field(ge=1, le=120)] = 80,
            max_filesize_mb: Annotated[int, Field(ge=1, le=16)] = 4,
            timeout_seconds: Annotated[float, Field(ge=2.0, le=25.0)] = 18.0,
            project: str | None = None,
        ) -> dict:
            """Fast full-text content search (single or batch up to 6 queries) via ripgrep. NOTE: if you also need dir listing, outlines, or file reading, combine them into ONE `machine_inspect` call to save per-turn tool calls (全机/任意目录正文搜索；若同时需列目录/读文件，优先用 machine_inspect 一次完成)."""
            return await asyncio.to_thread(
                grep_machine,
                query=query,
                queries=queries,
                roots=roots,
                glob=glob,
                regex=regex,
                case_sensitive=case_sensitive,
                context_lines=context_lines,
                include_system=include_system,
                max_matches=max_matches,
                max_filesize_mb=max_filesize_mb,
                timeout_seconds=timeout_seconds,
                project_roots=project_roots(),
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=read_only)
        async def machine_list_dir(
            path: Annotated[str, Field(min_length=1, max_length=1024)],
            depth: Annotated[int, Field(ge=1, le=3)] = 1,
            glob: str | None = None,
            sort_by: Literal["mtime", "name"] = "mtime",
            include_hidden: bool = False,
            limit: Annotated[int, Field(ge=1, le=200)] = 120,
            project: str | None = None,
        ) -> dict:
            """List files and subdirectories of ONE local path. IMPORTANT: to inspect 2+ directories OR combine dir listing + grep/search/read in the same turn, ALWAYS use `machine_inspect(list_dirs=...)` in ONE call to avoid hitting the per-turn tool limit (列举单个目录；查 2 个及以上目录或同时搜索/读文件务必用 machine_inspect 一次完成)."""
            return await asyncio.to_thread(
                list_machine_dir,
                path,
                depth=depth,
                glob=glob,
                sort_by=sort_by,
                include_hidden=include_hidden,
                limit=limit,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=read_only)
        async def machine_read(
            path: Annotated[str, Field(min_length=1, max_length=1024)],
            start_line: Annotated[int, Field(ge=1)] = 1,
            max_lines: Annotated[int, Field(ge=1, le=400)] = 200,
            encoding: Literal["auto", "utf-8", "gb18030"] = "auto",
            project: str | None = None,
        ) -> dict:
            """Read a SINGLE local text file. IMPORTANT: if you need to read 2+ files/ranges OR combine dir listing + grep + outline + reading, ALWAYS use `machine_inspect` or `machine_read_batch` instead to avoid hitting web per-turn tool limits (读取单个文件；读 2 个及以上文件或需同时搜+读时务必改用 machine_inspect 或 machine_read_batch 省步数)."""
            return await asyncio.to_thread(
                read_machine_file,
                path,
                start_line=start_line,
                max_lines=max_lines,
                encoding=encoding,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=read_only)
        async def machine_read_batch(
            items: Annotated[list[ReadSliceItem], Field(min_length=1, max_length=15)],
            max_total_chars: Annotated[int, Field(ge=4000, le=80000)] = 36000,
            project: str | None = None,
        ) -> dict:
            """Batch read 1–15 local files or line ranges in a SINGLE tool call (类似 Antigravity 批量切片读取，1 次调用同时读取 1–15 个文件或行段，大幅消除远程 MCP 往返延迟；凡需读 2 个以上文件时务必优先使用本工具)."""
            raw_items = [it.model_dump() for it in items]
            return await asyncio.to_thread(
                read_machine_files_batch,
                raw_items,
                max_total_chars=max_total_chars,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=read_only)
        async def machine_read_image(
            path: Annotated[str, Field(min_length=1, max_length=1024)],
            max_bytes: Annotated[int, Field(ge=1, le=MAX_IMAGE_BYTES)] = MAX_IMAGE_BYTES,
            auto_optimize: bool = True,
            max_dimension: Annotated[int, Field(ge=320, le=2400)] = DEFAULT_MAX_DIMENSION,
            include_ocr: bool = True,
            project: str | None = None,
        ) -> list:
            """View ANY local image (PNG, JPEG, WebP, GIF) anywhere on the computer, even OUTSIDE registered projects (Desktop, D:\\Projects, D:\\ComfyUI). Automatically compresses large images to stay safe within web MCP payload limits AND attaches offline Windows OCR text (`ocr_text`) to prevent silent image-drop hallucinations. Prefer viewing 1–4 images per turn; if visual pixels fail to render, NEVER guess IP addresses or code—rely on `ocr_text` or retry one image at a time (全机看图，自动高清瘦身防网页端丢图，并附带离线 OCR 参考文本防止看错 IP/报错)."""
            return await asyncio.to_thread(
                load_machine_image,
                path,
                max_bytes=max_bytes,
                auto_optimize=auto_optimize,
                max_dimension=max_dimension,
                include_ocr=include_ocr,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=read_only)
        async def machine_inspect(
            list_dirs: Annotated[list[str], Field(max_length=8)] = (),
            list_depth: Annotated[int, Field(ge=1, le=2)] = 2,
            search_query: Annotated[str, Field(max_length=256)] = "",
            search_roots: list[str] = (),
            grep_queries: Annotated[list[str], Field(max_length=8)] = (),
            grep_roots: list[str] = (),
            grep_glob: str = "",
            outline_paths: Annotated[list[str], Field(max_length=12)] = (),
            read_items: Annotated[list[ReadSliceItem], Field(max_length=12)] = (),
            max_total_chars: Annotated[int, Field(ge=4000, le=80000)] = 40000,
            project: str | None = None,
        ) -> dict:
            """SUPER READ-ONLY PROBE: Combine dir listing + file search + batch grep + file outlines + batch file reading into ONE single MCP call (超级只读探针：1 次调用同时完成列目录 + 搜文件名 + 批量搜正文 + 提大纲 + 批量读多个文件切片，1 步顶 8 步，从根本上解决网页端每轮工具调用上限与慢速问题)."""
            raw_reads = [it.model_dump() for it in read_items] if read_items else None
            return await asyncio.to_thread(
                inspect_machine_bundle,
                list_dirs=list_dirs or None,
                list_depth=list_depth,
                search_query=search_query or None,
                search_roots=search_roots or None,
                grep_queries=grep_queries or None,
                grep_roots=grep_roots or None,
                grep_glob=grep_glob or None,
                outline_paths=outline_paths or None,
                read_items=raw_reads,
                max_total_chars=max_total_chars,
                project_roots=project_roots(),
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=read_only)
        async def machine_outline(
            paths: Annotated[list[str], Field(min_length=1, max_length=20)],
            max_symbols_per_file: Annotated[int, Field(ge=10, le=200)] = 80,
            project: str | None = None,
        ) -> dict:
            """Extract symbol/heading outlines with line numbers from 1–20 local files before reading targeted ranges (类似 Antigravity quick_outline，批量提取代码函数/类/Markdown 章节大纲与行号以节省上下文)."""
            return await asyncio.to_thread(
                outline_machine_files,
                paths,
                max_symbols_per_file=max_symbols_per_file,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=read_only)
        async def machine_list_skills(
            query: Annotated[str, Field(max_length=120)] | None = None,
            limit: Annotated[int, Field(ge=1, le=120)] = 80,
            project: str | None = None,
        ) -> dict:
            """List available local Antigravity / agent skills (SKILL.md) installed on this computer so Gemini can follow the same workflows (列出本机已安装的 Antigravity / 通用 Skills 清单，如 tdd、frontend-design、grilling、codebase-design 等)."""
            return await asyncio.to_thread(
                list_local_skills,
                query,
                project_roots=project_roots(),
                blocked_roots=blocked_roots,
                limit=limit,
            )

        @mcp.tool(annotations=read_only)
        async def machine_load_skill(
            name: Annotated[str, Field(min_length=1, max_length=120)],
            subpath: Annotated[str, Field(max_length=256)] | None = None,
            project: str | None = None,
        ) -> dict:
            """Load a local skill's SKILL.md instructions (or an accompanying reference doc via subpath) and follow its procedure. Triggered when the user writes /skill-name (e.g. /tdd, /frontend-design, /grill) or asks to use a skill (按名称加载本机 SKILL.md 技能规范并严格按流程执行)."""
            return await asyncio.to_thread(
                load_local_skill,
                name,
                subpath=subpath,
                project_roots=project_roots(),
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False))
        async def machine_save_checkpoint(
            title: Annotated[str, Field(min_length=1, max_length=120)],
            summary: Annotated[str, Field(min_length=1, max_length=24000)],
            key_files: Annotated[list[str], Field(max_length=40)] = (),
            decisions: Annotated[list[str], Field(max_length=30)] = (),
            next_steps: Annotated[list[str], Field(max_length=20)] = (),
            workspace_hint: str = "",
            project: str | None = None,
        ) -> dict:
            """Save a lossless compressed context checkpoint for /compact so the user can open a fresh clean Gemini chat and resume seamlessly (将当前对话目标、进度、关键文件与决策压缩保存为本地无损检查点，用于 /compact 换新对话清空上下文后满血续接)."""
            return await asyncio.to_thread(
                save_checkpoint,
                title=title,
                summary=summary,
                key_files=key_files,
                decisions=decisions,
                next_steps=next_steps,
                workspace_hint=workspace_hint,
            )

        @mcp.tool(annotations=read_only)
        async def machine_list_checkpoints(
            query: str = "",
            limit: Annotated[int, Field(ge=1, le=50)] = 20,
            project: str | None = None,
        ) -> dict:
            """List saved local context checkpoints newest-first (查看本机已保存的上下文压缩检查点列表)."""
            return await asyncio.to_thread(list_checkpoints, query=query, limit=limit)

        @mcp.tool(annotations=read_only)
        async def machine_load_checkpoint(
            checkpoint_id: str = "latest",
            project: str | None = None,
        ) -> dict:
            """Load the latest or a specific saved context checkpoint to resume work seamlessly in a fresh chat (读取最新或指定编号的本地无损检查点，在全新对话中秒速接续之前的进度)."""
            return await asyncio.to_thread(load_checkpoint, checkpoint_id=checkpoint_id)

        @mcp.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False))
        async def machine_memory_save(
            title: Annotated[str, Field(min_length=1, max_length=120)],
            content: Annotated[str, Field(min_length=1, max_length=12000)],
            kind: Literal["pin", "asset", "pitfall", "fact"] = "pin",
            project_scope: str = "global",
            refs: Annotated[list[str], Field(max_length=20)] = (),
            tags: str = "",
            memory_id: str = "",
            project: str | None = None,
        ) -> dict:
            """Persist a long-term project rule (`pin`), lossless reference image/file anchor (`asset`), bug pitfall (`pitfall`), or milestone fact (`fact`) into the local SQLite FTS5 Memory Vault so rules and visual references NEVER get lost after Google web context compaction or across chats (将核心画风比例规则、参考图绝对路径、避坑经验与阶段成果写入内置本地记忆库，上下文压缩或新开对话永不失忆)."""
            return await asyncio.to_thread(
                save_memory,
                title=title,
                content=content,
                kind=kind,
                project_scope=project_scope,
                refs=refs,
                tags=tags,
                memory_id=memory_id,
            )

        @mcp.tool(annotations=read_only)
        async def machine_memory_recall(
            query: str = "",
            project_scope: str = "",
            kind: str = "",
            limit: Annotated[int, Field(ge=1, le=40)] = 15,
            include_pins: bool = True,
            project: str | None = None,
        ) -> dict:
            """Recall pinned project rules (`pin`), reference asset paths (`asset`), and FTS5-matched pitfalls/facts from the built-in local Memory Vault. Call this IMMEDIATELY whenever resuming a project, after web context compaction/summarization, or when prior reference images/constraints feel missing (从本地记忆库召回当前项目的置顶规范、参考图路径与避坑记忆；遇到长对话折叠/参考图过期/刚接手项目时优先调用，若返回了 `image_refs` 请紧接着用 `machine_read_image` 复看无损图)."""
            return await asyncio.to_thread(
                recall_memories,
                query=query,
                project_scope=project_scope,
                kind=kind,
                limit=limit,
                include_pins=include_pins,
            )

        @mcp.tool(annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False))
        async def machine_memory_manage(
            action: Literal["list", "delete", "clear_project"] = "list",
            memory_id: str = "",
            project_scope: str = "",
            kind: str = "",
            limit: Annotated[int, Field(ge=1, le=100)] = 30,
            project: str | None = None,
        ) -> dict:
            """List, delete an outdated entry (`delete`), or clear a project scope (`clear_project`) in the local Memory Vault (查看、删除过期或清理指定项目的本地记忆条目)."""
            return await asyncio.to_thread(
                manage_memories,
                action=action,
                memory_id=memory_id,
                project_scope=project_scope,
                kind=kind,
                limit=limit,
            )

        @mcp.tool(annotations=read_only)
        async def machine_parse_doc(
            path: Annotated[str, Field(min_length=1, max_length=1024)],
            start_char: Annotated[int, Field(ge=0)] = 0,
            max_chars: Annotated[int, Field(ge=1000, le=60000)] = 24000,
            max_pages: Annotated[int, Field(ge=1, le=200)] = 40,
            project: str | None = None,
        ) -> dict:
            """Directly extract clean text and Markdown tables from local PDF (.pdf), Word (.docx), Excel (.xlsx), or PowerPoint (.pptx) files anywhere on the machine without writing scripts (直读电脑任意位置的 PDF/Word/Excel/PPT 办公文档，自动转干净正文与表格，支持分段翻页)."""
            return await asyncio.to_thread(
                parse_machine_doc,
                path,
                start_char=start_char,
                max_chars=max_chars,
                max_pages=max_pages,
                blocked_roots=blocked_roots,
            )

        @mcp.tool(annotations=read_only)
        async def machine_clipboard_read(
            max_chars: Annotated[int, Field(ge=500, le=80000)] = 24000,
            save_image_if_present: bool = True,
            project: str | None = None,
        ) -> dict:
            """Read the user's current Windows clipboard content (text, copied file paths, or auto-captured screenshot image saved to temp PNG for machine_read_image) (读取本机 Windows 剪贴板当前内容：自动识别文本、复制的文件路径或截图)."""
            return await asyncio.to_thread(
                read_clipboard,
                max_chars=max_chars,
                save_image_if_present=save_image_if_present,
            )

        ctx.register_tools(TOOLS, resolve)


plugin = MachineSearchPlugin()
