"""Local Antigravity / agent skills discovery and safe SKILL.md loader for Gemini Bridge."""
from __future__ import annotations

import os
import re
from pathlib import Path

from .codex_engine import is_codex_enabled
from .search_engine import is_blocked_path

# 自动过滤仅限 Antigravity 内部宿主或默认关闭的跨 Agent 派单技能
EXCLUDED_SKILLS = {
    "codex-orchestrator",
    "native_swarm",
    "swarm_monitor",
    "swarm_narrator",
    "swarm_pane",
    "run-workflow",
    "ui-plugin-navigation",
    "conversations",
    "agy-customizations",
    "antigravity_guide",
    "migrate-agent-settings",
    "migrate-workflows",
    "permissioned-github",
    "plugin",
    "acp-context-management",
}


def _active_excluded_skills() -> set[str]:
    if is_codex_enabled():
        return EXCLUDED_SKILLS - {"codex-orchestrator"}
    return EXCLUDED_SKILLS

MAX_SKILL_BYTES = 256 * 1024


def _skill_search_roots(project_roots: list[str] = ()) -> list[tuple[str, Path]]:
    """按优先级收集本机与项目内的 Skills 根目录。"""
    home = Path.home()
    candidates: list[tuple[str, Path]] = []

    # 1. 项目内技能优先（如果项目本身定义了 skills）
    for proj in project_roots:
        p = Path(proj)
        for sub in (".agents/skills", "skills"):
            d = p / sub
            if d.is_dir():
                candidates.append(("project", d))

    # 2. 自定义环境变量
    custom = os.environ.get("GEMINI_BRIDGE_SKILLS_DIRS", "").strip()
    if custom:
        for raw in custom.split(os.pathsep):
            raw = raw.strip()
            if raw:
                d = Path(os.path.expanduser(raw))
                if d.is_dir():
                    candidates.append(("custom", d))

    # 3. 通用用户级与 Antigravity 技能目录
    for label, d in (
        ("user", home / ".agents" / "skills"),
        ("user", home / ".gemini" / "skills"),
        ("antigravity", home / ".gemini" / "antigravity" / ".agents" / "skills"),
    ):
        if d.is_dir():
            candidates.append((label, d))

    seen: set[str] = set()
    unique: list[tuple[str, Path]] = []
    for label, d in candidates:
        key = str(d.resolve(strict=False)).casefold()
        if key not in seen:
            seen.add(key)
            unique.append((label, d))
    return unique


def _parse_frontmatter(text: str) -> tuple[dict[str, str], str]:
    """轻量解析 YAML frontmatter（零第三方依赖）。"""
    m = re.match(r"^---\s*\r?\n(.*?)\r?\n---\s*(?:\r?\n|$)", text, re.DOTALL)
    if not m:
        return {}, text
    meta: dict[str, str] = {}
    for line in m.group(1).splitlines():
        kv = re.match(r"^\s*([A-Za-z0-9_-]+)\s*:\s*(.*?)\s*$", line)
        if kv:
            k = kv.group(1).strip().lower()
            v = kv.group(2).strip().strip('"').strip("'")
            meta[k] = v
    return meta, text[m.end() :]


def _discover_skills(
    project_roots: list[str] = (),
    blocked_roots: tuple[Path, ...] = (),
) -> dict[str, dict]:
    """扫描并返回所有可用的 SKILL.md 索引（按规范名称去重）。"""
    found: dict[str, dict] = {}
    excluded = _active_excluded_skills()
    for source_label, root in _skill_search_roots(project_roots):
        if is_blocked_path(root, blocked_roots):
            continue
        try:
            entries = sorted(root.iterdir(), key=lambda p: p.name.casefold())
        except OSError:
            continue
        for entry in entries:
            if not entry.is_dir():
                continue
            skill_file = entry / "SKILL.md"
            if not skill_file.is_file():
                continue
            if is_blocked_path(skill_file, blocked_roots):
                continue
            folder_name = entry.name
            if folder_name.casefold() in excluded:
                continue
            try:
                head = skill_file.read_bytes()[:8192].decode("utf-8-sig", errors="replace")
            except OSError:
                continue
            meta, body = _parse_frontmatter(head)
            name = (meta.get("name") or folder_name).strip()
            if name.casefold() in excluded:
                continue
            desc = meta.get("description") or ""
            if not desc:
                for ln in body.splitlines():
                    ln = ln.strip().lstrip("#").strip()
                    if ln:
                        desc = ln[:180]
                        break
            key = name.casefold()
            if key in found:
                continue
            found[key] = {
                "name": name,
                "folder": folder_name,
                "source": source_label,
                "description": desc[:260],
                "path": str(skill_file),
                "dir": str(entry),
            }
    return found


def list_local_skills(
    query: str | None = None,
    *,
    project_roots: list[str] = (),
    blocked_roots: tuple[Path, ...] = (),
    limit: int = 80,
) -> dict:
    """列出本机可用的 Antigravity / 通用 Skills（支持关键词筛选）。"""
    skills = list(_discover_skills(project_roots, blocked_roots).values())
    if query and query.strip():
        needle = query.strip().lstrip("/").casefold()
        skills = [
            s
            for s in skills
            if needle in s["name"].casefold()
            or needle in s["folder"].casefold()
            or needle in s["description"].casefold()
        ]
    skills.sort(key=lambda s: (s["source"] != "project", s["source"] != "user", s["name"].casefold()))
    trimmed = [
        {
            "name": s["name"],
            "source": s["source"],
            "description": s["description"],
            "path": s["path"],
        }
        for s in skills[:limit]
    ]
    return {
        "count": len(trimmed),
        "total_available": len(skills),
        "skills": trimmed,
    }


def load_local_skill(
    name: str,
    *,
    subpath: str | None = None,
    project_roots: list[str] = (),
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """加载指定技能的完整 SKILL.md（或其目录内的附属参考文档）。"""
    cleaned = (name or "").strip().lstrip("/")
    if not cleaned:
        raise ValueError("Skill name cannot be empty.")

    skills = _discover_skills(project_roots, blocked_roots)
    target = skills.get(cleaned.casefold())
    if not target:
        # 兼容按文件夹名或前缀/模糊匹配（如 /grill -> grilling / grill-me）
        needle = cleaned.casefold()
        exact_folder = [s for s in skills.values() if s["folder"].casefold() == needle]
        if exact_folder:
            target = exact_folder[0]
        else:
            partial = [
                s
                for s in skills.values()
                if s["name"].casefold().startswith(needle) or needle in s["name"].casefold()
            ]
            if len(partial) == 1:
                target = partial[0]
            elif len(partial) > 1:
                return {
                    "ok": False,
                    "error": "ambiguous_skill",
                    "message": f"Multiple skills matched {name!r}; pick an exact name.",
                    "candidates": [{"name": s["name"], "description": s["description"]} for s in partial[:10]],
                }
            else:
                raise FileNotFoundError(
                    f"Skill {name!r} not found. Call machine_list_skills to see available local skills."
                )

    skill_dir = Path(target["dir"]).resolve()
    if subpath:
        rel = Path(subpath)
        if rel.is_absolute() or ".." in rel.parts:
            raise PermissionError("subpath must be a relative path inside the skill directory.")
        file_path = (skill_dir / rel).resolve()
        if not file_path.is_relative_to(skill_dir):
            raise PermissionError("subpath escaped the skill directory.")
    else:
        file_path = Path(target["path"]).resolve()

    if is_blocked_path(file_path, blocked_roots) or not file_path.is_file():
        raise FileNotFoundError(f"Skill file not found: {file_path}")

    raw = file_path.read_bytes()
    if len(raw) > MAX_SKILL_BYTES:
        raise ValueError("Skill file exceeds 256 KiB limit.")
    content = raw.decode("utf-8-sig", errors="replace")

    # 列出同目录下的附属参考文件，方便模型按需读取
    extra_files: list[str] = []
    if not subpath:
        for child in sorted(skill_dir.rglob("*")):
            if child.is_file() and child != file_path and child.suffix.casefold() in (".md", ".txt", ".json", ".yaml", ".yml"):
                try:
                    extra_files.append(child.relative_to(skill_dir).as_posix())
                except ValueError:
                    continue
                if len(extra_files) >= 20:
                    break

    return {
        "ok": True,
        "name": target["name"],
        "source": target["source"],
        "path": str(file_path),
        "extra_docs": extra_files,
        "content": content,
    }
