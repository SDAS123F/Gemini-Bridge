"""Local lossless context checkpoint storage for Gemini Bridge (/compact & cross-chat handoff)."""
from __future__ import annotations

import json
import os
import time
import uuid
from pathlib import Path

MAX_CHECKPOINTS = 100
MAX_CHECKPOINT_READ_CHARS = 40_000


def _checkpoint_dir() -> Path:
    custom = os.environ.get("GEMINI_BRIDGE_CHECKPOINT_DIR", "").strip()
    base = Path(os.path.expanduser(custom)) if custom else (Path.home() / ".gemini" / "bridge_checkpoints")
    base.mkdir(parents=True, exist_ok=True)
    return base


def _load_index(cdir: Path) -> list[dict]:
    idx_file = cdir / "index.json"
    if not idx_file.is_file():
        return []
    try:
        data = json.loads(idx_file.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def _save_index(cdir: Path, rows: list[dict]) -> None:
    idx_file = cdir / "index.json"
    tmp = cdir / f".index.{os.getpid()}.tmp"
    tmp.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, idx_file)


def save_checkpoint(
    *,
    title: str,
    summary: str,
    key_files: list[str] | tuple[str, ...] = (),
    decisions: list[str] | tuple[str, ...] = (),
    next_steps: list[str] | tuple[str, ...] = (),
    workspace_hint: str = "",
) -> dict:
    """将当前网页端对话提炼为高密度无损交接检查点并持久化到本地磁盘。"""
    clean_title = (title or "").strip()[:120] or "未命名任务检查点"
    clean_summary = (summary or "").strip()
    if not clean_summary:
        raise ValueError("summary cannot be empty.")

    cdir = _checkpoint_dir()
    now_ts = time.time()
    stamp = time.strftime("%m%d-%H%M", time.localtime(now_ts))
    ckpt_id = f"CKPT-{stamp}-{uuid.uuid4().hex[:4].upper()}"
    created_iso = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(now_ts))

    files_list = [str(x).strip() for x in (key_files or ()) if str(x).strip()][:40]
    dec_list = [str(x).strip() for x in (decisions or ()) if str(x).strip()][:30]
    next_list = [str(x).strip() for x in (next_steps or ()) if str(x).strip()][:20]
    ws = (workspace_hint or "").strip()

    md = [
        f"# 上下文检查点：{clean_title}",
        "",
        f"- **检查点编号**：`{ckpt_id}`",
        f"- **保存时间**：{created_iso}",
    ]
    if ws:
        md.append(f"- **工作目录 / 项目**：`{ws}`")
    md.extend(["", "## 一、当前目标与核心进展", "", clean_summary, ""])

    if files_list:
        md.append("## 二、关键文件路径")
        md.append("")
        for fp in files_list:
            md.append(f"- `{fp}`")
        md.append("")

    if dec_list:
        md.append("## 三、关键决策、约束与已避坑点")
        md.append("")
        for d in dec_list:
            md.append(f"- {d}")
        md.append("")

    if next_list:
        md.append("## 四、下一步待办")
        md.append("")
        for i, step in enumerate(next_list, 1):
            md.append(f"{i}. {step}")
        md.append("")

    content = "\n".join(md)
    md_path = (cdir / f"{ckpt_id}.md").resolve()
    md_path.write_text(content, encoding="utf-8")

    rows = _load_index(cdir)
    entry = {
        "id": ckpt_id,
        "title": clean_title,
        "workspace": ws,
        "created_at": created_iso,
        "created_ts": now_ts,
        "chars": len(content),
        "path": str(md_path),
        "preview": clean_summary[:180],
    }
    rows.insert(0, entry)
    if len(rows) > MAX_CHECKPOINTS:
        for stale in rows[MAX_CHECKPOINTS:]:
            try:
                Path(stale["path"]).unlink(missing_ok=True)
            except OSError:
                pass
        rows = rows[:MAX_CHECKPOINTS]
    _save_index(cdir, rows)

    return {
        "ok": True,
        "checkpoint_id": ckpt_id,
        "title": clean_title,
        "created_at": created_iso,
        "path": str(md_path),
        "chars": len(content),
        "resume_prompt": f"读取上下文检查点 {ckpt_id} 并无缝继续当前任务",
    }


def list_checkpoints(*, query: str = "", limit: int = 20) -> dict:
    """按时间倒序列出最近保存的上下文检查点。"""
    cdir = _checkpoint_dir()
    rows = _load_index(cdir)
    rows = [r for r in rows if Path(r.get("path", "")).is_file()]
    needle = (query or "").strip().casefold()
    if needle:
        rows = [
            r
            for r in rows
            if needle in str(r.get("id", "")).casefold()
            or needle in str(r.get("title", "")).casefold()
            or needle in str(r.get("workspace", "")).casefold()
            or needle in str(r.get("preview", "")).casefold()
        ]
    trimmed = rows[: max(1, min(int(limit), 50))]
    return {
        "count": len(trimmed),
        "total": len(rows),
        "dir": str(cdir),
        "checkpoints": trimmed,
    }


def load_checkpoint(*, checkpoint_id: str = "latest") -> dict:
    """加载指定（或最新）上下文检查点的完整无损交接内容。"""
    cdir = _checkpoint_dir()
    rows = [r for r in _load_index(cdir) if Path(r.get("path", "")).is_file()]
    if not rows:
        raise FileNotFoundError("尚无已保存的上下文检查点。请先在旧对话输入 /compact 或点「压缩上下文」。")

    raw_id = (checkpoint_id or "latest").strip()
    target = None
    if not raw_id or raw_id.casefold() in ("latest", "last", "newest", "最新"):
        target = rows[0]
    else:
        needle = raw_id.casefold()
        for r in rows:
            if str(r.get("id", "")).casefold() == needle:
                target = r
                break
        if target is None:
            for r in rows:
                if needle in str(r.get("id", "")).casefold() or needle in str(r.get("title", "")).casefold():
                    target = r
                    break
    if target is None:
        raise FileNotFoundError(
            f"未找到检查点 {checkpoint_id!r}。可调用 machine_list_checkpoints 查看可用列表。"
        )

    p = Path(target["path"])
    content = p.read_text(encoding="utf-8", errors="replace")
    if len(content) > MAX_CHECKPOINT_READ_CHARS:
        content = content[:MAX_CHECKPOINT_READ_CHARS] + "\n\n…（已截断）"
    return {
        "ok": True,
        "checkpoint_id": target["id"],
        "title": target["title"],
        "workspace": target.get("workspace", ""),
        "created_at": target.get("created_at", ""),
        "path": str(p),
        "content": content,
    }
