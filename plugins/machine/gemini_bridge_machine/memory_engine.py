"""Local SQLite + FTS5 persistent Memory Vault for Gemini Bridge (prevents long-chat & compaction amnesia)."""
from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
import time
import uuid
from pathlib import Path

VALID_KINDS = ("pin", "asset", "pitfall", "fact")
DEFAULT_IMPORTANCE = {"pin": 10, "asset": 6, "pitfall": 6, "fact": 3}
MAX_CONTENT_CHARS = 12_000
MAX_RECALL_TOTAL_CHARS = 24_000

_DB_LOCK = threading.Lock()


def _memory_dir() -> Path:
    try:
        from gemini_bridge.settings import memory_dir
        return memory_dir()
    except Exception:
        custom = os.environ.get("GEMINI_BRIDGE_MEMORY_DIR", "").strip()
        state = os.environ.get("GEMINI_BRIDGE_STATE_DIR")
        if not custom and state:
            custom = str(Path(state) / "memory")
        base = Path(os.path.expanduser(custom)) if custom else (Path.home() / ".gemini" / "bridge_memory")
        base.mkdir(parents=True, exist_ok=True)
        return base


def _sync_readable_mirror() -> None:
    try:
        from gemini_bridge.auto_memory import sync_memory_markdown_mirror
        sync_memory_markdown_mirror()
    except Exception:
        pass


def _db_path() -> Path:
    return _memory_dir() / "memory.sqlite3"


def normalize_scope(project_scope: str | None) -> str:
    """将工作目录/项目作用域规范化，Windows 路径忽略大小写并去除末尾斜杠。"""
    raw = (project_scope or "").strip()
    if not raw or raw.casefold() in {"global", "*", "all", "全局"}:
        return "global"
    cleaned = raw.replace("/", "\\") if os.name == "nt" else raw
    cleaned = cleaned.rstrip("\\/")
    if os.name == "nt" and re.match(r"^[A-Za-z]:$", cleaned):
        cleaned += "\\"
    return cleaned.casefold() if os.name == "nt" else cleaned


def _connect() -> tuple[sqlite3.Connection, bool]:
    db_file = _db_path()
    conn = sqlite3.connect(str(db_file), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS memories (
            id TEXT PRIMARY KEY,
            project TEXT NOT NULL DEFAULT 'global',
            project_display TEXT NOT NULL DEFAULT 'global',
            kind TEXT NOT NULL,
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            refs_json TEXT NOT NULL DEFAULT '[]',
            tags TEXT NOT NULL DEFAULT '',
            importance INTEGER NOT NULL DEFAULT 3,
            created_at REAL NOT NULL,
            updated_at REAL NOT NULL
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_memories_proj_kind ON memories(project, kind, updated_at DESC)")
    fts_ok = False
    try:
        conn.execute(
            """
            CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
                mem_id UNINDEXED,
                project,
                kind,
                title,
                content,
                refs_text,
                tags,
                tokenize='unicode61'
            )
            """
        )
        fts_ok = True
    except sqlite3.OperationalError:
        fts_ok = False
    return conn, fts_ok


def _sync_fts(conn: sqlite3.Connection, fts_ok: bool, row: dict) -> None:
    if not fts_ok:
        return
    conn.execute("DELETE FROM memories_fts WHERE mem_id=?", (row["id"],))
    conn.execute(
        "INSERT INTO memories_fts(mem_id, project, kind, title, content, refs_text, tags) VALUES (?,?,?,?,?,?,?)",
        (
            row["id"],
            row["project"],
            row["kind"],
            row["title"],
            row["content"],
            " ".join(row["refs"]),
            row["tags"],
        ),
    )


def _format_row(row: sqlite3.Row, *, check_refs: bool = True) -> dict:
    try:
        refs = json.loads(row["refs_json"] or "[]")
        if not isinstance(refs, list):
            refs = []
    except ValueError:
        refs = []
    item = {
        "id": row["id"],
        "project": row["project_display"] or row["project"],
        "kind": row["kind"],
        "title": row["title"],
        "content": row["content"],
        "refs": refs,
        "tags": [t for t in str(row["tags"] or "").split(",") if t],
        "importance": int(row["importance"]),
        "updated_at": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(float(row["updated_at"]))),
    }
    if check_refs and refs:
        statuses = []
        image_refs = []
        for rp in refs:
            p_str = str(rp).strip()
            exists = False
            try:
                exists = Path(p_str).exists()
            except OSError:
                exists = False
            statuses.append({"path": p_str, "exists": exists})
            if exists and Path(p_str).suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
                image_refs.append(p_str)
        item["refs_status"] = statuses
        if image_refs:
            item["image_refs_hint"] = "发现关联参考图，如需保持画风/细节严丝合缝请调用 machine_read_image 查看。"
    return item


def save_memory(
    *,
    title: str,
    content: str,
    kind: str = "pin",
    project_scope: str = "global",
    refs: list[str] | tuple[str, ...] = (),
    tags: str = "",
    memory_id: str = "",
) -> dict:
    """保存或更新一条永久项目记忆（置顶规则/参考图锚点/避坑经验/阶段事实）。"""
    clean_title = (title or "").strip()[:120]
    clean_content = (content or "").strip()[:MAX_CONTENT_CHARS]
    if not clean_title:
        raise ValueError("title cannot be empty.")
    if not clean_content:
        raise ValueError("content cannot be empty.")

    clean_kind = (kind or "pin").strip().lower()
    if clean_kind not in VALID_KINDS:
        raise ValueError(f"kind must be one of {VALID_KINDS}.")

    raw_scope = (project_scope or "global").strip() or "global"
    norm_proj = normalize_scope(raw_scope)
    display_proj = "global" if norm_proj == "global" else raw_scope.rstrip("\\/")
    if os.name == "nt" and re.match(r"^[A-Za-z]:$", display_proj):
        display_proj += "\\"

    clean_refs = []
    seen_ref = set()
    for r in refs or ():
        s = str(r).strip()
        if s and s not in seen_ref:
            seen_ref.add(s)
            clean_refs.append(s)
        if len(clean_refs) >= 20:
            break

    clean_tags = ",".join(
        dict.fromkeys(part.strip() for part in re.split(r"[,，\s]+", tags or "") if part.strip())
    )[:300]

    now = time.time()
    target_id = (memory_id or "").strip()

    with _DB_LOCK:
        conn, fts_ok = _connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            existing = None
            if target_id:
                existing = conn.execute("SELECT * FROM memories WHERE id=?", (target_id,)).fetchone()
                if not existing:
                    raise ValueError(f"memory_id not found: {target_id}")
            else:
                # 同一作用域、同一类别、相同标题自动覆盖更新，防止记忆库反复堆叠重复垃圾
                existing = conn.execute(
                    "SELECT * FROM memories WHERE project=? AND kind=? AND lower(title)=lower(?)",
                    (norm_proj, clean_kind, clean_title),
                ).fetchone()

            mem_id = existing["id"] if existing else f"MEM-{time.strftime('%m%d', time.localtime(now))}-{uuid.uuid4().hex[:12].upper()}"
            while not existing and conn.execute("SELECT 1 FROM memories WHERE id=?", (mem_id,)).fetchone():
                mem_id = f"MEM-{time.strftime('%m%d', time.localtime(now))}-{uuid.uuid4().hex[:12].upper()}"
            created_at = float(existing["created_at"]) if existing else now
            importance = DEFAULT_IMPORTANCE[clean_kind]

            with conn:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO memories
                    (id, project, project_display, kind, title, content, refs_json, tags, importance, created_at, updated_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        mem_id,
                        norm_proj,
                        display_proj,
                        clean_kind,
                        clean_title,
                        clean_content,
                        json.dumps(clean_refs, ensure_ascii=False),
                        clean_tags,
                        importance,
                        created_at,
                        now,
                    ),
                )
                _sync_fts(
                    conn,
                    fts_ok,
                    {
                        "id": mem_id,
                        "project": norm_proj,
                        "kind": clean_kind,
                        "title": clean_title,
                        "content": clean_content,
                        "refs": clean_refs,
                        "tags": clean_tags,
                    },
                )
                saved_row = conn.execute("SELECT * FROM memories WHERE id=?", (mem_id,)).fetchone()
        finally:
            conn.close()

    _sync_readable_mirror()
    return {
        "ok": True,
        "updated": bool(existing),
        "db_path": str(_db_path()),
        "memory": _format_row(saved_row, check_refs=True),
    }


def _scope_matches(row_proj: str, norm_scope: str) -> bool:
    if not norm_scope:
        return True
    if norm_scope == "global":
        return row_proj == "global"
    if row_proj == "global" or row_proj == norm_scope:
        return True
    sep = "\\" if os.name == "nt" else "/"
    return norm_scope.startswith(row_proj.rstrip("\\/") + sep) or row_proj.startswith(norm_scope.rstrip("\\/") + sep)


def _fts_query_expr(query: str) -> str:
    tokens = [t for t in re.split(r"[\s,，。、;；:：/\\|]+", query.strip()) if len(t) >= 1]
    if not tokens:
        return ""
    safe = ['"' + t.replace('"', '""') + '"' for t in tokens[:8]]
    return " OR ".join(safe)


def recall_memories(
    *,
    query: str = "",
    project_scope: str = "",
    kind: str = "",
    limit: int = 15,
    include_pins: bool = True,
) -> dict:
    """召回项目置顶硬规则（pin）、参考图资产（asset）及相关性检索的记忆条目。"""
    clean_query = (query or "").strip()
    norm_scope = normalize_scope(project_scope) if (project_scope or "").strip() else ""
    clean_kind = (kind or "").strip().lower()
    if clean_kind and clean_kind not in VALID_KINDS:
        raise ValueError(f"kind must be one of {VALID_KINDS}.")
    max_items = max(1, min(int(limit), 40))

    with _DB_LOCK:
        conn, fts_ok = _connect()
        try:
            fts_scores: dict[str, float] = {}
            if clean_query and fts_ok:
                expr = _fts_query_expr(clean_query)
                if expr:
                    try:
                        for frow in conn.execute(
                            "SELECT mem_id, bm25(memories_fts) AS rank FROM memories_fts WHERE memories_fts MATCH ? LIMIT 80",
                            (expr,),
                        ).fetchall():
                            fts_scores[frow["mem_id"]] = -float(frow["rank"])
                    except sqlite3.OperationalError:
                        pass

            all_rows = conn.execute(
                "SELECT * FROM memories ORDER BY importance DESC, updated_at DESC"
            ).fetchall()
        finally:
            conn.close()

    keywords = [t.casefold() for t in re.split(r"[\s,，。、;；]+", clean_query) if t.strip()]
    pinned_items: list[tuple[float, sqlite3.Row]] = []
    matched_items: list[tuple[float, sqlite3.Row]] = []

    for r in all_rows:
        r_proj = r["project"]
        r_kind = r["kind"]
        if norm_scope and not _scope_matches(r_proj, norm_scope):
            continue
        if clean_kind and r_kind != clean_kind:
            continue

        is_pin_priority = include_pins and (not clean_kind or clean_kind in {"pin", "asset"}) and r_kind in {"pin", "asset"}
        blob = f"{r['title']}\n{r['content']}\n{r['tags']}\n{r['refs_json']}".casefold()
        like_hits = sum(1 for kw in keywords if kw in blob) if keywords else 0
        fts_hit = fts_scores.get(r["id"], 0.0)
        scope_bonus = 20.0 if (norm_scope and r_proj == norm_scope) else (6.0 if r_proj == "global" else 12.0)

        if is_pin_priority and (not norm_scope or r_proj != "global" or like_hits > 0 or fts_hit > 0 or not clean_query):
            score = 1000.0 + scope_bonus + float(r["importance"]) * 5 + like_hits * 10 + fts_hit
            pinned_items.append((score, r))
            continue

        if clean_query:
            if like_hits == 0 and fts_hit <= 0:
                continue
            score = scope_bonus + like_hits * 15.0 + fts_hit * 4.0 + float(r["importance"])
            matched_items.append((score, r))
        else:
            score = scope_bonus + float(r["importance"]) * 3.0
            matched_items.append((score, r))

    pinned_items.sort(key=lambda x: (-x[0], -x[1]["updated_at"]))
    matched_items.sort(key=lambda x: (-x[0], -x[1]["updated_at"]))

    chosen: list[dict] = []
    seen_ids: set[str] = set()
    used_chars = 0
    for _, item in [*pinned_items, *matched_items]:
        if item["id"] in seen_ids:
            continue
        cost = len(item["title"]) + len(item["content"]) + 120
        if chosen and (len(chosen) >= max_items or used_chars + cost > MAX_RECALL_TOTAL_CHARS):
            break
        seen_ids.add(item["id"])
        chosen.append(_format_row(item))
        used_chars += cost

    image_refs_found = []
    for it in chosen:
        for st in it.get("refs_status") or ():
            if st["exists"] and Path(st["path"]).suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
                if st["path"] not in image_refs_found:
                    image_refs_found.append(st["path"])

    return {
        "count": len(chosen),
        "total_in_scope": len(pinned_items) + len(matched_items),
        "db_path": str(_db_path()),
        "memories": chosen,
        "image_refs": image_refs_found,
        "instruction_hint": (
            f"检测到 {len(image_refs_found)} 张存在的关联参考图，建议立即调用 machine_read_image 重新查看以防画风或比例漂移。"
            if image_refs_found
            else "已按置顶约束优先召回本地记忆；若本轮完成了关键改动或踩坑，请调 machine_memory_save 及时更新。"
        ),
    }


def manage_memories(
    *,
    action: str = "list",
    memory_id: str = "",
    project_scope: str = "",
    kind: str = "",
    limit: int = 30,
) -> dict:
    """列出、删除单条或清空指定作用域的本地记忆库条目。"""
    act = (action or "list").strip().lower()
    norm_scope = normalize_scope(project_scope) if (project_scope or "").strip() else ""
    clean_kind = (kind or "").strip().lower()

    with _DB_LOCK:
        conn, fts_ok = _connect()
        try:
            if act == "list":
                rows = conn.execute(
                    "SELECT * FROM memories ORDER BY importance DESC, updated_at DESC"
                ).fetchall()
                filtered = []
                for r in rows:
                    if norm_scope and not _scope_matches(r["project"], norm_scope):
                        continue
                    if clean_kind and r["kind"] != clean_kind:
                        continue
                    it = _format_row(r, check_refs=False)
                    it["content_preview"] = it["content"][:160]
                    del it["content"]
                    filtered.append(it)
                    if len(filtered) >= max(1, min(int(limit), 100)):
                        break
                total = conn.execute("SELECT COUNT(*) FROM memories").fetchone()[0]
                return {"ok": True, "action": "list", "total": int(total), "count": len(filtered), "memories": filtered}

            if act == "delete":
                mid = (memory_id or "").strip()
                if not mid:
                    raise ValueError("memory_id is required for delete.")
                with conn:
                    deleted = conn.execute("DELETE FROM memories WHERE id=?", (mid,)).rowcount
                    if fts_ok:
                        conn.execute("DELETE FROM memories_fts WHERE mem_id=?", (mid,))
                _sync_readable_mirror()
                return {"ok": True, "action": "delete", "deleted": int(deleted), "memory_id": mid}

            if act == "clear_project":
                if not (project_scope or "").strip():
                    raise ValueError("project_scope is required for clear_project.")
                with conn:
                    rows = conn.execute("SELECT id FROM memories WHERE project=?", (norm_scope,)).fetchall()
                    ids = [r["id"] for r in rows]
                    deleted = conn.execute("DELETE FROM memories WHERE project=?", (norm_scope,)).rowcount
                    if fts_ok and ids:
                        conn.executemany("DELETE FROM memories_fts WHERE mem_id=?", [(i,) for i in ids])
                _sync_readable_mirror()
                return {"ok": True, "action": "clear_project", "project": norm_scope, "deleted": int(deleted)}

            raise ValueError("action must be one of: list, delete, clear_project.")
        finally:
            conn.close()
