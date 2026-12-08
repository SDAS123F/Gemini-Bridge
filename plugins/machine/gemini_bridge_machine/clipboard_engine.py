"""Windows bidirectional clipboard bridge (text, copied file paths, and screenshot auto-capture)."""
from __future__ import annotations

import os
import tempfile
import time
from pathlib import Path

MAX_CLIPBOARD_WRITE_CHARS = 500_000


def _open_clipboard_retry(retries: int = 8, delay: float = 0.04):
    import win32clipboard

    last_err = None
    for _ in range(retries):
        try:
            win32clipboard.OpenClipboard()
            return win32clipboard
        except Exception as exc:
            last_err = exc
            time.sleep(delay)
    raise RuntimeError(f"无法打开 Windows 剪贴板（可能正被其他软件占用）：{last_err}")


def read_clipboard(*, max_chars: int = 24_000, save_image_if_present: bool = True) -> dict:
    """读取本机 Windows 剪贴板内容（自动识别纯文本、复制的文件列表或截图图片）。"""
    if os.name != "nt":
        raise RuntimeError("machine_clipboard_read currently requires Windows.")

    limit = max(500, min(int(max_chars), 80_000))
    wc = _open_clipboard_retry()
    try:
        if wc.IsClipboardFormatAvailable(wc.CF_UNICODETEXT):
            raw = wc.GetClipboardData(wc.CF_UNICODETEXT) or ""
            text = str(raw)
            truncated = len(text) > limit
            return {
                "ok": True,
                "kind": "text",
                "total_chars": len(text),
                "truncated": truncated,
                "content": text[:limit] + ("\n…（剪贴板内容已截断）" if truncated else ""),
            }
        if wc.IsClipboardFormatAvailable(wc.CF_HDROP):
            files = list(wc.GetClipboardData(wc.CF_HDROP) or ())
            return {
                "ok": True,
                "kind": "files",
                "count": len(files),
                "files": [str(f) for f in files[:50]],
            }
    finally:
        try:
            wc.CloseClipboard()
        except Exception:
            pass

    # 若既非文本也非文件，检查剪贴板里是否是截图/图片
    if save_image_if_present:
        try:
            from PIL import Image as PilImage
            from PIL import ImageGrab

            grabbed = ImageGrab.grabclipboard()
            if isinstance(grabbed, PilImage.Image):
                clip_dir = Path(tempfile.gettempdir()) / "gemini_bridge_clipboard"
                clip_dir.mkdir(parents=True, exist_ok=True)
                out_path = (clip_dir / f"clip_{time.strftime('%Y%m%d_%H%M%S')}.png").resolve()
                grabbed.save(out_path, format="PNG")
                return {
                    "ok": True,
                    "kind": "image",
                    "image_path": str(out_path),
                    "dimensions": f"{grabbed.width}x{grabbed.height}",
                    "hint": f"剪贴板里是一张截图，已保存至 {out_path}，可立即调用 machine_read_image 查看。",
                }
        except Exception:
            pass

    return {"ok": True, "kind": "empty", "content": ""}


def write_clipboard(text: str) -> dict:
    """将纯文本写入 Windows 剪贴板（UTF-16 Unicode，用户可直接 Ctrl+V 粘贴）。"""
    if os.name != "nt":
        raise RuntimeError("machine_clipboard_write currently requires Windows.")
    payload = str(text or "")
    if len(payload) > MAX_CLIPBOARD_WRITE_CHARS:
        raise ValueError("Clipboard text exceeds 500,000 characters limit.")

    wc = _open_clipboard_retry()
    try:
        wc.EmptyClipboard()
        wc.SetClipboardData(wc.CF_UNICODETEXT, payload)
    finally:
        try:
            wc.CloseClipboard()
        except Exception:
            pass

    return {
        "ok": True,
        "chars": len(payload),
        "preview": payload[:160] + ("…" if len(payload) > 160 else ""),
    }
