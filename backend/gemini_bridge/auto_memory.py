"""Automatic anti-amnesia ledger, rolling checkpoint snapshots, and compact anchor injection."""
from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
import time
import uuid
from pathlib import Path

from .settings import auto_memory_enabled, checkpoint_dir, custom_memory_dir, memory_dir, read_json, state_lock, write_json

_LEDGER_LOCK = threading.Lock()
_SESSION_LOCK = threading.Lock()

LEDGER_FILENAME = "auto_ledger.json"
LEDGER_MD_FILENAME = "实时工作记忆（自动维护）.md"
MEMORY_MIRROR_MD_FILENAME = "记忆库总览（只读镜像）.md"

MAX_MODIFIED_FILES = 20
MAX_RECENT_COMMANDS = 10
MAX_WORKSPACES = 24
MAX_CHECKPOINTS = 100
ANCHOR_EVERY_N_CALLS = 6
ANCHOR_REFRESH_SECONDS = 8 * 60
HANDOFF_FRESH_SECONDS = 24 * 3600
AUTO_SNAPSHOT_EVERY_WRITES = 4
AUTO_SNAPSHOT_INTERVAL_SECONDS = 10 * 60

WRITE_TOOLS = frozenset({
    "write_file",
    "apply_patch",
    "patch_project_files",
    "write_project_files",
    "machine_write",
    "machine_edit_batch",
    "machine_pipeline",
    "machine_file_ops",
})

COMMAND_TOOLS = frozenset({
    "run_command",
    "machine_exec",
    "machine_exec_batch",
    "machine_pipeline",
})

SKIP_ANCHOR_TOOLS = frozenset({
    "approval_status",
    "cancel_approval",
    "machine_memory_recall",
    "machine_memory_save",
    "machine_memory_manage",
    "machine_load_checkpoint",
    "machine_save_checkpoint",
    "machine_list_checkpoints",
})

_SESSION_STATES: dict[tuple[str, str], dict] = {}


def normalize_workspace_key(root: str | Path | None) -> str:
    raw = str(root or "").strip()
    if not raw or raw.casefold() in {"global", "*", "all", "全局"}:
        return "global"
    cleaned = raw.replace("/", "\\") if os.name == "nt" else raw
    cleaned = cleaned.rstrip("\\/")
    if os.name == "nt" and re.match(r"^[A-Za-z]:$", cleaned):
        cleaned += "\\"
    return cleaned.casefold() if os.name == "nt" else cleaned


def _ledger_path(directory=None) -> Path:
    return memory_dir(directory) / LEDGER_FILENAME


def _load_ledger_unlocked(directory=None) -> dict:
    path = _ledger_path(directory)
    try:
        raw = read_json(path, None)
    except (OSError, ValueError, RecursionError):
        raw = None
    if isinstance(raw, dict) and isinstance(raw.get("workspaces"), dict):
        return raw
    return {"version": 1, "workspaces": {}}


def _query_memories(directory=None, workspace_key: str = "global") -> tuple[list[dict], int, int]:
    """Read memory rows directly from memory.sqlite3 without importing plugin packages."""
    db_path = memory_dir(directory) / "memory.sqlite3"
    if not db_path.is_file():
        return [], 0, 0
    try:
        conn = sqlite3.connect(str(db_path), timeout=5)
        conn.row_factory = sqlite3.Row
        try:
            exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='memories'"
            ).fetchone()
            if not exists:
                return [], 0, 0
            rows = conn.execute(
                "SELECT id, project, project_display, kind, title, content, refs_json, tags, importance, updated_at "
                "FROM memories ORDER BY importance DESC, updated_at DESC LIMIT 80"
            ).fetchall()
        finally:
            conn.close()
    except (OSError, sqlite3.Error):
        return [], 0, 0

    all_items: list[dict] = []
    pinned_count = 0
    for r in rows:
        item = {
            "id": r["id"],
            "project": r["project"],
            "project_display": r["project_display"] or r["project"],
            "kind": r["kind"],
            "title": r["title"],
            "content": r["content"],
            "tags": r["tags"] or "",
            "importance": int(r["importance"] or 0),
            "updated_at": float(r["updated_at"] or 0.0),
        }
        try:
            refs = json.loads(r["refs_json"] or "[]")
            item["refs"] = refs if isinstance(refs, list) else []
        except ValueError:
            item["refs"] = []
        all_items.append(item)
        if item["kind"] == "pin" or item["importance"] >= 8:
            pinned_count += 1

    if workspace_key and workspace_key != "global":
        matched = [
            it for it in all_items
            if it["project"] == "global"
            or it["project"] == workspace_key
            or workspace_key.startswith(it["project"].rstrip("\\/") + ("\\" if os.name == "nt" else "/"))
            or it["project"].startswith(workspace_key.rstrip("\\/") + ("\\" if os.name == "nt" else "/"))
        ]
    else:
        matched = all_items
    return matched, len(all_items), pinned_count


def _extract_pinned_rules(items: list[dict], limit: int = 5) -> list[str]:
    out: list[str] = []
    for it in items:
        if it["kind"] != "pin" and it["importance"] < 8:
            continue
        title = str(it["title"] or "").strip()
        content = re.sub(r"\s+", " ", str(it["content"] or "")).strip()
        snippet = content[:90] + ("…" if len(content) > 90 else "")
        line = f"[{title}] {snippet}" if title else snippet
        if line:
            out.append(line)
        if len(out) >= limit:
            break
    return out


def sync_memory_markdown_mirror(directory=None) -> Path | None:
    """Export SQLite memory vault to a human-readable Markdown file inside the memory folder."""
    mdir = memory_dir(directory)
    items, total, _ = _query_memories(directory, "global")
    out_path = mdir / MEMORY_MIRROR_MD_FILENAME
    kind_labels = {"pin": "置顶规则 (pin)", "asset": "核心资产 (asset)", "pitfall": "避坑记录 (pitfall)", "fact": "项目事实 (fact)"}
    lines = [
        "# Gemini Bridge 本地记忆库总览（只读镜像）",
        "",
        f"- **记忆目录**：`{mdir}`",
        f"- **数据文件**：`memory.sqlite3`（共 {total} 条记录）",
        f"- **更新时间**：{time.strftime('%Y-%m-%d %H:%M:%S', time.localtime())}",
        "",
        "> 此文件由 Gemini Bridge 自动同步，方便你直接双击查看已保存的记忆；实际检索以同目录的 `memory.sqlite3` 为准。",
        "",
    ]
    if not items:
        lines.append("当前暂无已保存的长期记忆。你可以在 Gemini 对话中点击「存入项目记忆库」，或直接让它把规则记下来。")
    else:
        for it in items:
            label = kind_labels.get(it["kind"], it["kind"])
            ts = time.strftime("%Y-%m-%d %H:%M", time.localtime(it["updated_at"])) if it["updated_at"] else "-"
            lines.append(f"## [{label}] {it['title']}")
            lines.append(f"- 作用域：`{it['project_display']}` · 重要度：`{it['importance']}` · 更新：{ts} · ID：`{it['id']}`")
            if it["tags"]:
                lines.append(f"- 标签：{it['tags']}")
            if it["refs"]:
                lines.append("- 关联路径：" + "、".join(f"`{p}`" for p in it["refs"][:8]))
            lines.append("")
            lines.append(it["content"].strip())
            lines.append("")
    try:
        out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return out_path
    except OSError:
        return None


def _write_ledger_markdown(directory, ledger: dict) -> None:
    mdir = memory_dir(directory)
    out_path = mdir / LEDGER_MD_FILENAME
    items, total_mem, pinned_mem = _query_memories(directory, "global")
    pinned_rules = _extract_pinned_rules(items, limit=8)
    workspaces = list((ledger.get("workspaces") or {}).values())
    workspaces.sort(key=lambda w: float(w.get("updated_at") or 0), reverse=True)

    lines = [
        "# Gemini Bridge 实时工作记忆（自动维护）",
        "",
        f"- **记忆文件夹**：`{mdir}`",
        f"- **检查点文件夹**：`{checkpoint_dir(directory)}`",
        f"- **长期记忆库**：共 {total_mem} 条（其中置顶规则 {pinned_mem} 条）",
        f"- **最后同步**：{time.strftime('%Y-%m-%d %H:%M:%S', time.localtime())}",
        "",
        "> 每次 Gemini 修改文件或执行校验命令时，本机都会自动更新此账本，并定期将置顶规则与近期改动回灌给模型，防止长对话或换新窗口后失忆。",
        "",
    ]
    if pinned_rules:
        lines.append("## 置顶硬规则（自动回灌）")
        lines.append("")
        for rule in pinned_rules:
            lines.append(f"- {rule}")
        lines.append("")

    if not workspaces:
        lines.append("## 近期工作区活动")
        lines.append("")
        lines.append("暂无自动记录的文件修改或命令执行记录。")
    else:
        lines.append("## 近期工作区活动")
        lines.append("")
        for ws in workspaces[:8]:
            root = ws.get("root") or ws.get("project_id") or "默认工作区"
            ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(float(ws.get("updated_at") or 0)))
            lines.append(f"### `{root}`（更新于 {ts}）")
            snap = ws.get("last_auto_checkpoint") or {}
            if snap.get("id"):
                lines.append(f"- 自动滚动快照：`{snap['id']}`")
            files = ws.get("modified_files") or []
            if files:
                lines.append("- 最近修改的文件：")
                for f in files[:12]:
                    lines.append(f"  - `{f.get('path', '')}`（{f.get('action', '')}）")
            cmds = ws.get("recent_commands") or []
            if cmds:
                lines.append("- 最近执行的命令：")
                for c in cmds[:6]:
                    tag = "成功" if c.get("ok") else "失败"
                    lines.append(f"  - `{c.get('cmd', '')}` -> {tag}")
            lines.append("")

    try:
        out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    except OSError:
        pass


def _extract_modified_paths(tool_name: str, args: dict, raw_result) -> list[str]:
    paths: list[str] = []

    def add_one(val):
        if isinstance(val, str):
            s = val.strip()
            if s and len(s) < 500:
                paths.append(s)

    if isinstance(args, dict):
        add_one(args.get("path"))
        for key in ("files", "edits", "patches", "operations"):
            seq = args.get(key)
            if isinstance(seq, list):
                for item in seq:
                    if isinstance(item, dict):
                        add_one(item.get("path") or item.get("dst") or item.get("src"))
                    elif isinstance(item, str):
                        add_one(item)

    if isinstance(raw_result, dict):
        add_one(raw_result.get("path"))
        for key in ("changed_files", "files", "written", "results"):
            seq = raw_result.get(key)
            if isinstance(seq, list):
                for item in seq:
                    if isinstance(item, dict):
                        add_one(item.get("path"))
                    elif isinstance(item, str):
                        add_one(item)
        edit_res = raw_result.get("edit")
        if isinstance(edit_res, dict):
            for item in (edit_res.get("results") or []):
                if isinstance(item, dict):
                    add_one(item.get("path"))

    # Deduplicate preserving order
    seen: set[str] = set()
    uniq: list[str] = []
    for p in paths:
        k = p.casefold() if os.name == "nt" else p
        if k not in seen:
            seen.add(k)
            uniq.append(p)
    return uniq[:16]


def _extract_command_entries(tool_name: str, args: dict, raw_result) -> list[dict]:
    entries: list[dict] = []

    def short_cmd(val) -> str:
        if isinstance(val, list):
            s = " ".join(str(x) for x in val)
        else:
            s = str(val or "")
        s = re.sub(r"\s+", " ", s).strip()
        return s[:90] + ("…" if len(s) > 90 else "")

    if tool_name in {"run_command", "machine_exec"}:
        cmd = short_cmd((args or {}).get("command"))
        if cmd:
            ok = True
            if isinstance(raw_result, dict):
                rc = raw_result.get("exit_code", raw_result.get("returncode"))
                if isinstance(rc, int):
                    ok = rc == 0
                elif raw_result.get("ok") is False:
                    ok = False
            entries.append({"cmd": cmd, "ok": ok})
    elif tool_name in {"machine_exec_batch", "machine_pipeline"}:
        results = None
        if isinstance(raw_result, dict):
            if isinstance(raw_result.get("results"), list) and tool_name == "machine_exec_batch":
                results = raw_result.get("results")
            elif isinstance(raw_result.get("verify"), dict) and isinstance(raw_result["verify"].get("results"), list):
                results = raw_result["verify"]["results"]
        if results:
            for item in results[:5]:
                if not isinstance(item, dict):
                    continue
                cmd = short_cmd(item.get("command") or item.get("name"))
                if not cmd:
                    continue
                rc = item.get("exit_code", item.get("returncode"))
                ok = (rc == 0) if isinstance(rc, int) else (item.get("ok") is not False)
                entries.append({"cmd": cmd, "ok": ok})
        elif isinstance(args, dict):
            cmds = args.get("commands") or args.get("verify_commands") or []
            if isinstance(cmds, list):
                for c in cmds[:4]:
                    label = short_cmd(c.get("command") if isinstance(c, dict) else c)
                    if label:
                        entries.append({"cmd": label, "ok": True})
    return entries


def _write_rolling_auto_checkpoint(directory, ws: dict, pinned_rules: list[str]) -> dict | None:
    """Create or replace this workspace's rolling automatic checkpoint compatible with checkpoint_engine."""
    cdir = checkpoint_dir(directory)
    now_ts = time.time()
    stamp = time.strftime("%m%d-%H%M", time.localtime(now_ts))
    # Prefix A070 keeps ID strictly valid under CKPT-MMDD-HHMM-[A-F0-9]{4,32}
    ckpt_id = f"CKPT-{stamp}-A070{uuid.uuid4().hex[:8].upper()}"
    created_iso = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now_ts))
    root = str(ws.get("root") or ws.get("project_id") or "当前工作区").strip()
    title = f"[自动快照] {Path(root).name or root}"[:120]

    files = [str(f.get("path") or "").strip() for f in (ws.get("modified_files") or []) if f.get("path")]
    cmds = ws.get("recent_commands") or []
    summary_parts = [f"本机自动记录的 `{root}` 最新操作进度快照（无需手动 /compact）。"]
    if files:
        summary_parts.append(f"近期共修改 {len(files)} 个文件，最近改动：`{files[0]}`。")
    if cmds:
        latest_c = cmds[0]
        summary_parts.append(f"最近命令：`{latest_c.get('cmd', '')}`（{'成功' if latest_c.get('ok') else '失败'}）。")
    summary_text = " ".join(summary_parts)

    md = [
        f"# 上下文检查点：{title}",
        "",
        f"- **检查点编号**：`{ckpt_id}`",
        f"- **保存时间**：{created_iso}（自动滚动快照）",
        f"- **工作目录 / 项目**：`{root}`",
        "",
        "## 一、当前目标与核心进展",
        "",
        summary_text,
        "",
    ]
    if files:
        md.append("## 二、自动记录的近期修改文件")
        md.append("")
        for fp in files[:20]:
            md.append(f"- `{fp}`")
        md.append("")
    if cmds:
        md.append("## 三、近期命令与校验结果")
        md.append("")
        for c in cmds[:8]:
            md.append(f"- `{c.get('cmd', '')}` -> {'通过' if c.get('ok') else '失败'}")
        md.append("")
    if pinned_rules:
        md.append("## 四、置顶约束与记忆规则")
        md.append("")
        for r in pinned_rules[:8]:
            md.append(f"- {r}")
        md.append("")
    content = "\n".join(md)
    md_path = cdir.resolve() / f"{ckpt_id}.md"
    ws_key = normalize_workspace_key(root)

    try:
        with state_lock(cdir):
            try:
                rows = json.loads((cdir / "index.json").read_text(encoding="utf-8"))
                if not isinstance(rows, list):
                    rows = []
            except (FileNotFoundError, ValueError, OSError):
                rows = []

            # Replace prior auto snapshot for the same workspace so manual checkpoints are never crowded out
            kept_rows = []
            removed_paths: list[Path] = []
            for row in rows:
                if (
                    isinstance(row, dict)
                    and row.get("auto") is True
                    and normalize_workspace_key(row.get("workspace")) == ws_key
                ):
                    old_id = str(row.get("id") or "")
                    if old_id:
                        removed_paths.append(cdir.resolve() / f"{old_id}.md")
                    continue
                kept_rows.append(row)

            entry = {
                "id": ckpt_id,
                "title": title,
                "workspace": root,
                "created_at": created_iso,
                "created_ts": now_ts,
                "chars": len(content),
                "path": str(md_path),
                "preview": summary_text[:180],
                "auto": True,
            }
            kept_rows.insert(0, entry)
            md_path.write_text(content, encoding="utf-8")
            write_json(cdir / "index.json", kept_rows[:MAX_CHECKPOINTS])
            for old_p in removed_paths:
                try:
                    if old_p != md_path:
                        old_p.unlink(missing_ok=True)
                except OSError:
                    pass
    except OSError:
        return None
    return {"id": ckpt_id, "at": now_ts, "path": str(md_path)}


def record_tool_activity(
    directory,
    *,
    tool_name: str,
    args: dict | None = None,
    raw_result=None,
    project_root: str | Path | None = None,
    project_id: str | None = None,
) -> dict | None:
    """Record substantive file modifications and command results into the automatic ledger."""
    if not auto_memory_enabled(directory):
        return None
    if tool_name in {"machine_memory_save", "machine_memory_manage"}:
        sync_memory_markdown_mirror(directory)
        return None
    if tool_name not in WRITE_TOOLS and tool_name not in COMMAND_TOOLS:
        return None

    modified = _extract_modified_paths(tool_name, args or {}, raw_result) if tool_name in WRITE_TOOLS else []
    commands = _extract_command_entries(tool_name, args or {}, raw_result) if tool_name in COMMAND_TOOLS else []
    if not modified and not commands:
        return None

    root_display = str(project_root or "").strip()
    if not root_display and modified:
        try:
            root_display = str(Path(modified[0]).parent)
        except OSError:
            root_display = ""
    ws_key = normalize_workspace_key(root_display or project_id or "global")
    now_ts = time.time()

    with _LEDGER_LOCK:
        ledger = _load_ledger_unlocked(directory)
        workspaces = ledger.setdefault("workspaces", {})
        ws = workspaces.get(ws_key)
        if not isinstance(ws, dict):
            ws = {
                "root": root_display or project_id or "global",
                "project_id": project_id or "",
                "updated_at": now_ts,
                "write_count": 0,
                "writes_since_snapshot": 0,
                "modified_files": [],
                "recent_commands": [],
                "last_auto_checkpoint": None,
            }
            workspaces[ws_key] = ws
        if root_display:
            ws["root"] = root_display
        if project_id:
            ws["project_id"] = project_id
        ws["updated_at"] = now_ts

        if modified:
            existing_files = [f for f in (ws.get("modified_files") or []) if isinstance(f, dict) and f.get("path")]
            for p in modified:
                norm_p = p.casefold() if os.name == "nt" else p
                existing_files = [f for f in existing_files if (f["path"].casefold() if os.name == "nt" else f["path"]) != norm_p]
                existing_files.insert(0, {"path": p, "action": tool_name, "at": now_ts})
            ws["modified_files"] = existing_files[:MAX_MODIFIED_FILES]
            ws["write_count"] = int(ws.get("write_count") or 0) + 1
            ws["writes_since_snapshot"] = int(ws.get("writes_since_snapshot") or 0) + 1

        if commands:
            existing_cmds = [c for c in (ws.get("recent_commands") or []) if isinstance(c, dict) and c.get("cmd")]
            for c in commands:
                existing_cmds.insert(0, {"cmd": c["cmd"], "ok": bool(c["ok"]), "at": now_ts})
            ws["recent_commands"] = existing_cmds[:MAX_RECENT_COMMANDS]

        # Rolling automatic snapshot every N writes or after interval when writes happened
        last_snap = ws.get("last_auto_checkpoint") or {}
        last_snap_at = float(last_snap.get("at") or 0.0)
        since_writes = int(ws.get("writes_since_snapshot") or 0)
        if since_writes >= AUTO_SNAPSHOT_EVERY_WRITES or (
            since_writes >= 1 and (now_ts - last_snap_at) >= AUTO_SNAPSHOT_INTERVAL_SECONDS
        ):
            items, _, _ = _query_memories(directory, ws_key)
            pinned = _extract_pinned_rules(items, limit=8)
            snap = _write_rolling_auto_checkpoint(directory, ws, pinned)
            if snap:
                ws["last_auto_checkpoint"] = snap
                ws["writes_since_snapshot"] = 0

        # Prune oldest workspaces
        if len(workspaces) > MAX_WORKSPACES:
            ordered = sorted(workspaces.items(), key=lambda kv: float((kv[1] or {}).get("updated_at") or 0), reverse=True)
            ledger["workspaces"] = dict(ordered[:MAX_WORKSPACES])

        try:
            write_json(_ledger_path(directory), ledger)
        except OSError:
            pass
        _write_ledger_markdown(directory, ledger)
        return ws


def build_anchor_if_due(
    directory,
    *,
    cid: str,
    session_key: str,
    tool_name: str,
    project_root: str | Path | None = None,
    project_id: str | None = None,
) -> dict | None:
    """Return a compact anti-amnesia workspace anchor on first call or periodic refresh."""
    if not auto_memory_enabled(directory) or tool_name in SKIP_ANCHOR_TOOLS:
        return None

    now_ts = time.time()
    key = (str(cid or "*"), str(session_key or "default"))
    with _SESSION_LOCK:
        st = _SESSION_STATES.get(key)
        if st is None:
            st = {"calls": 0, "last_injected_at": 0.0}
            _SESSION_STATES[key] = st
            if len(_SESSION_STATES) > 256:
                oldest = next(iter(_SESSION_STATES))
                _SESSION_STATES.pop(oldest, None)
        st["calls"] += 1
        call_num = st["calls"]
        last_at = st["last_injected_at"]
        is_first = call_num == 1
        is_periodic = (call_num > 1) and (
            (call_num % ANCHOR_EVERY_N_CALLS == 0) or (now_ts - last_at >= ANCHOR_REFRESH_SECONDS)
        )
        if not is_first and not is_periodic:
            return None

    ws_key = normalize_workspace_key(project_root or project_id or "global")
    items, _, _ = _query_memories(directory, ws_key)
    pinned_rules = _extract_pinned_rules(items, limit=4)

    with _LEDGER_LOCK:
        ledger = _load_ledger_unlocked(directory)
    workspaces = ledger.get("workspaces") or {}
    ws = workspaces.get(ws_key)
    if ws is None and ws_key == "global" and workspaces:
        ws = max(workspaces.values(), key=lambda w: float((w or {}).get("updated_at") or 0))

    recent_files: list[str] = []
    recent_cmds: list[str] = []
    latest_ckpt_id = ""
    ws_label = str(project_root or project_id or "").strip()

    if isinstance(ws, dict):
        age = now_ts - float(ws.get("updated_at") or 0)
        if age <= HANDOFF_FRESH_SECONDS:
            ws_label = ws_label or str(ws.get("root") or "")
            recent_files = [str(f.get("path")) for f in (ws.get("modified_files") or [])[:6] if f.get("path")]
            recent_cmds = [
                f"{c.get('cmd')} ({'ok' if c.get('ok') else 'fail'})"
                for c in (ws.get("recent_commands") or [])[:3]
                if c.get("cmd")
            ]
            snap = ws.get("last_auto_checkpoint") or {}
            if snap.get("id"):
                latest_ckpt_id = str(snap["id"])

    if not pinned_rules and not recent_files and not recent_cmds and not latest_ckpt_id:
        return None

    with _SESSION_LOCK:
        if key in _SESSION_STATES:
            _SESSION_STATES[key]["last_injected_at"] = now_ts

    anchor: dict = {
        "mode": "new_chat_handoff" if is_first else "periodic_refresh",
    }
    if ws_label:
        anchor["workspace"] = ws_label
    if pinned_rules:
        anchor["pinned_rules"] = pinned_rules
    if recent_files:
        anchor["recent_modified_files"] = recent_files
    if recent_cmds:
        anchor["recent_commands"] = recent_cmds
    if latest_ckpt_id:
        anchor["latest_checkpoint_id"] = latest_ckpt_id
    anchor["hint"] = (
        "本机自动防失忆锚点：请遵守 pinned_rules 并参考近期改动；如需完整前文进度可调 machine_load_checkpoint。"
    )
    return anchor


def get_memory_summary(directory=None, default_root: str | Path | None = None) -> dict:
    """Return lightweight directory & statistics metadata for the extension UI."""
    mdir = memory_dir(directory)
    cdir = checkpoint_dir(directory)
    _, mem_count, pinned_count = _query_memories(directory, "global")

    ckpt_count = 0
    latest_ckpt_id = ""
    try:
        rows = json.loads((cdir / "index.json").read_text(encoding="utf-8"))
        if isinstance(rows, list):
            valid = [r for r in rows if isinstance(r, dict) and r.get("id")]
            ckpt_count = len(valid)
            if valid:
                latest_ckpt_id = str(valid[0].get("id") or "")
    except (FileNotFoundError, ValueError, OSError):
        pass

    with _LEDGER_LOCK:
        ledger = _load_ledger_unlocked(directory)
    workspaces = ledger.get("workspaces") or {}
    ws = None
    if default_root:
        ws = workspaces.get(normalize_workspace_key(default_root))
    if ws is None and workspaces:
        ws = max(workspaces.values(), key=lambda w: float((w or {}).get("updated_at") or 0))

    tracked_files = len(ws.get("modified_files") or []) if isinstance(ws, dict) else 0
    updated_at = float(ws.get("updated_at") or 0.0) if isinstance(ws, dict) else 0.0
    if isinstance(ws, dict) and not latest_ckpt_id:
        latest_ckpt_id = str((ws.get("last_auto_checkpoint") or {}).get("id") or "")

    custom_dir = custom_memory_dir(directory)
    return {
        "enabled": auto_memory_enabled(directory),
        "memoryDir": str(mdir.resolve()),
        "checkpointDir": str(cdir.resolve()),
        "customMemoryDir": custom_dir,
        "isCustomDir": bool(custom_dir),
        "memoryCount": mem_count,
        "pinnedCount": pinned_count,
        "checkpointCount": ckpt_count,
        "trackedFilesCount": tracked_files,
        "latestCheckpointId": latest_ckpt_id,
        "latestUpdatedAt": updated_at,
    }


def reset_session_anchor_cache() -> None:
    """Clear in-memory session counters (used by tests)."""
    with _SESSION_LOCK:
        _SESSION_STATES.clear()
