// 跨浏览器 Native Messaging v1 + 独立桌面伴侣同进程桥接客户端
// 兼容 Firefox browser.*、Chrome / Edge / Brave chrome.* 以及 pywebview 桌面伴侣

export const HOST = "com.geminibridge.host";

export function isDesktopApp() {
  try {
    const proto = globalThis.location?.protocol ?? "";
    if (proto === "moz-extension:" || proto === "chrome-extension:") return false;
    if (globalThis.__GEMINI_BRIDGE_DESKTOP__ === true) return true;
    if (typeof globalThis.pywebview?.api?.dispatch === "function") return true;
    const search = globalThis.location?.search ?? "";
    return new URLSearchParams(search).get("desktop") === "1";
  } catch {
    return false;
  }
}

function waitForDesktopApi(timeoutMs = 5000) {
  if (typeof globalThis.pywebview?.api?.dispatch === "function") {
    return Promise.resolve(globalThis.pywebview.api);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (ok, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      globalThis.removeEventListener?.("pywebviewready", onReady);
      if (ok) resolve(val);
      else reject(val);
    };
    const onReady = () => {
      if (typeof globalThis.pywebview?.api?.dispatch === "function") {
        finish(true, globalThis.pywebview.api);
      }
    };
    const timer = setTimeout(() => {
      if (typeof globalThis.pywebview?.api?.dispatch === "function") {
        finish(true, globalThis.pywebview.api);
      } else {
        finish(
          false,
          Object.assign(new Error("桌面伴侣桥接尚未就绪，请稍后刷新重试。"), {
            code: "desktop_not_ready",
          })
        );
      }
    }, timeoutMs);
    globalThis.addEventListener?.("pywebviewready", onReady, { once: true });
  });
}

function classifyNativeError(rawMessage) {
  const text = String(rawMessage ?? "");
  const lower = text.toLowerCase();
  if (
    lower.includes("specified native messaging host not found") ||
    lower.includes("no such native application") ||
    lower.includes("native host has exited") ||
    lower.includes("access to the specified native messaging host is forbidden")
  ) {
    return {
      code: "host_not_installed",
      message: "未检测到本机 Gemini Bridge 通信助手（请先运行安装脚本并注册当前浏览器）。",
    };
  }
  return {
    code: "native_disconnected",
    message: text || "无法连接到本机 Gemini Bridge 助手。",
  };
}

// 持久化 Native Messaging 长连接管道（单次启动 native_host，避免每次轮询冷启 cmd.exe + python.exe 造成 400ms+ 延迟与杀软扫描抖动）
const NATIVE_IDLE_DISCONNECT_MS = 60000;
const NATIVE_DEFAULT_TIMEOUT_MS = 18000;
const NATIVE_LONG_OPS = new Set(["repo.apply_update", "repo.check_update", "approvals.decide", "tunnel.refresh"]);

const nativePool = {
  host: null,
  port: null,
  usedCount: 0,
  active: null,
  queue: [],
  idleTimer: null,
};

function getConnectNativeFn() {
  if (typeof globalThis.browser?.runtime?.connectNative === "function") {
    return (host) => globalThis.browser.runtime.connectNative(host);
  }
  if (typeof globalThis.chrome?.runtime?.connectNative === "function") {
    return (host) => globalThis.chrome.runtime.connectNative(host);
  }
  return null;
}

function clearNativeIdleTimer() {
  if (nativePool.idleTimer !== null) {
    clearTimeout(nativePool.idleTimer);
    nativePool.idleTimer = null;
  }
}

function scheduleNativeIdleClose() {
  clearNativeIdleTimer();
  if (!nativePool.port || nativePool.active || nativePool.queue.length > 0) return;
  nativePool.idleTimer = setTimeout(() => {
    nativePool.idleTimer = null;
    if (!nativePool.active && nativePool.queue.length === 0 && nativePool.port) {
      const stale = nativePool.port;
      nativePool.port = null;
      nativePool.host = null;
      nativePool.usedCount = 0;
      try {
        stale.disconnect();
      } catch {}
    }
  }, NATIVE_IDLE_DISCONNECT_MS);
  nativePool.idleTimer?.unref?.();
}

function detachNativePort(port, reasonMessage = "") {
  if (nativePool.port !== port) return;
  nativePool.port = null;
  nativePool.host = null;
  nativePool.usedCount = 0;
  clearNativeIdleTimer();
  try {
    port?.disconnect?.();
  } catch {}
  const active = nativePool.active;
  if (active && active.port === port) {
    nativePool.active = null;
    clearTimeout(active.timer);
    if (active.wasReused && !active.retried &&
        ["dashboard.get", "activity.list", "approvals.list", "path.read_attachment"].includes(active.payload.op)) {
      // 长连接被系统/空闲回收时静默重连重试 1 次
      active.retried = true;
      nativePool.queue.unshift(active);
      pumpNativeQueue();
      return;
    }
    const info = classifyNativeError(reasonMessage || "Native host has exited.");
    active.reject(Object.assign(new Error(info.message), { code: info.code }));
  }
  if (nativePool.queue.length > 0) {
    pumpNativeQueue();
  }
}

function ensureNativePort(host) {
  if (nativePool.port && nativePool.host === host) {
    return { port: nativePool.port, wasReused: nativePool.usedCount > 0 };
  }
  if (nativePool.port) {
    const oldPort = nativePool.port;
    nativePool.port = null;
    nativePool.host = null;
    nativePool.usedCount = 0;
    try {
      oldPort.disconnect();
    } catch {}
  }
  const connectFn = getConnectNativeFn();
  if (!connectFn) return null;
  const port = connectFn(host);
  nativePool.port = port;
  nativePool.host = host;
  nativePool.usedCount = 0;

  port.onMessage?.addListener?.((reply) => {
    const active = nativePool.active;
    if (!active || active.port !== port) return;
    nativePool.active = null;
    clearTimeout(active.timer);
    nativePool.usedCount += 1;
    active.resolve(reply);
    pumpNativeQueue();
  });

  port.onDisconnect?.addListener?.(() => {
    const errMsg =
      port.error?.message ||
      globalThis.chrome?.runtime?.lastError?.message ||
      globalThis.browser?.runtime?.lastError?.message ||
      "Native host has exited.";
    detachNativePort(port, errMsg);
  });

  return { port, wasReused: false };
}

function pumpNativeQueue() {
  if (nativePool.active) return;
  const next = nativePool.queue.shift();
  if (!next) {
    scheduleNativeIdleClose();
    return;
  }
  clearNativeIdleTimer();
  let conn = null;
  try {
    conn = ensureNativePort(next.host);
  } catch (err) {
    const info = classifyNativeError(err?.message ?? err);
    next.reject(Object.assign(new Error(info.message), { code: info.code }));
    queueMicrotask(pumpNativeQueue);
    return;
  }
  if (!conn?.port) {
    next.reject(
      Object.assign(new Error("当前浏览器环境未提供本机通信接口（nativeMessaging）。"), {
        code: "unavailable",
      })
    );
    queueMicrotask(pumpNativeQueue);
    return;
  }
  next.port = conn.port;
  next.wasReused = conn.wasReused;
  const timeoutMs = NATIVE_LONG_OPS.has(next.payload?.op) ? 120000 : NATIVE_DEFAULT_TIMEOUT_MS;
  next.timer = setTimeout(() => {
    if (nativePool.active === next) {
      nativePool.active = null;
      const stale = next.port;
      if (nativePool.port === stale) {
        nativePool.port = null;
        nativePool.host = null;
        nativePool.usedCount = 0;
      }
      try {
        stale?.disconnect?.();
      } catch {}
      next.reject(Object.assign(new Error("本机助手响应超时，请稍后重试。"), { code: "native_timeout" }));
      pumpNativeQueue();
    }
  }, timeoutMs);
  nativePool.active = next;
  try {
    conn.port.postMessage(next.payload);
  } catch (err) {
    detachNativePort(conn.port, err?.message ?? String(err));
  }
}

async function sendNativeRaw(host, payload) {
  if (isDesktopApp()) {
    const api = await waitForDesktopApi();
    return api.dispatch(payload);
  }
  if (getConnectNativeFn()) {
    return new Promise((resolve, reject) => {
      nativePool.queue.push({ host, payload, resolve, reject, retried: false, port: null, wasReused: false, timer: null });
      pumpNativeQueue();
    });
  }
  if (globalThis.browser?.runtime?.sendNativeMessage) {
    return globalThis.browser.runtime.sendNativeMessage(host, payload).catch((err) => {
      const info = classifyNativeError(err?.message ?? err);
      throw Object.assign(new Error(info.message), { code: info.code });
    });
  }
  if (globalThis.chrome?.runtime?.sendNativeMessage) {
    return new Promise((resolve, reject) => {
      try {
        globalThis.chrome.runtime.sendNativeMessage(host, payload, (reply) => {
          const lastErr = globalThis.chrome.runtime.lastError;
          if (lastErr) {
            const info = classifyNativeError(lastErr.message);
            reject(Object.assign(new Error(info.message), { code: info.code }));
            return;
          }
          resolve(reply);
        });
      } catch (err) {
        const info = classifyNativeError(err?.message ?? err);
        reject(Object.assign(new Error(info.message), { code: info.code }));
      }
    });
  }
  return Promise.reject(
    Object.assign(new Error("当前浏览器环境未提供本机通信接口（nativeMessaging）。"), {
      code: "unavailable",
    })
  );
}

async function request(op, fields = {}) {
  const reply = await sendNativeRaw(HOST, { v: 1, op, ...fields });
  if (reply?.v !== 1 || reply.ok !== true) {
    throw Object.assign(new Error(reply?.error?.message ?? "本机消息协议不匹配"), {
      code: reply?.error?.code ?? "protocol",
    });
  }
  return reply.data;
}

export const getDashboard = () => request("dashboard.get");

export async function revokeConnection(connectionId, confirmed) {
  if (confirmed !== true || typeof connectionId !== "string" || !/^link-[0-9a-f]{32}$/.test(connectionId)) {
    throw new Error("请确认要吊销的连接身份。");
  }
  return request("connections.revoke", { connectionId, confirmed });
}

export const saveProjectPolicy = (projectId, policy, revision) =>
  request("policy.save", { projectId, policy, revision });

export async function listApprovals() {
  const items = [];
  let cursor = null;
  do {
    const page = await request("approvals.list", cursor ? { cursor } : {});
    items.push(...(page?.items ?? []));
    cursor = page?.nextCursor ?? null;
  } while (cursor);
  return { items };
}

export const decideApproval = (id, decision) => request("approvals.decide", { id, decision });

export const listActivity = (cursor = null, context = null) => {
  const fields = { cursor };
  for (const key of ["chatPath", "since", "sessionPath", "connectionId", "projectId", "keyword", "recordTotals"]) {
    if (context?.[key] !== undefined) fields[key] = context[key];
  }
  return request("activity.list", fields);
};

export const revealPath = (path, projectId = null) => request("path.reveal", { path, projectId });

export const readAttachmentChunk = (path, projectId = null, offset = 0, length = 393216) =>
  request("path.read_attachment", { path, projectId, offset, length });

export const checkRepoUpdate = (force = false) => request("repo.check_update", { force: Boolean(force) });

export const applyRepoUpdate = (downloadUrl, targetVersion = "") =>
  request("repo.apply_update", { downloadUrl, ...(targetVersion ? { targetVersion } : {}) });

export const refreshTunnel = () => request("tunnel.refresh");

export const triggerDesktopAlert = ({
  title,
  message,
  level = "normal",
  sound = false,
  volume = 80,
  duration = 12,
} = {}) =>
  request("ui.desktop_alert", {
    title: String(title || "Gemini Bridge 等待授权").slice(0, 80),
    message: String(message || "有待确认的操作，点击切回 Gemini 处理。").slice(0, 220),
    level: level === "high" ? "high" : "normal",
    sound: Boolean(sound),
    volume: Math.max(0, Math.min(100, Math.round(Number(volume ?? 80)))),
    duration: Number.isInteger(duration) ? duration : 12,
  });

export const clearDesktopAlert = () => request("ui.desktop_alert_clear");

export const consumeDesktopAlertFocus = (token = "") =>
  request("ui.desktop_alert_consume_focus", token ? { token: String(token) } : {});

export const playNativeAlertSound = (level = "normal", volume = 80) =>
  request("ui.alert_sound", {
    level: level === "high" ? "high" : "normal",
    volume: Math.max(0, Math.min(100, Math.round(Number(volume ?? 80)))),
  });

export const syncBrowserCookiesPhase = (payload) => request("ui.browser_cookies_sync", payload);

export const listSubagentTasks = (status = "", limit = 25) =>
  request("subagent.list", { ...(status ? { status: String(status) } : {}), limit: Number(limit) || 25 });

export const enqueueSubagentTask = (payload = {}) =>
  request("subagent.enqueue", {
    title: String(payload.title || ""),
    instructions: String(payload.instructions || ""),
    ...(payload.targetModel ? { targetModel: String(payload.targetModel) } : {}),
    ...(payload.fromModel ? { fromModel: String(payload.fromModel) } : {}),
    ...(payload.workspace ? { workspace: String(payload.workspace) } : {}),
    ...(payload.workspacePath ? { workspacePath: String(payload.workspacePath) } : {}),
  });

export const claimSubagentTask = (id) => request("subagent.claim", { id: String(id || "") });

export const deleteSubagentTask = (id) => request("subagent.delete", { id: String(id || "") });

export const clearDoneSubagentTasks = () => request("subagent.clear_done");

export const setSubagentSettings = (updates = {}) => {
  const payload = typeof updates.revision === "string" ? { revision: updates.revision } : {};
  for (const k of ["orchestratorEnabled", "delegateBrowser", "delegateHeavy"]) {
    if (k in updates) payload[k] = Boolean(updates[k]);
  }
  return request("subagent.settings_set", payload);
};

const COOKIE_CHUNK_MAX_BYTES = 4600;
const textEncoder = typeof TextEncoder === "function" ? new TextEncoder() : null;

function utf8ByteLength(str) {
  if (textEncoder) return textEncoder.encode(str).length;
  return str.length * 2;
}

const EXCLUDED_COOKIE_DOMAINS = [
  "google.com",
  "googleapis.com",
  "gstatic.com",
  "googleusercontent.com",
  "youtube.com",
  "withgoogle.com",
];

function isExcludedCookieDomain(domain) {
  const host = String(domain || "").trim().toLowerCase().replace(/^\.+/, "");
  if (!/^\.?[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(domain)) return true;
  return EXCLUDED_COOKIE_DOMAINS.some((d) => host === d || host.endsWith("." + d));
}

function normalizeBrowserCookie(c) {
  if (!c || typeof c.name !== "string" || !c.name || typeof c.domain !== "string" || !c.domain) return null;
  if (isExcludedCookieDomain(c.domain)) return null;
  const item = {
    name: c.name,
    value: String(c.value ?? ""),
    domain: c.domain,
    path: typeof c.path === "string" && c.path ? c.path : "/",
    httpOnly: Boolean(c.httpOnly),
    secure: Boolean(c.secure),
  };
  if (typeof c.expirationDate === "number" && Number.isFinite(c.expirationDate) && c.expirationDate > 0) {
    item.expires = c.expirationDate;
  }
  if (typeof c.sameSite === "string" && c.sameSite) {
    item.sameSite = c.sameSite;
  }
  return item;
}

export async function uploadCookiesToNative(rawCookies) {
  const batchId = `ck_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await syncBrowserCookiesPhase({ phase: "begin", batchId });
  let chunk = [];
  let chunkBytes = 120;
  const flush = async () => {
    if (chunk.length === 0) return;
    await syncBrowserCookiesPhase({ phase: "chunk", batchId, cookies: chunk });
    chunk = [];
    chunkBytes = 120;
  };
  for (const raw of Array.isArray(rawCookies) ? rawCookies : []) {
    const item = normalizeBrowserCookie(raw);
    if (!item) continue;
    const itemBytes = utf8ByteLength(JSON.stringify(item)) + 2;
    if (itemBytes > COOKIE_CHUNK_MAX_BYTES) continue;
    if (chunk.length >= 40 || chunkBytes + itemBytes > COOKIE_CHUNK_MAX_BYTES) {
      await flush();
    }
    chunk.push(item);
    chunkBytes += itemBytes;
  }
  await flush();
  return syncBrowserCookiesPhase({ phase: "commit", batchId });
}

export const setBridgePreferences = async (prefs) => {
  if (!prefs || typeof prefs !== "object") {
    throw Object.assign(new Error("无效的设置值。"), { code: "invalid_request" });
  }
  const payload = {};
  for (const [k, v] of Object.entries(prefs)) {
    if (k === "disableSessionTickets" || k === "autoMemoryAnchor") {
      if (typeof v !== "boolean") {
        throw Object.assign(new Error("无效的开关设置值。"), { code: "invalid_request" });
      }
      payload[k] = v;
    } else if (k === "customMemoryDir") {
      if (typeof v !== "string") {
        throw Object.assign(new Error("记忆库路径必须是字符串。"), { code: "invalid_request" });
      }
      payload[k] = v;
    } else {
      throw Object.assign(new Error("无效的设置项。"), { code: "invalid_request" });
    }
  }
  if (Object.keys(payload).length === 0) {
    throw Object.assign(new Error("无效的设置值。"), { code: "invalid_request" });
  }
  return request("settings.set", payload);
};

export const openMemoryDir = (kind = "memory") =>
  request("memory.open_dir", { kind: kind === "checkpoints" ? "checkpoints" : "memory" });

export const pickMemoryDir = (initialPath = "") =>
  request("memory.pick_dir", initialPath ? { initialPath: String(initialPath) } : {});

export const listMemoryVault = ({ query = "", project = "", kind = "", limit = 200 } = {}) => {
  const payload = {};
  if (query) payload.query = String(query);
  if (project && project !== "all") payload.project = String(project);
  if (kind && kind !== "all") payload.kind = String(kind);
  if (Number.isInteger(limit) && limit > 0) payload.limit = limit;
  return request("memory.list", payload);
};

export const saveMemoryVaultItem = ({ id = "", title = "", content = "", kind = "pin", project = "global", tags = "", refs = [] } = {}) => {
  const payload = {
    title: String(title ?? ""),
    content: String(content ?? ""),
    kind: String(kind || "pin"),
    project: String(project || "global"),
    tags: Array.isArray(tags) ? tags : String(tags ?? ""),
    refs: Array.isArray(refs) ? refs : [],
  };
  if (id) payload.id = String(id);
  return request("memory.save", payload);
};

export const deleteMemoryVaultItem = (id) => request("memory.delete", { id: String(id ?? "") });

export const readCheckpointVaultItem = (id, maxChars = 8000) =>
  request("memory.checkpoint_read", {
    id: String(id ?? ""),
    ...(Number.isInteger(maxChars) && maxChars > 0 ? { maxChars } : {}),
  });

export const deleteCheckpointVaultItem = (id) => request("memory.checkpoint_delete", { id: String(id ?? "") });

export const addWorkspace = (path, name = "", makeDefault = false) =>
  request("projects.add", { path, name, makeDefault });

export async function removeWorkspace(projectId) {
  const pid = String(projectId ?? "").trim();
  if (isDesktopApp()) {
    const api = await waitForDesktopApi();
    if (typeof api.remove_project === "function") {
      const reply = await api.remove_project(pid);
      if (!reply?.ok) {
        throw Object.assign(new Error(reply?.error || "移除工作区失败。"), {
          code: reply?.code || "remove_failed",
        });
      }
      return reply;
    }
  }
  return request("projects.remove", { projectId: pid });
}

export async function setDefaultWorkspace(projectId) {
  const pid = String(projectId ?? "").trim();
  if (isDesktopApp()) {
    const api = await waitForDesktopApi();
    if (typeof api.set_default_project === "function") {
      const reply = await api.set_default_project(pid);
      if (!reply?.ok) {
        throw Object.assign(new Error(reply?.error || "切换默认工作区失败。"), {
          code: reply?.code || "set_default_failed",
        });
      }
      return reply;
    }
  }
  return request("projects.set_default", { projectId: pid });
}

export const stopCall = (id) => request("calls.stop", { id });

export const enqueueNote = (text, mode = "note", cid = "*", options = {}) =>
  request("notes.enqueue", {
    text,
    mode,
    cid,
    ...(options?.sessionPath ? { sessionPath: options.sessionPath } : {}),
    ...(options?.scope ? { scope: options.scope } : {}),
    ...(options?.from ? { from: options.from } : {}),
  });

export const cancelNote = (id) => request("notes.cancel", { id });

export const chatTicket = (cid, path, draftToken, lookupOnly = false) =>
  request("session.ticket", { cid, path, lookupOnly, ...(draftToken ? { draftToken } : {}) });

export const setSessionMode = (cid, path, mode) =>
  request("session.mode", { cid, path, mode });

// 以下为独立桌面伴侣专属桥接调用（浏览器扩展环境不使用）
export async function getDesktopInfo() {
  const api = await waitForDesktopApi();
  return api.get_desktop_info();
}

export async function approveLink(rawCode) {
  const api = await waitForDesktopApi();
  return api.approve_link(String(rawCode ?? ""));
}

export async function pickFolderAndAdd() {
  const api = await waitForDesktopApi();
  return api.pick_folder_and_add();
}

export async function copyDesktopText(text) {
  const api = await waitForDesktopApi();
  return api.copy_text(String(text ?? ""));
}

export async function setAlwaysOnTop(enabled) {
  const api = await waitForDesktopApi();
  return api.set_always_on_top(Boolean(enabled));
}

export async function openSkillFolder() {
  const api = await waitForDesktopApi();
  return api.open_skill_folder();
}

export async function startDesktopService(config) {
  const api = await waitForDesktopApi();
  return api.start_service(config ?? null);
}

export async function stopDesktopService() {
  const api = await waitForDesktopApi();
  return api.stop_service();
}

export async function restartDesktopService(config) {
  const api = await waitForDesktopApi();
  return api.restart_service(config ?? null);
}

export async function rotateSecretUrl() {
  const api = await waitForDesktopApi();
  return api.rotate_secret_url();
}
