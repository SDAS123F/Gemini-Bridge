// 跨浏览器 MV3 后台代理（Firefox background.scripts 与 Chrome/Edge service_worker 通用）
// 安全边界：严格校验消息来自本扩展在 https://gemini.google.com 顶层帧内的内容脚本，仅白名单转发 v1 控制面操作。

import {
  addWorkspace,
  applyRepoUpdate,
  cancelNote,
  chatTicket,
  checkRepoUpdate,
  readAttachmentChunk,
  refreshTunnel,
  removeWorkspace,
  revealPath,
  decideApproval,
  enqueueNote,
  getDashboard,
  listActivity,
  listApprovals,
  saveProjectPolicy,
  setBridgePreferences,
  setSessionMode,
  stopCall,
} from "./api.js";

const ext = globalThis.browser ?? globalThis.chrome;
const CHANNEL = "gemini-bridge-v1";
const ALLOWED_ORIGIN = "https://gemini.google.com";

// Chrome / Edge：点击工具栏扩展图标时直接打开侧栏面板
try {
  ext?.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true })?.catch?.(() => {});
} catch {}

function isAllowedSender(sender) {
  if (!sender || sender.id !== ext?.runtime?.id) return false;
  if (sender.frameId !== 0) return false;
  if (typeof sender.url !== "string") return false;
  try {
    return new URL(sender.url).origin === ALLOWED_ORIGIN;
  } catch {
    return false;
  }
}

// 多标签页并发轮询合并：1.2s 内复用同一份 dashboard 快照并合并在途请求，任何写操作立即失效缓存
const DASHBOARD_CACHE_TTL_MS = 1200;
let dashCacheData = null;
let dashCacheAt = 0;
let dashInFlight = null;

function invalidateDashboardCache() {
  dashCacheData = null;
  dashCacheAt = 0;
  dashInFlight = null;
}

async function getDashboardCoalesced() {
  const now = Date.now();
  if (dashCacheData && now >= dashCacheAt && now - dashCacheAt < DASHBOARD_CACHE_TTL_MS) {
    return dashCacheData;
  }
  if (dashInFlight) return dashInFlight;
  const pending = getDashboard()
    .then((data) => {
      if (dashInFlight !== pending) return data;
      dashCacheData = data;
      dashCacheAt = Date.now();
      return data;
    })
    .finally(() => {
      if (dashInFlight === pending) dashInFlight = null;
    });
  dashInFlight = pending;
  return pending;
}

async function handleOperation(message, sender) {
  const op = message?.op;
  switch (op) {
    case "dashboard.get":
      return getDashboardCoalesced();
    case "path.reveal":
      return revealPath(message.path, message.projectId);
    case "path.read_attachment":
      return readAttachmentChunk(message.path, message.projectId, message.offset ?? 0, message.length ?? 393216);
    case "repo.check_update":
      return checkRepoUpdate(Boolean(message.force));
    case "repo.apply_update":
      invalidateDashboardCache();
      return applyRepoUpdate(message.downloadUrl, message.targetVersion ?? "");
    case "tunnel.refresh":
      invalidateDashboardCache();
      return refreshTunnel();
    case "settings.set":
      invalidateDashboardCache();
      try {
        return await setBridgePreferences({ disableSessionTickets: message.disableSessionTickets });
      } finally {
        invalidateDashboardCache();
      }
    case "repo.reload_extension":
      setTimeout(() => {
        try {
          ext?.runtime?.reload?.();
        } catch {}
      }, 280);
      return { reloading: true };
    case "projects.add":
      invalidateDashboardCache();
      return addWorkspace(message.path, message.name, message.makeDefault);
    case "projects.remove":
      invalidateDashboardCache();
      return removeWorkspace(message.projectId);
    case "policy.save":
      invalidateDashboardCache();
      return saveProjectPolicy(message.projectId, message.policy, message.revision);
    case "approvals.list":
      return listApprovals();
    case "approvals.decide":
      invalidateDashboardCache();
      return decideApproval(message.id, message.decision);
    case "activity.list":
      return listActivity(message.cursor ?? null, message.context);
    case "calls.stop":
      invalidateDashboardCache();
      return stopCall(message.id);
    case "notes.enqueue":
      invalidateDashboardCache();
      return enqueueNote(message.text, message.mode ?? "note", message.cid ?? "*", {
        sessionPath: message.sessionPath,
        scope: message.scope,
        from: message.from,
      });
    case "notes.cancel":
      invalidateDashboardCache();
      return cancelNote(message.id);
    case "session.ticket":
      if (!message.lookupOnly) invalidateDashboardCache();
      return chatTicket(message.cid, message.path, message.draftToken, message.lookupOnly);
    case "session.mode":
      invalidateDashboardCache();
      return setSessionMode(message.cid, message.path, message.mode);
    case "sidebar.open":
      if (ext?.sidebarAction?.open) {
        await ext.sidebarAction.open();
        return { opened: true };
      }
      if (ext?.sidePanel?.open && sender?.tab?.windowId !== undefined) {
        await ext.sidePanel.open({ windowId: sender.tab.windowId });
        return { opened: true };
      }
      return { opened: false };
    default:
      throw Object.assign(new Error(`未知操作：${String(op)}`), { code: "unsupported" });
  }
}

ext?.runtime?.onMessage?.addListener((message, sender, sendResponse) => {
  if (!message || message.channel !== CHANNEL) return false;
  if (!isAllowedSender(sender)) {
    sendResponse({
      ok: false,
      error: { code: "forbidden_origin", message: "仅允许在 Gemini 网页上下文调用 Gemini Bridge。" },
    });
    return false;
  }

  handleOperation(message, sender)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) =>
      sendResponse({
        ok: false,
        error: {
          code: err?.code ?? "unknown",
          message: err?.message ?? String(err),
        },
      })
    );
  return true;
});
