"""Validate a local path in the service and reveal it from the desktop native host."""
import base64
import os
from pathlib import Path, PureWindowsPath
import re
import shutil
import stat
import subprocess
import sys

MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024
MAX_ATTACHMENT_CHUNK_BYTES = 393216
ATTACHMENT_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
    ".pdf": "application/pdf",
    ".txt": "text/plain",
    ".md": "text/markdown",
    ".csv": "text/csv",
    ".json": "application/json",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}


class RevealError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def resolve_target(value, project_id, projects, *, account_access=False):
    if (not isinstance(value, str) or not value.strip() or len(value) > 4096
            or any(ord(char) < 32 for char in value) or value.startswith(("//", "\\"))):
        raise RevealError("invalid_path", "请输入有效的本机路径。")
    if re.match(r"^[A-Za-z][A-Za-z0-9+.-]*:", value):
        if os.name != "nt" or not re.match(r"^[A-Za-z]:[\\/]", value):
            raise RevealError("invalid_path", "只支持本机路径，不支持网址或驱动器相对路径。")
    if os.name != "nt" and PureWindowsPath(value).drive:
        raise RevealError("invalid_path", "路径与本机操作系统不匹配。")
    registry = projects.config
    entries = registry["projects"]
    if project_id is not None and (not isinstance(project_id, str) or project_id not in entries):
        raise RevealError("invalid_path", "所选工作区不存在，请刷新。")
    def _resolve_in_root(raw_path, root_path):
        candidate_path = root_path / raw_path if root_path is not None else raw_path
        try:
            resolved = projects.guard(str(candidate_path))
        except (ValueError, OSError, RuntimeError) as exc:
            raise RevealError("invalid_path", "路径无效或属于受保护的位置。") from exc
        if any(resolved.is_relative_to(p) for p in private):
            raise RevealError("invalid_path", "此位置含有本机配置或凭据。")
        if not account_access:
            roots = [root_path] if root_path is not None else [Path(entry["root"]) for entry in entries.values()]
            if not any(resolved.is_relative_to(root) for root in roots):
                raise RevealError("outside_workspace", "路径不在已登记的工作区内。")
        try:
            st_mode = resolved.stat().st_mode
        except (FileNotFoundError, NotADirectoryError) as exc:
            raise RevealError("not_found", "本机找不到该文件或目录。") from exc
        except OSError as exc:
            raise RevealError("invalid_path", "本机无法访问该位置。") from exc
        if stat.S_ISREG(st_mode):
            kind = "file"
        elif stat.S_ISDIR(st_mode):
            kind = "directory"
        else:
            raise RevealError("invalid_path", "只支持普通文件和目录。")
        return {"path": str(resolved), "kind": kind}

    home = Path.home()
    private = (home / ".config", home / ".ssh", home / ".gnupg", home / ".aws",
               home / ".kube", home / ".mozilla", home / ".codex/auth.json",
               home / ".local/state/gemini-bridge", home / "snap/firefox/common/.mozilla")
    path = Path(value)
    if path.is_absolute():
        return _resolve_in_root(path, None)

    primary_id = project_id or registry["default"]
    entry = entries.get(primary_id)
    if not entry:
        raise RevealError("outside_workspace", "请先选择工作区。")
    try:
        return _resolve_in_root(path, Path(entry["root"]))
    except RevealError as primary_err:
        if primary_err.code != "not_found" or len(entries) <= 1:
            raise
        # 若当前选中的工作区里不存在该相对路径，顺手检查其他已登记工作区：仅唯一命中时自动定位
        matches = []
        for other_id, other_entry in entries.items():
            if other_id == primary_id:
                continue
            try:
                matches.append(_resolve_in_root(path, Path(other_entry["root"])))
            except RevealError:
                continue
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            raise RevealError("not_found", "多个工作区均存在该相对路径，请先切换对应工作区。") from primary_err
        raise


def desktop_available():
    if sys.platform == "win32":
        return (Path(os.environ["SystemRoot"]) / "explorer.exe").is_file()
    return (sys.platform.startswith("linux") and bool(os.getenv("DISPLAY") or os.getenv("WAYLAND_DISPLAY"))
            and bool(shutil.which("gdbus") or shutil.which("xdg-open")))


def reveal_windows(path, kind):
    # Keep paths as Unicode Shell objects/strings. Explorer's command-line
    # parser also splits on commas in otherwise unquoted filenames.
    import pythoncom
    import pywintypes
    from win32com.client import Dispatch
    from win32com.shell import shell

    try:
        pythoncom.CoInitializeEx(pythoncom.COINIT_APARTMENTTHREADED)
        try:
            if kind == "file":
                item, _ = shell.SHILCreateFromPath(str(path), 0)
                # A full item ID with an empty selection opens its parent and selects it.
                shell.SHOpenFolderAndSelectItems(item, ())
            else:
                Dispatch("Shell.Application").Explore(str(path))
        finally:
            pythoncom.CoUninitialize()
    except (pywintypes.com_error, pywintypes.error, OSError) as exc:
        raise RevealError("unavailable", "Windows 资源管理器未能定位该路径。") from exc


def show_target(data):
    if not desktop_available():
        raise RevealError("unavailable", "当前本机桌面没有可用的文件管理器。")
    path = Path(data["path"])
    kind = data["kind"]
    # Recheck the canonical path and kind after crossing the service boundary.
    try:
        mode = path.lstat().st_mode
        if path.resolve(strict=True) != path or not (stat.S_ISREG(mode) if kind == "file" else stat.S_ISDIR(mode)):
            raise RevealError("invalid_path", "路径已变化，请重新定位。")
    except FileNotFoundError as exc:
        raise RevealError("not_found", "文件或目录已移走。") from exc
    quiet = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if sys.platform == "win32":
        reveal_windows(path, kind)
    else:
        delivered = False
        if bus := shutil.which("gdbus"):
            method = "ShowItems" if kind == "file" else "ShowFolders"
            try:
                # Wait only for D-Bus dispatch acknowledgement, never for the window to close.
                reply = subprocess.run([bus, "call", "--session", "--timeout", "1", "--dest",
                    "org.freedesktop.FileManager1", "--object-path", "/org/freedesktop/FileManager1",
                    "--method", "org.freedesktop.FileManager1." + method, "['" + path.as_uri() + "']", ""],
                    timeout=1.5, **quiet)
                delivered = reply.returncode == 0
            except (OSError, subprocess.TimeoutExpired):
                pass
        if not delivered:
            opener = shutil.which("xdg-open")
            if not opener:
                raise RevealError("unavailable", "桌面文件管理器未响应。")
            folder = path.parent if kind == "file" else path
            subprocess.Popen([opener, str(folder) + "/."], start_new_session=True, **quiet)
    return dict(data, revealed=True)


def read_attachment_chunk(data, *, offset=0, length=MAX_ATTACHMENT_CHUNK_BYTES):
    """在已通过 path.reveal 权限校验的基础上，安全分片读取常见图片/文档附件供粘贴进聊天框。"""
    if data.get("kind") != "file":
        raise RevealError("invalid_path", "只支持把具体文件（而非文件夹）附带进聊天框。")
    path = Path(data["path"])
    ext = path.suffix.lower()
    mime = ATTACHMENT_MIME.get(ext)
    if not mime:
        raise RevealError("invalid_path", f"暂不支持将 {ext or '未知类型'} 直接附带进输入框。")
    if not isinstance(offset, int) or offset < 0:
        raise RevealError("invalid_request", "无效的读取偏移量。")
    if not isinstance(length, int) or length <= 0 or length > MAX_ATTACHMENT_CHUNK_BYTES:
        raise RevealError("invalid_request", "单次读取分片大小超出限制。")
    try:
        st = path.lstat()
        if path.resolve(strict=True) != path or not stat.S_ISREG(st.st_mode):
            raise RevealError("invalid_path", "文件路径已变化，请重新定位。")
    except FileNotFoundError as exc:
        raise RevealError("not_found", "文件已不存在或被移走。") from exc
    total_size = int(st.st_size)
    if total_size > MAX_ATTACHMENT_BYTES:
        raise RevealError("invalid_path", "文件超过 16 MiB 上限，请改用压缩版或云端直传。")
    if offset > total_size:
        raise RevealError("invalid_request", "读取位置超出文件大小。")
    with path.open("rb") as fh:
        fh.seek(offset)
        chunk = fh.read(length)
    next_offset = offset + len(chunk)
    return {
        "path": str(path),
        "fileName": path.name,
        "mimeType": mime,
        "totalSize": total_size,
        "offset": offset,
        "nextOffset": next_offset,
        "eof": next_offset >= total_size,
        "dataB64": base64.b64encode(chunk).decode("ascii"),
    }
