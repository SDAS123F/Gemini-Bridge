// 跨浏览器 MV3 内容脚本入口：在 https://gemini.google.com/* 下按模块加载隔离的 Shadow DOM 控制台

(async () => {
  if (globalThis.__GEMINI_BRIDGE_OVERLAY_BOOTED__) return;
  globalThis.__GEMINI_BRIDGE_OVERLAY_BOOTED__ = true;

  const ext = globalThis.browser ?? globalThis.chrome;
  if (!ext?.runtime?.getURL) return;

  const CHANNEL = "gemini-bridge-v1";

  function sendRuntimeMessage(payload) {
    if (globalThis.browser?.runtime?.sendMessage) {
      return globalThis.browser.runtime.sendMessage(payload);
    }
    return new Promise((resolve, reject) => {
      try {
        globalThis.chrome.runtime.sendMessage(payload, (reply) => {
          const lastErr = globalThis.chrome.runtime.lastError;
          if (lastErr) {
            reject(Object.assign(new Error(lastErr.message || "扩展后台通信失败"), { code: "transport" }));
            return;
          }
          resolve(reply);
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  async function sendOp(op, fields = {}) {
    const reply = await sendRuntimeMessage({ channel: CHANNEL, op, ...fields });
    if (!reply?.ok) {
      throw Object.assign(new Error(reply?.error?.message ?? "本机通信失败"), {
        code: reply?.error?.code ?? "transport",
      });
    }
    return reply.data;
  }

  // v0.1.4 一次性切至 v2 存储键，确保升级后所有用户（含旧版已开启用户）默认关闭自动跳过并重新知晓风险；
  // 用户再次手动开启后将持久保存至 v2 键，后续重启浏览器/服务均不会再次重置。
  const SKIP_KEY = "gemini_bridge_skip_web_consent_v2";
  const CONNECTOR_NAME_KEY = "gemini_bridge_connector_name";
  const APPROVAL_SOUND_KEY = "gemini_bridge_approval_sound_v1";
  const APPROVAL_SOUND_VOLUME_KEY = "gemini_bridge_approval_sound_volume_v1";
  const APPROVAL_POPUP_KEY = "gemini_bridge_approval_popup_v1";
  const COOKIE_SYNC_META_KEY = "gemini_bridge_cookie_sync_meta_v1";

  function storageGetRaw(key, fallback) {
    const area = ext?.storage?.local;
    if (!area) return Promise.resolve(fallback);
    if (globalThis.browser?.storage?.local?.get) {
      return area.get(key).then((res) => (res && Object.prototype.hasOwnProperty.call(res, key) ? res[key] : fallback)).catch(() => fallback);
    }
    return new Promise((resolve) => {
      try {
        area.get([key], (res) => {
          if (globalThis.chrome?.runtime?.lastError) return resolve(fallback);
          resolve(res && Object.prototype.hasOwnProperty.call(res, key) ? res[key] : fallback);
        });
      } catch {
        resolve(fallback);
      }
    });
  }

  function storageSetRaw(key, value) {
    const area = ext?.storage?.local;
    if (!area) return Promise.resolve();
    const payload = { [key]: value };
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

  function storageOnChangeRaw(key, listener) {
    const onChanged = ext?.storage?.onChanged;
    if (!onChanged?.addListener) return () => {};
    const handler = (changes, areaName) => {
      if (areaName !== "local" || !Object.prototype.hasOwnProperty.call(changes, key)) return;
      listener(changes[key]?.newValue);
    };
    onChanged.addListener(handler);
    return () => {
      try {
        onChanged.removeListener(handler);
      } catch {}
    };
  }

  const transport = {
    mode: "extension",
    extensionId: ext.runtime.id || "",
    extensionVersion: ext.runtime.getManifest?.()?.version || "",
    browserKind: globalThis.location?.protocol === "https:" && !globalThis.browser ? "chromium" : "firefox",
    iconUrl: ext.runtime.getURL("icons/icon.svg"),
    defaultConnectorName: "Gemini Bridge",
    revealPath: async (path, projectId = null) => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请点击路径旁的打开位置按钮。"), { code: "invalid_request" });
      }
      return sendOp("path.reveal", { path, projectId });
    },
    readAttachment: async (path, projectId = null) => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请点击路径旁的附带进输入框按钮。"), { code: "invalid_request" });
      }
      const chunks = [];
      let offset = 0;
      let meta = null;
      for (let guard = 0; guard < 64; guard++) {
        const part = await sendOp("path.read_attachment", { path, projectId, offset, length: 393216 });
        meta = part;
        const bin = atob(part.dataB64 || "");
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        chunks.push(arr);
        if (part.eof || !part.nextOffset || part.nextOffset <= offset) break;
        offset = part.nextOffset;
      }
      const total = chunks.reduce((acc, c) => acc + c.length, 0);
      const merged = new Uint8Array(total);
      let pos = 0;
      for (const c of chunks) {
        merged.set(c, pos);
        pos += c.length;
      }
      return {
        path: meta?.path || path,
        fileName: meta?.fileName || "attachment",
        mimeType: meta?.mimeType || "application/octet-stream",
        totalSize: total,
        bytes: merged,
      };
    },
    addWorkspace: (path, name = "", makeDefault = false) => sendOp("projects.add", { path, name, makeDefault }),
    removeWorkspace: (projectId) => sendOp("projects.remove", { projectId }),
    setDefaultWorkspace: (projectId) => sendOp("projects.set_default", { projectId }),
    getDashboard: () => sendOp("dashboard.get"),
    saveProjectPolicy: (projectId, policy, revision) =>
      sendOp("policy.save", { projectId, policy, revision }),
    listApprovals: () => sendOp("approvals.list"),
    decideApproval: (id, decision) => sendOp("approvals.decide", { id, decision }),
    listActivity: (cursor = null, context = null) => sendOp("activity.list", { cursor, context }),
    stopCall: (id) => sendOp("calls.stop", { id }),
    enqueueNote: (text, mode = "note", cid = "*", options = {}) =>
      sendOp("notes.enqueue", {
        text,
        mode,
        cid,
        ...(options?.sessionPath ? { sessionPath: options.sessionPath } : {}),
        ...(options?.scope ? { scope: options.scope } : {}),
        ...(options?.from ? { from: options.from } : {}),
      }),
    cancelNote: (id) => sendOp("notes.cancel", { id }),
    chatTicket: (cid, path, draftToken, lookupOnly = false) =>
      sendOp("session.ticket", { cid, path, lookupOnly, ...(draftToken ? {draftToken} : {}) }),
    setSessionMode: (cid, path, mode) => sendOp("session.mode", { cid, path, mode }),
    checkRepoUpdate: (force = false) => sendOp("repo.check_update", { force: Boolean(force) }),
    applyRepoUpdate: async (downloadUrl, targetVersion = "") => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请手动点击「一键自动更新」按钮触发升级。"), { code: "invalid_request" });
      }
      return sendOp("repo.apply_update", { downloadUrl, ...(targetVersion ? { targetVersion } : {}) });
    },
    refreshTunnel: async () => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请手动点击「一键重连 Tailscale 隧道」按钮触发刷新。"), { code: "invalid_request" });
      }
      return sendOp("tunnel.refresh");
    },
    setSessionTicketsDisabled: async (disabled) => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请手动切换「免会话编号」开关。"), { code: "invalid_request" });
      }
      return sendOp("settings.set", { disableSessionTickets: disabled });
    },
    setAutoMemoryAnchor: async (enabled) => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请手动切换「自动防失忆」开关。"), { code: "invalid_request" });
      }
      return sendOp("settings.set", { autoMemoryAnchor: Boolean(enabled) });
    },
    setCustomMemoryDir: async (dirPath) => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请手动保存记忆库文件夹位置。"), { code: "invalid_request" });
      }
      return sendOp("settings.set", { customMemoryDir: String(dirPath ?? "") });
    },
    openMemoryDir: async (kind = "memory") => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请手动点击打开记忆文件夹按钮。"), { code: "invalid_request" });
      }
      return sendOp("memory.open_dir", { kind });
    },
    pickMemoryDir: async (initialPath = "") => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请手动点击选择文件夹按钮。"), { code: "invalid_request" });
      }
      return sendOp("memory.pick_dir", initialPath ? { initialPath: String(initialPath) } : {});
    },
    listMemoryVault: (opts = {}) => sendOp("memory.list", opts && typeof opts === "object" ? opts : {}),
    saveMemoryVaultItem: (item = {}) => sendOp("memory.save", item && typeof item === "object" ? item : {}),
    deleteMemoryVaultItem: (id) => sendOp("memory.delete", { id: String(id ?? "") }),
    readCheckpointVaultItem: (id, maxChars = 8000) =>
      sendOp("memory.checkpoint_read", { id: String(id ?? ""), maxChars }),
    deleteCheckpointVaultItem: (id) => sendOp("memory.checkpoint_delete", { id: String(id ?? "") }),
    reloadExtension: () => sendOp("repo.reload_extension").catch(() => ({ reloading: false })),
    openSidebar: () => sendOp("sidebar.open").catch(() => ({ opened: false })),
    getSkipWebConsent: () => storageGetRaw(SKIP_KEY, false).then(Boolean),
    setSkipWebConsent: (value) => storageSetRaw(SKIP_KEY, Boolean(value)),
    onSkipWebConsentChange: (listener) => storageOnChangeRaw(SKIP_KEY, (v) => listener(Boolean(v))),
    getConnectorName: () => storageGetRaw(CONNECTOR_NAME_KEY, "").then((v) => String(v ?? "").trim()),
    setConnectorName: (value) => storageSetRaw(CONNECTOR_NAME_KEY, String(value ?? "").trim()),
    onConnectorNameChange: (listener) => storageOnChangeRaw(CONNECTOR_NAME_KEY, (v) => listener(String(v ?? "").trim())),
    getApprovalSound: () => storageGetRaw(APPROVAL_SOUND_KEY, true).then((v) => v !== false),
    setApprovalSound: (value) => storageSetRaw(APPROVAL_SOUND_KEY, Boolean(value)),
    onApprovalSoundChange: (listener) => storageOnChangeRaw(APPROVAL_SOUND_KEY, (v) => listener(v !== false)),
    getApprovalSoundVolume: () =>
      storageGetRaw(APPROVAL_SOUND_VOLUME_KEY, 80).then((v) => {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 80;
      }),
    setApprovalSoundVolume: (value) => {
      const n = Number(value);
      const clamped = Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 80;
      return storageSetRaw(APPROVAL_SOUND_VOLUME_KEY, clamped);
    },
    onApprovalSoundVolumeChange: (listener) =>
      storageOnChangeRaw(APPROVAL_SOUND_VOLUME_KEY, (v) => {
        const n = Number(v);
        listener(Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 80);
      }),
    getApprovalPopup: () => storageGetRaw(APPROVAL_POPUP_KEY, true).then((v) => v !== false),
    setApprovalPopup: (value) => storageSetRaw(APPROVAL_POPUP_KEY, Boolean(value)),
    onApprovalPopupChange: (listener) => storageOnChangeRaw(APPROVAL_POPUP_KEY, (v) => listener(v !== false)),
    notifyApproval: (payload = {}) => sendOp("notify.approval", payload).catch(() => ({ shown: false })),
    playNativeSound: (level = "normal", volume = 80) =>
      sendOp("notify.sound", { level, volume }).catch(() => ({ played: false })),
    clearApprovalNotifications: (id = "") =>
      sendOp("notify.clear", id ? { id } : {}).catch(() => ({ cleared: 0 })),
    syncBrowserCookies: async () => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请手动点击「同步 Cookies」按钮。"), { code: "invalid_request" });
      }
      return sendOp("browser.cookies_sync");
    },
    clearBrowserCookies: async () => {
      if (!navigator.userActivation?.isActive) {
        throw Object.assign(new Error("请手动点击「清空」按钮。"), { code: "invalid_request" });
      }
      return sendOp("browser.cookies_clear");
    },
    getBrowserCookiesStatus: () => sendOp("browser.cookies_status").catch(() => ({ hasSynced: false, count: 0, syncedAt: 0 })),
    getBrowserCursorStatus: () => sendOp("browser.cursor_status").catch(() => ({ cursorEnabled: true })),
    setBrowserCursorEnabled: (enabled) => sendOp("browser.cursor_set", { enabled: Boolean(enabled) }),
    listSubagentTasks: (status = "", limit = 25) =>
      sendOp("subagent.list", { status, limit }).catch(() => ({ tasks: [], counts: {} })),
    enqueueSubagentTask: (payload = {}) => sendOp("subagent.enqueue", payload),
    claimSubagentTask: (id) => sendOp("subagent.claim", { id }),
    deleteSubagentTask: (id) => sendOp("subagent.delete", { id }),
    clearDoneSubagentTasks: () => sendOp("subagent.clear_done"),
    setSubagentSettings: (updates = {}) => sendOp("subagent.settings_set", { updates }),
    onBrowserCookiesMetaChange: (listener) => storageOnChangeRaw(COOKIE_SYNC_META_KEY, (v) => listener(v || null)),
  };

  try {
    const mod = await (globalThis.browser?.runtime?.getURL
      ? import(browser.runtime.getURL("bridge_overlay.js"))
      : import(chrome.runtime.getURL("bridge_overlay.js")));
    mod.mountGeminiBridgeOverlay({ transport });
  } catch (err) {
    console.error("[Gemini Bridge] 挂载页内控制台失败：", err);
  }
})();
