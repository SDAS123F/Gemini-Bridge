"""Fast whole-machine search, directory listing, file reading, and symbol outlining engines."""
from __future__ import annotations

import fnmatch
import hashlib
import json
import os
import re
import shutil
import stat
import string
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlsplit

# 默认跳过的系统、缓存与构建目录（小写比对）
DEFAULT_IGNORED_DIRS = {
    "windows",
    "$recycle.bin",
    "system volume information",
    "perflogs",
    "recovery",
    "msocache",
    "programdata",
    "config.msi",
    "node_modules",
    ".git",
    ".hg",
    ".svn",
    "__pycache__",
    ".venv",
    "venv",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".tox",
    ".cache",
    "cache",
    "code cache",
    "gpucache",
    "dawncache",
    "shadercache",
    "crashpad",
    "temp",
    "tmp",
    "winsxs",
    "installer",
    "package cache",
    "site-packages",
    ".npm",
    ".pnpm-store",
    ".cargo",
    ".rustup",
    "dist",
    "build",
    "target",
    ".next",
    ".nuxt",
}

# 始终跳过的极度噪声目录（即便 include_system=True 也不进入死循环目录）
HARD_IGNORED_DIRS = {
    "$recycle.bin",
    "system volume information",
    "winsxs",
}

# 仅扫描文本的常见上限
MAX_READ_FILE_BYTES = 8 * 1024 * 1024
MAX_OUTLINE_FILE_BYTES = 2 * 1024 * 1024


def find_rg_binary() -> str | None:
    """查找本机 ripgrep (rg) 可执行文件。"""
    found = shutil.which("rg")
    if found:
        return found
    if os.name == "nt":
        candidates = [
            Path(os.environ.get("APPDATA", "")) / "npm" / "rg.exe",
            Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "ripgrep" / "rg.exe",
            Path(os.environ.get("USERPROFILE", "")) / ".cargo" / "bin" / "rg.exe",
            Path("C:/Program Files/ripgrep/rg.exe"),
        ]
        for cand in candidates:
            if cand.is_file():
                return str(cand)
    return None


def list_drives() -> list[dict]:
    """列出本机所有可用磁盘分区及剩余空间。"""
    drives: list[dict] = []
    if os.name == "nt":
        for letter in string.ascii_uppercase:
            root = Path(f"{letter}:\\")
            try:
                if root.exists():
                    usage = shutil.disk_usage(root)
                    drives.append({
                        "drive": f"{letter}:\\",
                        "total_gb": round(usage.total / (1024**3), 2),
                        "free_gb": round(usage.free / (1024**3), 2),
                    })
            except OSError:
                continue
    else:
        usage = shutil.disk_usage("/")
        drives.append({
            "drive": "/",
            "total_gb": round(usage.total / (1024**3), 2),
            "free_gb": round(usage.free / (1024**3), 2),
        })
    return drives


def user_known_dirs() -> dict[str, str]:
    """返回当前用户常用目录。"""
    home = Path.home()
    candidates = {
        "home": home,
        "desktop": home / "Desktop",
        "documents": home / "Documents",
        "downloads": home / "Downloads",
        "pictures": home / "Pictures",
        "videos": home / "Videos",
    }
    return {k: str(v) for k, v in candidates.items() if v.is_dir()}


def is_blocked_path(target: Path, blocked_roots: tuple[Path, ...]) -> bool:
    """检查路径是否落在被保护的 Bridge 状态目录内。"""
    try:
        resolved = target.resolve(strict=False)
    except OSError:
        resolved = target
    for root in blocked_roots:
        try:
            if resolved == root or resolved.is_relative_to(root):
                return True
        except ValueError:
            continue
    return False


def normalize_input_path(raw: str) -> Path:
    """规范化用户或模型传入的绝对路径或波浪号路径。"""
    text = (raw or "").strip()
    if not text:
        raise ValueError("Path cannot be empty.")
    expanded = os.path.expandvars(os.path.expanduser(text))
    p = Path(expanded)
    if not p.is_absolute():
        raise ValueError(f"Expected an absolute path, got: {raw!r}")
    return p


def _format_mtime(ts: float | None) -> str | None:
    if ts is None:
        return None
    try:
        return datetime.fromtimestamp(ts, tz=timezone.utc).astimezone().isoformat(timespec="seconds")
    except (OSError, ValueError, OverflowError):
        return None


def _is_reparse_point(entry_stat: os.stat_result) -> bool:
    return bool(getattr(entry_stat, "st_file_attributes", 0) & 0x400)


def _decode_item_url(url: str) -> str | None:
    """将 Windows Search 返回的 file:C:/Users/... 转为规范 Windows 路径。"""
    if not url:
        return None
    raw = url.strip()
    if raw.lower().startswith("file:"):
        rest = raw[5:]
        if rest.startswith("///"):
            rest = rest[3:]
        elif rest.startswith("//"):
            # UNC 路径或本地路径
            parsed = urlsplit(raw)
            if parsed.netloc:
                rest = f"\\\\{parsed.netloc}{parsed.path}"
            else:
                rest = parsed.path.lstrip("/")
        rest = unquote(rest)
        if os.name == "nt":
            rest = rest.replace("/", "\\")
        return rest
    return None


def _wsearch_escape(value: str) -> str:
    return value.replace("'", "''").replace("%", "[%]").replace("_", "[_]")


def query_windows_search(
    query: str,
    *,
    roots: list[Path] | None = None,
    extensions: list[str] | None = None,
    limit: int = 80,
    timeout_seconds: float = 8.0,
    blocked_roots: tuple[Path, ...] = (),
) -> list[dict]:
    """利用 Windows Search 索引（SystemIndex）毫秒级检索全机文件。"""
    if os.name != "nt":
        return []
    # 从通配符或正则中提取可交给 SQL LIKE 的核心片段
    core = re.sub(r"[*?^$()\[\]{}|+\\]", " ", query).strip()
    tokens = [t for t in core.split() if len(t) >= 1]
    if not tokens:
        return []
    where_parts = [f"System.FileName LIKE '%{_wsearch_escape(tok)}%'" for tok in tokens[:4]]
    if roots:
        scope_clauses = []
        for r in roots[:8]:
            r_url = "file:" + str(r).replace("\\", "/")
            scope_clauses.append(f"SCOPE='{r_url.replace(chr(39), chr(39)*2)}'")
        if scope_clauses:
            where_parts.append("(" + " OR ".join(scope_clauses) + ")")
    if extensions:
        ext_clauses = []
        for ext in extensions[:10]:
            norm = ext if ext.startswith(".") else "." + ext
            ext_clauses.append(f"System.FileExtension='{norm.replace(chr(39), chr(39)*2)}'")
        if ext_clauses:
            where_parts.append("(" + " OR ".join(ext_clauses) + ")")

    sql = (
        f"SELECT TOP {min(max(limit * 2, 40), 300)} "
        "System.ItemUrl, System.Size, System.DateModified "
        f"FROM SystemIndex WHERE {' AND '.join(where_parts)} "
        "ORDER BY System.DateModified DESC"
    )
    ps_script = (
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
        "$ErrorActionPreference = 'Stop'; "
        "$conn = New-Object -ComObject ADODB.Connection; "
        "$conn.Open(\"Provider=Search.CollatorDSO;Extended Properties='Application=Windows';\"); "
        f"$rs = $conn.Execute(@'\n{sql}\n'@); "
        "$out = @(); "
        "while (-not $rs.EOF) { "
        "  $u = $rs.Fields.Item('System.ItemUrl').Value; "
        "  $s = $rs.Fields.Item('System.Size').Value; "
        "  $m = $rs.Fields.Item('System.DateModified').Value; "
        "  $out += [PSCustomObject]@{ url = [string]$u; size = $s; mtime = if ($m) { ([DateTime]$m).ToString('o') } else { $null } }; "
        "  $rs.MoveNext() "
        "}; "
        "$rs.Close(); $conn.Close(); "
        "$out | ConvertTo-Json -Compress"
    )
    try:
        proc = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps_script],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_seconds,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.TimeoutExpired):
        return []
    if proc.returncode != 0 or not proc.stdout.strip():
        return []
    try:
        parsed = json.loads(proc.stdout.strip())
    except json.JSONDecodeError:
        return []
    rows = parsed if isinstance(parsed, list) else [parsed]
    results: list[dict] = []
    for row in rows:
        path_str = _decode_item_url(str(row.get("url") or ""))
        if not path_str:
            continue
        p = Path(path_str)
        if is_blocked_path(p, blocked_roots):
            continue
        try:
            st = p.lstat()
        except OSError:
            continue
        results.append({
            "path": str(p),
            "type": "dir" if stat.S_ISDIR(st.st_mode) else "file",
            "size": st.st_size if stat.S_ISREG(st.st_mode) else None,
            "mtime": _format_mtime(st.st_mtime),
            "_mtime_ts": st.st_mtime,
            "engine": "windows_search",
        })
    return results


def _build_name_matcher(query: str, mode: str, case_sensitive: bool):
    effective = mode
    if effective == "auto":
        if any(ch in query for ch in "*?"):
            effective = "glob"
        else:
            effective = "substring"
    if effective == "regex":
        rx = re.compile(query, 0 if case_sensitive else re.IGNORECASE)
        return lambda text, base: bool(rx.search(base) or rx.search(text))
    if effective == "glob":
        pat = query if case_sensitive else query.casefold()
        return lambda text, base: (
            fnmatch.fnmatchcase(base if case_sensitive else base.casefold(), pat)
            or fnmatch.fnmatchcase(text if case_sensitive else text.casefold(), pat)
        )
    needle = query if case_sensitive else query.casefold()
    return lambda text, base: (needle in (base if case_sensitive else base.casefold())) or (
        needle in (text if case_sensitive else text.casefold())
    )


def _rg_ignore_globs(include_system: bool) -> list[str]:
    globs: list[str] = []
    targets = HARD_IGNORED_DIRS if include_system else DEFAULT_IGNORED_DIRS
    for name in sorted(targets):
        globs.extend(["--glob", f"!**/{name}/**", "--glob", f"!{name}/**"])
    return globs


def _resolve_search_roots(
    scope: str,
    explicit_roots: list[str] | None,
    project_roots: list[str],
) -> list[Path]:
    if explicit_roots:
        out = []
        for r in explicit_roots:
            p = normalize_input_path(r)
            if p.exists():
                out.append(p)
        return out
    known = user_known_dirs()
    if scope == "user_dirs":
        raw = [
            known.get("desktop"),
            known.get("documents"),
            known.get("downloads"),
            *project_roots,
        ]
    elif scope == "all_drives":
        raw = [d["drive"] for d in list_drives()]
    else:  # auto: 优先用户常用目录 + 已登记项目 + 非系统数据盘（如 D:\）
        raw = [
            *project_roots,
            known.get("desktop"),
            known.get("documents"),
            known.get("downloads"),
        ]
        sys_drive = (os.environ.get("SystemDrive") or "C:").upper()
        for d in list_drives():
            if not d["drive"].upper().startswith(sys_drive):
                raw.append(d["drive"])
    dedup: list[Path] = []
    seen: set[str] = set()
    for item in raw:
        if not item:
            continue
        p = Path(item)
        if not p.exists():
            continue
        key = str(p).casefold()
        if key not in seen:
            seen.add(key)
            dedup.append(p)
    return dedup


def search_machine_files(
    query: str,
    *,
    scope: str = "auto",
    roots: list[str] | None = None,
    mode: str = "auto",
    extensions: list[str] | None = None,
    case_sensitive: bool = False,
    include_system: bool = False,
    sort_by: str = "mtime",
    limit: int = 50,
    timeout_seconds: float = 15.0,
    project_roots: list[str] = (),
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """结合 Windows Search 索引与 ripgrep/文件系统遍历执行全机文件搜索。"""
    t0 = time.monotonic()
    deadline = t0 + max(2.0, min(timeout_seconds, 25.0))
    resolved_roots = _resolve_search_roots(scope, roots, list(project_roots))
    matcher = _build_name_matcher(query, mode, case_sensitive)
    ext_set = {
        (e if e.startswith(".") else "." + e).casefold()
        for e in (extensions or [])
        if e and e.strip()
    }

    hits_by_key: dict[str, dict] = {}
    engines_used: list[str] = []
    truncated = False

    def add_hit(item: dict) -> None:
        key = item["path"].casefold()
        if key in hits_by_key:
            return
        p = Path(item["path"])
        if is_blocked_path(p, blocked_roots):
            return
        if not include_system:
            # 仅过滤搜索根目录内部的相对子目录，不误杀用户显式指定在 Temp/build/cache 下的目标根目录
            rel_parts: tuple[str, ...] | None = None
            for r in resolved_roots:
                try:
                    rel_parts = p.relative_to(r).parts[:-1]
                    break
                except ValueError:
                    continue
            check_parts = rel_parts if rel_parts is not None else p.parts[:-1]
            if {part.casefold() for part in check_parts} & DEFAULT_IGNORED_DIRS:
                return
        if ext_set and p.suffix.casefold() not in ext_set:
            return
        if not matcher(item["path"], p.name):
            return
        hits_by_key[key] = item

    # 引擎 1：Windows Search 索引（毫秒级全机覆盖，含 C 盘已索引路径）
    if os.name == "nt" and mode in ("auto", "substring", "glob"):
        ws_roots = [Path(r) for r in roots] if roots else None
        ws_hits = query_windows_search(
            query,
            roots=ws_roots,
            extensions=extensions,
            limit=max(limit * 2, 60),
            timeout_seconds=min(4.0, max(1.0, deadline - time.monotonic())),
            blocked_roots=blocked_roots,
        )
        if ws_hits:
            engines_used.append("windows_search")
            for h in ws_hits:
                add_hit(h)

    # 引擎 2：ripgrep --files 遍历（覆盖未被 Windows 索引覆盖的目录/盘符，如 D 盘与代码目录）
    rg_bin = find_rg_binary()
    remaining = deadline - time.monotonic()
    if rg_bin and resolved_roots and remaining > 0.8 and len(hits_by_key) < limit * 3:
        engines_used.append("ripgrep")
        cmd = [
            rg_bin,
            "--files",
            "--no-ignore",
            "--no-messages",
            "--color",
            "never",
        ]
        if include_system:
            cmd.append("--hidden")
        cmd.extend(_rg_ignore_globs(include_system))
        if ext_set:
            for ext in sorted(ext_set):
                cmd.extend(["--glob", f"*{ext}"])
        cmd.extend(str(r) for r in resolved_roots)
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            assert proc.stdout is not None
            try:
                scanned = 0
                for raw_line in proc.stdout:
                    scanned += 1
                    if scanned % 500 == 0 and time.monotonic() >= deadline:
                        truncated = True
                        proc.kill()
                        break
                    line = raw_line.strip()
                    if not line:
                        continue
                    p = Path(line)
                    if not matcher(line, p.name):
                        continue
                    if is_blocked_path(p, blocked_roots):
                        continue
                    try:
                        st = p.lstat()
                        item = {
                            "path": str(p),
                            "type": "dir" if stat.S_ISDIR(st.st_mode) else "file",
                            "size": st.st_size if stat.S_ISREG(st.st_mode) else None,
                            "mtime": _format_mtime(st.st_mtime),
                            "_mtime_ts": st.st_mtime,
                            "engine": "ripgrep",
                        }
                    except OSError:
                        item = {
                            "path": str(p),
                            "type": "file",
                            "size": None,
                            "mtime": None,
                            "_mtime_ts": 0.0,
                            "engine": "ripgrep",
                        }
                    add_hit(item)
                    if len(hits_by_key) >= limit * 4:
                        truncated = True
                        proc.kill()
                        break
            finally:
                proc.stdout.close()
                proc.wait(timeout=1.0)
        except (OSError, subprocess.SubprocessError):
            pass
    elif not rg_bin and resolved_roots and remaining > 0.5:
        # 引擎 3：纯 Python os.walk 兜底
        engines_used.append("walk")
        ignored = HARD_IGNORED_DIRS if include_system else DEFAULT_IGNORED_DIRS
        for root in resolved_roots:
            if time.monotonic() >= deadline:
                truncated = True
                break
            for base, dirs, files in os.walk(root, followlinks=False):
                if time.monotonic() >= deadline:
                    truncated = True
                    break
                base_p = Path(base)
                if is_blocked_path(base_p, blocked_roots):
                    dirs.clear()
                    continue
                kept_dirs = []
                for d in dirs:
                    if d.casefold() in ignored:
                        continue
                    dp = base_p / d
                    try:
                        st = dp.lstat()
                        if _is_reparse_point(st):
                            continue
                    except OSError:
                        continue
                    kept_dirs.append(d)
                    if matcher(str(dp), d):
                        add_hit({
                            "path": str(dp),
                            "type": "dir",
                            "size": None,
                            "mtime": _format_mtime(st.st_mtime),
                            "_mtime_ts": st.st_mtime,
                            "engine": "walk",
                        })
                dirs[:] = kept_dirs
                for f in files:
                    fp = base_p / f
                    if not matcher(str(fp), f):
                        continue
                    try:
                        st = fp.lstat()
                    except OSError:
                        continue
                    add_hit({
                        "path": str(fp),
                        "type": "file",
                        "size": st.st_size,
                        "mtime": _format_mtime(st.st_mtime),
                        "_mtime_ts": st.st_mtime,
                        "engine": "walk",
                    })
                    if len(hits_by_key) >= limit * 3:
                        truncated = True
                        break

    items = list(hits_by_key.values())
    if sort_by == "mtime":
        items.sort(key=lambda x: x.get("_mtime_ts") or 0.0, reverse=True)
    else:
        items.sort(key=lambda x: x["path"].casefold())
    if len(items) > limit:
        truncated = True
    cleaned = [
        {k: v for k, v in item.items() if not k.startswith("_")}
        for item in items[:limit]
    ]
    return {
        "query": query,
        "scope": scope,
        "searched_roots": [str(r) for r in resolved_roots],
        "engines": engines_used,
        "count": len(cleaned),
        "truncated": truncated,
        "elapsed_ms": int((time.monotonic() - t0) * 1000),
        "matches": cleaned,
    }


def _grep_one_rg(
    rg_bin: str,
    pattern: str,
    roots: list[Path],
    *,
    regex: bool,
    glob: str | None,
    case_sensitive: bool,
    context_lines: int,
    include_system: bool,
    max_matches: int,
    max_filesize_mb: int,
    deadline: float,
    blocked_roots: tuple[Path, ...],
) -> tuple[list[dict], bool]:
    cmd = [
        rg_bin,
        "--json",
        "--no-messages",
        "--max-filesize",
        f"{max_filesize_mb}M",
        "--max-count",
        "12",
    ]
    if not regex:
        cmd.append("--fixed-strings")
    if not case_sensitive:
        cmd.append("--ignore-case")
    if context_lines > 0:
        cmd.extend(["-C", str(context_lines)])
    if include_system:
        cmd.append("--hidden")
        cmd.append("--no-ignore")
    cmd.extend(_rg_ignore_globs(include_system))
    if glob:
        for part in glob.split(","):
            part = part.strip()
            if part:
                cmd.extend(["--glob", part])
    cmd.extend(["--", pattern])
    cmd.extend(str(r) for r in roots)

    matches: list[dict] = []
    truncated = False
    try:
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        assert proc.stdout is not None
        try:
            for line in proc.stdout:
                if time.monotonic() >= deadline:
                    truncated = True
                    proc.kill()
                    break
                try:
                    ev = json.loads(line)
                except json.JSONDecodeError:
                    continue
                ev_type = ev.get("type")
                if ev_type not in ("match", "context"):
                    continue
                data = ev.get("data") or {}
                path_text = (data.get("path") or {}).get("text")
                if not path_text:
                    continue
                if is_blocked_path(Path(path_text), blocked_roots):
                    continue
                text = ((data.get("lines") or {}).get("text") or "").rstrip("\r\n")
                if len(text) > 260:
                    text = text[:260] + "…"
                entry = {
                    "path": path_text,
                    "line": data.get("line_number"),
                    "kind": ev_type,
                    "text": text,
                }
                matches.append(entry)
                if len(matches) >= max_matches:
                    truncated = True
                    proc.kill()
                    break
        finally:
            proc.stdout.close()
            proc.wait(timeout=1.0)
    except (OSError, subprocess.SubprocessError):
        pass
    return matches, truncated


def grep_machine(
    *,
    query: str | None = None,
    queries: list[str] | None = None,
    roots: list[str] | None = None,
    glob: str | None = None,
    regex: bool = False,
    case_sensitive: bool = False,
    context_lines: int = 0,
    include_system: bool = False,
    max_matches: int = 80,
    max_filesize_mb: int = 4,
    timeout_seconds: float = 18.0,
    project_roots: list[str] = (),
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """跨目录或全机执行单个/批量 ripgrep 全文检索。"""
    t0 = time.monotonic()
    patterns = [q for q in (queries or []) if q]
    if query:
        patterns.insert(0, query)
    if not patterns:
        raise ValueError("Provide either `query` or `queries`.")
    patterns = patterns[:6]

    if roots == ["all"] or roots == ["*"]:
        resolved_roots = _resolve_search_roots("all_drives", None, list(project_roots))
    else:
        resolved_roots = _resolve_search_roots("auto", roots, list(project_roots))
    if not resolved_roots:
        raise ValueError("No valid searchable directories found.")

    rg_bin = find_rg_binary()
    deadline = t0 + max(2.0, min(timeout_seconds, 25.0))
    per_query_cap = max(10, max_matches // len(patterns))

    results: list[dict] = []
    any_truncated = False

    for pat in patterns:
        if time.monotonic() >= deadline:
            any_truncated = True
            results.append({"query": pat, "matches": [], "truncated": True})
            continue
        if rg_bin:
            hits, trunc = _grep_one_rg(
                rg_bin,
                pat,
                resolved_roots,
                regex=regex,
                glob=glob,
                case_sensitive=case_sensitive,
                context_lines=context_lines,
                include_system=include_system,
                max_matches=per_query_cap,
                max_filesize_mb=max_filesize_mb,
                deadline=deadline,
                blocked_roots=blocked_roots,
            )
            any_truncated = any_truncated or trunc
            results.append({"query": pat, "count": len(hits), "truncated": trunc, "matches": hits})
        else:
            # 极简 Python 兜底
            rx = re.compile(pat if regex else re.escape(pat), 0 if case_sensitive else re.IGNORECASE)
            ignored = HARD_IGNORED_DIRS if include_system else DEFAULT_IGNORED_DIRS
            hits = []
            trunc = False
            for root in resolved_roots:
                if time.monotonic() >= deadline or len(hits) >= per_query_cap:
                    trunc = True
                    break
                for base, dirs, files in os.walk(root, followlinks=False):
                    if time.monotonic() >= deadline or len(hits) >= per_query_cap:
                        trunc = True
                        break
                    base_p = Path(base)
                    if is_blocked_path(base_p, blocked_roots):
                        dirs.clear()
                        continue
                    dirs[:] = [d for d in dirs if d.casefold() not in ignored]
                    for f in files:
                        if glob and not fnmatch.fnmatch(f, glob):
                            continue
                        fp = base_p / f
                        try:
                            st = fp.stat()
                            if st.st_size > max_filesize_mb * 1024 * 1024:
                                continue
                            raw = fp.read_bytes()
                            if b"\x00" in raw[:4096]:
                                continue
                            text = raw.decode("utf-8", errors="replace")
                        except OSError:
                            continue
                        for idx, ln in enumerate(text.splitlines(), 1):
                            if rx.search(ln):
                                hits.append({"path": str(fp), "line": idx, "kind": "match", "text": ln[:260]})
                                if len(hits) >= per_query_cap:
                                    trunc = True
                                    break
                        if len(hits) >= per_query_cap:
                            break
            any_truncated = any_truncated or trunc
            results.append({"query": pat, "count": len(hits), "truncated": trunc, "matches": hits})

    return {
        "engine": "ripgrep" if rg_bin else "python",
        "searched_roots": [str(r) for r in resolved_roots],
        "truncated": any_truncated,
        "elapsed_ms": int((time.monotonic() - t0) * 1000),
        "results": results,
    }


def list_machine_dir(
    raw_path: str,
    *,
    depth: int = 1,
    glob: str | None = None,
    sort_by: str = "mtime",
    include_hidden: bool = False,
    limit: int = 120,
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """列举本机任意目录内容。"""
    folder = normalize_input_path(raw_path)
    if is_blocked_path(folder, blocked_roots):
        raise PermissionError("Access to Gemini Bridge internal state directory is blocked.")
    if not folder.is_dir():
        raise ValueError(f"Not a directory: {folder}")

    entries: list[dict] = []
    truncated = False

    def walk(cur: Path, level: int) -> None:
        nonlocal truncated
        try:
            with os.scandir(cur) as it:
                for de in it:
                    name = de.name
                    if not include_hidden and name.startswith("."):
                        continue
                    p = Path(de.path)
                    if is_blocked_path(p, blocked_roots):
                        continue
                    try:
                        st = de.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    is_dir = stat.S_ISDIR(st.st_mode)
                    if glob and not is_dir and not fnmatch.fnmatch(name, glob):
                        continue
                    entries.append({
                        "path": str(p),
                        "name": str(p.relative_to(folder)),
                        "type": "dir" if is_dir else "file",
                        "size": None if is_dir else st.st_size,
                        "mtime": _format_mtime(st.st_mtime),
                        "_mtime_ts": st.st_mtime,
                    })
                    if len(entries) >= limit * 2:
                        truncated = True
                        return
                    if is_dir and level < depth and not _is_reparse_point(st) and name.casefold() not in DEFAULT_IGNORED_DIRS:
                        walk(p, level + 1)
                        if truncated:
                            return
        except OSError:
            return

    walk(folder, 1)
    if sort_by == "mtime":
        entries.sort(key=lambda x: (x["type"] != "dir", -(x.get("_mtime_ts") or 0.0)))
    else:
        entries.sort(key=lambda x: (x["type"] != "dir", x["name"].casefold()))
    if len(entries) > limit:
        truncated = True
    return {
        "path": str(folder),
        "count": min(len(entries), limit),
        "truncated": truncated,
        "entries": [{k: v for k, v in e.items() if not k.startswith("_")} for e in entries[:limit]],
    }


def read_machine_file(
    raw_path: str,
    *,
    start_line: int = 1,
    max_lines: int = 200,
    encoding: str = "auto",
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """只读查看本机任意路径文本文件（自动兼容 UTF-8 / GB18030 中文编码）。"""
    fp = normalize_input_path(raw_path)
    if is_blocked_path(fp, blocked_roots):
        raise PermissionError("Access to Gemini Bridge internal state directory is blocked.")
    if not fp.is_file():
        raise ValueError(f"Not a regular file: {fp}")
    st = fp.stat()
    if st.st_size > MAX_READ_FILE_BYTES:
        raise ValueError(f"File exceeds {MAX_READ_FILE_BYTES // (1024 * 1024)} MiB read limit ({st.st_size} bytes).")
    raw = fp.read_bytes()
    if b"\x00" in raw[:8192]:
        raise ValueError("File appears to be binary; only text files can be read with machine_read.")

    used_enc = encoding
    if encoding == "auto":
        for candidate in ("utf-8-sig", "utf-8", "gb18030"):
            try:
                text = raw.decode(candidate)
                used_enc = candidate
                break
            except UnicodeDecodeError:
                continue
        else:
            text = raw.decode("utf-8", errors="replace")
            used_enc = "utf-8(replace)"
    else:
        text = raw.decode(encoding)

    all_lines = text.splitlines()
    total = len(all_lines)
    idx0 = max(0, start_line - 1)
    sliced = all_lines[idx0 : idx0 + max_lines]
    numbered = "\n".join(f"{i}: {line}" for i, line in enumerate(sliced, start=idx0 + 1))
    next_line = (idx0 + len(sliced) + 1) if (idx0 + len(sliced)) < total else None
    return {
        "path": str(fp),
        "size_bytes": st.st_size,
        "mtime": _format_mtime(st.st_mtime),
        "encoding": used_enc,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "total_lines": total,
        "start_line": idx0 + 1,
        "returned_lines": len(sliced),
        "next_line": next_line,
        "content": numbered,
    }


_OUTLINE_PATTERNS: dict[str, list[tuple[str, re.Pattern[str]]]] = {
    ".py": [
        ("class", re.compile(r"^\s*class\s+([A-Za-z_]\w*)\b")),
        ("func", re.compile(r"^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(")),
    ],
    ".js": [
        ("class", re.compile(r"^\s*(?:export\s+(?:default\s+)?)?class\s+([A-Za-z_$][\w$]*)")),
        ("func", re.compile(r"^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)")),
        ("const", re.compile(r"^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>")),
    ],
    ".ts": [
        ("interface", re.compile(r"^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)")),
        ("class", re.compile(r"^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)")),
        ("func", re.compile(r"^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)")),
        ("const", re.compile(r"^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>")),
    ],
    ".md": [
        ("heading", re.compile(r"^(#{1,4})\s+(.+?)\s*$")),
    ],
    ".go": [
        ("type", re.compile(r"^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)")),
        ("func", re.compile(r"^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)\s*\(")),
    ],
    ".rs": [
        ("type", re.compile(r"^\s*(?:pub\s+)?(?:struct|enum|trait|impl)\s+([A-Za-z_]\w*)")),
        ("func", re.compile(r"^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)")),
    ],
    ".gd": [
        ("class", re.compile(r"^\s*class(?:_name)?\s+([A-Za-z_]\w*)")),
        ("func", re.compile(r"^\s*(?:static\s+)?func\s+([A-Za-z_]\w*)\s*\(")),
    ],
}
for _ext in (".mjs", ".cjs", ".jsx"):
    _OUTLINE_PATTERNS[_ext] = _OUTLINE_PATTERNS[".js"]
for _ext in (".tsx", ".mts", ".cts"):
    _OUTLINE_PATTERNS[_ext] = _OUTLINE_PATTERNS[".ts"]
_OUTLINE_PATTERNS[".markdown"] = _OUTLINE_PATTERNS[".md"]


def outline_machine_files(
    paths: list[str],
    *,
    max_symbols_per_file: int = 80,
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """快速提取多个代码或文档文件的符号/章节大纲与行号。"""
    results: list[dict] = []
    for raw in paths[:20]:
        try:
            fp = normalize_input_path(raw)
            if is_blocked_path(fp, blocked_roots):
                raise PermissionError("Access to Gemini Bridge internal state directory is blocked.")
            if not fp.is_file():
                raise ValueError("Not a regular file.")
            st = fp.stat()
            if st.st_size > MAX_OUTLINE_FILE_BYTES:
                raise ValueError("File exceeds 2 MiB outline limit.")
            raw_bytes = fp.read_bytes()
            text = raw_bytes.decode("utf-8-sig", errors="replace")
            lines = text.splitlines()
            ext = fp.suffix.casefold()
            symbols: list[dict] = []
            if ext == ".json":
                try:
                    parsed = json.loads(text)
                    if isinstance(parsed, dict):
                        for key in list(parsed.keys())[:max_symbols_per_file]:
                            symbols.append({"kind": "key", "name": str(key), "line": 1})
                except json.JSONDecodeError:
                    pass
            else:
                patterns = _OUTLINE_PATTERNS.get(ext) or (
                    _OUTLINE_PATTERNS[".py"] + _OUTLINE_PATTERNS[".ts"] + _OUTLINE_PATTERNS[".md"]
                )
                for line_no, line in enumerate(lines, 1):
                    for kind, rx in patterns:
                        m = rx.match(line)
                        if m:
                            if kind == "heading":
                                label = f"{m.group(1)} {m.group(2)}"
                            else:
                                label = m.group(1)
                            symbols.append({"kind": kind, "name": label[:120], "line": line_no})
                            break
                    if len(symbols) >= max_symbols_per_file:
                        break
            results.append({
                "path": str(fp),
                "ok": True,
                "total_lines": len(lines),
                "symbols": symbols,
            })
        except Exception as exc:
            results.append({"path": raw, "ok": False, "error": str(exc)})
    return {"files": results}


def analyze_disk_usage(
    raw_path: str,
    *,
    max_depth: int = 2,
    top_dirs: int = 25,
    top_files: int = 25,
    min_file_mb: float = 10.0,
    include_system: bool = False,
    timeout_seconds: float = 18.0,
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """快速分析指定磁盘或目录的空间占用，找出最大的子目录和大文件（用于全盘清理分析）。"""
    t0 = time.monotonic()
    deadline = t0 + max(3.0, min(timeout_seconds, 25.0))
    root = normalize_input_path(raw_path)
    if is_blocked_path(root, blocked_roots):
        raise PermissionError("Access to Gemini Bridge internal state directory is blocked.")
    if not root.is_dir():
        raise ValueError(f"Not a directory: {root}")

    ignored = HARD_IGNORED_DIRS if include_system else (HARD_IGNORED_DIRS | {"windows", "winsxs", "programdata"})
    min_bytes = int(max(0.0, min_file_mb) * 1024 * 1024)

    dir_sizes: dict[str, int] = {}
    dir_counts: dict[str, int] = {}
    large_files: list[dict] = []
    total_bytes = 0
    total_files = 0
    truncated = False

    def add_to_buckets(cur: Path, size: int) -> None:
        try:
            rel_parts = cur.relative_to(root).parts
        except ValueError:
            return
        for depth_i in range(1, min(len(rel_parts), max_depth) + 1):
            bucket = str(root.joinpath(*rel_parts[:depth_i]))
            dir_sizes[bucket] = dir_sizes.get(bucket, 0) + size
            dir_counts[bucket] = dir_counts.get(bucket, 0) + 1

    stack: list[Path] = [root]
    scanned = 0
    while stack:
        if time.monotonic() >= deadline:
            truncated = True
            break
        cur = stack.pop()
        if is_blocked_path(cur, blocked_roots):
            continue
        try:
            with os.scandir(cur) as it:
                for de in it:
                    scanned += 1
                    if scanned % 1000 == 0 and time.monotonic() >= deadline:
                        truncated = True
                        break
                    p = Path(de.path)
                    if is_blocked_path(p, blocked_roots):
                        continue
                    try:
                        st = de.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    if stat.S_ISDIR(st.st_mode):
                        if _is_reparse_point(st):
                            continue
                        if de.name.casefold() in ignored:
                            continue
                        stack.append(p)
                    elif stat.S_ISREG(st.st_mode):
                        sz = st.st_size
                        total_bytes += sz
                        total_files += 1
                        add_to_buckets(cur, sz)
                        if sz >= min_bytes:
                            large_files.append({
                                "path": str(p),
                                "size_mb": round(sz / (1024 * 1024), 2),
                                "size_bytes": sz,
                                "mtime": _format_mtime(st.st_mtime),
                            })
        except OSError:
            continue

    top_dir_rows = sorted(dir_sizes.items(), key=lambda kv: kv[1], reverse=True)[:top_dirs]
    large_files.sort(key=lambda x: x["size_bytes"], reverse=True)
    disk = None
    try:
        u = shutil.disk_usage(root)
        disk = {
            "total_gb": round(u.total / (1024**3), 2),
            "used_gb": round(u.used / (1024**3), 2),
            "free_gb": round(u.free / (1024**3), 2),
        }
    except OSError:
        pass

    return {
        "root": str(root),
        "disk": disk,
        "scanned_files": total_files,
        "scanned_gb": round(total_bytes / (1024**3), 3),
        "truncated": truncated,
        "elapsed_ms": int((time.monotonic() - t0) * 1000),
        "largest_dirs": [
            {
                "path": d,
                "size_gb": round(sz / (1024**3), 3),
                "size_mb": round(sz / (1024 * 1024), 2),
                "file_count": dir_counts.get(d, 0),
            }
            for d, sz in top_dir_rows
        ],
        "largest_files": [
            {k: v for k, v in item.items() if k != "size_bytes"}
            for item in large_files[:top_files]
        ],
    }


def read_machine_files_batch(
    items: list[dict],
    *,
    max_total_chars: int = 36_000,
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """一次调用批量读取 1–15 个本地文件或精确行段，带总字符预算保护（大幅削减远程 MCP 往返耗时）。"""
    t0 = time.monotonic()
    budget = max(4000, min(int(max_total_chars), 80_000))
    used = 0
    results: list[dict] = []
    truncated_batch = False

    for raw_item in items[:15]:
        path = str(raw_item.get("path") or "")
        start_line = int(raw_item.get("start_line") or 1)
        max_lines = int(raw_item.get("max_lines") or 160)
        encoding = str(raw_item.get("encoding") or "auto")
        if used >= budget:
            truncated_batch = True
            results.append({"path": path, "ok": False, "error": "batch_char_budget_reached"})
            continue
        try:
            res = read_machine_file(
                path,
                start_line=start_line,
                max_lines=max_lines,
                encoding=encoding,
                blocked_roots=blocked_roots,
            )
            content = res.get("content", "")
            remaining = budget - used
            if len(content) > remaining:
                res["content"] = content[:remaining] + "\n…（已达批量字符上限，剩余请缩小 max_lines 或分批读取）"
                res["truncated_by_budget"] = True
                truncated_batch = True
            used += len(res.get("content", ""))
            results.append({"ok": True, **res})
        except Exception as exc:
            results.append({"path": path, "ok": False, "error": str(exc)})

    return {
        "count": len(results),
        "succeeded": sum(1 for r in results if r.get("ok")),
        "failed": sum(1 for r in results if not r.get("ok")),
        "truncated_batch": truncated_batch,
        "elapsed_ms": int((time.monotonic() - t0) * 1000),
        "files": results,
    }


def inspect_machine_bundle(
    *,
    list_dirs: list[str] | None = None,
    list_depth: int = 2,
    search_query: str | None = None,
    search_roots: list[str] | None = None,
    grep_queries: list[str] | None = None,
    grep_roots: list[str] | None = None,
    grep_glob: str | None = None,
    outline_paths: list[str] | None = None,
    read_items: list[dict] | None = None,
    max_total_chars: int = 40_000,
    project_roots: list[str] = (),
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """超级只读复合探针：1 次工具调用同时完成列目录 + 搜文件名 + 批量 grep + 提取大纲 + 批量读文件切片。"""
    t0 = time.monotonic()
    out: dict = {}

    if list_dirs:
        dirs_res = []
        for d in list_dirs[:4]:
            try:
                dirs_res.append(
                    {
                        "ok": True,
                        **list_machine_dir(
                            d,
                            depth=max(1, min(int(list_depth), 2)),
                            limit=80,
                            blocked_roots=blocked_roots,
                        ),
                    }
                )
            except Exception as exc:
                dirs_res.append({"ok": False, "path": d, "error": str(exc)})
        out["dirs"] = dirs_res

    if search_query and search_query.strip():
        try:
            out["search"] = search_machine_files(
                search_query.strip(),
                scope="custom" if search_roots else "auto",
                roots=search_roots,
                limit=40,
                timeout_seconds=10.0,
                project_roots=project_roots,
                blocked_roots=blocked_roots,
            )
        except Exception as exc:
            out["search"] = {"ok": False, "error": str(exc)}

    if grep_queries:
        try:
            out["grep"] = grep_machine(
                queries=[q for q in grep_queries[:6] if q and str(q).strip()],
                roots=grep_roots,
                glob=grep_glob,
                max_matches=50,
                timeout_seconds=12.0,
                project_roots=project_roots,
                blocked_roots=blocked_roots,
            )
        except Exception as exc:
            out["grep"] = {"ok": False, "error": str(exc)}

    if outline_paths:
        try:
            out["outlines"] = outline_machine_files(
                outline_paths[:12],
                max_symbols_per_file=60,
                blocked_roots=blocked_roots,
            )
        except Exception as exc:
            out["outlines"] = {"ok": False, "error": str(exc)}

    if read_items:
        out["reads"] = read_machine_files_batch(
            read_items[:12],
            max_total_chars=max_total_chars,
            blocked_roots=blocked_roots,
        )

    out["elapsed_ms"] = int((time.monotonic() - t0) * 1000)
    return out



