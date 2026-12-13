import { uploadCookiesToNative } from "./api.js";

const ext = globalThis.browser ?? globalThis.chrome;
const COOKIE_SYNC_META_KEY = "gemini_bridge_cookie_sync_meta_v1";

const statusEl = document.getElementById("status");
const syncBtn = document.getElementById("syncBtn");
const cancelBtn = document.getElementById("cancelBtn");

function setStatus(text, tone = "") {
  statusEl.textContent = text;
  statusEl.className = `status ${tone}`.trim();
}

function requestCookiesPermission() {
  const query = { permissions: ["cookies"], origins: ["<all_urls>"] };
  if (globalThis.browser?.permissions?.request) {
    return ext.permissions.request(query);
  }
  return new Promise((resolve, reject) => {
    try {
      ext.permissions.request(query, (granted) => {
        const err = globalThis.chrome?.runtime?.lastError;
        if (err) reject(new Error(err.message || "申请浏览器 Cookies 权限失败"));
        else resolve(Boolean(granted));
      });
    } catch (err) {
      reject(err);
    }
  });
}

function getAllCookies() {
  if (globalThis.browser?.cookies?.getAll) {
    return ext.cookies.getAll({});
  }
  return new Promise((resolve, reject) => {
    try {
      ext.cookies.getAll({}, (list) => {
        const err = globalThis.chrome?.runtime?.lastError;
        if (err) reject(new Error(err.message || "读取 Cookies 失败"));
        else resolve(Array.isArray(list) ? list : []);
      });
    } catch (err) {
      reject(err);
    }
  });
}

function saveMeta(meta) {
  const area = ext?.storage?.local;
  if (!area) return Promise.resolve();
  const payload = { [COOKIE_SYNC_META_KEY]: meta };
  if (globalThis.browser?.storage?.local?.set) {
    return area.set(payload).catch(() => {});
  }
  return new Promise((resolve) => {
    try {
      area.set(payload, () => resolve());
    } catch {
      resolve();
    }
  });
}

cancelBtn.addEventListener("click", () => window.close());

syncBtn.addEventListener("click", async () => {
  syncBtn.disabled = true;
  cancelBtn.disabled = true;
  try {
    setStatus("正在请求浏览器 Cookies 读取授权…");
    const granted = await requestCookiesPermission();
    if (!granted) {
      setStatus("未授予读取权限，已取消同步。", "err");
      syncBtn.disabled = false;
      cancelBtn.disabled = false;
      return;
    }
    setStatus("正在读取当前浏览器 Cookies 并写入本机内置浏览器…");
    const cookies = await getAllCookies();
    const res = await uploadCookiesToNative(cookies);
    const meta = {
      hasSynced: true,
      count: Number(res?.count || 0),
      syncedAt: Number(res?.syncedAt || Date.now() / 1000),
    };
    await saveMeta(meta);
    setStatus(`同步成功：共导入 ${meta.count} 条 Cookies，内置浏览器下次访问自动生效。`, "ok");
    setTimeout(() => window.close(), 1300);
  } catch (err) {
    setStatus(`同步失败：${err?.message || String(err)}`, "err");
    syncBtn.disabled = false;
    cancelBtn.disabled = false;
  }
});
