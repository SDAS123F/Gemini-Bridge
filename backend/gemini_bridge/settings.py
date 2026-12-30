"""Owner configuration and service state live outside the source tree."""
import json
import os
import sqlite3
import shutil
from contextlib import closing, ExitStack
from .state_io import atomic_json, resource_lock, replace
import sys
from contextlib import contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit

DEFAULT_PORT = 47645
PREFERENCES_FILENAME = "preferences.json"


def read_preferences(directory=None) -> dict:
    base = Path(directory) if directory is not None else state_dir()
    try:
        raw = read_json(base / PREFERENCES_FILENAME, {})
    except (OSError, ValueError, RecursionError):
        return {}
    return dict(raw) if isinstance(raw, dict) else {}


def write_preferences(updates: dict, directory=None) -> dict:
    base = Path(directory) if directory is not None else state_dir()
    base.mkdir(parents=True, exist_ok=True)
    with state_lock(base / "preferences"):
        try:
            prefs = read_json(base / PREFERENCES_FILENAME, {})
        except (ValueError, RecursionError):
            prefs = {}
        if not isinstance(prefs, dict):
            prefs = {}
        prefs.update(updates)
        write_json(base / PREFERENCES_FILENAME, prefs)
        return prefs


def session_tickets_disabled(directory=None, *, default=None) -> bool:
    if directory is not None:
        prefs = read_preferences(directory)
        if isinstance(prefs.get("disableSessionTickets"), bool):
            return prefs["disableSessionTickets"]
    if type(default) is bool:
        return default
    return os.environ.get("GEMINI_BRIDGE_DISABLE_SESSION_TICKETS", "").strip().lower() in ("1", "true", "yes", "on")


def auto_memory_enabled(directory=None, *, default: bool = True) -> bool:
    prefs = read_preferences(directory)
    if isinstance(prefs.get("autoMemoryAnchor"), bool):
        return prefs["autoMemoryAnchor"]
    env_val = os.environ.get("GEMINI_BRIDGE_AUTO_MEMORY", "").strip().lower()
    if env_val in ("0", "false", "no", "off"):
        return False
    if env_val in ("1", "true", "yes", "on"):
        return True
    return bool(default)


def custom_memory_dir(directory=None) -> str:
    prefs = read_preferences(directory)
    val = prefs.get("customMemoryDir")
    return val.strip() if isinstance(val, str) and val.strip() else ""


def validate_custom_memory_dir(raw_path: str) -> Path:
    text = str(raw_path or "").strip().strip('"').strip("'")
    if not text:
        raise ValueError("请输入有效的记忆库文件夹路径。")
    expanded = Path(os.path.expanduser(text))
    if not expanded.is_absolute():
        raise ValueError("请填写绝对路径（例如 D:\\GeminiMemory）。")
    resolved = expanded.resolve()
    if resolved == resolved.parent:
        raise ValueError("不能将磁盘根目录设为记忆库目录，请新建或选择一个子文件夹。")
    home = Path.home().resolve()
    if resolved == home:
        raise ValueError("不能直接使用用户主目录根路径，请选择或新建一个子文件夹。")
    if os.name == "nt":
        norm = str(resolved).casefold().rstrip("\\")
        sys_drive = os.environ.get("SystemDrive", "C:").casefold()
        blocked = {
            f"{sys_drive}\\windows",
            f"{sys_drive}\\program files",
            f"{sys_drive}\\program files (x86)",
            f"{sys_drive}\\programdata",
            f"{sys_drive}\\users",
        }
        if norm in blocked or any(norm.startswith(b + "\\") for b in (f"{sys_drive}\\windows", f"{sys_drive}\\program files", f"{sys_drive}\\program files (x86)")):
            raise ValueError("不能将系统受保护目录设为记忆库位置。")
    if resolved.exists() and not resolved.is_dir():
        raise ValueError("目标路径已存在且不是文件夹。")
    return resolved


def _default_os_state_dir() -> Path:
    if os.name == "nt":
        return (Path(os.environ["LOCALAPPDATA"]) / "GeminiBridge").resolve()
    if sys.platform == "darwin":
        return (Path.home() / "Library/Application Support/Gemini Bridge").resolve()
    return (Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") / "gemini-bridge").resolve()


def _maybe_migrate_legacy_to_state(state_root: Path) -> None:
    """One-time safe copy from ~/.gemini/bridge_{memory,checkpoints} into the real OS default state dir."""
    try:
        if state_root.resolve() != _default_os_state_dir():
            return
    except OSError:
        return
    legacy_mem = Path.home() / ".gemini" / "bridge_memory"
    legacy_ckpt = Path.home() / ".gemini" / "bridge_checkpoints"
    mem_dst = state_root / "memory"
    ckpt_dst = state_root / "checkpoints"
    need_mem = not (mem_dst / "memory.sqlite3").exists() and (legacy_mem / "memory.sqlite3").is_file()
    need_ckpt = not (ckpt_dst / "index.json").exists() and (legacy_ckpt / "index.json").is_file()
    if need_mem or need_ckpt:
        migrate_memory_files(legacy_mem, mem_dst, legacy_ckpt, ckpt_dst)


def memory_dir(directory=None, *, custom=None) -> Path:
    env_custom = os.environ.get("GEMINI_BRIDGE_MEMORY_DIR", "").strip()
    if env_custom:
        base = Path(os.path.expanduser(env_custom))
        base.mkdir(parents=True, exist_ok=True)
        return base
    user_custom = custom_memory_dir(directory) if custom is None else custom
    if user_custom:
        try:
            base = Path(os.path.expanduser(user_custom))
            base.mkdir(parents=True, exist_ok=True)
            return base
        except OSError:
            if custom is not None:
                raise
    default_os = _default_os_state_dir()
    env_state = os.environ.get("GEMINI_BRIDGE_STATE_DIR", "").strip()
    candidate: Path | None = None
    if directory is not None:
        candidate = Path(directory).resolve()
    elif env_state:
        candidate = Path(env_state).expanduser().resolve()
    # 仅当显式指向非系统默认状态目录（如测试临时目录或独立隔离实例）时才把记忆放进该状态目录；
    # native-host.cmd 传入默认 %LOCALAPPDATA%\GeminiBridge 时与主服务/桌面端统一指向 ~/.gemini/bridge_memory，彻底杜绝双库分裂
    if candidate is not None and candidate != default_os:
        base = candidate / "memory"
        base.mkdir(parents=True, exist_ok=True)
        return base
    base = Path.home() / ".gemini" / "bridge_memory"
    base.mkdir(parents=True, exist_ok=True)
    return base


def checkpoint_dir(directory=None, *, custom=None) -> Path:
    env_custom = os.environ.get("GEMINI_BRIDGE_CHECKPOINT_DIR", "").strip()
    if env_custom:
        base = Path(os.path.expanduser(env_custom))
        base.mkdir(parents=True, exist_ok=True)
        return base
    user_custom = custom_memory_dir(directory) if custom is None else custom
    if user_custom:
        try:
            base = Path(os.path.expanduser(user_custom)) / "checkpoints"
            base.mkdir(parents=True, exist_ok=True)
            return base
        except OSError:
            if custom is not None:
                raise
    default_os = _default_os_state_dir()
    env_state = os.environ.get("GEMINI_BRIDGE_STATE_DIR", "").strip()
    candidate: Path | None = None
    if directory is not None:
        candidate = Path(directory).resolve()
    elif env_state:
        candidate = Path(env_state).expanduser().resolve()
    if candidate is not None and candidate != default_os:
        base = candidate / "checkpoints"
        base.mkdir(parents=True, exist_ok=True)
        return base
    base = Path.home() / ".gemini" / "bridge_checkpoints"
    base.mkdir(parents=True, exist_ok=True)
    return base


def migrate_memory_files(old_mem, new_mem, old_ckpt, new_ckpt, *, commit=None):
    """Stage a WAL-consistent copy. Existing destinations are independent libraries."""
    with ExitStack() as locks, ExitStack() as cleanup, ExitStack() as rollback:
        for path in (old_mem / "auto_ledger.json", old_ckpt / "index.json"):
            locks.enter_context(resource_lock(path))
        staged = []
        for source, target, names in (
            (old_mem, new_mem, ["memory.sqlite3", "auto_ledger.json"]),
            (old_ckpt, new_ckpt, [p.name for p in old_ckpt.glob("*.md")] + ["index.json"]),
        ):
            if source.resolve() == target.resolve():
                continue
            target.mkdir(parents=True, exist_ok=True)
            if source == old_ckpt and (target / "index.json").exists():
                continue
            for name in names:
                src, dst = source / name, target / name
                if not src.is_file() or dst.exists():
                    continue
                if src.is_symlink():
                    raise ValueError("Cannot migrate symlinks")
                with NamedTemporaryFile(dir=target, delete=False) as tmp:
                    stage = Path(tmp.name)
                cleanup.callback(stage.unlink, missing_ok=True)
                if name == "memory.sqlite3":
                    with closing(sqlite3.connect(src.as_uri() + "?mode=ro", uri=True)) as db, closing(sqlite3.connect(stage)) as out:
                        db.backup(out)
                        if out.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                            raise ValueError("Memory verification failed")
                elif name == "index.json":
                    from .safety import checkpoint_path
                    rows = json.loads(src.read_text("utf-8"))
                    for row in rows:
                        row["path"] = str(checkpoint_path(target, row["id"]))
                    atomic_json(stage, rows)
                else:
                    shutil.copyfile(src, stage)
                staged.append((stage, dst))
        for stage, dst in staged:
            if dst.exists():
                raise FileExistsError(dst)
            replace(stage, dst)
            rollback.callback(dst.unlink, missing_ok=True)
        if commit:
            commit()
        rollback.pop_all()
        return len(staged)


def state_dir():
    value = os.environ.get("GEMINI_BRIDGE_STATE_DIR")
    if value:
        return Path(value).expanduser().resolve()
    if os.name == "nt":
        return Path(os.environ["LOCALAPPDATA"]) / "GeminiBridge"
    if sys.platform == "darwin":
        return Path.home() / "Library/Application Support/Gemini Bridge"
    return Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") / "gemini-bridge"


def read_json(path, default):
    try:
        with path.open(encoding="utf-8") as source:
            return json.load(source)
    except FileNotFoundError:
        return default


def write_json(path, data):
    atomic_json(path, data)


class StateBusy(ValueError):
    pass


@contextmanager
def state_lock(directory):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / "bridge.lock").open("a") as lock:
        try:
            if os.name == "nt":
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            if os.name != "nt" and not isinstance(exc, BlockingIOError):
                raise
            raise StateBusy("Cannot acquire the instance lock. Stop the running Gemini Bridge service first.") from exc
        yield


def port_number(value=None):
    port = int(value if value is not None else os.environ.get("GEMINI_BRIDGE_PORT", DEFAULT_PORT))
    if not 1024 <= port <= 65535:
        raise ValueError("Port must be between 1024 and 65535.")
    return port


def validate_origin(value, port):
    origin = value.rstrip("/") if value else f"http://127.0.0.1:{port}"
    url = urlsplit(origin)
    if (url.scheme != "https" and origin != f"http://127.0.0.1:{port}") or (
        not url.hostname or url.path or url.query or url.fragment or url.username is not None
        or url.port == 0 or url.netloc.endswith(":") or "\\" in origin or "?" in origin or "#" in origin
        or any(c.isspace() or ord(c) < 32 for c in origin)
    ):
        raise ValueError("Use an HTTPS origin without an additional path, or the local loopback URL.")
    return origin
