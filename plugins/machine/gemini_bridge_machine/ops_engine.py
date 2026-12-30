"""Whole-machine file mutation, cleanup, organization, and arbitrary-directory execution engine."""
from __future__ import annotations

import difflib
import hashlib
import os
import tempfile
import shutil
import stat
from pathlib import Path
from typing import Iterable

from send2trash import send2trash

from .search_engine import is_blocked_path, normalize_input_path

MAX_WRITE_BYTES = 8 * 1024 * 1024


def _critical_protected_exact() -> set[Path]:
    """绝对禁止删除、移动或覆盖的根目录与系统关键顶层目录。"""
    protected: set[Path] = set()
    home = Path.home().resolve(strict=False)
    protected.add(home)
    if os.name == "nt":
        sys_drive = (os.environ.get("SystemDrive") or "C:").rstrip("\\/") + "\\"
        for rel in ("", "Windows", "Program Files", "Program Files (x86)", "ProgramData", "Users"):
            protected.add(Path(sys_drive, rel).resolve(strict=False))
        # 所有盘符根目录（如 D:\, E:\）本身禁止作为删除/移动目标
        for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
            root = Path(f"{letter}:\\")
            if root.exists():
                protected.add(root.resolve(strict=False))
    else:
        for p in ("/", "/etc", "/usr", "/bin", "/sbin", "/var", "/home", "/root"):
            protected.add(Path(p))
    return protected


def _critical_protected_subtrees() -> tuple[Path, ...]:
    """禁止任何写入、修改、移动或删除的系统内核子树。"""
    if os.name == "nt":
        sys_drive = (os.environ.get("SystemDrive") or "C:").rstrip("\\/") + "\\"
        return (
            Path(sys_drive, "Windows").resolve(strict=False),
            Path(sys_drive, "System Volume Information").resolve(strict=False),
            Path(sys_drive, "$Recycle.Bin").resolve(strict=False),
        )
    return (Path("/proc"), Path("/sys"), Path("/dev"))


def assert_mutable_path(raw: str, blocked_roots: tuple[Path, ...], *, allow_nonexistent: bool = False) -> Path:
    """校验目标路径合法且不触碰系统核心目录或 Gemini Bridge 凭据目录。"""
    target = normalize_input_path(raw)
    resolved = target.resolve(strict=False)
    if is_blocked_path(resolved, blocked_roots):
        raise PermissionError("Refused: cannot modify Gemini Bridge internal state directory.")
    if resolved in _critical_protected_exact():
        raise PermissionError(f"Refused: {resolved} is a protected root/system directory.")
    for subtree in _critical_protected_subtrees():
        try:
            if resolved == subtree or resolved.is_relative_to(subtree):
                raise PermissionError(f"Refused: {resolved} is inside protected system directory {subtree}.")
        except ValueError:
            continue
    if not allow_nonexistent and not target.exists() and not target.is_symlink():
        raise FileNotFoundError(f"Path does not exist: {target}")
    return target


def _dir_size_bytes(path: Path) -> int:
    try:
        st = path.lstat()
    except OSError:
        return 0
    if stat.S_ISREG(st.st_mode):
        return st.st_size
    if not stat.S_ISDIR(st.st_mode):
        return 0
    total = 0
    stack = [path]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for de in it:
                    try:
                        dst = de.stat(follow_symlinks=False)
                    except OSError:
                        continue
                    if stat.S_ISREG(dst.st_mode):
                        total += dst.st_size
                    elif stat.S_ISDIR(dst.st_mode) and not (getattr(dst, "st_file_attributes", 0) & 0x400):
                        stack.append(Path(de.path))
        except OSError:
            continue
    return total


def _force_remove_readonly(func, path, _exc_info) -> None:
    try:
        os.chmod(path, stat.S_IWRITE)
    except OSError:
        pass
    func(path)


def _atomic_write_bytes(target: Path, data: bytes) -> None:
    output = tempfile.NamedTemporaryFile(dir=target.parent, delete=False)
    tmp = Path(output.name)
    try:
        with output:
            output.write(data)
        os.replace(tmp, target)
    except BaseException:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def write_machine_file(
    raw_path: str,
    content: str,
    *,
    overwrite: bool = False,
    create_parents: bool = True,
    encoding: str = "utf-8",
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """在电脑任意非系统路径创建或覆写文本文件。"""
    target = assert_mutable_path(raw_path, blocked_roots, allow_nonexistent=True)
    if target.exists() and not overwrite:
        raise FileExistsError(f"File already exists: {target}. Pass overwrite=true to replace it.")
    if target.exists() and target.is_dir():
        raise IsADirectoryError(f"Target is a directory: {target}")
    data = content.encode(encoding)
    if len(data) > MAX_WRITE_BYTES:
        raise ValueError(f"Content exceeds {MAX_WRITE_BYTES // (1024 * 1024)} MiB write limit.")
    if create_parents:
        target.parent.mkdir(parents=True, exist_ok=True)
    elif not target.parent.is_dir():
        raise FileNotFoundError(f"Parent directory does not exist: {target.parent}")
    existed = target.exists()
    _atomic_write_bytes(target, data)
    return {
        "path": str(target),
        "created": not existed,
        "bytes": len(data),
        "encoding": encoding,
        "sha256": hashlib.sha256(data).hexdigest(),
    }


def _fuzzy_context_hint(content: str, needle: str, max_chars: int = 1200) -> str:
    """当 old_text 未精确匹配时，定位文件内最接近的代码片段（附真实行号）以便模型零额外 read 直接自愈。"""
    lines = content.splitlines()
    if not lines or not needle.strip():
        return ""
    needle_lines = [ln.strip() for ln in needle.splitlines() if ln.strip()]
    if not needle_lines:
        return ""
    win = max(1, min(len(needle_lines), 12))
    first_probe = needle_lines[0]
    joined_needle = "\n".join(needle_lines[:win])

    best_score = 0.0
    best_idx = 0
    step = 1 if len(lines) <= 800 else 2
    for i in range(0, len(lines), step):
        line_s = lines[i].strip()
        if not line_s:
            continue
        # 快速初筛：首行或窗口内有字符交集再做详细比对，避免大文件慢
        quick = difflib.SequenceMatcher(None, first_probe, line_s).quick_ratio()
        if quick < 0.35 and first_probe[:12] not in line_s:
            continue
        chunk = "\n".join(ln.strip() for ln in lines[i : i + win])
        score = difflib.SequenceMatcher(None, joined_needle, chunk).ratio()
        if score > best_score:
            best_score = score
            best_idx = i
            if best_score >= 0.92:
                break

    if best_score < 0.35:
        return ""
    start = max(0, best_idx - 3)
    end = min(len(lines), best_idx + win + 5)
    numbered = [f"{ln_no}: {lines[ln_no - 1]}" for ln_no in range(start + 1, end + 1)]
    snippet = "\n".join(numbered)
    if len(snippet) > max_chars:
        snippet = snippet[:max_chars] + "\n…"
    return f"最接近的代码片段（约第 {best_idx + 1} 行，相似度 {best_score:.0%}）：\n{snippet}"


def _bounded_read(target):
    if target.stat().st_size > MAX_WRITE_BYTES:
        raise ValueError("File exceeds 8 MiB edit limit.")
    with target.open("rb") as stream:
        data = stream.read(MAX_WRITE_BYTES + 1)
    if len(data) > MAX_WRITE_BYTES:
        raise ValueError("File changed or exceeds edit limit.")
    return data


def _decode_text_preserving_bom(raw: bytes) -> tuple[str, str]:
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw.decode("utf-8-sig"), "utf-8-sig"
    for cand in ("utf-8", "gb18030"):
        try:
            return raw.decode(cand), cand
        except UnicodeDecodeError:
            continue
    raise UnicodeError("Unable to decode file as UTF-8 or GB18030.")


def _apply_edit_in_memory(
    before: str,
    old_text: str,
    new_text: str,
    *,
    replace_all: bool = False,
) -> tuple[str, int]:
    occurrences = before.count(old_text)
    if occurrences == 0:
        hint = _fuzzy_context_hint(before, old_text)
        msg = "old_text was not found in target file."
        if hint:
            msg = f"{msg}\n{hint}"
        raise ValueError(msg)
    if occurrences > 1 and not replace_all:
        raise ValueError(
            f"old_text matched {occurrences} times; provide more context or set replace_all=true."
        )
    if len(before) + occurrences * (len(new_text) - len(old_text)) > MAX_WRITE_BYTES:
        raise ValueError("Edited file exceeds edit limit.")
    after = before.replace(old_text, new_text) if replace_all else before.replace(old_text, new_text, 1)
    return after, (occurrences if replace_all else 1)


def edit_machine_file(
    raw_path: str,
    old_text: str,
    new_text: str,
    *,
    replace_all: bool = False,
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """在电脑任意非系统路径执行精确字符串替换并返回 Unified Diff 摘要（失败时附带模糊行号上下文）。"""
    target = assert_mutable_path(raw_path, blocked_roots, allow_nonexistent=False)
    if not target.is_file():
        raise ValueError(f"Not a regular file: {target}")
    raw = _bounded_read(target)
    if len(raw) > MAX_WRITE_BYTES:
        raise ValueError("File exceeds 8 MiB edit limit.")
    if b"\x00" in raw[:8192]:
        raise ValueError("Binary files cannot be edited with machine_edit.")

    before, used_enc = _decode_text_preserving_bom(raw)
    after, replaced = _apply_edit_in_memory(before, old_text, new_text, replace_all=replace_all)
    out_bytes = after.encode(used_enc)
    if len(out_bytes) > MAX_WRITE_BYTES:
        raise ValueError("Edited file exceeds edit limit.")
    _atomic_write_bytes(target, out_bytes)

    diff_lines = list(
        difflib.unified_diff(
            before.splitlines(keepends=True),
            after.splitlines(keepends=True),
            fromfile=str(target),
            tofile=str(target),
            n=2,
        )
    )
    diff_text = "".join(diff_lines)
    if len(diff_text) > 3000:
        diff_text = diff_text[:3000] + "\n…（差异已截断）"
    return {
        "path": str(target),
        "replaced": replaced,
        "encoding": used_enc,
        "bytes": len(out_bytes),
        "sha256": hashlib.sha256(out_bytes).hexdigest(),
        "diff": diff_text,
    }


def edit_machine_files_batch(
    edits: list[dict],
    *,
    atomic: bool = True,
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """一次调用应用 1–15 处精确编辑（默认 atomic=True：先在内存全部校验成功再一起落盘，绝不留下半修改文件）。"""
    items = list(edits[:15])
    if not atomic:
        results: list[dict] = []
        succeeded = 0
        failed = 0
        for idx, item in enumerate(items):
            path = str(item.get("path") or "")
            old_text = str(item.get("old_text") or "")
            new_text = str(item.get("new_text") if item.get("new_text") is not None else "")
            replace_all = bool(item.get("replace_all", False))
            try:
                res = edit_machine_file(
                    path,
                    old_text,
                    new_text,
                    replace_all=replace_all,
                    blocked_roots=blocked_roots,
                )
                succeeded += 1
                results.append({"index": idx, "ok": True, **res})
            except Exception as exc:
                failed += 1
                results.append({"index": idx, "path": path, "ok": False, "error": str(exc)})
        return {
            "atomic": False,
            "applied": succeeded > 0,
            "total": len(results),
            "succeeded": succeeded,
            "failed": failed,
            "results": results,
        }

    # 原子事务模式：先在内存中模拟所有替换，有任何 1 处失败则不改写磁盘任何字节
    buffers: dict[Path, dict] = {}
    step_results: list[dict] = []
    failed = 0

    for idx, item in enumerate(items):
        raw_path = str(item.get("path") or "")
        old_text = str(item.get("old_text") or "")
        new_text = str(item.get("new_text") if item.get("new_text") is not None else "")
        replace_all = bool(item.get("replace_all", False))
        try:
            target = assert_mutable_path(raw_path, blocked_roots, allow_nonexistent=False)
            resolved = target.resolve()
            if resolved not in buffers:
                if not target.is_file():
                    raise ValueError(f"Not a regular file: {target}")
                raw = _bounded_read(target)
                if len(raw) > MAX_WRITE_BYTES:
                    raise ValueError("File exceeds 8 MiB edit limit.")
                if b"\x00" in raw[:8192]:
                    raise ValueError("Binary files cannot be edited with machine_edit_batch.")
                text, enc = _decode_text_preserving_bom(raw)
                buffers[resolved] = {"target": target, "raw": raw, "orig": text, "cur": text, "enc": enc, "replaced": 0}
            buf = buffers[resolved]
            after, rep = _apply_edit_in_memory(buf["cur"], old_text, new_text, replace_all=replace_all)
            buf["cur"] = after
            buf["replaced"] += rep
            step_results.append({"index": idx, "path": str(target), "ok": True, "replaced": rep})
        except Exception as exc:
            failed += 1
            step_results.append({"index": idx, "path": raw_path, "ok": False, "error": str(exc)})

    if failed > 0:
        return {
            "atomic": True,
            "applied": False,
            "total": len(step_results),
            "succeeded": len(step_results) - failed,
            "failed": failed,
            "message": "原子预检未全部通过，已回滚（磁盘文件未做任何修改）。请根据上方最接近代码片段修正 old_text 后重试。",
            "results": step_results,
        }

    file_diffs: list[dict] = []
    for buf in buffers.values():
        target = buf["target"]
        out_bytes = buf["cur"].encode(buf["enc"])
        if len(out_bytes) > MAX_WRITE_BYTES:
            raise ValueError("Edited file exceeds edit limit.")
        buf["output"] = out_bytes
        diff_text = "".join(
            difflib.unified_diff(
                buf["orig"].splitlines(keepends=True),
                buf["cur"].splitlines(keepends=True),
                fromfile=str(target),
                tofile=str(target),
                n=2,
            )
        )
        if len(diff_text) > 3000:
            diff_text = diff_text[:3000] + "\n…（差异已截断）"
        file_diffs.append(
            {
                "path": str(target),
                "replaced": buf["replaced"],
                "encoding": buf["enc"],
                "bytes": len(out_bytes),
                "sha256": hashlib.sha256(out_bytes).hexdigest(),
                "diff": diff_text,
            }
        )

    committed = []
    try:
        for buf in buffers.values():
            if _bounded_read(buf["target"]) != buf["raw"]:
                raise OSError("File changed during batch edit.")
            _atomic_write_bytes(buf["target"], buf["output"])
            committed.append(buf)
    except BaseException as exc:
        failed_paths = []
        for buf in reversed(committed):
            try:
                if _bounded_read(buf["target"]) != buf["output"]:
                    raise OSError("File changed after commit.")
                _atomic_write_bytes(buf["target"], buf["raw"])
            except OSError:
                failed_paths.append(str(buf["target"]))
        if failed_paths:
            raise OSError(f"Batch rollback incomplete: {failed_paths}") from exc
        raise

    return {
        "atomic": True,
        "applied": True,
        "total": len(step_results),
        "succeeded": len(step_results),
        "failed": 0,
        "files_modified": len(file_diffs),
        "files": file_diffs,
        "results": step_results,
    }


def mkdir_machine(raw_path: str, *, blocked_roots: tuple[Path, ...] = ()) -> dict:
    """在电脑任意非系统路径创建目录（自动创建父目录）。"""
    target = assert_mutable_path(raw_path, blocked_roots, allow_nonexistent=True)
    existed = target.exists()
    target.mkdir(parents=True, exist_ok=True)
    return {"path": str(target), "created": not existed}


def move_machine_items(
    items: Iterable[dict],
    *,
    overwrite: bool = False,
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """批量移动或重命名电脑任意非系统路径的文件/文件夹（支持跨盘符移动）。"""
    results: list[dict] = []
    succeeded = 0
    for item in items:
        src_raw = item["source"]
        dst_raw = item["destination"]
        try:
            src = assert_mutable_path(src_raw, blocked_roots, allow_nonexistent=False)
            dst = assert_mutable_path(dst_raw, blocked_roots, allow_nonexistent=True)
            if dst.exists():
                if not overwrite:
                    raise FileExistsError(f"Destination already exists: {dst}")
                if dst.is_dir():
                    shutil.rmtree(dst, onerror=_force_remove_readonly)
                else:
                    dst.unlink()
            dst.parent.mkdir(parents=True, exist_ok=True)
            final = shutil.move(str(src), str(dst))
            succeeded += 1
            results.append({"source": str(src), "destination": str(final), "ok": True})
        except Exception as exc:
            results.append({"source": src_raw, "destination": dst_raw, "ok": False, "error": str(exc)})
    return {"succeeded": succeeded, "total": len(results), "results": results}


def copy_machine_path(
    src_raw: str,
    dst_raw: str,
    *,
    overwrite: bool = False,
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """复制电脑任意非系统路径的文件或目录。"""
    src = normalize_input_path(src_raw)
    if is_blocked_path(src, blocked_roots):
        raise PermissionError("Refused: cannot copy from Gemini Bridge internal state directory.")
    if not src.exists():
        raise FileNotFoundError(f"Source does not exist: {src}")
    dst = assert_mutable_path(dst_raw, blocked_roots, allow_nonexistent=True)
    if dst.exists() and not overwrite:
        raise FileExistsError(f"Destination already exists: {dst}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    if src.is_dir():
        if dst.exists() and overwrite:
            shutil.rmtree(dst, onerror=_force_remove_readonly)
        shutil.copytree(src, dst, symlinks=False)
        kind = "dir"
    else:
        shutil.copy2(src, dst)
        kind = "file"
    return {"source": str(src), "destination": str(dst), "type": kind}


def delete_machine_paths(
    paths: list[str],
    *,
    mode: str = "trash",
    blocked_roots: tuple[Path, ...] = (),
) -> dict:
    """批量删除本机任意非系统路径的文件或目录（默认移入回收站，支持永久删除释放空间）。"""
    if mode not in ("trash", "permanent"):
        raise ValueError("mode must be 'trash' or 'permanent'.")
    results: list[dict] = []
    freed_bytes = 0
    succeeded = 0
    for raw in paths:
        try:
            target = assert_mutable_path(raw, blocked_roots, allow_nonexistent=False)
            sz = _dir_size_bytes(target)
            is_dir = target.is_dir() and not target.is_symlink()
            if mode == "trash":
                send2trash(str(target))
            else:
                if is_dir:
                    shutil.rmtree(target, onerror=_force_remove_readonly)
                else:
                    try:
                        target.unlink()
                    except PermissionError:
                        os.chmod(target, stat.S_IWRITE)
                        target.unlink()
            succeeded += 1
            freed_bytes += sz
            results.append({
                "path": str(target),
                "type": "dir" if is_dir else "file",
                "mode": mode,
                "freed_mb": round(sz / (1024 * 1024), 2),
                "ok": True,
            })
        except Exception as exc:
            results.append({"path": raw, "mode": mode, "ok": False, "error": str(exc)})
    return {
        "mode": mode,
        "succeeded": succeeded,
        "total": len(results),
        "freed_mb": round(freed_bytes / (1024 * 1024), 2),
        "freed_gb": round(freed_bytes / (1024**3), 3),
        "recovery": "可从 Windows 回收站还原" if mode == "trash" else "已永久删除，不可从回收站还原",
        "results": results,
    }
