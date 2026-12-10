"""SDAS123F-Plus exclusive update checker and safe self-updater (strictly pinned to SDAS123F/Gemini-Bridge)."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

from . import __plus_repo__, __plus_version__
from .settings import read_json, write_json

PLUS_REPO_SLUG = __plus_repo__
LATEST_RELEASE_API = f"https://api.github.com/repos/{PLUS_REPO_SLUG}/releases/latest"
RELEASES_PAGE_URL = f"https://github.com/{PLUS_REPO_SLUG}/releases"
ALLOWED_DOWNLOAD_PREFIXES = (
    f"https://github.com/{PLUS_REPO_SLUG}/",
    f"https://api.github.com/repos/{PLUS_REPO_SLUG}/",
    "https://objects.githubusercontent.com/",
    "https://release-assets.githubusercontent.com/",
    "https://codeload.github.com/",
)
CACHE_TTL_SECONDS = 6 * 3600
MAX_UPDATE_ZIP_BYTES = 80 * 1024 * 1024


def parse_plus_version(raw: str | None) -> tuple[int, int, int, int, tuple]:
    """解析增强版版本号，确保 0.1.6-plus.2 > 0.1.6-plus.1 > 0.1.6 > 0.1.6-rc1。"""
    cleaned = str(raw or "").strip().lstrip("vV")
    m = re.match(r"^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?", cleaned)
    if not m:
        return (0, 0, 0, -9, ())
    major = int(m.group(1) or 0)
    minor = int(m.group(2) or 0)
    patch = int(m.group(3) or 0)
    suffix = (m.group(4) or "").strip()
    if not suffix:
        return (major, minor, patch, 0, ())
    parts = [int(p) if p.isdigit() else p.lower() for p in suffix.split(".") if p]
    if parts and parts[0] == "plus":
        # 增强版补丁（-plus.N）高于同名上游基础版本号
        return (major, minor, patch, 1, tuple(parts[1:]))
    # alpha / beta / rc 等常规预发布版本低于正式版本号
    return (major, minor, patch, -1, tuple(parts))


def compare_plus_versions(a: str | None, b: str | None) -> int:
    pa, pb = parse_plus_version(a), parse_plus_version(b)
    return 1 if pa > pb else (-1 if pa < pb else 0)


def _detect_proxy_url() -> str | None:
    for env_key in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        val = (os.environ.get(env_key) or "").strip()
        if val:
            return val
    if os.name == "nt":
        try:
            import winreg

            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
            ) as key:
                enabled, _ = winreg.QueryValueEx(key, "ProxyEnable")
                server, _ = winreg.QueryValueEx(key, "ProxyServer")
                if int(enabled) == 1 and isinstance(server, str) and server.strip():
                    srv = server.strip()
                    if "=" in srv:
                        for seg in srv.split(";"):
                            if seg.lower().startswith(("https=", "http=")):
                                srv = seg.split("=", 1)[1].strip()
                                break
                    return srv if "://" in srv else f"http://{srv}"
        except OSError:
            pass
    return None


def _build_opener() -> urllib.request.OpenerDirector:
    proxy = _detect_proxy_url()
    if proxy and not proxy.lower().startswith("socks"):
        return urllib.request.build_opener(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    return urllib.request.build_opener()


def _fetch_latest_release_json() -> dict:
    req = urllib.request.Request(
        LATEST_RELEASE_API,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "Gemini-Bridge-Plus-Updater/1.0",
        },
    )
    with _build_opener().open(req, timeout=12) as resp:
        return json.loads(resp.read(2 * 1024 * 1024).decode("utf-8"))


def _download_bytes(url: str, dest_file: Path) -> None:
    if not any(url.startswith(prefix) for prefix in ALLOWED_DOWNLOAD_PREFIXES):
        raise ValueError("更新下载地址不在 SDAS123F/Gemini-Bridge 官方白名单内，已拒绝下载。")
    req = urllib.request.Request(url, headers={"User-Agent": "Gemini-Bridge-Plus-Updater/1.0"})
    total = 0
    with _build_opener().open(req, timeout=45) as resp, dest_file.open("wb") as out:
        while True:
            chunk = resp.read(65536)
            if not chunk:
                break
            total += len(chunk)
            if total > MAX_UPDATE_ZIP_BYTES:
                raise ValueError("更新包体积异常超过 80 MiB 上限，已中止下载。")
            out.write(chunk)


def _installed_plus_version(directory: Path) -> str:
    state_meta = read_json(directory / "plus-version.json", {})
    recorded = str(state_meta.get("version") or "").strip()
    if recorded and compare_plus_versions(recorded, __plus_version__) > 0:
        return recorded
    return __plus_version__


def check_plus_update(directory: Path, *, force: bool = False, fetcher=None) -> dict:
    """检查 SDAS123F/Gemini-Bridge 增强版最新发布（绝不请求原版 Sword-New-New）。"""
    current_ver = _installed_plus_version(directory)
    cache_path = directory / "update-cache.json"
    now = time.time()

    if not force:
        cached = read_json(cache_path, {})
        checked_at = float(cached.get("checkedAt") or 0)
        if cached.get("repoSlug") == PLUS_REPO_SLUG and (now - checked_at) < CACHE_TTL_SECONDS:
            latest_ver = str(cached.get("latestVersion") or "").strip()
            return {
                **cached,
                "currentVersion": current_ver,
                "hasUpdate": bool(latest_ver and compare_plus_versions(latest_ver, current_ver) > 0),
                "fromCache": True,
            }

    try:
        release = (fetcher or _fetch_latest_release_json)()
    except (OSError, urllib.error.URLError, TimeoutError, ValueError) as exc:
        return {
            "ok": False,
            "edition": "SDAS123F-Plus",
            "editionLabel": "SDAS123F 增强版（非原版）",
            "repoSlug": PLUS_REPO_SLUG,
            "currentVersion": current_ver,
            "hasUpdate": False,
            "error": f"检查 SDAS123F 增强版更新失败：{exc}",
        }

    html_url = str(release.get("html_url") or "")
    if html_url and not html_url.startswith(f"https://github.com/{PLUS_REPO_SLUG}/"):
        raise ValueError("Release source mismatch: refused non-SDAS123F repository.")

    tag = str(release.get("tag_name") or "").strip()
    latest_ver = tag.lstrip("vV")
    assets = release.get("assets") if isinstance(release.get("assets"), list) else []
    zip_asset = next(
        (
            a
            for a in assets
            if isinstance(a, dict)
            and str(a.get("name") or "").lower().endswith(".zip")
            and str(a.get("browser_download_url") or "").startswith("https://")
        ),
        None,
    )
    download_url = str(
        (zip_asset or {}).get("browser_download_url")
        or release.get("zipball_url")
        or f"https://github.com/{PLUS_REPO_SLUG}/archive/refs/tags/{tag}.zip"
    )
    payload = {
        "ok": True,
        "edition": "SDAS123F-Plus",
        "editionLabel": "SDAS123F 增强版（非 Sword-New-New 原版）",
        "repoSlug": PLUS_REPO_SLUG,
        "currentVersion": current_ver,
        "latestTag": tag,
        "latestVersion": latest_ver,
        "hasUpdate": bool(latest_ver and compare_plus_versions(latest_ver, current_ver) > 0),
        "releaseName": str(release.get("name") or tag),
        "releaseUrl": html_url or RELEASES_PAGE_URL,
        "downloadUrl": download_url,
        "assetName": str((zip_asset or {}).get("name") or f"{tag}.zip"),
        "publishedAt": str(release.get("published_at") or ""),
        "notes": str(release.get("body") or "")[:1200],
        "checkedAt": now,
    }
    try:
        write_json(cache_path, payload)
    except OSError:
        pass
    return payload


def _safe_extract_zip(zip_path: Path, dest_dir: Path) -> None:
    dest_resolved = dest_dir.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.infolist():
            target = (dest_resolved / member.filename).resolve()
            if target != dest_resolved and not target.is_relative_to(dest_resolved):
                raise ValueError(f"Unsafe zip entry path: {member.filename}")
        zf.extractall(dest_resolved)


def _locate_payload_roots(unpacked_dir: Path) -> tuple[Path, Path | None]:
    """兼容整合包（source + extension-chromium）与 GitHub 源码包两种目录结构。"""
    candidates = [unpacked_dir] + [p for p in unpacked_dir.iterdir() if p.is_dir()]
    for cand in candidates:
        if (cand / "source" / "backend").is_dir():
            ext_dir = cand / "extension-chromium"
            return cand / "source", (ext_dir if ext_dir.is_dir() else None)
        if (cand / "backend").is_dir() and (cand / "plugins").is_dir():
            ext_dir = cand / "dist" / "chromium"
            if not ext_dir.is_dir() and (cand / "extension" / "build.mjs").is_file():
                node = shutil.which("node")
                if node:
                    subprocess.run(
                        [node, "extension/build.mjs", "--target=chromium"],
                        cwd=str(cand),
                        check=True,
                        timeout=45,
                        stdout=subprocess.DEVNULL,
                        stderr=subprocess.DEVNULL,
                    )
            return cand, (ext_dir if ext_dir.is_dir() else None)
    raise ValueError("更新包结构异常，未找到 backend/plugins 代码目录。")


def _copy_tree_overlay(src_dir: Path, dst_dir: Path) -> int:
    copied = 0
    for root, dirs, files in os.walk(src_dir):
        dirs[:] = [d for d in dirs if d not in {"__pycache__", ".git", "node_modules"}]
        rel = Path(root).relative_to(src_dir)
        out_dir = dst_dir / rel
        out_dir.mkdir(parents=True, exist_ok=True)
        for fn in files:
            if fn.endswith(".pyc"):
                continue
            shutil.copy2(Path(root) / fn, out_dir / fn)
            copied += 1
    return copied


def apply_plus_update(
    directory: Path,
    download_url: str,
    *,
    target_version: str = "",
    source_root: Path | None = None,
    ext_dest: Path | None = None,
    downloader=None,
) -> dict:
    """下载并增量更新 SDAS123F 增强版源码与扩展（保留用户脚本、数据库、记忆库与凭据）。"""
    clean_url = str(download_url or "").strip()
    if not any(clean_url.startswith(prefix) for prefix in ALLOWED_DOWNLOAD_PREFIXES):
        raise ValueError("更新下载地址不在 SDAS123F/Gemini-Bridge 官方白名单内，已拒绝执行。")

    resolved_source = source_root or Path(__file__).resolve().parents[2]
    resolved_ext = ext_dest if ext_dest is not None else (directory / "extension-chromium")

    updates_dir = directory / "updates"
    updates_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(dir=str(updates_dir)) as tmp:
        tmp_dir = Path(tmp)
        zip_file = tmp_dir / "release.zip"
        (downloader or _download_bytes)(clean_url, zip_file)
        unpack_dir = tmp_dir / "unpacked"
        unpack_dir.mkdir()
        _safe_extract_zip(zip_file, unpack_dir)

        src_payload, ext_payload = _locate_payload_roots(unpack_dir)
        files_copied = 0
        for sub in ("backend", "plugins", "extension", "docs"):
            s_sub = src_payload / sub
            if s_sub.is_dir():
                files_copied += _copy_tree_overlay(s_sub, resolved_source / sub)

        ext_updated = False
        if ext_payload is not None and ext_payload.is_dir():
            resolved_ext.mkdir(parents=True, exist_ok=True)
            _copy_tree_overlay(ext_payload, resolved_ext)
            ext_updated = True

    clean_ver = str(target_version or "").strip().lstrip("vV")
    if clean_ver:
        write_json(directory / "plus-version.json", {"version": clean_ver, "repoSlug": PLUS_REPO_SLUG, "updatedAt": time.time()})
        cached = read_json(directory / "update-cache.json", {})
        if cached:
            cached["currentVersion"] = clean_ver
            cached["hasUpdate"] = compare_plus_versions(str(cached.get("latestVersion") or ""), clean_ver) > 0
            write_json(directory / "update-cache.json", cached)

    return {
        "ok": True,
        "updated": True,
        "editionLabel": "SDAS123F 增强版（非 Sword-New-New 原版）",
        "version": clean_ver or __plus_version__,
        "filesUpdated": files_copied,
        "extensionUpdated": ext_updated,
        "reloadExtension": ext_updated,
        "restartNeeded": True,
        "sourceRoot": str(resolved_source),
        "extensionDir": str(resolved_ext),
    }
