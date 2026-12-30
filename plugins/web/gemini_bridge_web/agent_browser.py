"""Antigravity-style built-in visible browser engine with isolated persistent profile.

Features:
- Reuses locally installed Chrome/Edge (zero extra Chromium download)
- Isolated persistent profile under <state_dir>/browser-profile/ (never touches user's main Chrome)
- Visible headed window by default (or optional headless mode)
- Antigravity-style virtual AI cursor with smooth bezier glide, glowing trail, click ripples, and scroll indicator
- Compact @e1/@e2 interactive element ref indexing + readable text preview + clean WebP screenshot (overlay auto-hidden)
- Multi-tab management & CAPTCHA / login / payment human-handoff detection
"""
from __future__ import annotations

import asyncio
from collections import deque
from contextlib import suppress
from io import BytesIO
import json
import logging
import os
from pathlib import Path
import re
import shutil
import sys
import time
from urllib.parse import urlsplit

from PIL import Image as PillowImage
from playwright.async_api import async_playwright

LOGGER = logging.getLogger(__name__)

IDLE_SECONDS = 900  # 15 minutes idle timeout for interactive built-in browser
REAP_SECONDS = 20
MAX_IMAGE_BYTES = 4 * 1024 * 1024
MAX_SCREENSHOT_WIDTH = 1440

ALLOWED_SCHEMES = {"http", "https"}

WELCOME_HTML = """<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Gemini Bridge 内置浏览器</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
      font-family: "Microsoft YaHei UI", system-ui, -apple-system, sans-serif;
      background: radial-gradient(circle at top right, #1e2a45 0%, #111622 55%, #0b0f18 100%);
      color: #e6edf7;
    }
    .card {
      width: min(560px, 90vw); padding: 32px 34px; border-radius: 20px;
      background: rgba(24, 31, 46, 0.88); border: 1px solid rgba(99, 145, 255, 0.28);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
    }
    .badge {
      display: inline-flex; align-items: center; gap: 8px; padding: 5px 12px; border-radius: 999px;
      background: rgba(76, 130, 247, 0.16); border: 1px solid rgba(76, 130, 247, 0.35);
      color: #8ab4ff; font-size: 12px; font-weight: 600;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #4c82f7; }
    h1 { margin: 16px 0 10px; font-size: 22px; font-weight: 700; color: #f8fafc; }
    p { margin: 0 0 14px; font-size: 14px; line-height: 1.65; color: #b7c3d8; }
    ul { margin: 0; padding-left: 18px; color: #9fb0cc; font-size: 13px; line-height: 1.8; }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge"><span class="dot"></span>Gemini Bridge 内置浏览器</div>
    <h1>专属隔离浏览器已就绪</h1>
    <p>Gemini 将在这个独立窗口中执行网页打开、点击、填表和信息提取，你可以随时观看或直接接管操作。</p>
    <ul>
      <li>独立持久化配置目录，完全隔离于你的日常主浏览器数据。</li>
      <li>遇到登录、验证码或支付页面时，请直接在此窗口手动完成后通知 Gemini 继续。</li>
      <li>不用时直接关闭此窗口或让 Gemini 调用 <code>browser_close</code> 即可。</li>
    </ul>
  </main>
</body>
</html>"""

SNAPSHOT_JS = r"""(opts) => {
  const maxElements = Math.max(10, Math.min(200, opts.maxElements || 100));
  const textChars = Math.max(200, Math.min(12000, opts.textChars || 2500));
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;

  // Clear stale refs before indexing
  for (const old of document.querySelectorAll('[data-gb-ref]')) {
    old.removeAttribute('data-gb-ref');
  }

  const selector = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'label[for]',
    'textarea',
    'select',
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]',
    '[contenteditable="true"]',
    '[contenteditable=""]'
  ].join(',');

  const candidates = [];
  const seen = new Set();

  for (const el of document.querySelectorAll(selector)) {
    if (seen.has(el)) continue;
    seen.add(el);
    if (el.closest && el.closest('#__gb_agent_hl_root')) continue;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;

    const inViewport = rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw;
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') || '').toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const isPassword = tag === 'input' && type === 'password';
    const editable = tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;

    const aria = (el.getAttribute('aria-label') || '').trim();
    const placeholder = (el.getAttribute('placeholder') || '').trim();
    const title = (el.getAttribute('title') || '').trim();
    const alt = (el.querySelector && el.querySelector('img[alt]')?.getAttribute('alt') || '').trim();
    const inner = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    const label = (aria || (!editable ? inner : '') || placeholder || title || alt || inner).slice(0, 90);

    // For <label for="...">, only keep labels that act as clickable controls (submit/button/checkbox/radio) or have explicit aria-label/title
    if (tag === 'label') {
      const targetId = el.getAttribute('for') || '';
      const targetEl = targetId ? document.getElementById(targetId) : null;
      const targetType = (targetEl?.getAttribute?.('type') || '').toLowerCase();
      const clickableTarget = targetEl && (
        targetEl.tagName === 'BUTTON' ||
        (targetEl.tagName === 'INPUT' && ['submit', 'button', 'checkbox', 'radio', 'file'].includes(targetType))
      );
      if (!clickableTarget) continue;
    }

    // Skip empty non-editable decorative anchors/divs without meaningful label
    if (!editable && !label && tag !== 'input' && tag !== 'label') continue;

    let valuePreview = '';
    if (isPassword) {
      valuePreview = el.value ? '(已输入密码)' : '';
    } else if (tag === 'select') {
      const opt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
      valuePreview = opt ? (opt.text || opt.value || '').trim().slice(0, 60) : '';
    } else if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
      valuePreview = el.checked ? 'checked' : 'unchecked';
    } else if (tag === 'input' || tag === 'textarea') {
      valuePreview = String(el.value || '').trim().slice(0, 60);
    }

    candidates.push({
      el,
      inViewport,
      top: Math.round(rect.top),
      left: Math.round(rect.left),
      w: Math.round(rect.width),
      h: Math.round(rect.height),
      tag,
      role,
      type,
      label,
      placeholder: placeholder.slice(0, 60),
      value: valuePreview,
      href: tag === 'a' ? (el.getAttribute('href') || '').slice(0, 140) : '',
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      isPassword,
    });
  }

  // Prioritize visible-in-viewport elements first, then natural top-to-bottom order
  candidates.sort((a, b) => {
    if (a.inViewport !== b.inViewport) return a.inViewport ? -1 : 1;
    if (Math.abs(a.top - b.top) > 12) return a.top - b.top;
    return a.left - b.left;
  });

  const elements = [];
  let hasPasswordInput = false;
  for (let i = 0; i < candidates.length && elements.length < maxElements; i++) {
    const item = candidates[i];
    const ref = 'e' + (elements.length + 1);
    item.el.setAttribute('data-gb-ref', ref);
    if (item.isPassword) hasPasswordInput = true;
    const kind = item.role || (item.type && item.type !== item.tag ? `${item.tag}:${item.type}` : item.tag);
    const entry = {
      ref,
      kind,
      text: item.label,
      in_view: item.inViewport,
    };
    if (item.placeholder && item.placeholder !== item.label) entry.placeholder = item.placeholder;
    if (item.value) entry.value = item.value;
    if (item.href && !item.href.startsWith('javascript:')) entry.href = item.href;
    if (item.disabled) entry.disabled = true;
    elements.push(entry);
  }

  // Detect human-handoff gates (CAPTCHA, login password, payment checkout)
  const bodyTextRaw = (document.body && document.body.innerText ? document.body.innerText : '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const bodyLower = bodyTextRaw.slice(0, 6000).toLowerCase();
  const captchaDetected = Boolean(
    document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile, #captcha, [class*="captcha" i]') ||
    /verify you are human|i am not a robot|人机验证|安全验证|拖动滑块|完成验证|请点击图中/i.test(bodyTextRaw.slice(0, 4000))
  );
  const paymentDetected = Boolean(
    /checkout|credit card|card number|cvv|立即支付|确认付款|收银台|支付宝|微信支付/i.test(bodyLower) &&
    document.querySelector('input[autocomplete*="cc-"], input[name*="card" i], button, [role="button"]')
  );

  return {
    viewport: { width: vw, height: vh },
    scroll: {
      x: Math.round(window.scrollX || 0),
      y: Math.round(window.scrollY || 0),
      max_y: Math.max(0, Math.round((document.documentElement?.scrollHeight || 0) - vh)),
    },
    element_count_total: candidates.length,
    elements,
    text_preview: bodyTextRaw.slice(0, textChars),
    gates: {
      captcha: captchaDetected,
      password_login: hasPasswordInput,
      payment: paymentDetected,
    },
  };
}"""

CURSOR_SETTINGS_FILE = "cursor_settings.json"

AGENT_CURSOR_JS = r"""(payload) => new Promise((resolve) => {
  try {
    if (document.hidden) return resolve(null);
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const mode = String(payload.mode || 'move');
    const label = String(payload.label || '').slice(0, 40);
    const sel = payload.selector || null;
    const isDouble = Boolean(payload.double);
    const isClick = mode === 'click';
    const isScroll = mode === 'scroll';
    const skipWait = Boolean(payload.skipWait);
    const boxInput = payload.box && typeof payload.box.x === 'number' ? payload.box : null;

    let root = document.getElementById('__gb_agent_hl_root');
    if (!root) {
      root = document.createElement('div');
      root.id = '__gb_agent_hl_root';
      root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';
      (document.documentElement || document.body).appendChild(root);
    }

    if (!document.getElementById('__gb_agent_cursor_style')) {
      const style = document.createElement('style');
      style.id = '__gb_agent_cursor_style';
      style.textContent = `
        @keyframes __gb_ripple {
          0% { transform: translate(-50%, -50%) scale(0.2); opacity: 0.92; }
          100% { transform: translate(-50%, -50%) scale(2.85); opacity: 0; }
        }
        @keyframes __gb_box_pulse {
          0% { box-shadow: 0 0 0 0 rgba(59,130,246,0.45); opacity: 0.95; }
          65% { box-shadow: 0 0 0 7px rgba(59,130,246,0.0); opacity: 1; }
          100% { box-shadow: 0 0 0 10px rgba(59,130,246,0.0); opacity: 0; }
        }
      `;
      (document.head || document.documentElement).appendChild(style);
    }

    let canvas = document.getElementById('__gb_agent_trail');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.id = '__gb_agent_trail';
      canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;';
      root.appendChild(canvas);
    }

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(vw * dpr);
    const targetH = Math.round(vh * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    let cursor = document.getElementById('__gb_agent_cursor_el');
    if (!cursor) {
      cursor = document.createElement('div');
      cursor.id = '__gb_agent_cursor_el';
      cursor.style.cssText = 'position:fixed;left:0;top:0;width:28px;height:28px;pointer-events:none;transform-origin:3px 2px;transition:opacity 260ms ease,transform 110ms ease-out;filter:drop-shadow(0 3px 8px rgba(37,99,235,0.55));will-change:left,top,transform,opacity;';
      const svgNode = (tag, attrs) => {
        const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
        for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
        return node;
      };
      const icon = svgNode("svg", {width:26, height:26, viewBox:"0 0 26 26", fill:"none"});
      icon.append(svgNode("path", {d:"M3.5 2.5L21.5 11.2L13.1 13.6L9.9 22Z",fill:"white",stroke:"#2563eb","stroke-width":2.1}),
                  svgNode("circle", {cx:4, cy:3, r:2.2, fill:"#3b82f6"}));
      const badge = document.createElement("div");
      badge.id = "__gb_agent_cursor_pill";
      badge.style.cssText = "position:absolute;left:18px;top:16px;padding:2px 8px;border-radius:999px;background:rgba(37,99,235,0.94);color:#fff;font:600 11px/16px system-ui,-apple-system,sans-serif;white-space:nowrap;box-shadow:0 4px 12px rgba(37,99,235,0.35);transition:opacity 220ms ease;opacity:0;";
      cursor.append(icon, badge);
      root.appendChild(cursor);
    }
    const pill = document.getElementById('__gb_agent_cursor_pill');

    const st = window.__gb_agent_cursor || {
      lastX: vw * 0.5,
      lastY: vh * 0.48,
      trail: [],
      rafId: 0,
      fadeTimer: 0,
      version: 1,
      lastAction: '',
      lastLabel: '',
    };
    window.__gb_agent_cursor = st;
    const generation = st.generation = (st.generation || 0) + 1;

    const startX = typeof payload.fromX === 'number' ? payload.fromX : st.lastX;
    const startY = typeof payload.fromY === 'number' ? payload.fromY : st.lastY;

    let rect = null;
    if (boxInput) {
      rect = {
        left: boxInput.x,
        top: boxInput.y,
        width: boxInput.width,
        height: boxInput.height,
      };
    } else if (sel) {
      const el = document.querySelector(sel);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) rect = r;
      }
    }

    let toX = typeof payload.toX === 'number' ? payload.toX : startX;
    let toY = typeof payload.toY === 'number' ? payload.toY : startY;
    if (rect) {
      toX = rect.left + rect.width * 0.5;
      toY = rect.top + rect.height * 0.5;
    }
    toX = Math.max(8, Math.min(vw - 8, toX));
    toY = Math.max(8, Math.min(vh - 8, toY));

    const ctx = canvas.getContext('2d');
    const TRAIL_TTL = 300;
    const renderTrail = () => {
      if (!root.isConnected || document.hidden) { st.rafId = 0; return; }
      if (!ctx) return;
      const now = performance.now();
      st.trail = st.trail.filter((pt) => now - pt.t < TRAIL_TTL);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, vw, vh);
      if (st.trail.length > 1) {
        for (let i = 1; i < st.trail.length; i++) {
          const p0 = st.trail[i - 1];
          const p1 = st.trail[i];
          const age = now - p1.t;
          const alpha = Math.max(0, 1 - age / TRAIL_TTL);
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.lineCap = 'round';
          ctx.strokeStyle = `rgba(59,130,246,${(alpha * 0.24).toFixed(3)})`;
          ctx.lineWidth = 8 * alpha + 1.5;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.strokeStyle = `rgba(96,165,250,${(alpha * 0.85).toFixed(3)})`;
          ctx.lineWidth = 2.6 * alpha + 0.8;
          ctx.stroke();
        }
      }
      if (st.trail.length > 0) {
        st.rafId = requestAnimationFrame(renderTrail);
      } else {
        st.rafId = 0;
      }
    };

    const spawnRipple = (x, y, delayMs) => {
      const make = () => {
        const ring = document.createElement('div');
        ring.style.cssText = [
          'position:fixed',
          `left:${x}px`,
          `top:${y}px`,
          'width:22px',
          'height:22px',
          'border-radius:50%',
          'border:2.4px solid rgba(59,130,246,0.92)',
          'background:rgba(59,130,246,0.18)',
          'box-shadow:0 0 12px rgba(59,130,246,0.35)',
          'pointer-events:none',
          'animation:__gb_ripple 520ms cubic-bezier(0.22,1,0.36,1) forwards',
        ].join(';');
        root.appendChild(ring);
        setTimeout(() => ring.remove(), 560);
      };
      if (delayMs > 0) setTimeout(make, delayMs);
      else make();
    };

    const spawnBox = (r) => {
      if (!r || r.width <= 0 || r.height <= 0) return;
      const box = document.createElement('div');
      box.style.cssText = [
        'position:fixed',
        `left:${Math.max(0, r.left - 3)}px`,
        `top:${Math.max(0, r.top - 3)}px`,
        `width:${r.width + 6}px`,
        `height:${r.height + 6}px`,
        'border:2px solid rgba(59,130,246,0.92)',
        'border-radius:7px',
        'background:rgba(59,130,246,0.12)',
        'pointer-events:none',
        'animation:__gb_box_pulse 640ms ease-out forwards',
      ].join(';');
      root.appendChild(box);
      setTimeout(() => box.remove(), 680);
    };

    const placeCursor = (x, y) => {
      cursor.style.left = `${x - 3}px`;
      cursor.style.top = `${y - 2}px`;
      if (pill) {
        pill.style.left = x > vw - 150 ? 'auto' : '18px';
        pill.style.right = x > vw - 150 ? '18px' : 'auto';
        pill.style.top = y > vh - 46 ? '-22px' : '16px';
      }
      st.lastX = x;
      st.lastY = y;
      st.trail.push({ x, y, t: performance.now() });
      if (st.trail.length > 48) st.trail.splice(0, st.trail.length - 48);
      if (!st.rafId) st.rafId = requestAnimationFrame(renderTrail);
    };

    clearTimeout(st.fadeTimer);
    cursor.style.opacity = '1';
    if (pill) {
      if (label) {
        pill.textContent = label;
        pill.style.opacity = '1';
      } else {
        pill.style.opacity = '0';
      }
    }

    st.lastAction = mode;
    st.lastLabel = label;

    const dx = toX - startX;
    const dy = toY - startY;
    const dist = Math.hypot(dx, dy);
    const maxDur = isClick ? 420 : (isScroll ? 280 : 320);
    const duration = skipWait ? 0 : Math.max(150, Math.min(maxDur, 150 + dist * 0.34));

    const finish = () => {
      placeCursor(toX, toY);
      if (isClick) {
        cursor.style.transform = 'scale(0.8)';
        spawnRipple(toX, toY, 0);
        if (isDouble) spawnRipple(toX, toY, 130);
        setTimeout(() => { cursor.style.transform = 'scale(1)'; }, 120);
      } else {
        cursor.style.transform = 'scale(1)';
      }
      if (rect && !isScroll) spawnBox(rect);
      st.fadeTimer = setTimeout(() => {
        cursor.style.opacity = '0.38';
        if (pill) pill.style.opacity = '0';
      }, 2600);
      resolve({ x: toX, y: toY });
    };

    if (duration <= 0 || dist < 4) {
      finish();
      return;
    }

    const nx = -dy / (dist || 1);
    const ny = dx / (dist || 1);
    const bend = Math.max(-46, Math.min(46, dist * 0.14)) * (dx >= 0 ? 1 : -1);
    const ctrlX = (startX + toX) * 0.5 + nx * bend;
    const ctrlY = (startY + toY) * 0.5 + ny * bend;
    const t0 = performance.now();

    const tick = (now) => {
      if (document.hidden || !root.isConnected || generation !== st.generation || now - t0 > 800) return resolve(null);
      const p = Math.min(1, (now - t0) / duration);
      const e = 1 - Math.pow(1 - p, 3);
      const u = 1 - e;
      const x = u * u * startX + 2 * u * e * ctrlX + e * e * toX;
      const y = u * u * startY + 2 * u * e * ctrlY + e * e * toY;
      placeCursor(x, y);
      if (p < 1) {
        requestAnimationFrame(tick);
      } else {
        finish();
      }
    };
    requestAnimationFrame(tick);
  } catch {
    resolve({ x: payload?.toX ?? 0, y: payload?.toY ?? 0 });
  }
})"""

SET_CURSOR_VISIBLE_JS = r"""(visible) => {
  const root = document.getElementById('__gb_agent_hl_root');
  if (root) root.style.visibility = visible ? 'visible' : 'hidden';
}"""

HIGHLIGHT_JS = AGENT_CURSOR_JS


def google_read_only(page):
    # Check live frames on every step, including popup and redirect destinations.
    for frame in [page, *page.frames]:
        host = (urlsplit(frame.url).hostname or "").lower().rstrip(".")
        if any(host == root or host.endswith("." + root) for root in
               ("gemini.google.com", "accounts.google.com", "myaccount.google.com", "aistudio.google.com")):
            return True
    return False


def validate_public_url(raw_url: str) -> str:
    """Allow only clean http:// or https:// URLs; block file://, chrome://, javascript:, etc."""
    url = str(raw_url or "").strip()
    if not url:
        raise ValueError("URL 不能为空。")
    if len(url) > 4096 or any(ord(c) < 32 or ord(c) == 127 for c in url):
        raise ValueError("URL 包含非法控制字符或过长。")
    # Auto-prepend https:// for bare domains like "github.com/trending" while keeping explicit schemes strict
    if "://" not in url and not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", url):
        url = "https://" + url
    parsed = urlsplit(url)
    scheme = parsed.scheme.lower()
    if scheme not in ALLOWED_SCHEMES:
        raise ValueError(f"内置浏览器仅允许访问 http:// 或 https:// 网址，已拒绝协议：{scheme or '(空)'}")
    if not parsed.netloc:
        raise ValueError("URL 缺少有效域名或主机地址。")
    host = (parsed.hostname or "").lower()
    port = parsed.port or (443 if scheme == "https" else 80)
    if host == "169.254.169.254":
        raise ValueError("已禁止访问云元数据地址。")
    if host in ("127.0.0.1", "localhost", "::1") and port == 47645:
        raise ValueError("已禁止内置浏览器访问 Gemini Bridge 自身服务端口。")
    return url


def find_local_browser_binary() -> str | None:
    """Reuse locally installed Chrome or Edge so users never need a separate Chromium download."""
    env_bin = os.environ.get("GEMINI_BRIDGE_WEB_BROWSER_BIN", "").strip()
    if env_bin and Path(env_bin).is_file():
        return env_bin
    if sys.platform == "win32":
        local_app = os.environ.get("LOCALAPPDATA", "")
        candidates = [
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            str(Path(local_app) / "Google" / "Chrome" / "Application" / "chrome.exe") if local_app else "",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        ]
        for cand in candidates:
            if cand and Path(cand).is_file():
                return cand
    else:
        for name in ("google-chrome", "chromium", "chromium-browser", "microsoft-edge"):
            found = shutil.which(name)
            if found:
                return found
    return None


def encode_agent_webp(png_bytes: bytes) -> bytes:
    """Resize oversized screenshots and encode as lightweight WebP for fast LLM visual inspection."""
    with PillowImage.open(BytesIO(png_bytes)) as img:
        if img.width > MAX_SCREENSHOT_WIDTH:
            new_h = max(1, int(img.height * (MAX_SCREENSHOT_WIDTH / img.width)))
            img = img.resize((MAX_SCREENSHOT_WIDTH, new_h), PillowImage.Resampling.LANCZOS)
        out = BytesIO()
        img.save(out, "WEBP", quality=78)
        data = out.getvalue()
        if len(data) > MAX_IMAGE_BYTES:
            out = BytesIO()
            img.save(out, "WEBP", quality=55)
            data = out.getvalue()
        if len(data) > MAX_IMAGE_BYTES:
            raise ValueError("页面截图超过 4 MiB 上限，请改用视口截图（full_page=False）。")
        return data


def _sanitize_ref(raw_ref: str) -> str:
    ref = str(raw_ref or "").strip().lstrip("@")
    if not re.fullmatch(r"e[1-9][0-9]{0,3}", ref):
        raise ValueError(f"无效的元素编号 `{raw_ref}`，应类似 `e1` 或 `@e1`。")
    return ref


def _describe_action(step: dict) -> str:
    act = str(step.get("action") or "").strip().lower()
    target = step.get("ref") or step.get("selector") or step.get("text") or ""
    if act == "goto":
        url = str(step.get("url") or "")
        host = urlsplit(url).netloc or url[:40]
        return f"打开 {host}"
    if act == "click":
        return f"点击 {target}"
    if act == "fill":
        return f"填表 {target}（输入值已隐藏）"
    if act == "type":
        return f"输入 {target}（输入值已隐藏）"
    if act == "press":
        return f"按键 {step.get('key', '')}"
    if act == "select":
        return f"选择 {target}"
    if act == "hover":
        return f"悬停 {target}"
    if act == "scroll":
        return f"滚动 {step.get('direction', 'down')}"
    if act == "wait":
        return f"等待 {step.get('ms', step.get('text', ''))}"
    if act in ("back", "forward", "reload"):
        return {"back": "后退", "forward": "前进", "reload": "刷新"}[act]
    if act in ("new_tab", "switch_tab", "close_tab"):
        return {"new_tab": "新建标签页", "switch_tab": "切换标签页", "close_tab": "关闭标签页"}[act]
    if act == "extract":
        return f"提取正文 {step.get('selector', 'body')}"
    return act or "未知动作"


def summarize_actions(steps: list[dict]) -> str:
    parts = [f"{i}. {_describe_action(step)}" for i, step in enumerate(steps[:8], start=1)]
    suffix = f" 等共 {len(steps)} 步" if len(steps) > 8 else ""
    return f"内置浏览器操作（共 {len(steps)} 步）· " + " · ".join(parts) + suffix


class BuiltinBrowserManager:
    """Manages one dedicated visible/headless persistent browser window per Bridge instance."""

    def __init__(self, state_dir: Path):
        self.profile_dir = Path(state_dir) / "browser-profile"
        self._lock = asyncio.Lock()
        self._pw = None
        self._context = None
        self._active_page = None
        self._key_pages: dict[str, object] = {}
        self._page_keys: dict[int, str] = {}
        self._diagnostics: dict[str, tuple[deque, deque, deque]] = {}
        self._headless = False
        self._owner_cid: str | None = None
        self._touched = 0.0
        self._reaper: asyncio.Task | None = None
        self._hooked_pages: set[int] = set()
        self._profile_lease = None
        self._cursor_pos: tuple[float, float] = (640.0, 420.0)
        self._cursor_force_in_headless: bool = False
        self._cursor_settings_sig: tuple[int, int] = (-1, -1)
        self._cursor_settings_enabled: bool = True

    def is_cursor_enabled(self) -> bool:
        """Check whether the Antigravity-style virtual AI cursor trail is enabled."""
        env_val = os.environ.get("GEMINI_BRIDGE_WEB_CURSOR", "").strip().lower()
        if env_val in ("0", "false", "off", "no"):
            return False
        if env_val in ("1", "true", "on", "yes"):
            return True
        settings_path = self.profile_dir / CURSOR_SETTINGS_FILE
        try:
            st = settings_path.stat()
            sig = (st.st_mtime_ns, st.st_size, st.st_ino)
            if sig != self._cursor_settings_sig:
                raw = json.loads(settings_path.read_text(encoding="utf-8"))
                if not isinstance(raw, dict) or type(raw.get("enabled")) is not bool:
                    raise ValueError("Invalid cursor settings")
                self._cursor_settings_enabled = raw["enabled"]
                self._cursor_settings_sig = sig
        except FileNotFoundError:
            self._cursor_settings_enabled = True
            self._cursor_settings_sig = (-1, -1)
        except (OSError, ValueError):
            return False
        return self._cursor_settings_enabled

    def _should_show_cursor(self) -> bool:
        return (not self._headless or self._cursor_force_in_headless) and self.is_cursor_enabled()

    async def _sync_imported_cookies(self) -> int:
        """Apply user-synced browser cookies (or clear marker) into the isolated built-in browser context."""
        if self._context is None:
            return 0
        import uuid
        from contextlib import ExitStack
        from gemini_bridge.state_io import atomic_json, replace, resource_lock

        target = self.profile_dir / "synced_cookies.json"
        marker = self.profile_dir / "cookies_clear_marker.json"
        with ExitStack() as locks:
            async with asyncio.timeout(4):
                while True:
                    try:
                        locks.enter_context(resource_lock(target, timeout=0))
                        break
                    except TimeoutError:
                        await asyncio.sleep(.025)
            async with asyncio.timeout(15):
                if marker.exists():
                    generation = json.loads(marker.read_text("utf-8")).get("generation")
                    await self._context.clear_cookies()
                    if target.exists():
                        queued = json.loads(target.read_text("utf-8"))
                        if not generation or queued.get("generation") != generation:
                            target.unlink()
                    marker.unlink()
                # Old claims were interrupted. Never replay or delete a newer delivery.
                for stale in self.profile_dir.glob(".import-*.json"):
                    stale.unlink()
                if not target.exists():
                    return 0
                claim = target.with_name(f".import-{uuid.uuid4().hex}.json")
                replace(target, claim)
                meta = self.profile_dir / "cookies_sync_meta.json"
                result = {"status": "failed", "count": 0}
                try:
                    if claim.stat().st_size > 64 * 1024 * 1024:
                        raise ValueError("Cookie batch too large")
                    payload = json.loads(claim.read_text("utf-8"))
                    raw_list = payload["cookies"]
                    if not isinstance(raw_list, list):
                        raise ValueError("Invalid cookie batch")
                    imported = await self._apply_cookie_items(raw_list)
                    result.update(count=imported, batchId=payload.get("batchId"), syncedAt=payload.get("syncedAt"),
                                  status="applied" if imported == len(raw_list) else "partial")
                    return imported
                finally:
                    claim.unlink(missing_ok=True)
                    atomic_json(meta, result)

    async def _apply_cookie_items(self, raw_list):

        from gemini_bridge.safety import excluded_cookie_domain
        valid = []
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            name = item.get("name")
            value = item.get("value")
            domain = item.get("domain")
            if not isinstance(name, str) or not name or not isinstance(value, str) or not isinstance(domain, str) or not domain:
                continue
            if excluded_cookie_domain(domain):
                continue
            cookie = {
                "name": name,
                "value": value,
                "domain": domain,
                "path": str(item.get("path") or "/"),
                "httpOnly": bool(item.get("httpOnly", False)),
                "secure": bool(item.get("secure", False)),
            }
            exp = item.get("expires")
            if isinstance(exp, (int, float)) and not isinstance(exp, bool) and exp > 0:
                cookie["expires"] = float(exp)
            ss = item.get("sameSite")
            if ss in ("Strict", "Lax", "None"):
                if ss == "None" and not cookie["secure"]:
                    ss = "Lax"
                cookie["sameSite"] = ss
            valid.append(cookie)

        imported = 0
        # Batch insert for speed, fall back to per-cookie insert if a batch contains an edge-case cookie
        for i in range(0, len(valid), 100):
            batch = valid[i : i + 100]
            try:
                await self._context.add_cookies(batch)
                imported += len(batch)
            except Exception:
                for single in batch:
                    try:
                        await self._context.add_cookies([single])
                        imported += 1
                    except Exception:
                        continue

        return imported

    def _is_alive(self) -> bool:
        if self._context is None:
            return False
        try:
            pages = self._context.pages
            return isinstance(pages, list) and (not self._context.browser or self._context.browser.is_connected())
        except Exception:
            return False

    @staticmethod
    def _tab_key(value: str) -> str:
        if not isinstance(value, str) or len(value) > 128 or (value and not value.isprintable()):
            raise ValueError("tab_key 必须是不超过 128 字符的可打印字符串")
        return value

    def _events(self, page):
        key = self._page_keys.get(id(page), "")
        if key not in self._diagnostics:
            self._diagnostics[key] = (deque(maxlen=20), deque(maxlen=20), deque(maxlen=20))
        return self._diagnostics[key]

    def _select(self, key, page):
        if key:
            self._page_keys[id(page)] = key
            self._key_pages[key] = page
        else:
            self._active_page = page
        return page

    def _tabs(self, key):
        return [p for p in self._live_pages() if self._page_keys.get(id(p), "") == key]

    def _current(self, key):
        return self._key_pages.get(key) if key else self._active_page

    async def _new_tab(self, key):
        previous = self._active_page
        page = await self._context.new_page()
        self._hook_page(page)
        if key and self._active_page is page:
            self._active_page = previous if previous and not previous.is_closed() else None
        return self._select(key, page)

    async def _tab(self, key, *, create=False):
        pages = self._tabs(key)
        current = self._current(key)
        if pages:
            return self._select(key, current if current in pages else pages[-1])
        if create:
            return await self._new_tab(key)
        raise ValueError("该标签页尚未打开或已关闭，请先调用 browser_open。")

    def _hook_page(self, page) -> None:
        pid = id(page)
        if pid in self._hooked_pages:
            return
        self._hooked_pages.add(pid)
        page.set_default_timeout(8000)
        page.set_default_navigation_timeout(20000)

        def on_console(msg):
            if msg.type == "error":
                self._events(page)[0].append(str(msg.text)[:300])

        def on_pageerror(exc):
            self._events(page)[1].append(str(exc)[:300])

        def on_reqfailed(req):
            self._events(page)[2].append({"url": str(req.url)[:240], "error": str(req.failure or "failed")[:120]})

        def on_popup(child):
            if page.context is self._context and not child.is_closed():
                self._hook_page(child)
                self._select(self._page_keys.get(pid, ""), child)

        def on_close(_p=None):
            key = self._page_keys.pop(pid, "")
            if key and self._key_pages.get(key) is page:
                self._key_pages.pop(key)
            if key and key not in self._page_keys.values():
                self._diagnostics.pop(key, None)
            for event, callback in (("popup", on_popup), ("console", on_console), ("pageerror", on_pageerror),
                                    ("requestfailed", on_reqfailed), ("close", on_close)):
                with suppress(Exception):
                    page.remove_listener(event, callback)
            self._hooked_pages.discard(pid)
            if self._active_page is page:
                self._active_page = None

        page.on("console", on_console)
        page.on("pageerror", on_pageerror)
        page.on("requestfailed", on_reqfailed)
        page.on("popup", on_popup)
        page.on("close", on_close)

    def _live_pages(self) -> list:
        if not self._is_alive():
            return []
        pages = []
        for p in self._context.pages:
            try:
                if not p.is_closed():
                    self._hook_page(p)
                    pages.append(p)
            except Exception:
                continue
        return pages

    def _check_owner(self, cid):
        if self._owner_cid is not None and self._owner_cid != cid:
            raise ValueError("Browser belongs to another connection")
        self._touched = time.monotonic()

    async def _ensure_started(
        self,
        *,
        cid: str,
        tab_key: str = "",
        headless: bool = False,
        width: int = 1280,
        height: int = 860,
    ):
        self._check_owner(cid)
        if self._context is not None and not self._is_alive():
            await self._close_internal()
        if self._is_alive() and not self._live_pages():
            await self._close_internal()
        if self._is_alive() and self._headless != headless and not (tab_key or self._page_keys):
            await self._close_internal()

        starting = not self._is_alive()
        if starting:
            self.profile_dir.mkdir(parents=True, exist_ok=True)
            self._diagnostics.clear()
            self._hooked_pages.clear()

            from gemini_bridge.state_io import resource_lock
            lease = resource_lock(self.profile_dir.parent / "browser-session", timeout=0)
            lease.__enter__()
            try:
                pw = await async_playwright().start()
            except BaseException:
                lease.__exit__(None, None, None)
                raise
            binary = find_local_browser_binary()
            launch_args = [
                f"--window-size={width},{height}",
                "--disable-blink-features=AutomationControlled",
                "--no-first-run",
                "--no-default-browser-check",
            ]
            try:
                context = await pw.chromium.launch_persistent_context(
                    user_data_dir=str(self.profile_dir),
                    executable_path=binary or None,
                    headless=headless,
                    viewport={"width": width, "height": height} if headless else None,
                    no_viewport=not headless,
                    ignore_default_args=["--enable-automation"],
                    args=launch_args,
                    accept_downloads=False,
                    timeout=20_000,
                )
            except BaseException:
                lease.__exit__(None, None, None)
                with suppress(Exception):
                    await pw.stop()
                raise

            self._profile_lease = lease
            self._pw, self._context, self._owner_cid = pw, context, cid
            self._reaper = asyncio.create_task(self._reap_loop())
            # Avoid intercepting regular web traffic.
            for blocked_pattern in ("file://**/*", "chrome://**/*", "chrome-extension://**/*"):
                with suppress(Exception):
                    await context.route(blocked_pattern, lambda route: route.abort("blockedbyclient"))

            def on_new_page(page):
                self._hook_page(page)
                if not self._page_keys:
                    self._active_page = page

            context.on("page", on_new_page)
            self._headless = headless

        pages = self._live_pages()
        if tab_key and starting and len(pages) == 1 and pages[0].url == "about:blank":
            self._select(tab_key, pages[0])
        page = await self._tab(tab_key, create=True)

        self._owner_cid = cid
        self._touched = time.monotonic()
        await self._sync_imported_cookies()
        if self._reaper is None or self._reaper.done():
            self._reaper = asyncio.create_task(self._reap_loop())
        return page

    async def _reap_loop(self) -> None:
        try:
            while self._context is not None:
                await asyncio.sleep(REAP_SECONDS)
                if self._lock.locked():
                    continue
                if not self._is_alive() or not self._live_pages():
                    async with self._lock:
                        await self._close_internal()
                    return
                if time.monotonic() - self._touched >= IDLE_SECONDS:
                    async with self._lock:
                        if time.monotonic() - self._touched >= IDLE_SECONDS:
                            await self._close_internal()
                            return
        finally:
            if self._reaper is asyncio.current_task():
                self._reaper = None

    async def _close_internal(self) -> None:
        if self._reaper and self._reaper is not asyncio.current_task():
            self._reaper.cancel()
            self._reaper = None
        self._owner_cid = None
        ctx = self._context
        pw = self._pw
        self._context = None
        self._pw = None
        self._active_page = None
        self._key_pages.clear()
        self._page_keys.clear()
        self._diagnostics.clear()
        self._hooked_pages.clear()
        try:
            for resource, method in ((ctx, "close"), (pw, "stop")):
                if resource is not None:
                    with suppress(Exception):
                        async with asyncio.timeout(5):
                            await getattr(resource, method)()
        finally:
            if self._profile_lease:
                self._profile_lease.__exit__(None, None, None)
                self._profile_lease = None

    async def shutdown(self) -> None:
        if self._reaper is not None:
            self._reaper.cancel()
            with suppress(asyncio.CancelledError):
                await self._reaper
        async with self._lock:
            await self._close_internal()

    async def _list_tabs_info(self, key="") -> list[dict]:
        tabs = []
        for idx, p in enumerate(self._tabs(key)):
            try:
                title = (await p.title())[:120]
            except Exception:
                title = ""
            tabs.append({
                "index": idx,
                "active": p is self._current(key),
                "url": str(p.url or "")[:300],
                "title": title,
            })
        return tabs

    async def _snapshot_page(
        self,
        page,
        *,
        include_screenshot: bool = True,
        max_elements: int = 100,
        text_chars: int = 2500,
        full_page: bool = False,
        extra: dict | None = None,
    ) -> tuple[dict, bytes | None]:
        if not self.is_cursor_enabled():
            await self._clear_cursor(page)
        with suppress(Exception):
            await page.wait_for_load_state("domcontentloaded", timeout=4000)
        snap = await page.evaluate(
            SNAPSHOT_JS,
            {"maxElements": max_elements, "textChars": text_chars},
        )
        try:
            title = (await page.title())[:240]
        except Exception:
            title = ""

        gates = snap.get("gates") or {}
        needs_human = bool(gates.get("captcha") or gates.get("payment"))
        human_hint = ""
        if gates.get("captcha"):
            human_hint = "检测到验证码 / 人机校验，请暂停自动操作，提示用户在内置浏览器窗口中手动完成后再继续。"
        elif gates.get("payment"):
            human_hint = "检测到支付 / 结账页面，请暂停自动操作，由用户在内置浏览器窗口中亲自确认。"
        elif gates.get("password_login"):
            human_hint = "页面包含密码登录框：如需登录，请提示用户在内置浏览器窗口中手动完成登录（内置浏览器会保留登录态）。"

        if google_read_only(page):
            needs_human = True
            human_hint = "Google 对话及账号页面只读，请在前台手动处理。"

        if page.is_closed():
            raise ValueError("标签页已关闭，请重新打开。")
        key = self._page_keys.get(id(page), "")
        console, errors, failed = self._events(page)
        payload = {
            "url": str(page.url or "")[:500],
            "title": title,
            "headless": self._headless,
            "tabs": await self._list_tabs_info(key),
            "viewport": snap.get("viewport"),
            "scroll": snap.get("scroll"),
            "element_count_total": snap.get("element_count_total", 0),
            "elements": snap.get("elements", []),
            "text_preview": snap.get("text_preview", ""),
            "needs_human_action": needs_human,
            "gates": gates,
            "console_errors": list(console)[-6:],
            "page_errors": list(errors)[-6:],
            "failed_requests": list(failed)[-6:],
        }
        if human_hint:
            payload["human_hint"] = human_hint
        if extra:
            payload.update(extra)

        webp_bytes = None
        if include_screenshot:
            shot_opts = {"type": "png", "animations": "disabled"}
            if full_page:
                shot_opts["full_page"] = True
            hide_overlay = self._should_show_cursor()
            if hide_overlay:
                with suppress(Exception):
                    await page.evaluate(SET_CURSOR_VISIBLE_JS, False)
            try:
                png = await page.screenshot(**shot_opts)
            finally:
                if hide_overlay:
                    with suppress(Exception):
                        await page.evaluate(SET_CURSOR_VISIBLE_JS, True)
            webp_bytes = await asyncio.to_thread(encode_agent_webp, png)
            payload["screenshot_bytes"] = len(webp_bytes)

        self._touched = time.monotonic()
        return payload, webp_bytes

    async def _resolve_locator(self, page, step: dict):
        ref = step.get("ref")
        selector = step.get("selector")
        text = step.get("text")
        if ref:
            clean = _sanitize_ref(ref)
            css = f'[data-gb-ref="{clean}"]'
            loc = page.locator(css).first
            return loc, css, f"@{clean}"
        if selector:
            css = str(selector).strip()
            if not css or len(css) > 500:
                raise ValueError("无效的 CSS 选择器。")
            return page.locator(css).first, css, css[:28]
        if text:
            txt = str(text).strip()
            if not txt or len(txt) > 160:
                raise ValueError("无效的文本匹配内容。")
            return page.get_by_text(txt, exact=False).first, None, txt[:28]
        raise ValueError("该动作需要提供 `ref`（如 `e3`）、`selector` 或 `text` 之一。")

    async def _clear_cursor(self, page):
        with suppress(Exception):
            async with asyncio.timeout(.4):
                await page.evaluate("""() => {
                    const state = window.__gb_agent_cursor;
                    if (!state) return;
                    cancelAnimationFrame(state.rafId);
                    clearTimeout(state.fadeTimer);
                    document.getElementById('__gb_agent_hl_root')?.remove();
                    delete window.__gb_agent_cursor;
                }""")

    async def _flash_highlight(
        self,
        page,
        css: str | None,
        label: str,
        *,
        loc=None,
        mode: str = "move",
        double: bool = False,
        move_real_mouse: bool = False,
    ) -> None:
        if not self._should_show_cursor():
            await self._clear_cursor(page)
            return
        box = None
        if loc is not None:
            with suppress(Exception):
                await loc.scroll_into_view_if_needed(timeout=1800)
            with suppress(Exception):
                raw_box = await loc.bounding_box(timeout=1500)
                if isinstance(raw_box, dict) and raw_box.get("width", 0) > 0 and raw_box.get("height", 0) > 0:
                    box = {
                        "x": float(raw_box["x"]),
                        "y": float(raw_box["y"]),
                        "width": float(raw_box["width"]),
                        "height": float(raw_box["height"]),
                    }
        if not box and not css:
            return
        from_x, from_y = self._cursor_pos
        payload: dict = {
            "mode": mode,
            "label": label,
            "selector": css,
            "box": box,
            "double": double,
            "fromX": from_x,
            "fromY": from_y,
            "skipWait": bool(self._headless and self._cursor_force_in_headless),
        }
        with suppress(Exception):
            async with asyncio.timeout(.9):
                res = await page.evaluate(AGENT_CURSOR_JS, payload)
            if isinstance(res, dict) and isinstance(res.get("x"), (int, float)) and isinstance(res.get("y"), (int, float)):
                self._cursor_pos = (float(res["x"]), float(res["y"]))
                if move_real_mouse and not self._headless:
                    with suppress(Exception):
                        await page.mouse.move(self._cursor_pos[0], self._cursor_pos[1], steps=6)

    async def _animate_scroll(self, page, direction: str, amount: int) -> None:
        if not self._should_show_cursor():
            await self._clear_cursor(page)
            return
        with suppress(Exception):
            async with asyncio.timeout(.9):
                vp = await page.evaluate("() => ({w: window.innerWidth || 1280, h: window.innerHeight || 800})")
                w = float(vp.get("w", 1280))
                h = float(vp.get("h", 800))
                x = max(120.0, w * 0.82)
                if direction == "up":
                    from_y, to_y, lbl = h * 0.62, h * 0.34, f"↑ 向上滚动 {amount}px"
                elif direction == "top":
                    from_y, to_y, lbl = h * 0.55, h * 0.16, "↑ 回到顶部"
                elif direction == "bottom":
                    from_y, to_y, lbl = h * 0.42, h * 0.84, "↓ 滚动到底部"
                else:
                    from_y, to_y, lbl = h * 0.38, h * 0.66, f"↓ 向下滚动 {amount}px"
                res = await page.evaluate(
                    AGENT_CURSOR_JS,
                    {
                        "mode": "scroll",
                        "label": lbl,
                        "fromX": x,
                        "fromY": from_y,
                        "toX": x,
                        "toY": to_y,
                        "skipWait": bool(self._headless and self._cursor_force_in_headless),
                    },
                )
                if isinstance(res, dict) and isinstance(res.get("x"), (int, float)) and isinstance(res.get("y"), (int, float)):
                    self._cursor_pos = (float(res["x"]), float(res["y"]))

    async def _wait_after_possible_navigation(self, page, prev_url: str, timeout_ms: int = 4000) -> bool:
        """Wait briefly for navigation if an action triggered a URL change or page reload."""
        deadline = time.monotonic() + (timeout_ms / 1000.0)
        navigated = False
        while time.monotonic() < deadline:
            if page.url != prev_url:
                navigated = True
                break
            await asyncio.sleep(0.12)
        if navigated:
            with suppress(Exception):
                await page.wait_for_load_state("domcontentloaded", timeout=min(6000, timeout_ms + 2000))
            with suppress(Exception):
                await page.wait_for_load_state("networkidle", timeout=1500)
        return navigated

    async def _submit_form(self, page, loc, prev_url):
        if google_read_only(page):
            raise ValueError("请手动处理 Google 页面")
        submitted = await loc.evaluate("""el => {
          const form = el.form || el.closest('form');
          if (!form || !form.requestSubmit || el.isContentEditable ||
              el.tagName === 'TEXTAREA' || el.type === 'password') return false;
          form.requestSubmit();
          return true;
        }""")
        if not submitted:
            raise ValueError("当前控件需要手动确认")
        await self._wait_after_possible_navigation(page, prev_url, timeout_ms=1400)

    async def _safe_click(self, loc, *, double: bool = False) -> None:
        with suppress(Exception):
            await loc.scroll_into_view_if_needed(timeout=2000)
        if google_read_only(loc.page):
            raise ValueError("请手动处理 Google 页面")
        click = loc.dblclick if double else loc.click
        await click(timeout=4500)

    async def open_url(
        self,
        *,
        cid: str,
        tab_key: str = "",
        url: str = "",
        headless: bool = False,
        width: int = 1280,
        height: int = 860,
        include_screenshot: bool = True,
    ) -> tuple[dict, bytes | None]:
        clean_url = validate_public_url(url) if str(url or "").strip() else ""
        async with self._lock:
            page = await self._ensure_started(cid=cid, tab_key=self._tab_key(tab_key),
                                              headless=headless, width=width, height=height)
            if not self._headless:
                with suppress(Exception):
                    await page.bring_to_front()
            if clean_url:
                await page.goto(clean_url, wait_until="domcontentloaded", timeout=20_000)
                with suppress(Exception):
                    await page.wait_for_load_state("networkidle", timeout=3000)
            elif str(page.url or "") in ("", "about:blank"):
                await page.set_content(WELCOME_HTML, wait_until="domcontentloaded")
            return await self._snapshot_page(page, include_screenshot=include_screenshot)

    async def snapshot(
        self,
        *,
        cid: str,
        tab_key: str = "",
        include_screenshot: bool = True,
        max_elements: int = 100,
        text_chars: int = 2500,
        full_page: bool = False,
    ) -> tuple[dict, bytes | None]:
        async with self._lock:
            self._check_owner(cid)
            key = self._tab_key(tab_key)
            page = await self._tab(key)
            self._owner_cid = cid
            await self._sync_imported_cookies()
            return await self._snapshot_page(
                page,
                include_screenshot=include_screenshot,
                max_elements=max_elements,
                text_chars=text_chars,
                full_page=full_page,
            )

    async def run_actions(
        self,
        *,
        cid: str,
        tab_key: str = "",
        steps: list[dict],
        include_screenshot: bool = True,
    ) -> tuple[dict, bytes | None]:
        if not steps or len(steps) > 15:
            raise ValueError("`actions_json` 需为包含 1 到 15 个动作对象的 JSON 数组。")
        async with self._lock:
            self._check_owner(cid)
            scope_key = self._tab_key(tab_key)
            pages = self._tabs(scope_key)
            if not pages:
                # Convenience: if first step is goto, auto-launch visible built-in browser
                if str(steps[0].get("action") or "").lower() == "goto":
                    page = await self._ensure_started(cid=cid, tab_key=scope_key, headless=False)
                else:
                    raise ValueError("内置浏览器尚未打开，请先调用 `browser_open`。")
            else:
                page = await self._tab(scope_key)
                self._owner_cid = cid
                await self._sync_imported_cookies()

            if not self._headless:
                with suppress(Exception):
                    await page.bring_to_front()

            executed = []
            extracted = []
            for idx, step in enumerate(steps, start=1):
                if not isinstance(step, dict):
                    raise ValueError(f"第 {idx} 步动作必须是 JSON 对象。")
                act = str(step.get("action") or "").strip().lower()
                if google_read_only(page) and act not in {"wait", "extract", "switch_tab", "new_tab", "goto"}:
                    break
                if act == "press" and re.search(r"(enter|return|\r|\n)", str(step.get("key", "")), re.I):
                    raise ValueError("请手动确认发送，禁止模拟回车")
                if act == "goto":
                    target_url = validate_public_url(step.get("url", ""))
                    await page.goto(target_url, wait_until="domcontentloaded", timeout=20_000)
                    with suppress(Exception):
                        await page.wait_for_load_state("networkidle", timeout=2500)
                    executed.append({"step": idx, "action": "goto", "url": page.url})
                elif act == "click":
                    loc, css, lbl = await self._resolve_locator(page, step)
                    prev_url = page.url
                    is_dbl = bool(step.get("double"))
                    await self._flash_highlight(
                        page,
                        css,
                        f"{'双击' if is_dbl else '点击'} {lbl}",
                        loc=loc,
                        mode="click",
                        double=is_dbl,
                        move_real_mouse=True,
                    )
                    if google_read_only(page):
                        break
                    await self._safe_click(loc, double=is_dbl)
                    await self._wait_after_possible_navigation(page, prev_url, timeout_ms=2500)
                    # Follow newly opened tab if click opened a new page
                    if self._current(scope_key) in self._tabs(scope_key):
                        page = self._current(scope_key)
                    executed.append({"step": idx, "action": "click", "target": lbl})
                elif act == "fill":
                    loc, css, lbl = await self._resolve_locator(page, step)
                    val = str(step.get("value") if "value" in step else step.get("text", ""))
                    prev_url = page.url
                    await self._flash_highlight(page, css, f"输入 {lbl}", loc=loc, mode="click")
                    with suppress(Exception):
                        await loc.scroll_into_view_if_needed(timeout=2000)
                    if google_read_only(page):
                        break
                    await loc.fill(val, timeout=6000)
                    if step.get("submit"):
                        await self._submit_form(page, loc, prev_url)
                    executed.append({"step": idx, "action": "fill", "target": lbl, "submit": bool(step.get("submit"))})
                elif act == "type":
                    loc, css, lbl = await self._resolve_locator(page, step)
                    val = str(step.get("value") if "value" in step else step.get("text", ""))
                    await self._flash_highlight(page, css, f"键入 {lbl}", loc=loc, mode="click")
                    if google_read_only(page):
                        break
                    await loc.click(timeout=8000)
                    if google_read_only(page):
                        break
                    await loc.press_sequentially(val, delay=25, timeout=12000)
                    if step.get("submit"):
                        await self._submit_form(page, loc, page.url)
                    executed.append({"step": idx, "action": "type", "target": lbl})
                elif act == "press":
                    key = str(step.get("key") or "").strip()
                    if not key or len(key) > 60:
                        raise ValueError("press 动作需要有效的 `key`（如 Escape、Tab）。")
                    if step.get("ref") or step.get("selector") or step.get("text"):
                        loc, css, lbl = await self._resolve_locator(page, step)
                        await self._flash_highlight(page, css, f"按键 {key}", loc=loc, mode="move")
                        if google_read_only(page):
                            break
                        await loc.press(key, timeout=8000)
                    else:
                        await page.keyboard.press(key)
                    await asyncio.sleep(0.2)
                    executed.append({"step": idx, "action": "press", "key": key})
                elif act == "select":
                    loc, css, lbl = await self._resolve_locator(page, step)
                    val = str(step.get("value") or "")
                    await self._flash_highlight(page, css, f"选择 {lbl}", loc=loc, mode="click")
                    if google_read_only(page):
                        break
                    try:
                        await loc.select_option(value=val, timeout=6000)
                    except Exception:
                        await loc.select_option(label=val, timeout=6000)
                    executed.append({"step": idx, "action": "select", "target": lbl})
                elif act == "hover":
                    loc, css, lbl = await self._resolve_locator(page, step)
                    await self._flash_highlight(page, css, f"悬停 {lbl}", loc=loc, mode="move", move_real_mouse=True)
                    if google_read_only(page):
                        break
                    await loc.hover(timeout=8000)
                    executed.append({"step": idx, "action": "hover", "target": lbl})
                elif act == "scroll":
                    direction = str(step.get("direction") or "down").lower()
                    amount = max(50, min(4000, int(step.get("amount") or 650)))
                    await self._animate_scroll(page, direction, amount)
                    if direction == "top":
                        await page.evaluate("() => window.scrollTo({top: 0, behavior: 'instant'})")
                    elif direction == "bottom":
                        await page.evaluate("() => window.scrollTo({top: document.documentElement.scrollHeight, behavior: 'instant'})")
                    elif direction == "up":
                        await page.mouse.wheel(0, -amount)
                    else:
                        await page.mouse.wheel(0, amount)
                    await asyncio.sleep(0.2)
                    executed.append({"step": idx, "action": "scroll", "direction": direction})
                elif act == "wait":
                    if step.get("text"):
                        await page.get_by_text(str(step["text"]), exact=False).first.wait_for(
                            state="visible",
                            timeout=min(10000, max(500, int(step.get("ms") or 5000))),
                        )
                    else:
                        ms = max(50, min(6000, int(step.get("ms") or 800)))
                        await asyncio.sleep(ms / 1000.0)
                    executed.append({"step": idx, "action": "wait"})
                elif act == "back":
                    await page.go_back(wait_until="domcontentloaded", timeout=15_000)
                    executed.append({"step": idx, "action": "back", "url": page.url})
                elif act == "forward":
                    await page.go_forward(wait_until="domcontentloaded", timeout=15_000)
                    executed.append({"step": idx, "action": "forward", "url": page.url})
                elif act == "reload":
                    await page.reload(wait_until="domcontentloaded", timeout=15_000)
                    executed.append({"step": idx, "action": "reload", "url": page.url})
                elif act == "new_tab":
                    page = await self._new_tab(scope_key)
                    if step.get("url"):
                        await page.goto(validate_public_url(step["url"]), wait_until="domcontentloaded", timeout=20_000)
                    executed.append({"step": idx, "action": "new_tab", "url": page.url})
                elif act == "switch_tab":
                    tab_idx = int(step.get("index", 0))
                    live = self._tabs(scope_key)
                    if not (0 <= tab_idx < len(live)):
                        raise ValueError(f"标签页索引 {tab_idx} 超出范围（共 {len(live)} 个）。")
                    page = live[tab_idx]
                    self._select(scope_key, page)
                    with suppress(Exception):
                        await page.bring_to_front()
                    executed.append({"step": idx, "action": "switch_tab", "index": tab_idx, "url": page.url})
                elif act == "close_tab":
                    live = self._tabs(scope_key)
                    tab_idx = int(step.get("index", live.index(page) if page in live else 0))
                    if not (0 <= tab_idx < len(live)):
                        raise ValueError(f"标签页索引 {tab_idx} 超出范围。")
                    target_p = live[tab_idx]
                    await target_p.close()
                    rem = self._tabs(scope_key)
                    page = self._select(scope_key, rem[-1]) if rem else await self._new_tab(scope_key)
                    executed.append({"step": idx, "action": "close_tab", "index": tab_idx})
                elif act == "extract":
                    sel = str(step.get("selector") or "body").strip()
                    max_c = max(200, min(16000, int(step.get("max_chars") or 4000)))
                    txt = (await page.locator(sel).first.inner_text(timeout=6000)).strip()[:max_c]
                    extracted.append({"selector": sel, "text": txt})
                    executed.append({"step": idx, "action": "extract", "selector": sel, "chars": len(txt)})
                else:
                    raise ValueError(
                        f"不支持的动作 `{act}`。支持：goto/click/fill/type/press/select/hover/scroll/wait/back/forward/reload/new_tab/switch_tab/close_tab/extract"
                    )

            extra = {"executed_steps": executed}
            if extracted:
                extra["extracted"] = extracted
            return await self._snapshot_page(page, include_screenshot=include_screenshot, extra=extra)

    async def manage_tabs(self, *, cid: str, action: str = "list", index: int = 0, url: str = "") -> dict:
        async with self._lock:
            self._check_owner(cid)
            pages = self._tabs("")
            if not pages:
                if action == "new":
                    page = await self._ensure_started(cid=cid, headless=False)
                    if url:
                        await page.goto(validate_public_url(url), wait_until="domcontentloaded", timeout=20_000)
                    return {"action": "new", "tabs": await self._list_tabs_info()}
                return {"action": action, "running": False, "tabs": []}

            if action == "list":
                return {"action": "list", "running": True, "tabs": await self._list_tabs_info()}
            if action == "new":
                p = await self._context.new_page()
                self._hook_page(p)
                self._active_page = p
                if url:
                    await p.goto(validate_public_url(url), wait_until="domcontentloaded", timeout=20_000)
                with suppress(Exception):
                    await p.bring_to_front()
                return {"action": "new", "running": True, "tabs": await self._list_tabs_info()}
            if action == "switch":
                if not (0 <= index < len(pages)):
                    raise ValueError(f"标签页索引 {index} 超出范围（共 {len(pages)} 个）。")
                self._active_page = pages[index]
                with suppress(Exception):
                    await self._active_page.bring_to_front()
                return {"action": "switch", "running": True, "tabs": await self._list_tabs_info()}
            if action == "close":
                if not (0 <= index < len(pages)):
                    raise ValueError(f"标签页索引 {index} 超出范围（共 {len(pages)} 个）。")
                await pages[index].close()
                rem = self._tabs("")
                self._active_page = rem[-1] if rem else None
                return {"action": "close", "running": bool(rem), "tabs": await self._list_tabs_info()}
            raise ValueError("action 仅支持 list / switch / new / close。")

    async def close(self, *, clear_profile: bool = False, cid=None) -> dict:
        async with self._lock:
            if cid is not None:
                self._check_owner(cid)
            await self._close_internal()
            cleared = False
            if clear_profile and self.profile_dir.exists():
                from gemini_bridge.state_io import resource_lock
                with resource_lock(self.profile_dir.parent / "browser-session", timeout=0):
                    await asyncio.to_thread(shutil.rmtree, self.profile_dir)
                    cleared = True
            return {"closed": True, "profile_cleared": cleared}
