"""Native Windows always-on-top desktop alert popup and system chime for Gemini Bridge.

Runs in a detached, windowless helper subprocess so it never blocks Native Messaging,
never steals keyboard focus from other apps, and stays visible outside the browser
even when Windows Do Not Disturb / Chrome notifications are suppressed.
"""
from __future__ import annotations

import argparse
import io
import json
import math
import os
import struct
import subprocess
import sys
import time
import uuid
import wave
from pathlib import Path

STATE_FILE = "desktop_alert.json"
FOCUS_FILE = "desktop_alert_focus.json"


def _atomic_write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{os.getpid()}.{uuid.uuid4().hex[:6]}.tmp")
    try:
        tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def _read_json(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _normalize_volume(volume: float | int | None) -> float:
    if volume is None:
        return 0.8
    try:
        v = float(volume)
    except (TypeError, ValueError):
        return 0.8
    if v > 1.0:
        v = v / 100.0
    return max(0.0, min(1.0, v))


def build_chime_wav(level: str = "normal", volume: float = 0.8) -> bytes:
    """Generate a clean, pleasant 16-bit PCM WAV chime in memory (zero external files)."""
    sample_rate = 22050
    vol = _normalize_volume(volume)
    notes = (
        [
            (698.46, 0.00, 0.14, 0.56 * vol),
            (880.00, 0.12, 0.14, 0.58 * vol),
            (1046.50, 0.24, 0.28, 0.60 * vol),
        ]
        if level == "high"
        else [
            (659.25, 0.00, 0.15, 0.52 * vol),
            (880.00, 0.13, 0.30, 0.58 * vol),
        ]
    )
    total_dur = max(off + dur for _, off, dur, _ in notes) + 0.04
    total_samples = int(sample_rate * total_dur)
    buf = [0.0] * total_samples

    for freq, offset, dur, amp in notes:
        start = int(offset * sample_rate)
        length = int(dur * sample_rate)
        attack = max(1, int(0.012 * sample_rate))
        release = max(1, int(0.08 * sample_rate))
        for i in range(length):
            idx = start + i
            if idx >= total_samples:
                break
            t = i / sample_rate
            if i < attack:
                env = i / attack
            elif i > length - release:
                env = max(0.0, (length - i) / release)
            else:
                env = 1.0
            # Fundamental + gentle second harmonic for clarity on laptop speakers
            val = (
                0.78 * math.sin(2.0 * math.pi * freq * t)
                + 0.22 * math.sin(2.0 * math.pi * (freq * 2.0) * t)
            )
            buf[idx] += amp * env * val

    pcm = bytearray(total_samples * 2)
    for i, s in enumerate(buf):
        clamped = max(-0.95, min(0.95, s))
        struct.pack_into("<h", pcm, i * 2, int(clamped * 32767))

    out = io.BytesIO()
    with wave.open(out, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(pcm))
    return out.getvalue()


def play_chime_sync(level: str = "normal", volume: float = 0.8) -> bool:
    """Play the chime using Windows native winsound (blocking until finished)."""
    if sys.platform != "win32":
        return False
    vol = _normalize_volume(volume)
    if vol <= 0.005:
        return True
    try:
        import winsound

        wav_bytes = build_chime_wav(level, volume=vol)
        winsound.PlaySound(wav_bytes, winsound.SND_MEMORY)
        return True
    except Exception:
        try:
            import winsound

            winsound.MessageBeep(winsound.MB_ICONEXCLAMATION if level == "high" else winsound.MB_ICONASTERISK)
            return True
        except Exception:
            return False


def _find_pythonw() -> str:
    exe = Path(sys.executable)
    if sys.platform == "win32":
        pyw = exe.with_name("pythonw.exe")
        if pyw.is_file():
            return str(pyw)
    return str(exe)


def _spawn_helper(args: list[str]) -> bool:
    if sys.platform != "win32":
        return False
    cmd = [_find_pythonw(), "-m", "gemini_bridge.desktop_alert", *args]
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "DETACHED_PROCESS", 0)
    try:
        subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            close_fds=True,
            creationflags=creationflags,
        )
        return True
    except OSError:
        return False


def play_native_chime(level: str = "normal", volume: float = 0.8) -> dict:
    """Fire-and-forget native Windows sound via detached helper subprocess."""
    lvl = "high" if level == "high" else "normal"
    vol = _normalize_volume(volume)
    if sys.platform != "win32":
        return {"played": False, "reason": "unsupported_platform"}
    if vol <= 0.005:
        return {"played": True, "muted": True}
    ok = _spawn_helper(["--sound-only", "--level", lvl, "--volume", f"{vol:.3f}"])
    return {"played": ok}


def trigger_desktop_alert(
    directory: Path,
    *,
    title: str,
    message: str,
    level: str = "normal",
    sound: bool = False,
    volume: float = 0.8,
    duration: int = 12,
) -> dict:
    """Show an always-on-top Windows desktop alert popup in the bottom-right corner."""
    if sys.platform != "win32":
        return {"shown": False, "reason": "unsupported_platform"}
    clean_title = str(title or "Gemini Bridge 等待授权").strip()[:80]
    clean_msg = str(message or "有待确认的操作，点击切回 Gemini 处理。").strip()[:220]
    lvl = "high" if level == "high" else "normal"
    vol = _normalize_volume(volume)
    secs = max(3, min(30, int(duration or 12)))
    token = uuid.uuid4().hex[:16]
    state_path = Path(directory) / STATE_FILE
    focus_path = Path(directory) / FOCUS_FILE

    # Clear stale focus flag before launching new alert
    try:
        focus_path.unlink(missing_ok=True)
    except OSError:
        pass

    payload = {
        "token": token,
        "title": clean_title,
        "message": clean_msg,
        "level": lvl,
        "sound": bool(sound) and vol > 0.005,
        "volume": vol,
        "duration": secs,
        "dismiss": False,
        "createdAt": time.time(),
    }
    _atomic_write_json(state_path, payload)
    ok = _spawn_helper(["--state", str(state_path), "--focus", str(focus_path), "--token", token])
    return {"shown": ok, "token": token if ok else None}


def clear_desktop_alert(directory: Path) -> dict:
    """Dismiss any active desktop alert popup cleanly."""
    state_path = Path(directory) / STATE_FILE
    current = _read_json(state_path) or {}
    current["dismiss"] = True
    current["token"] = f"dismissed-{uuid.uuid4().hex[:8]}"
    try:
        _atomic_write_json(state_path, current)
        return {"cleared": True}
    except OSError:
        return {"cleared": False}


def consume_focus_request(directory: Path, expected_token: str = "") -> dict:
    """Check and consume a pending 'Switch to Gemini' click signal from the desktop popup."""
    focus_path = Path(directory) / FOCUS_FILE
    data = _read_json(focus_path)
    if not data:
        return {"focus": False}
    at = float(data.get("at") or 0)
    tok = str(data.get("token") or "")
    # Expire stale click signals older than 20 seconds
    if time.time() - at > 20.0:
        try:
            focus_path.unlink(missing_ok=True)
        except OSError:
            pass
        return {"focus": False}
    if expected_token and tok and tok != expected_token:
        return {"focus": False}
    try:
        focus_path.unlink(missing_ok=True)
    except OSError:
        pass
    return {"focus": True, "token": tok}


def _bring_browser_to_front() -> None:
    """Best-effort Win32 raise of Chrome/Edge window (prefers a window titled with Gemini)."""
    if sys.platform != "win32":
        return
    try:
        import ctypes
        from ctypes import wintypes

        user32 = ctypes.windll.user32
        gemini_hwnds: list[int] = []
        browser_hwnds: list[int] = []

        @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        def enum_cb(hwnd, _lparam):
            if not user32.IsWindowVisible(hwnd):
                return True
            cls_buf = ctypes.create_unicode_buffer(128)
            user32.GetClassNameW(hwnd, cls_buf, 128)
            cls = cls_buf.value
            if cls not in ("Chrome_WidgetWin_1", "MozillaWindowClass"):
                return True
            length = user32.GetWindowTextLengthW(hwnd)
            if length <= 0:
                return True
            title_buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, title_buf, length + 1)
            title = title_buf.value
            lower = title.lower()
            if "gemini" in lower:
                gemini_hwnds.append(hwnd)
            elif any(b in lower for b in ("google chrome", "microsoft edge", "chrome", "edge", "firefox", "brave")):
                browser_hwnds.append(hwnd)
            return True

        user32.EnumWindows(enum_cb, 0)
        target = (gemini_hwnds or browser_hwnds or [None])[0]
        if not target:
            return
        SW_RESTORE = 9
        if user32.IsIconic(target):
            user32.ShowWindow(target, SW_RESTORE)
        # Allow foreground switch cleanly via keybd_event Alt tap workaround if needed
        user32.SetForegroundWindow(target)
    except Exception:
        pass


def _get_work_area() -> tuple[int, int, int, int]:
    """Return Windows desktop work area (left, top, right, bottom) excluding the taskbar."""
    import ctypes
    from ctypes import wintypes

    rect = wintypes.RECT()
    SPI_GETWORKAREA = 0x0030
    if ctypes.windll.user32.SystemParametersInfoW(SPI_GETWORKAREA, 0, ctypes.byref(rect), 0):
        return rect.left, rect.top, rect.right, rect.bottom
    return 0, 0, 1280, 720


def _apply_no_activate_topmost(hwnd: int) -> None:
    import ctypes

    user32 = ctypes.windll.user32
    GWL_EXSTYLE = -20
    WS_EX_TOOLWINDOW = 0x00000080
    WS_EX_TOPMOST = 0x00000008
    WS_EX_NOACTIVATE = 0x08000000
    HWND_TOPMOST = -1
    SWP_NOMOVE = 0x0002
    SWP_NOSIZE = 0x0001
    SWP_NOACTIVATE = 0x0010
    SWP_SHOWWINDOW = 0x0040

    try:
        ex_style = user32.GetWindowLongW(hwnd, GWL_EXSTYLE)
        user32.SetWindowLongW(hwnd, GWL_EXSTYLE, ex_style | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE)
        user32.SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    except Exception:
        pass


def _run_popup_window(state_path: Path, focus_path: Path, expected_token: str) -> None:
    data = _read_json(state_path)
    if not data or data.get("dismiss") or data.get("token") != expected_token:
        return

    # Play native Windows chime asynchronously in a background thread so window renders instantly
    if data.get("sound"):
        import threading

        vol = _normalize_volume(data.get("volume", 0.8))
        threading.Thread(
            target=play_chime_sync,
            args=(str(data.get("level") or "normal"), vol),
            daemon=True,
        ).start()

    # Enable DPI awareness so bottom-right coordinates match physical taskbar precisely
    try:
        import ctypes

        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        try:
            import ctypes

            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass

    import tkinter as tk

    title = str(data.get("title") or "Gemini Bridge 等待授权")
    message = str(data.get("message") or "有待确认的操作，点击切回 Gemini 处理。")
    is_high = data.get("level") == "high"
    duration_ms = max(3000, min(30000, int(data.get("duration") or 12) * 1000))

    accent = "#E04538" if is_high else "#4C82F7"
    accent_hover = "#C9382C" if is_high else "#3B6FE0"
    bg = "#171B24"
    border = "#E04538" if is_high else "#354463"
    fg_title = "#F8FAFC"
    fg_body = "#B7C2D4"
    btn_ghost_bg = "#242B38"
    btn_ghost_hover = "#313A4C"

    root = tk.Tk()
    root.withdraw()
    root.overrideredirect(True)
    root.attributes("-topmost", True)
    root.configure(bg=border)

    scale = max(1.0, root.winfo_fpixels("1i") / 96.0)
    win_w = int(372 * scale)
    pad_x = int(14 * scale)
    pad_y = int(12 * scale)
    font_family = "Microsoft YaHei UI"

    card = tk.Frame(root, bg=bg, bd=0, highlightthickness=0)
    card.pack(fill="both", expand=True, padx=1, pady=1)

    stripe = tk.Frame(card, bg=accent, width=max(4, int(4 * scale)))
    stripe.pack(side="left", fill="y")

    content = tk.Frame(card, bg=bg)
    content.pack(side="left", fill="both", expand=True, padx=pad_x, pady=pad_y)

    # Top row: badge + title + close button
    top_row = tk.Frame(content, bg=bg)
    top_row.pack(fill="x")

    tag_text = "高危审批" if is_high else "Gemini Bridge"
    tag_lbl = tk.Label(
        top_row,
        text=tag_text,
        bg=accent,
        fg="#FFFFFF",
        font=(font_family, 8, "bold"),
        padx=int(6 * scale),
        pady=int(1 * scale),
    )
    tag_lbl.pack(side="left")

    title_lbl = tk.Label(
        top_row,
        text=title,
        bg=bg,
        fg=fg_title,
        font=(font_family, 10, "bold"),
        anchor="w",
        padx=int(8 * scale),
    )
    title_lbl.pack(side="left", fill="x", expand=True)

    closed = {"flag": False}

    def close_window(_event=None):
        if closed["flag"]:
            return
        closed["flag"] = True
        try:
            root.destroy()
        except Exception:
            pass

    def on_switch(_event=None):
        try:
            _atomic_write_json(focus_path, {"token": expected_token, "at": time.time()})
        except OSError:
            pass
        _bring_browser_to_front()
        close_window()

    close_btn = tk.Label(
        top_row,
        text="✕",
        bg=bg,
        fg="#8D99AE",
        font=(font_family, 10),
        cursor="hand2",
        padx=int(4 * scale),
    )
    close_btn.pack(side="right")
    close_btn.bind("<Button-1>", close_window)
    close_btn.bind("<Enter>", lambda _e: close_btn.configure(fg="#FFFFFF"))
    close_btn.bind("<Leave>", lambda _e: close_btn.configure(fg="#8D99AE"))

    # Body message
    msg_lbl = tk.Label(
        content,
        text=message,
        bg=bg,
        fg=fg_body,
        font=(font_family, 9),
        justify="left",
        anchor="w",
        wraplength=win_w - int(48 * scale),
    )
    msg_lbl.pack(fill="x", pady=(int(7 * scale), int(10 * scale)))

    # Bottom action row
    act_row = tk.Frame(content, bg=bg)
    act_row.pack(fill="x")

    hint_lbl = tk.Label(
        act_row,
        text="点击右侧按钮切回处理",
        bg=bg,
        fg="#738096",
        font=(font_family, 8),
        anchor="w",
    )
    hint_lbl.pack(side="left")

    dismiss_btn = tk.Label(
        act_row,
        text="稍后",
        bg=btn_ghost_bg,
        fg="#DCE3EE",
        font=(font_family, 9),
        cursor="hand2",
        padx=int(10 * scale),
        pady=int(4 * scale),
    )
    dismiss_btn.pack(side="right", padx=(int(6 * scale), 0))
    dismiss_btn.bind("<Button-1>", close_window)
    dismiss_btn.bind("<Enter>", lambda _e: dismiss_btn.configure(bg=btn_ghost_hover))
    dismiss_btn.bind("<Leave>", lambda _e: dismiss_btn.configure(bg=btn_ghost_bg))

    go_btn = tk.Label(
        act_row,
        text="切回 Gemini",
        bg=accent,
        fg="#FFFFFF",
        font=(font_family, 9, "bold"),
        cursor="hand2",
        padx=int(12 * scale),
        pady=int(4 * scale),
    )
    go_btn.pack(side="right")
    go_btn.bind("<Button-1>", on_switch)
    go_btn.bind("<Enter>", lambda _e: go_btn.configure(bg=accent_hover))
    go_btn.bind("<Leave>", lambda _e: go_btn.configure(bg=accent))

    # Clicking anywhere on the body also switches back conveniently
    for clickable in (card, content, title_lbl, msg_lbl, tag_lbl):
        clickable.bind("<Button-1>", on_switch)

    # Pause auto-dismiss while mouse hovers over the alert
    hover = {"inside": False}
    deadline = {"at": time.monotonic() + (duration_ms / 1000.0)}

    def on_enter(_e):
        hover["inside"] = True

    def on_leave(_e):
        hover["inside"] = False
        deadline["at"] = max(deadline["at"], time.monotonic() + 3.0)

    root.bind("<Enter>", on_enter)
    root.bind("<Leave>", on_leave)

    root.update_idletasks()
    win_h = max(int(110 * scale), root.winfo_reqheight())
    wa_left, wa_top, wa_right, wa_bottom = _get_work_area()
    margin_x = int(18 * scale)
    margin_y = int(18 * scale)
    pos_x = max(wa_left, wa_right - win_w - margin_x)
    pos_y = max(wa_top, wa_bottom - win_h - margin_y)
    root.geometry(f"{win_w}x{win_h}+{pos_x}+{pos_y}")
    root.deiconify()
    root.update_idletasks()

    try:
        hwnd = root.winfo_id()
        # For overrideredirect windows on Windows, parent/owner hwnd is GetParent or winfo_id itself
        import ctypes

        parent_hwnd = ctypes.windll.user32.GetParent(hwnd) or hwnd
        _apply_no_activate_topmost(parent_hwnd)
    except Exception:
        pass

    def poll_state():
        if closed["flag"]:
            return
        latest = _read_json(state_path)
        if not latest or latest.get("dismiss") or latest.get("token") != expected_token:
            close_window()
            return
        if not hover["inside"] and time.monotonic() >= deadline["at"]:
            close_window()
            return
        root.after(180, poll_state)

    root.after(180, poll_state)
    root.mainloop()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Gemini Bridge native desktop alert helper")
    parser.add_argument("--sound-only", action="store_true")
    parser.add_argument("--level", choices=["normal", "high"], default="normal")
    parser.add_argument("--volume", type=float, default=0.8)
    parser.add_argument("--state", default="")
    parser.add_argument("--focus", default="")
    parser.add_argument("--token", default="")
    args = parser.parse_args(argv)

    if args.sound_only:
        play_chime_sync(args.level, volume=args.volume)
        return 0
    if args.state and args.focus and args.token:
        _run_popup_window(Path(args.state), Path(args.focus), args.token)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
