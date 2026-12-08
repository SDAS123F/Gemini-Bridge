"""Whole-machine ephemeral HTTPS file transfer bridge between cloud Task sandboxes / mobile and local PC."""
from __future__ import annotations

import hashlib
import os
import secrets
import shlex
import stat
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import quote

from starlette.responses import JSONResponse, PlainTextResponse, StreamingResponse

from .ops_engine import assert_mutable_path
from .search_engine import is_blocked_path, normalize_input_path

MAX_MACHINE_UPLOAD_BYTES = 256 * 1024 * 1024  # 256 MiB
CHUNK_SIZE = 1024 * 1024


class _PayloadTooLarge(Exception):
    pass


class MachineTransferStore:
    """线程安全的 256-bit 短效加密票据池（支持过期自动清理与使用次数限制）。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._downloads: dict[str, dict] = {}
        self._uploads: dict[str, dict] = {}

    def _purge_locked(self, now: float) -> None:
        for bucket in (self._downloads, self._uploads):
            stale = [k for k, v in bucket.items() if v["expires_at"] <= now or v["remaining_uses"] <= 0]
            for k in stale:
                bucket.pop(k, None)

    def purge_expired(self) -> None:
        with self._lock:
            self._purge_locked(time.time())

    def issue_download(
        self,
        raw_path: str,
        *,
        ttl_seconds: int = 600,
        max_uses: int = 2,
        blocked_roots: tuple[Path, ...] = (),
    ) -> dict:
        target = normalize_input_path(raw_path).resolve()
        if is_blocked_path(target, blocked_roots):
            raise PermissionError("Refused: cannot expose Gemini Bridge internal state directory.")
        if not target.is_file():
            raise FileNotFoundError(f"File not found: {target}")
        st = target.stat()
        if not stat.S_ISREG(st.st_mode):
            raise ValueError("Only regular files may be downloaded.")

        ttl = max(30, min(int(ttl_seconds), 3600))
        uses = max(1, min(int(max_uses), 5))
        token = secrets.token_urlsafe(32)
        now = time.time()
        entry = {
            "path": str(target),
            "name": target.name,
            "size": st.st_size,
            "expires_at": now + ttl,
            "remaining_uses": uses,
        }
        with self._lock:
            self._purge_locked(now)
            self._downloads[token] = entry
        return {"ticket": token, **entry, "ttl_seconds": ttl}

    def consume_download(self, ticket: str) -> dict | None:
        now = time.time()
        with self._lock:
            self._purge_locked(now)
            entry = self._downloads.get(ticket)
            if not entry:
                return None
            entry["remaining_uses"] -= 1
            snap = dict(entry)
            if entry["remaining_uses"] <= 0:
                self._downloads.pop(ticket, None)
            return snap

    def issue_upload(
        self,
        raw_path: str,
        *,
        overwrite: bool = False,
        ttl_seconds: int = 600,
        blocked_roots: tuple[Path, ...] = (),
    ) -> dict:
        target = assert_mutable_path(raw_path, blocked_roots, allow_nonexistent=True).resolve()
        if target.exists() and target.is_dir():
            raise ValueError(f"Target path is an existing directory: {target}")
        if target.exists() and not overwrite:
            raise FileExistsError(f"Target already exists (pass overwrite=true to replace): {target}")

        ttl = max(30, min(int(ttl_seconds), 3600))
        token = secrets.token_urlsafe(32)
        now = time.time()
        entry = {
            "path": str(target),
            "overwrite": bool(overwrite),
            "expires_at": now + ttl,
            "remaining_uses": 1,
        }
        with self._lock:
            self._purge_locked(now)
            self._uploads[token] = entry
        return {"ticket": token, **entry, "ttl_seconds": ttl}

    def consume_upload(self, ticket: str) -> dict | None:
        now = time.time()
        with self._lock:
            self._purge_locked(now)
            entry = self._uploads.pop(ticket, None)
            return dict(entry) if entry else None


def make_machine_download_handler(store: MachineTransferStore, blocked_roots: tuple[Path, ...] = ()):
    no_store = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}

    async def handle_download(request):
        if request.method != "GET":
            return PlainTextResponse("Method not allowed.", status_code=405, headers=no_store)
        info = store.consume_download(request.path_params["ticket"])
        if not info:
            return PlainTextResponse("Invalid or expired download URL.", status_code=404, headers=no_store)

        target = Path(info["path"]).resolve()
        if is_blocked_path(target, blocked_roots):
            return PlainTextResponse("Forbidden path.", status_code=403, headers=no_store)
        if not target.is_file():
            return PlainTextResponse("File no longer exists.", status_code=404, headers=no_store)

        fsize = target.stat().st_size
        encoded_name = quote(target.name)
        headers = {
            **no_store,
            "Content-Length": str(fsize),
            "Content-Disposition": f"attachment; filename*=UTF-8''{encoded_name}",
        }

        def file_iter():
            with target.open("rb") as fh:
                while chunk := fh.read(CHUNK_SIZE):
                    yield chunk

        return StreamingResponse(file_iter(), media_type="application/octet-stream", headers=headers)

    return handle_download


def make_machine_upload_handler(
    store: MachineTransferStore,
    blocked_roots: tuple[Path, ...] = (),
    max_upload_bytes: int = MAX_MACHINE_UPLOAD_BYTES,
):
    no_store = {"Cache-Control": "no-store"}

    async def handle_upload(request):
        info = store.consume_upload(request.path_params["ticket"])
        if not info:
            return PlainTextResponse("Invalid or expired upload URL.", status_code=404, headers=no_store)

        overwrite = bool(info["overwrite"])
        try:
            target = assert_mutable_path(info["path"], blocked_roots, allow_nonexistent=True).resolve()
            if target.exists() and not overwrite:
                return PlainTextResponse("Target already exists.", status_code=409, headers=no_store)
            target.parent.mkdir(parents=True, exist_ok=True)
        except PermissionError as exc:
            return PlainTextResponse(str(exc), status_code=403, headers=no_store)
        except Exception as exc:
            return PlainTextResponse(str(exc), status_code=400, headers=no_store)

        content_type = (request.headers.get("content-type") or "").lower()
        fd, temp_name = tempfile.mkstemp(prefix=".gb-machine-up-", dir=str(target.parent))
        total = 0
        hasher = hashlib.sha256()
        form = None
        try:
            with os.fdopen(fd, "wb") as output:
                if content_type.startswith("multipart/form-data"):
                    form = await request.form()
                    upload = next((v for v in form.values() if hasattr(v, "read")), None)
                    if upload is None:
                        return PlainTextResponse("No file field found in multipart form.", status_code=400, headers=no_store)
                    while chunk := await upload.read(CHUNK_SIZE):
                        total += len(chunk)
                        if total > max_upload_bytes:
                            raise _PayloadTooLarge()
                        hasher.update(chunk)
                        output.write(chunk)
                else:
                    async for chunk in request.stream():
                        total += len(chunk)
                        if total > max_upload_bytes:
                            raise _PayloadTooLarge()
                        hasher.update(chunk)
                        output.write(chunk)

            if target.exists() and not overwrite:
                return PlainTextResponse("Target already exists.", status_code=409, headers=no_store)
            os.replace(temp_name, target)
        except _PayloadTooLarge:
            return PlainTextResponse("Upload exceeds 256 MiB limit.", status_code=413, headers=no_store)
        except Exception as exc:
            return PlainTextResponse(f"Upload failed: {exc}", status_code=500, headers=no_store)
        finally:
            if form is not None:
                await form.close()
            try:
                Path(temp_name).unlink(missing_ok=True)
            except OSError:
                pass

        return JSONResponse(
            {"ok": True, "path": str(target), "bytes": total, "sha256": hasher.hexdigest()},
            headers=no_store,
        )

    return handle_upload


def format_download_item(origin: str, entry: dict) -> dict:
    url = f"{origin.rstrip('/')}/machine-download/{entry['ticket']}"
    return {
        "path": entry["path"],
        "name": entry["name"],
        "bytes": entry["size"],
        "download_url": url,
        "expires_in_seconds": entry["ttl_seconds"],
        "remaining_uses": entry["remaining_uses"],
        "example_curl": f'curl -fsSL -o {shlex.quote(entry["name"])} "{url}"',
    }


def format_upload_item(origin: str, entry: dict) -> dict:
    url = f"{origin.rstrip('/')}/machine-upload/{entry['ticket']}"
    return {
        "path": entry["path"],
        "overwrite": entry["overwrite"],
        "upload_url": url,
        "method": "PUT",
        "also_accepts": ["POST (raw body or multipart/form-data)"],
        "expires_in_seconds": entry["ttl_seconds"],
        "example_curl": f'curl -fsS -T "/path/in/sandbox" "{url}"',
    }
