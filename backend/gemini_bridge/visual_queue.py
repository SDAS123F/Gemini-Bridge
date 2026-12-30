"""Non-mutating image capture at the common MCP result boundary."""
from __future__ import annotations

import base64
import binascii
from contextvars import ContextVar
import hashlib
from pathlib import Path
import time
import tempfile
import os
import uuid

from .state_io import atomic_json, resource_lock, replace
from .visual_contract import (FORMATS, MAX_IMAGE_BYTES, MAX_ITEMS, capture_dir, checked_path,
                              cleanup, image_type, inspect_file, list_visual_items, load, proof,
                              queue_path, registry, save, leased, unlink_verified, group, clean_label, identity)

MAX_CALL_BYTES = 24 * 1024 * 1024
# Set before tool.run; asyncio.to_thread copies this context into the authorized reader.
image_source = ContextVar("visual_source", default=None)


def remember_image(path, original, transmitted):
    sink = image_source.get()
    if sink is not None:
        sink.update(path=path, original=hashlib.sha256(original).hexdigest(),
                    transmitted=hashlib.sha256(transmitted).hexdigest())


def _safe_existing_source(root, tool, source, data):
    if tool not in {"read_image", "machine_read_image"} or not source:
        return None
    try:
        if hashlib.sha256(data).hexdigest() != source["transmitted"]:
            return None
        path = checked_path(source["path"])
        if path.is_relative_to(root):
            return None
        item = inspect_file(path)
        if item["sha256"] == source["original"]:
            return item
    except (ValueError, OSError, KeyError):
        pass
    return None


def _stage(root, data, fmt):
    folder = capture_dir(root, create=True)
    path = folder / ("vq_" + uuid.uuid4().hex + "." + FORMATS[fmt])
    with tempfile.NamedTemporaryFile(dir=folder, prefix=".vq-", delete=False) as out:
        tmp = Path(out.name)
        try:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        except BaseException:
            out.close()
            tmp.unlink(missing_ok=True)
            raise
    reserved = False
    try:
        with path.open("xb"):
            reserved = True
        if capture_dir(root) != folder:
            raise ValueError("Capture directory moved")
        replace(tmp, path)
        return inspect_file(path)
    except BaseException:
        if reserved and tmp.exists() and checked_path(path).stat().st_size == 0:
            path.unlink()
        raise
    finally:
        tmp.unlink(missing_ok=True)


def _merge(items, new, digest):
    for old in items:
        if (group(old) != group(new) or old.get("sha256") != digest
                or old["managedCapture"] != new["managedCapture"]):
            continue
        if old["managedCapture"]:
            try:
                if list(old["fileIdentity"]) != identity(checked_path(old["path"]).stat()):
                    continue
            except (OSError, ValueError):
                continue
        elif Path(old["path"]) != Path(new["path"]) or old["fileIdentity"] != new["fileIdentity"]:
            continue
        items.remove(old)
        old.update(createdAt=new["createdAt"], count=min(old.get("count", 1) + 1, 2**53),
                   callId=new["callId"])
        items.insert(0, old)
        return old
    return None


def _publish(root, item):
    q = queue_path(root)
    registered = False
    try:
        with resource_lock(q):
            items = load(q)
            duplicate = _merge(items, item, item["sha256"])
            if duplicate:
                save(q, items)
                if item["managedCapture"]:
                    unlink_verified(checked_path(item["path"]), item["fileIdentity"], item["sha256"])
                return duplicate
            evicted = []
            if len(items) >= MAX_ITEMS:
                candidates = [x for x in reversed(items) if not leased(x)]
                victim = next((x for x in candidates if x["status"] == "attached"),
                              candidates[0] if candidates else None)
                if victim is None:
                    raise ValueError("All captures in use")
                items.remove(victim)
                evicted.append(victim)
            if item["managedCapture"]:
                ledger, owners = registry(root)
                owners[item["id"]] = proof(item)
                atomic_json(ledger, owners)
                registered = True
            items.insert(0, item)
            save(q, items)
    except Exception:
        if item["managedCapture"]:
            if registered:
                cleanup(root, [item])
            else:
                # This exclusively created file was never published or handed out.
                path = checked_path(item["path"])
                if path.parent == capture_dir(root):
                    unlink_verified(path, item["fileIdentity"], item["sha256"])
        raise
    cleanup(root, evicted)
    return item


def promote(root, cid, draft, permanent):
    q = queue_path(root)
    if not q.exists():
        return
    with resource_lock(q):
        items = load(q)
        matched = [i for i in items if i.get("connectionId") == cid and i.get("sessionPath") == draft]
        if matched:
            for item in matched:
                item["sessionPath"] = permanent
            save(q, items)


def capture_from_tool_result(state_dir, *, tool_name, result, authorized=None, connection_id="",
                             session_path=None, project_id="", source="", call_id="", tab_key=""):
    blocks = [x for x in getattr(result, "content", ()) if getattr(x, "type", None) == "image"]
    if not blocks or getattr(result, "isError", False):
        return []
    root = Path(state_dir).absolute()
    remaining = MAX_CALL_BYTES
    captured = []
    for block in blocks[:4]:
        raw = getattr(block, "data", "")
        mime = str(getattr(block, "mimeType", "")).lower()
        if mime == "image/jpg":
            mime = "image/jpeg"
        limit = min(remaining, MAX_IMAGE_BYTES)
        if (mime not in {"image/" + key for key in FORMATS} or not isinstance(raw, str)
                or not raw or len(raw) > 4 * ((limit + 2) // 3)):
            continue
        try:
            data = base64.b64decode(raw, validate=True)
            if len(data) > limit or base64.b64encode(data).decode("ascii") != raw:
                continue
            remaining -= len(data)
            fmt = image_type(data)
            if mime != "image/" + fmt:
                continue
        except (ValueError, binascii.Error):
            continue
        info = _safe_existing_source(root, tool_name, authorized, data) if len(blocks) == 1 else None
        managed = info is None
        kind = "original"
        if managed:
            kind = "optimized" if tool_name in {"read_image", "machine_read_image"} else "screenshot"
        elif tool_name.startswith(("web_", "browser_")):
            kind = "screenshot"
        item = dict(id="vq-" + uuid.uuid4().hex, tool=clean_label(tool_name), status="pending",
                    managedCapture=managed, createdAt=time.time(), connectionId=connection_id,
                    sessionPath=session_path, projectId=project_id or "", source=source or "",
                    callId=call_id or "", tabKey=tab_key or "", count=1, sourceKind=kind)
        if managed:
            # Avoid writing a fresh screenshot for every identical poll.
            q = queue_path(root)
            digest = hashlib.sha256(data).hexdigest()
            with resource_lock(q):
                items = load(q)
                duplicate = _merge(items, item, digest)
                if duplicate:
                    save(q, items)
                    captured.append(duplicate)
                    continue
            info = _stage(root, data, fmt)
        name = Path(info["path"]).name
        label = tool_name + (" 截图" if kind == "screenshot" else " 回传副本") if managed else name
        item.update(info, filename=clean_label(name, 160), label=clean_label(label))
        captured.append(_publish(root, item))
    return captured
