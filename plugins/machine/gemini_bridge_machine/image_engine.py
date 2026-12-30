"""Whole-machine smart image loader: auto-optimize for web MCP limits + Windows offline OCR backup."""
from __future__ import annotations

import base64
import io
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from mcp.server.fastmcp import Image

from gemini_bridge.files import MAX_IMAGE_BYTES, image_format

from .search_engine import is_blocked_path, normalize_input_path

DEFAULT_MAX_DIMENSION = 1600
DEFAULT_TARGET_BYTES = 420 * 1024
MAX_OCR_CHARS = 6000

_PS_OCR_BODY = r"""
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, $type) {
    $m = $asTaskGeneric.MakeGenericMethod($type)
    $t = $m.Invoke($null, @($op))
    $t.Wait(-1) | Out-Null
    return $t.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($imgPath)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { exit 2 }
$res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
($res.Lines | ForEach-Object { $_.Text }) -join "`n"
"""


def _run_windows_ocr(image_path: Path, *, timeout_seconds: float = 5.0) -> str:
    """使用 Windows 10/11 原生离线 WinRT OcrEngine 提取截图文字（零额外下载，失败静默返回空串）。"""
    if os.name != "nt":
        return ""
    ps = shutil.which("powershell.exe")
    if not ps:
        return ""

    # 若原图是 WebP 等 WinRT 某些版本不支持的格式或过小截图，先用 Pillow 暂存为放大后的 PNG 提升数字/IP 识别率
    ocr_target = image_path
    tmp_path: Path | None = None
    try:
        from PIL import Image as PilImage

        with PilImage.open(image_path) as im:
            w, h = im.size
            need_tmp = im.format not in ("PNG", "JPEG", "BMP") or (w < 900 and h < 400)
            if need_tmp:
                scale = 2 if (w < 900 and h < 400) else 1
                work = im.convert("RGB")
                if scale > 1:
                    work = work.resize((w * scale, h * scale), PilImage.Resampling.LANCZOS)
                fd, tmp_name = tempfile.mkstemp(prefix="gb_ocr_", suffix=".png")
                os.close(fd)
                tmp_path = Path(tmp_name)
                work.save(tmp_path, format="PNG")
                ocr_target = tmp_path
    except Exception:
        ocr_target = image_path

    try:
        quoted = str(ocr_target).replace("'", "''")
        full_script = f"$imgPath = '{quoted}'\n{_PS_OCR_BODY}"
        encoded = base64.b64encode(full_script.encode("utf-16-le")).decode("ascii")
        proc = subprocess.run(
            [ps, "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_seconds,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if proc.returncode != 0:
            return ""
        text = (proc.stdout or "").strip()
        if len(text) > MAX_OCR_CHARS:
            text = text[:MAX_OCR_CHARS] + "\n…（OCR 文本已截断）"
        return text
    except Exception:
        return ""
    finally:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass


def _optimize_image_bytes(
    raw: bytes,
    orig_fmt: str,
    *,
    max_dimension: int = DEFAULT_MAX_DIMENSION,
    target_bytes: int = DEFAULT_TARGET_BYTES,
) -> tuple[bytes, str, tuple[int, int] | None, tuple[int, int] | None, bool]:
    """当图片体积偏大或分辨率过高时，自动等比压缩为高清晰 WebP/JPEG，避免被网页端 MCP 网关静默丢图。"""
    try:
        from PIL import Image as PilImage
    except Exception:
        return raw, orig_fmt, None, None, False

    try:
        with PilImage.open(io.BytesIO(raw)) as im:
            orig_size = im.size
            w, h = orig_size
            # 动图 GIF 直接原样返回（只要没超总限）
            if orig_fmt == "gif" and getattr(im, "is_animated", False):
                return raw, orig_fmt, orig_size, orig_size, False

            needs_resize = max(w, h) > max_dimension
            needs_compress = len(raw) > target_bytes
            if not needs_resize and not needs_compress:
                return raw, orig_fmt, orig_size, orig_size, False

            work = im.copy()
            if needs_resize:
                work.thumbnail((max_dimension, max_dimension), PilImage.Resampling.LANCZOS)
            sent_size = work.size

            has_alpha = work.mode in ("RGBA", "LA") or (work.mode == "P" and "transparency" in work.info)
            if has_alpha:
                work = work.convert("RGBA")
                for quality in (88, 78, 68):
                    buf = io.BytesIO()
                    work.save(buf, format="WEBP", quality=quality, method=4)
                    cand = buf.getvalue()
                    if len(cand) <= target_bytes or quality == 68:
                        if len(cand) < len(raw) or needs_resize:
                            return cand, "webp", orig_size, sent_size, True
            else:
                work = work.convert("RGB")
                for quality in (86, 76, 66):
                    buf = io.BytesIO()
                    work.save(buf, format="WEBP", quality=quality, method=4)
                    cand = buf.getvalue()
                    if len(cand) <= target_bytes or quality == 66:
                        if len(cand) < len(raw) or needs_resize:
                            return cand, "webp", orig_size, sent_size, True
            return raw, orig_fmt, orig_size, orig_size, False
    except Exception:
        return raw, orig_fmt, None, None, False


def load_machine_image(
    raw_path: str,
    *,
    max_bytes: int = MAX_IMAGE_BYTES,
    auto_optimize: bool = True,
    max_dimension: int = DEFAULT_MAX_DIMENSION,
    include_ocr: bool = True,
    blocked_roots: tuple[Path, ...] = (),
) -> list:
    """安全加载电脑任意位置的本地图片：自动防超限高清瘦身 + 微软原生离线 OCR 双保险。"""
    target = normalize_input_path(raw_path).resolve()
    if is_blocked_path(target, blocked_roots):
        raise PermissionError("Refused: cannot read images inside Gemini Bridge internal state directory.")
    if not target.is_file():
        raise FileNotFoundError(f"Image not found: {target}")

    # 允许原图最大 20 MiB（开启 auto_optimize 后会自动瘦身到 <= 420 KiB，远低于网页端 MCP 限制）
    hard_cap = max(max_bytes, 20 * 1024 * 1024) if auto_optimize else max_bytes
    file_size = target.stat().st_size
    if file_size > hard_cap:
        raise ValueError(f"Image exceeds size limit ({file_size} bytes > {hard_cap} bytes).")

    raw = target.read_bytes()
    orig_fmt = image_format(raw)
    sent_bytes = raw
    sent_fmt = orig_fmt
    orig_dim = None
    sent_dim = None
    optimized = False

    if auto_optimize:
        sent_bytes, sent_fmt, orig_dim, sent_dim, optimized = _optimize_image_bytes(
            raw,
            orig_fmt,
            max_dimension=max(320, min(int(max_dimension), 2400)),
            target_bytes=min(DEFAULT_TARGET_BYTES, max_bytes),
        )

    if len(sent_bytes) > max_bytes:
        raise ValueError("Image still exceeds max_bytes after optimization.")

    ocr_text = _run_windows_ocr(target) if include_ocr else ""
    meta: dict = {
        "path": str(target),
        "format": sent_fmt,
        "mime_type": f"image/{sent_fmt}",
        "bytes": len(sent_bytes),
        "original_bytes": len(raw),
        "optimized": optimized,
    }
    if orig_dim:
        meta["original_dimensions"] = f"{orig_dim[0]}x{orig_dim[1]}"
    if sent_dim:
        meta["sent_dimensions"] = f"{sent_dim[0]}x{sent_dim[1]}"
    if include_ocr:
        meta["ocr_text"] = ocr_text
        meta["ocr_note"] = (
            "离线 OCR 参考文本（若视觉像素清晰请以画面为准；若网页端未加载出图像画面，严禁凭空猜测，可参考此文本或单张重试）。"
            if ocr_text
            else "未提取到可读文字（或为纯图像）。若网页端未加载出图像画面，严禁凭空猜测内容。"
        )
    from gemini_bridge.visual_queue import remember_image
    remember_image(normalize_input_path(raw_path), raw, sent_bytes)
    return [json.dumps(meta, ensure_ascii=False), Image(data=sent_bytes, format=sent_fmt)]
