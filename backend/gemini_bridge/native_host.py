from .state_io import clear_pending, cursor_state, publish_cookies, resource_lock, revision
"""Owner-only Native Messaging v1 control plane."""

import http.client
import json
import os
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

from . import __plus_repo__, __plus_version__, __version__
from .auto_memory import (
    delete_checkpoint_vault_item,
    delete_memory_vault_item,
    get_memory_summary,
    list_memory_vault,
    read_checkpoint_vault_item,
    save_memory_vault_item,
    sync_memory_markdown_mirror,
)
from .control_store import Problem, Store
from .settings import (
    StateBusy,
    auto_memory_enabled,
    checkpoint_dir,
    custom_memory_dir,
    memory_dir,
    migrate_memory_files,
    read_json,
    session_tickets_disabled,
    state_dir,
    state_lock,
    validate_custom_memory_dir,
    write_preferences,
)

from .workspace_admin import WorkspaceError, native_add, native_remove, native_set_default, native_workspace_request
from .path_reveal import MAX_ATTACHMENT_CHUNK_BYTES, RevealError, desktop_available, read_attachment_chunk, show_target
from .self_updater import RollbackError, apply_plus_update, check_plus_update
from .desktop_alert import (
    clear_desktop_alert,
    consume_focus_request,
    play_native_chime,
    trigger_desktop_alert,
)
from .subagent_queue import (
    claim_task as subagent_claim_task,
    clear_finished_tasks as subagent_clear_finished_tasks,
    delete_task as subagent_delete_task,
    enqueue_task as subagent_enqueue_task,
    get_subagent_settings,
    list_tasks as subagent_list_tasks,
    set_subagent_settings,
)

MAX_REQUEST = 32768
MAX_REPLY = 1024 * 1024 - 1
COOKIE_SYNC_FILE = "synced_cookies.json"
COOKIE_META_FILE = "cookies_sync_meta.json"
COOKIE_CLEAR_MARKER = "cookies_clear_marker.json"
_COOKIE_BATCH_RE = re.compile(r"^[a-zA-Z0-9_-]{4,48}$")
from .safety import excluded_cookie_domain as _is_excluded_cookie_domain
_SAME_SITE_MAP = {
    "no_restriction": "None",
    "none": "None",
    "lax": "Lax",
    "strict": "Strict",
}


def _sanitize_cookie_item(raw):
    if not isinstance(raw, dict):
        return None
    name = raw.get("name")
    value = raw.get("value")
    domain = raw.get("domain")
    if not isinstance(name, str) or not name or not isinstance(value, str) or not isinstance(domain, str) or not domain:
        return None
    if _is_excluded_cookie_domain(domain):
        return None
    if any(type(raw[k]) is not bool for k in ("secure", "httpOnly") if k in raw):
        return None
    if len(name) > 512 or len(value) > 8192 or len(domain) > 512:
        return None
    path = raw.get("path") if isinstance(raw.get("path"), str) and raw.get("path") else "/"
    item = {
        "name": name,
        "value": value,
        "domain": domain,
        "path": path[:512],
        "httpOnly": bool(raw.get("httpOnly", False)),
        "secure": bool(raw.get("secure", False)),
    }
    exp = raw.get("expires")
    if isinstance(exp, (int, float)) and not isinstance(exp, bool) and 0 < exp < 2**53:
        item["expires"] = float(exp)
    ss = str(raw.get("sameSite") or "").strip().lower()
    if ss in _SAME_SITE_MAP:
        mapped = _SAME_SITE_MAP[ss]
        if mapped == "None" and not item["secure"]:
            mapped = "Lax"
        item["sameSite"] = mapped
    return item


def _handle_browser_cookies_sync(directory: Path, request: dict) -> dict:
    phase = request.get("phase")
    profile_dir = Path(directory) / "browser-profile"
    target_path = profile_dir / COOKIE_SYNC_FILE
    meta_path = profile_dir / COOKIE_META_FILE
    clear_marker = profile_dir / COOKIE_CLEAR_MARKER

    if phase in ("cursor_set", "cursor_status"):
        if phase == "cursor_set" and type(request.get("enabled")) is not bool:
            raise ValueError("Invalid cursor setting")
        return cursor_state(profile_dir / "cursor_settings.json", request.get("enabled") if phase == "cursor_set" else None)
    with resource_lock(target_path):
        return _cookie_transaction(profile_dir, target_path, meta_path, phase, request)


def _cookie_transaction(profile_dir, target_path, meta_path, phase, request):

    if phase == "status":
        for p in (target_path, meta_path):
            try:
                if p.is_file():
                    meta = json.loads(p.read_text(encoding="utf-8"))
                    count = int(meta.get("count") or len(meta.get("cookies") or []))
                    if meta.get("status") in {"partial", "failed"}:
                        return {"hasSynced": count > 0, "count": count, "status": meta["status"], "syncedAt": meta.get("syncedAt")}
                    if count > 0:
                        return {
                            "hasSynced": True, "status": meta.get("status", "pending"),
                            "count": count,
                            "syncedAt": float(meta.get("syncedAt") or p.stat().st_mtime),
                        }
            except (OSError, ValueError):
                continue
        return {"hasSynced": False, "count": 0, "syncedAt": 0}

    if phase == "clear":
        clear_pending(profile_dir)
        return {"cleared": True, "pending": True, "count": 0, "syncedAt": 0}

    batch_id = request.get("batchId")
    if not isinstance(batch_id, str) or not _COOKIE_BATCH_RE.fullmatch(batch_id):
        raise ValueError("Invalid cookie sync batchId.")
    profile_dir.mkdir(parents=True, exist_ok=True)
    batch_file = profile_dir / f".cookies_batch_{batch_id}.jsonl"

    if phase == "begin":
        # Clean up stale temporary batches older than 10 minutes
        now = time.time()
        for stale in profile_dir.glob(".cookies_batch_*.jsonl"):
            try:
                if now - stale.stat().st_mtime > 600:
                    stale.unlink(missing_ok=True)
            except OSError:
                pass
        batch_file.touch(exist_ok=False)
        return {"phase": "begin", "batchId": batch_id}

    if phase == "chunk":
        raw_cookies = request.get("cookies")
        if not isinstance(raw_cookies, list) or len(raw_cookies) > 80:
            raise ValueError("Invalid cookies chunk.")
        if not batch_file.is_file():
            raise ValueError("Cookie sync batch not initialized.")
        lines = []
        for raw in raw_cookies:
            cleaned = _sanitize_cookie_item(raw)
            if cleaned is not None:
                lines.append(json.dumps(cleaned, ensure_ascii=False))
        if lines:
            with batch_file.open("a", encoding="utf-8") as fh:
                fh.write("\n".join(lines) + "\n")
        return {"phase": "chunk", "accepted": len(lines)}

    if phase == "commit":
        if not batch_file.is_file():
            raise ValueError("Cookie sync batch not initialized.")
        cookies = []
        if batch_file.stat().st_size > 48 * 1024 * 1024:
            batch_file.unlink()
            raise ValueError("Cookie batch too large")
        with batch_file.open(encoding="utf-8") as source:
            for line in source:
                if line.strip():
                    item = _sanitize_cookie_item(json.loads(line))
                    if item is not None:
                        cookies.append(item)
                if len(cookies) >= 12000:
                    break
        synced_at = time.time()
        payload = {"version": 1, "syncedAt": synced_at, "count": len(cookies), "cookies": cookies}
        try:
            publish_cookies(profile_dir, payload)
        finally:
            batch_file.unlink(missing_ok=True)
        return {"phase": "commit", "count": len(cookies), "syncedAt": synced_at}

    raise ValueError("Unsupported cookie sync phase.")


def health(directory):
    try:
        runtime = read_json(directory / "runtime.json", {})
    except (ValueError, RecursionError):
        return None, {}
    if (not isinstance(runtime, dict) or type(runtime.get("port")) is not int
            or not 1 <= runtime["port"] <= 65535 or not isinstance(runtime.get("origin"), str)
            or not isinstance(runtime.get("nonce"), str) or not runtime["nonce"]):
        return None, {}
    connection = http.client.HTTPConnection("127.0.0.1", runtime["port"], timeout=1.25)
    try:
        connection.request("GET", "/healthz", headers={"X-Gemini-Bridge-Check": runtime["nonce"]})
        reply = connection.getresponse()
        if (reply.status == 200 and reply.read(16) == b"ready\n"
            and reply.getheader("X-Gemini-Bridge-Enforcement") == "v1"
            and reply.getheader("X-Gemini-Bridge-Catalog") == runtime["origin"]):
            return runtime["origin"], {"port": runtime["port"], "version": __version__,
                                       "origin": runtime["origin"]}
    except (OSError, ValueError, http.client.HTTPException):
        pass
    finally:
        connection.close()
    return None, {}


def is_tailscale_origin(origin: str) -> bool:
    try:
        host = (urlparse(str(origin or "").strip()).hostname or "").lower()
    except ValueError:
        return False
    return host.endswith(".ts.net") and len(host) > len(".ts.net")


def _find_tailscale_bin() -> str | None:
    found = shutil.which("tailscale")
    if found:
        return found
    if sys.platform == "win32":
        for cand in (
            r"C:\Program Files\Tailscale\tailscale.exe",
            r"C:\Program Files (x86)\Tailscale\tailscale.exe",
        ):
            if Path(cand).is_file():
                return cand
    return None


def refresh_tailscale_tunnel(directory) -> dict:
    try:
        with state_lock(directory / "tunnel-refresh"):
            return _refresh_tunnel(directory)
    except StateBusy as exc:
        raise Problem("tunnel_busy", "隧道正在刷新，请稍后重试。") from exc


def _refresh_tunnel(directory):
    runtime = read_json(directory / "runtime.json", {})
    if not isinstance(runtime, dict):
        raise ValueError("Invalid runtime metadata.")
    origin = str(runtime.get("origin") or "").strip()
    try:
        port = int(runtime.get("port") or 0)
    except (TypeError, ValueError):
        port = 0
    if not is_tailscale_origin(origin) or not (1 <= port <= 65535):
        raise Problem("not_tailscale", "当前未使用 Tailscale 固定域名，请手动重启本机启动脚本或检查隧道。")
    ts_bin = _find_tailscale_bin()
    if not ts_bin:
        raise Problem("tailscale_missing", "未检测到 tailscale 命令行程序，请在系统托盘中断开并重连 Tailscale。")

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
    steps = (
        ([ts_bin, "down"], 12, False),
        ([ts_bin, "up", "--timeout=15s"], 22, True),
        ([ts_bin, "funnel", "--bg", str(port)], 15, True),
    )
    disconnected = False
    for argv, timeout_sec, strict in steps:
        recovery = ("已断开 Tailscale，重连失败。请在系统托盘重新连接后再刷新公网隧道。"
                    if disconnected else "请在系统托盘检查 Tailscale 连接后重试。")
        try:
            proc = subprocess.run(
                argv,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout_sec,
                creationflags=creationflags,
                check=False,
            )
        except subprocess.TimeoutExpired:
            if strict:
                raise Problem("tunnel_refresh_timeout", f"执行 {' '.join(argv[1:])} 超时。{recovery}")
            continue
        except OSError:
            raise Problem("tunnel_refresh_failed", f"无法调用 Tailscale。{recovery}")
        if proc.returncode == 0:
            disconnected = argv[1] == "down"
        if strict and proc.returncode != 0:
            raise Problem("tunnel_refresh_failed", f"Tailscale {argv[1]} 失败（exit={proc.returncode}）。{recovery}")

    return {
        "refreshed": True,
        "provider": "tailscale",
        "origin": origin,
        "port": port,
        "message": "Tailscale Funnel 公网隧道已重连刷新",
    }


def _ticket_capabilities(directory, caps):
    caps = dict(caps)
    dynamic = caps.get("sessionTicketsToggle") is True
    disabled = session_tickets_disabled(directory, default=caps.get("sessionTicketsDefaultDisabled"))
    for key in ("sessionTickets", "sessionModes"):
        caps[key] = not disabled and (dynamic or caps.get(key) is True)
    caps["sessionTicketsToggle"] = dynamic
    return caps, disabled


def _pick_folder_dialog(initial_path: str = "") -> dict:
    if not desktop_available():
        return {"picked": False, "path": "", "unsupported": True}
    if sys.platform != "win32":
        return {"picked": False, "path": "", "unsupported": True}
    init = str(initial_path or "").strip()
    ps_script = (
        "Add-Type -AssemblyName System.Windows.Forms; "
        "$owner = New-Object System.Windows.Forms.Form; "
        "$owner.TopMost = $true; $owner.StartPosition = 'CenterScreen'; "
        "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog; "
        "$dlg.Description = '选择 Gemini Bridge 记忆库保存文件夹'; "
        "$dlg.ShowNewFolderButton = $true; "
        "if ($env:GB_PICK_INIT -and (Test-Path -LiteralPath $env:GB_PICK_INIT)) { $dlg.SelectedPath = $env:GB_PICK_INIT }; "
        "$res = $dlg.ShowDialog($owner); "
        "$owner.Dispose(); "
        "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output $dlg.SelectedPath }"
    )
    env = dict(os.environ)
    if init:
        env["GB_PICK_INIT"] = init
    else:
        env.pop("GB_PICK_INIT", None)
    try:
        proc = subprocess.run(
            ["powershell.exe", "-NoProfile", "-STA", "-Command", ps_script],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
            env=env,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.TimeoutExpired):
        return {"picked": False, "path": ""}
    chosen = (proc.stdout or "").strip()
    if proc.returncode == 0 and chosen:
        return {"picked": True, "path": chosen}
    return {"picked": False, "path": ""}


def dashboard(directory, store, instance, service):
    tickets_disabled = False
    projects, registry, plugins = [], "ready", []
    capabilities = {}
    default_root = None
    try:
        data = (
            store.catalog(instance) if store else read_json(directory / "projects.json", {"projects": {}, "default": None})
        )
        raw_caps = dict(data.get("capabilities", {})) if store else {}
        raw_caps, tickets_disabled = _ticket_capabilities(directory, raw_caps)
        capabilities = dict(raw_caps, workspaceAdd=bool(data.get("workspaceEndpoint")),
                            workspaceRemove=bool(data.get("workspaceEndpoint")),
                            workspaceSetDefault=bool(data.get("workspaceEndpoint")),
                            pathReveal=bool(data.get("revealSupported")) and desktop_available(),
                            pathAttach=bool(data.get("revealSupported")),
                            preferencesToggle=True,
                            autoMemoryToggle=True,
                            openMemoryDir=desktop_available(),
                            pickMemoryDir=desktop_available() and sys.platform == "win32",
                            repoUpdate=True,
                            tunnelRefresh=is_tailscale_origin(service.get("origin", "")),
                            plusVersion=__plus_version__,
                            plusRepo=__plus_repo__) if store else {
                                "preferencesToggle": True,
                                "autoMemoryToggle": True,
                                "openMemoryDir": desktop_available(),
                                "pickMemoryDir": desktop_available() and sys.platform == "win32",
                            }
        plugins = data.get("plugins", []) if store else []
        for name, p in list(data["projects"].items())[:64]:
            is_def = name == data.get("default")
            if is_def:
                default_root = p["root"]
            projects.append(
                {
                    "id": name,
                    "path": p["root"],
                    "tasks": list(p["tasks"])[:32],
                    "isDefault": is_def,
                }
            )
    except (OSError, KeyError, TypeError, ValueError, AttributeError):
        projects, registry = [], "unavailable"
    if store:
        capabilities["ownerNoteScopes"] = True
    summary = store.dashboard(instance) if store else {
        "connections": [], "policies": [], "pendingCount": 0, "activeCalls": [], "lastToolCall": None,
    }
    if capabilities.get("command"):
        for row in summary["policies"]:
            row["policy"].setdefault("command", "ask")
            row["policy"].setdefault("commandAllowPrefixes", [])
    mem_info = get_memory_summary(directory, default_root=default_root)
    return {
        "stateRevision": {
            "queue": revision(directory / "subagent_queue.json"),
            "settings": revision(directory / "subagent_settings.json"),
            "cursor": revision(directory / "browser-profile" / "cursor_settings.json"),
            "cookies": revision(directory / "browser-profile" / COOKIE_META_FILE),
        },
        "service": {"state": "ready" if instance else "offline", **service},
        "projects": projects,
        "registry": registry,
        "enforcement": "active" if store else "not_installed",
        "mode": "local",
        "plugins": plugins,
        "capabilities": capabilities,
        "preferences": {
            "disableSessionTickets": tickets_disabled,
            "autoMemoryAnchor": mem_info["enabled"],
            "customMemoryDir": mem_info["customMemoryDir"],
        },
        "memoryInfo": mem_info,
        "ownerNotes": store.list_notes(10) if store else [],
        "chatSessions": store.list_chat_sessions(instance) if store and capabilities.get("sessionTickets") else [],
        **summary,
    }


def dispatch(request, directory=None):
    if not isinstance(request, dict) or type(request.get("v")) is not int or request["v"] != 1:
        return error("version", "Unsupported native protocol version.")
    fields = {
        "dashboard.get": set(),
        "projects.add": {"path"},
        "projects.remove": {"projectId"},
        "projects.set_default": {"projectId"},
        "path.reveal": {"path"},
        "path.read_attachment": {"path"},
        "repo.check_update": set(),
        "repo.apply_update": {"downloadUrl"},
        "tunnel.refresh": set(),
        "settings.set": set(),
        "memory.open_dir": set(),
        "memory.pick_dir": set(),
        "memory.list": set(),
        "memory.save": {"title", "content"},
        "memory.delete": {"id"},
        "memory.checkpoint_read": {"id"},
        "memory.checkpoint_delete": {"id"},
        "ui.desktop_alert": {"title", "message"},
        "ui.desktop_alert_clear": set(),
        "ui.desktop_alert_consume_focus": set(),
        "ui.alert_sound": set(),
        "ui.browser_cookies_sync": {"phase"},
        "subagent.list": set(),
        "subagent.enqueue": {"title", "instructions"},
        "subagent.claim": {"id"},
        "subagent.delete": {"id"},
        "subagent.clear_done": set(),
        "subagent.settings_get": set(),
        "subagent.settings_set": set(),
        "connections.revoke": {"connectionId", "confirmed"},
        "policy.save": {"projectId", "policy", "revision"},
        "approvals.list": set(),
        "approvals.decide": {"id", "decision"},
        "activity.list": {"cursor"},
        "calls.stop": {"id"},
        "notes.enqueue": {"text"},
        "notes.cancel": {"id"},
        "session.ticket": {"cid", "path"},
        "session.mode": {"cid", "path", "mode"},
    }
    op = request.get("op")
    if not isinstance(op, str) or op not in fields:
        return error("unsupported", "Unknown native operation.")
    if op == "activity.list":
        limits = {"sessionPath": 512, "connectionId": 256, "projectId": 128, "keyword": 256}
        for key in set(request) & limits.keys():
            value = request[key]
            if not isinstance(value, str) or len(value) > limits[key] or any(ord(c) < 32 for c in value):
                return error("invalid_request", "Invalid activity filter")
            fields[op].add(key)
        if "recordTotals" in request:
            fields[op].add("recordTotals")
    if op == "activity.list" and ("chatPath" in request or "since" in request):
        fields[op] |= {"chatPath", "since"}
    if op == "path.reveal" and "projectId" in request:
        fields[op].add("projectId")
    if op == "path.read_attachment":
        fields[op] |= set(request) & {"projectId", "offset", "length"}
    if op == "repo.check_update":
        fields[op] |= set(request) & {"force"}
    if op == "repo.apply_update":
        fields[op] |= set(request) & {"targetVersion"}
    if op == "projects.add":
        fields[op] |= set(request) & {"name", "makeDefault"}
    if op == "notes.enqueue":
        fields[op] |= set(request) & {"mode", "cid", "from", "scope", "sessionPath"}
    if op == "session.ticket":
        fields[op] |= set(request) & {"draftToken", "lookupOnly"}
    if op == "ui.desktop_alert":
        fields[op] |= set(request) & {"level", "sound", "volume", "duration"}
    if op == "ui.desktop_alert_consume_focus":
        fields[op] |= set(request) & {"token"}
    if op == "ui.alert_sound":
        fields[op] |= set(request) & {"level", "volume"}
    if op == "ui.browser_cookies_sync":
        fields[op] |= set(request) & {"batchId", "cookies", "enabled"}
    if op == "subagent.list":
        fields[op] |= set(request) & {"status", "limit"}
    if op == "subagent.enqueue":
        fields[op] |= set(request) & {"targetModel", "fromModel", "workspace", "workspacePath"}
    if op == "subagent.settings_set":
        fields[op] |= set(request) & {"orchestratorEnabled", "delegateBrowser", "delegateHeavy", "revision"}
    if op == "settings.set":
        allowed_pref_keys = set(request) & {"disableSessionTickets", "autoMemoryAnchor", "customMemoryDir"}
        if not allowed_pref_keys:
            return error("invalid_request", "Missing preference field.")
        fields[op] |= allowed_pref_keys
    if op == "memory.open_dir":
        fields[op] |= set(request) & {"kind"}
    if op == "memory.pick_dir":
        fields[op] |= set(request) & {"initialPath"}
    if op == "memory.list":
        fields[op] |= set(request) & {"query", "project", "kind", "limit"}
    if op == "memory.save":
        fields[op] |= set(request) & {"kind", "project", "tags", "refs", "id"}
    if op == "memory.checkpoint_read":
        fields[op] |= set(request) & {"maxChars"}
    if op == "approvals.list" and "cursor" in request:
        fields[op] = {"cursor"}
    if request.keys() != fields[op] | {"v", "op"}:
        return error("invalid_request", "Unexpected or missing native message fields.")
    for key in fields[op]:
        value = request[key]
        if key in {"confirmed", "recordTotals", "force", "enabled", "makeDefault", "lookupOnly", "autoMemoryAnchor", "disableSessionTickets",
                   "orchestratorEnabled", "delegateBrowser", "delegateHeavy", "sound"}:
            valid = type(value) is bool
        elif key in {"limit", "maxChars", "offset", "length", "since"} or (key == "revision" and op == "policy.save"):
            valid = type(value) is int and 0 <= value < 2**53
        elif key in {"volume", "duration"}:
            valid = type(value) in (int, float) and 0 <= value <= 100000
        elif key == "policy":
            valid = isinstance(value, dict)
        elif key == "cookies":
            valid = isinstance(value, list) and all(isinstance(v, dict) for v in value)
        elif key in {"tags", "refs"}:
            valid = (key == "tags" and isinstance(value, str)) or (isinstance(value, list) and all(isinstance(v, str) for v in value))
        elif key == "cursor" or (key == "projectId" and op in {"path.reveal", "path.read_attachment"}):
            valid = value is None or isinstance(value, str)
        else:
            valid = isinstance(value, str)
        if not valid:
            return error("invalid_request", f"Invalid {key} type.")
    if op == "connections.revoke":
        if not re.fullmatch(r"link-[0-9a-f]{32}", request["connectionId"]):
            return error("invalid_request", "无效的连接身份。")
        if request["confirmed"] is not True:
            return error("confirmation_required", "请先确认吊销此连接。")
    if op in ("subagent.claim", "subagent.delete") and not request["id"].strip():
        return error("invalid_request", "Empty task id.")
    try:
        directory = directory if directory is not None else state_dir()
        instance, service = health(directory)
        path = directory / "control.sqlite3"
        store = Store(path, note_instance=instance, initialize=False) if instance and path.is_file() else None
        if op == "dashboard.get":
            data = dashboard(directory, store, instance, service)
        elif op == "settings.set":
            updates = {}
            migrated_files = 0
            old_mem = memory_dir(directory)
            old_ckpt = checkpoint_dir(directory)
            if "disableSessionTickets" in request:
                disable_val = request.get("disableSessionTickets")
                if type(disable_val) is not bool:
                    return error("invalid_request", "无效的设置值。")
                updates["disableSessionTickets"] = disable_val
            if "autoMemoryAnchor" in request:
                auto_val = request.get("autoMemoryAnchor")
                if type(auto_val) is not bool:
                    return error("invalid_request", "无效的自动防失忆设置值。")
                updates["autoMemoryAnchor"] = auto_val
            if "customMemoryDir" in request:
                raw_dir = request.get("customMemoryDir")
                if not isinstance(raw_dir, str):
                    return error("invalid_request", "记忆库路径必须是字符串。")
                cleaned_dir = raw_dir.strip()
                if cleaned_dir:
                    try:
                        validated = validate_custom_memory_dir(cleaned_dir)
                        validated.mkdir(parents=True, exist_ok=True)
                    except (ValueError, OSError) as exc:
                        return error("invalid_request", str(exc))
                    updates["customMemoryDir"] = str(validated)
                else:
                    updates["customMemoryDir"] = ""
            try:
                if "customMemoryDir" in updates:
                    with resource_lock(directory / "memory-migration"):
                        custom = updates["customMemoryDir"]
                        migrated_files = migrate_memory_files(
                            memory_dir(directory), memory_dir(directory, custom=custom),
                            checkpoint_dir(directory), checkpoint_dir(directory, custom=custom),
                            commit=lambda: write_preferences(updates, directory),
                        )
                    sync_memory_markdown_mirror(directory)
                else:
                    write_preferences(updates, directory)
            except StateBusy:
                return error("busy", "设置正在保存，请稍后重试。")
            eff_disable = session_tickets_disabled(directory)
            requires_restart = bool(
                "disableSessionTickets" in updates
                and store
                and store.catalog(instance).get("capabilities", {}).get("sessionTicketsToggle") is not True
            )
            mem_info = get_memory_summary(directory)
            data = {
                "disableSessionTickets": eff_disable,
                "sessionTickets": not eff_disable,
                "autoMemoryAnchor": mem_info["enabled"],
                "customMemoryDir": mem_info["customMemoryDir"],
                "memoryInfo": mem_info,
                "migratedFiles": migrated_files,
                "requiresRestart": requires_restart,
                "serviceOffline": store is None,
            }
        elif op == "memory.open_dir":
            kind = str(request.get("kind") or "memory").strip().lower()
            if kind not in ("memory", "checkpoints"):
                return error("invalid_request", "不支持的目录类型。")
            if kind == "memory":
                sync_memory_markdown_mirror(directory)
                target_dir = memory_dir(directory).resolve()
            else:
                target_dir = checkpoint_dir(directory).resolve()
            target_dir.mkdir(parents=True, exist_ok=True)
            data = show_target({"path": str(target_dir), "kind": "dir"})
        elif op == "memory.pick_dir":
            init_path = request.get("initialPath")
            if init_path is not None and not isinstance(init_path, str):
                return error("invalid_request", "无效的初始目录参数。")
            data = _pick_folder_dialog(init_path or str(memory_dir(directory)))
        elif op == "memory.list":
            q_val = request.get("query", "")
            proj_val = request.get("project", "")
            kind_val = request.get("kind", "")
            limit_val = request.get("limit", 200)
            if (
                not isinstance(q_val, str)
                or not isinstance(proj_val, str)
                or not isinstance(kind_val, str)
                or isinstance(limit_val, bool)
                or not isinstance(limit_val, int)
            ):
                return error("invalid_request", "无效的记忆查询参数。")
            data = list_memory_vault(directory, query=q_val, project=proj_val, kind=kind_val, limit=limit_val)
        elif op == "memory.save":
            title_val = request.get("title")
            content_val = request.get("content")
            kind_val = request.get("kind", "pin")
            proj_val = request.get("project", "global")
            tags_val = request.get("tags", "")
            refs_val = request.get("refs", [])
            id_val = request.get("id", "")
            if (
                not isinstance(title_val, str)
                or not isinstance(content_val, str)
                or not isinstance(kind_val, str)
                or not isinstance(proj_val, str)
                or not isinstance(tags_val, (str, list))
                or not isinstance(refs_val, list)
                or not isinstance(id_val, str)
            ):
                return error("invalid_request", "无效的记忆保存参数。")
            try:
                data = save_memory_vault_item(
                    directory,
                    title=title_val,
                    content=content_val,
                    kind=kind_val,
                    project_display=proj_val,
                    tags=tags_val,
                    refs=refs_val,
                    memory_id=id_val,
                )
            except ValueError as exc:
                return error("invalid_request", str(exc))
        elif op == "memory.delete":
            mid = request.get("id")
            if not isinstance(mid, str) or not mid.strip():
                return error("invalid_request", "无效的记忆 ID。")
            data = delete_memory_vault_item(directory, mid)
        elif op == "memory.checkpoint_read":
            cid = request.get("id")
            max_c = request.get("maxChars", 8000)
            if not isinstance(cid, str) or not cid.strip() or isinstance(max_c, bool) or not isinstance(max_c, int):
                return error("invalid_request", "无效的检查点查询参数。")
            try:
                data = read_checkpoint_vault_item(directory, cid, max_chars=max_c)
            except ValueError as exc:
                return error("invalid_request", str(exc))
        elif op == "memory.checkpoint_delete":
            cid = request.get("id")
            if not isinstance(cid, str) or not cid.strip():
                return error("invalid_request", "无效的检查点 ID。")
            data = delete_checkpoint_vault_item(directory, cid)
        elif op == "ui.desktop_alert":
            title_val = request.get("title")
            msg_val = request.get("message")
            level_val = request.get("level", "normal")
            sound_val = request.get("sound", False)
            vol_val = request.get("volume", 80)
            dur_val = request.get("duration", 12)
            if (
                not isinstance(title_val, str)
                or not isinstance(msg_val, str)
                or level_val not in ("normal", "high")
                or type(sound_val) is not bool
                or isinstance(vol_val, bool)
                or not isinstance(vol_val, (int, float))
                or not (0 <= float(vol_val) <= 100)
                or type(dur_val) is not int
            ):
                return error("invalid_request", "无效的桌面弹窗参数。")
            data = trigger_desktop_alert(
                directory,
                title=title_val,
                message=msg_val,
                level=level_val,
                sound=sound_val,
                volume=float(vol_val),
                duration=dur_val,
            )
        elif op == "ui.desktop_alert_clear":
            data = clear_desktop_alert(directory)
        elif op == "ui.desktop_alert_consume_focus":
            tok_val = request.get("token", "")
            if not isinstance(tok_val, str):
                return error("invalid_request", "无效的焦点查询参数。")
            data = consume_focus_request(directory, expected_token=tok_val)
        elif op == "ui.alert_sound":
            level_val = request.get("level", "normal")
            vol_val = request.get("volume", 80)
            if (
                level_val not in ("normal", "high")
                or isinstance(vol_val, bool)
                or not isinstance(vol_val, (int, float))
                or not (0 <= float(vol_val) <= 100)
            ):
                return error("invalid_request", "无效的提示音参数。")
            data = play_native_chime(level_val, volume=float(vol_val))
        elif op == "ui.browser_cookies_sync":
            data = _handle_browser_cookies_sync(directory, request)
        elif op == "subagent.list":
            data = subagent_list_tasks(
                directory,
                status=str(request.get("status") or ""),
                limit=request.get("limit", 25),
            )
            data["settings"] = get_subagent_settings(directory)
        elif op == "subagent.settings_get":
            data = {"settings": get_subagent_settings(directory)}
        elif op == "subagent.settings_set":
            updates = {
                k: request[k]
                for k in ("orchestratorEnabled", "delegateBrowser", "delegateHeavy", "revision")
                if k in request
            }
            data = {"settings": set_subagent_settings(directory, updates)}
        elif op == "subagent.enqueue":
            try:
                data = subagent_enqueue_task(
                    directory,
                    title=str(request.get("title") or ""),
                    instructions=str(request.get("instructions") or ""),
                    target_model=str(request.get("targetModel") or "helium"),
                    from_model=str(request.get("fromModel") or "neon"),
                    workspace=str(request.get("workspace") or ""),
                    workspace_path=str(request.get("workspacePath") or ""),
                )
            except ValueError as exc:
                return error("invalid_request", str(exc))
        elif op == "subagent.claim":
            data = subagent_claim_task(directory, task_id=str(request.get("id") or ""))
        elif op == "subagent.delete":
            data = subagent_delete_task(directory, str(request.get("id") or ""))
        elif op == "subagent.clear_done":
            data = subagent_clear_finished_tasks(directory)
        elif not store:
            return error("unavailable", "本机权限服务未就绪。")
        elif op == "session.ticket":
            if not _ticket_capabilities(directory, store.catalog(instance).get("capabilities", {}))[0]["sessionTickets"]:
                return error("unavailable", "当前已关闭会话编号或本机助手不支持。")
            lookup = request.get("lookupOnly", False)
            if type(lookup) is not bool:
                return error("invalid_request", "无效的查询参数。")
            data = store.chat_ticket(instance, request["cid"], request["path"], request.get("draftToken"),
                                     lookup_only=lookup)
        elif op == "session.mode":
            if not _ticket_capabilities(directory, store.catalog(instance).get("capabilities", {}))[0]["sessionModes"]:
                return error("unavailable", "当前已关闭会话编号或本机助手不支持。")
            data = store.set_chat_mode(instance, request["cid"], request["path"], request["mode"])
        elif op == "notes.enqueue":
            data = {"note": store.enqueue_note(request["text"], cid=request.get("cid", "*"),
                                               mode=request.get("mode", "note"), sender=request.get("from", "owner"),
                                               session_path=request.get("sessionPath"), scope=request.get("scope"))}
        elif op == "notes.cancel":
            if not isinstance(request["id"], str):
                return error("invalid_request", "Expected a note ID.")
            data = {"note": store.cancel_note(request["id"])}
        elif op == "path.reveal":
            catalog = store.catalog(instance)
            if not catalog.get("revealSupported"):
                return error("unavailable", "请更新并启动本机助手。")
            target = native_workspace_request(catalog, {"op": op, "path": request["path"],
                                                        "projectId": request.get("projectId")})
            data = show_target(target)
        elif op == "path.read_attachment":
            catalog = store.catalog(instance)
            if not catalog.get("revealSupported"):
                return error("unavailable", "请更新并启动本机助手。")
            target = native_workspace_request(catalog, {"op": "path.reveal", "path": request["path"],
                                                        "projectId": request.get("projectId")})
            data = read_attachment_chunk(
                target,
                offset=request.get("offset", 0),
                length=request.get("length", MAX_ATTACHMENT_CHUNK_BYTES),
            )
        elif op == "repo.check_update":
            data = check_plus_update(directory, force=bool(request.get("force", False)))
        elif op == "repo.apply_update":
            try:
                data = apply_plus_update(
                    directory, request["downloadUrl"], target_version=str(request.get("targetVersion") or ""),
                )
            except RollbackError as exc:
                return error("rollback_failed", str(exc))
            except Exception as exc:
                return error("update_failed", f"更新失败（{type(exc).__name__}），请检查网络、更新包和文件占用。")
        elif op == "tunnel.refresh":
            data = refresh_tailscale_tunnel(directory)
        elif op == "projects.add":
            data = native_add(store.catalog(instance), request)
        elif op == "projects.remove":
            data = native_remove(store.catalog(instance), request)
        elif op == "projects.set_default":
            data = native_set_default(store.catalog(instance), request)
        elif op == "connections.revoke":
            from .owner_auth import OwnerAuth
            owner = directory / "owner.sqlite3"
            if not owner.is_file():
                return error("unavailable", "连接授权数据不可用。")
            data = store.revoke_connection(OwnerAuth(owner, instance, ""), request["connectionId"])
        elif op == "policy.save":
            catalog = store.catalog(instance)
            data = store.save(
                request["projectId"], request["policy"], request["revision"], catalog["projects"],
                {item["permissionKey"] for item in catalog.get("plugins", [])},
                commands=bool(catalog.get("capabilities", {}).get("command")),
            )
        elif op == "calls.stop":
            data = store.stop_call(instance, request["id"])
        elif op == "approvals.list":
            data = store.approvals(request.get("cursor"))
        elif op == "approvals.decide":
            data = store.decide(request["id"], request["decision"], instance=instance)
        else:
            data = store.activity(request["cursor"], request.get("chatPath"), request.get("since"),
                                  session_path=request.get("sessionPath", ""), connection_id=request.get("connectionId", ""),
                                  project_id=request.get("projectId", ""), keyword=request.get("keyword", ""),
                                  record_totals=request.get("recordTotals", False))
        return {"v": 1, "ok": True, "data": data}
    except (Problem, WorkspaceError, RevealError) as exc:
        return error(exc.code, str(exc))
    except (TypeError, ValueError, KeyError, RecursionError, OverflowError):
        return error("invalid_request", "Invalid control data.")
    except (OSError, sqlite3.Error):
        return error("unavailable", "无法访问本机权限数据。")


def error(code, message):
    return {"v": 1, "ok": False, "error": {"code": code, "message": message}}


def send(out, reply):
    payload = json.dumps(reply, ensure_ascii=False).encode("utf-8")
    if len(payload) > MAX_REPLY:
        payload = json.dumps(error("too_large", "Dashboard payload exceeded its limit.")).encode()
    frame = memoryview(struct.pack("=I", len(payload)) + payload)
    while frame:
        written = out.write(frame)
        if not written:
            raise BrokenPipeError()
        frame = frame[written:]
    out.flush()


def serve_frames(source, out):
    try:
        _serve_frames(source, out)
    except OSError:
        return
    except ValueError:
        if not (getattr(source, "closed", False) or getattr(out, "closed", False)):
            raise


def _read_frame_bytes(source, size):
    data = bytearray()
    while len(data) < size:
        chunk = source.read(size - len(data))
        if not chunk:
            break
        data.extend(chunk)
    return data


def _serve_frames(source, out):
    while header := _read_frame_bytes(source, 4):
        if len(header) != 4:
            return
        length = struct.unpack("=I", header)[0]
        if not 0 < length <= MAX_REQUEST:
            send(out, error("bad_length", "Invalid native message size."))
            return
        message = _read_frame_bytes(source, length)
        if len(message) != length:
            return
        try:
            request = json.loads(message)
        except (ValueError, RecursionError):
            send(out, error("invalid_json", "Expected a JSON object."))
            continue
        send(out, dispatch(request))


def main():
    if sys.platform == "win32":
        import msvcrt
        import os
        for stream in (sys.stdin, sys.stdout):
            msvcrt.setmode(stream.fileno(), os.O_BINARY)
    serve_frames(sys.stdin.buffer, sys.stdout.buffer)


if __name__ == "__main__":
    main()
