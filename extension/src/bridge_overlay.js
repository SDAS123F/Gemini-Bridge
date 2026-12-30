// Gemini Bridge 页内嵌入式控制台（极简减法版 · Shadow DOM 隔离）
// 1. 输入框下方：极简单行条（品牌与状态点 + 项目/模式 + 仅出现时才显示的待确认徽章 + 记录 / 设置）
// 2. 输入框上方审批卡：标题与路径 + 默认收起的「查看改动」+「允许一次 / 后端提供的长期放行选项 / 拒绝」
// 3. 本机权限策略独立于需要用户亲自处理的网页确认。

import { scanGeminiConsentCards } from "./consent_detector.js";
import {
  el,
  formatAction,
  formatRemaining,
  formatTime,
  isHighRiskItem,
  syncConnectionSelection,
} from "./renderers.js";

import { OVERLAY_CSS } from "./overlay/styles.js";
import { svgIcon } from "./overlay/icons.js";
import { buildPresetPolicy, normalizePolicy, supportsCommandPolicy } from "./overlay/policy.js";
import {
  SHUTTLE_Z, computeSafeZIndex, consumeDockHandoff, detectPageTheme, estimateMainCenterX,
  findChatScroller, findComposerPill, findHomeHeadingEl, findModesInfo, isEditableElement, isHomePage,
  isHomeUrlPath, isVisibleRect, saveDockHandoff
} from "./overlay/geometry.js";
import { isNonConnectorMenuText, normalizeConnectorName } from "./overlay/mentions.js";
import {
  TICKET_MARKER, activateGeminiConnector, appendPlainLine, deactivateGeminiConnector,
  extractTicketTokens, fillChatTicketDraft, findComposerEditor, formatTicketMarker,
  getEditorPlainText, hasAnyMentionChipInEditor, hasConnectorMentionInEditor, isGeminiGeneratingInDoc,
  moveCaretToEnd, stripInvisibleEditorText
} from "./overlay/composer.js";
import { isBridgeConsentCard } from "./overlay/consent.js";
import { extractRevealParentDir, extractRevealableLocalPath, isCodeInModelReply } from "./overlay/paths.js";
import { ensureGeminiTaskModeOnNewChat, isBlankNewChatPath } from "./overlay/task_mode.js";
import { compareReleaseVersions } from "./overlay/release.js";
import { workspaceDisplayLabel } from "./overlay/memory_prompts.js";
import {
  SESSION_MODE_OPTIONS
} from "./overlay/labels.js";
import { renderSettingsDrawer } from "./overlay/settings_drawer.js";
import { renderContextDrawer } from "./overlay/context_drawer.js";
import { renderGuideDrawer } from "./overlay/guide_drawer.js";
import { renderWorkspaceDrawer } from "./overlay/workspace_drawer.js";
import { renderSubagentDrawer } from "./overlay/subagent_drawer.js";
import { renderMemoryDrawer } from "./overlay/memory_drawer.js";
import { renderNotesDrawer } from "./overlay/notes_drawer.js";
import { createRecordView, renderRecordsDrawer } from "./overlay/records_drawer.js";
import { createIslandBar } from "./overlay/island_bar.js";
import { createSetupForms } from "./overlay/setup_forms.js";
import { createApprovalCards } from "./overlay/approval_cards.js";

export { BUILTIN_GEMINI_APPS, BUILTIN_GEMINI_STYLES, BUILTIN_GEMINI_SKILLS, parseMentionMenuItem, extractConnectorMenuCandidates } from "./overlay/mentions.js";
export { findComposerEditor, hasConnectorMentionInEditor, fillChatTicketDraft, deactivateGeminiConnector, activateGeminiConnector } from "./overlay/composer.js";
export { isBridgeConsentCard } from "./overlay/consent.js";
export { isCodeInModelReply, extractRevealableLocalPath } from "./overlay/paths.js";
export { ensureGeminiTaskModeOnNewChat } from "./overlay/task_mode.js";
export { compareReleaseVersions } from "./overlay/release.js";

export function mountGeminiBridgeOverlay({ transport, theme = "dark", shadowMode = "closed" }) {
  const state = {
    wikiCategory: "all",
    theme,
    dashboard: null,
    transportError: null,
    approvals: [],
    activities: [],
    activityNextCursor: null,
    loading: false,
    loadingMoreActivity: false,

    approvalIndex: 0,
    lastAnimatedApprovalId: null,
    cardMinimized: false,
    webConsentIndex: 0,
    webCardMinimized: false,
    lastAnimatedWebFp: null,
    diffExpandedIds: new Set(),
    decidingIds: new Set(),
    stoppingCallIds: new Set(),
    allowChoiceById: new Map(), // approvalId -> selected decision (e.g. "allow_similar" | "allow_all")
    allowMenuItemId: null, // 当前展开分裂放行菜单的审批 id

    drawerTab: null, // null | "settings" | "records" | "notes" | "setup"
    moreSettingsOpen: false, // 每次打开设置卡片强制回到 false（默认只显示摘要）
    bgAlertHelpOpen: false, // 后台不响/不弹的 Chrome 防遮挡冻结教程折叠态
    projectMenuOpen: false,
    islandExpanded: false, // 首页顶部灵动岛默认收拢，悬停/点击时展开

    noteDraft: "",
    noteMode: "note",
    noteScope: "session", // "session" | "global"
    noteCid: "*",
    noteSubmitting: false,
    cancellingNoteIds: new Set(),
    sessionModeSaving: false,
    lastAnimatedDrawerTab: null,

    riskConfirm: null,
    sessionTicketsSaving: false,
    // 公网隧道断连/休眠唤醒提醒状态
    tunnelAlert: null,
    dismissedTunnelAlertKeys: new Set(),
    tunnelRefreshing: false,

    // 添加工作区表单状态：{ path: string, name: string, makeDefault: boolean, submitting: boolean, error: string } | null
    workspaceAddForm: null,
    // 移除工作区二次确认/提交状态
    removingProjectConfirmId: null,
    removingProjectId: null,
    settingDefaultProjectId: null,

    selectedConnectionId: "",
    selectedProjectId: "",
    policyDraft: null,
    policyBaseline: null,
    policyRevision: 0,
    policyDirty: false,
    policySaveState: "idle",
    policySaveMessage: "",
    policySaveCode: null,

    expandedLogIds: new Set(),

    // 需要授权时（本机审批卡 / 网页端确认卡）发出提示音
    approvalSound: true,
    // 授权提示音音量（0-100）
    approvalSoundVolume: 80,
    // 需要授权时弹出桌面置顶小弹窗（浏览器外可见、不抢焦点）
    approvalPopup: true,
    // 内置浏览器 Cookies 继承状态
    cookieSync: {
      loaded: false,
      busy: false,
      hasSynced: false,
      count: 0,
      syncedAt: 0,
    },
    // 内置浏览器 AI 鼠标轨迹状态
    browserCursor: {
      loaded: false,
      busy: false,
      enabled: true,
    },
    // 半自动双窗口子代理队列（Neon ↔ Helium）
    subagentQueue: {
      loaded: false,
      loading: false,
      adding: false,
      tasks: [],
      counts: { pending: 0, running: 0, done: 0, failed: 0, total: 0 },
      settings: { orchestratorEnabled: false, delegateBrowser: true, delegateHeavy: true },
    },
    autoMemorySaving: false,
    memoryDirEditing: false,
    memoryDirDraft: "",
    memoryDirBusy: false,
    memoryDirError: "",
    // 可视化记忆库抽屉状态（记忆列表 / 检查点快照 / 按项目打包 / 多选注入 / 内联编辑）
    memoryVault: {
      loaded: false,
      loading: false,
      error: "",
      tab: "memories", // "memories" | "checkpoints" | "projects"
      query: "",
      kind: "all",
      project: "all",
      memories: [],
      projects: [],
      checkpoints: [],
      selectedIds: new Set(),
      editing: null, // null | { isNew, id, title, content, kind, project, tags, refs }
      saving: false,
    },
    // 上下文抽屉内交互式记忆选择器（选接取哪个快照/记忆库、选存入哪个项目/记忆、选拉取哪个记忆库）
    ctxPicker: {
      mode: null, // null | "resume" | "save" | "recall"
      resumeSub: "checkpoints", // "checkpoints" | "projects"
      query: "",
      saveProject: "",
      saveKind: "auto", // "auto" | "pin" | "pitfall" | "asset" | "fact"
      saveTargetId: "", // "" = 新建；否则更新/追加到已有 memory_id
      recallProject: "all",
    },
    // 长对话防忘词：自动为已激活长对话的空白输入框续挂 @ 连接器芯片
    autoRemention: true,
    autoRementionTurnKey: null,
    // Gemini 网页 @ 菜单挂载的目标 MCP 连接名称（空字符串表示回退至 transport.defaultConnectorName）
    connectorName: "",
    connectorNameDraft: "",
    activatingConnector: false,
    connectorDraftActive: false, // 当前输入框内是否实时挂载着目标芯片
    activatedChatPaths: new Set(), // 当前已挂载过工具的会话路径（持久化至 localStorage）
    deactivatedChatPaths: new Set(), // 主动取消激活的会话路径（持久化至 localStorage，覆盖后端会话记录兜底）
    pendingHomeActivatedAt: 0, // 首页激活后等待首条消息跳转到具体会话时承接状态
    pendingChatActivated: null, // 对话页草稿激活后等待真正发出消息的兜底凭据 { path, userTurns, at }
    connectorPicker: null, // { candidates: string[], draft: string, error: string } | null
    detectedConsentCards: [],
    handledCardEls: new WeakSet(),
    revealedCardEls: new WeakSet(), // 用户主动点「显示原卡」时临时解除隐藏
    // MCP 调用实时侦测状态（后端审批执行 + 单查询 activeCalls/lastToolCall + 网页工具调用 DOM）
    activitySeeded: false,
    seenActivityIds: new Set(),
    lastToolCallSeeded: false,
    seenToolCallIds: new Set(),
    recentMcpCall: null, // { action, risk, sessionPath, until }
    domMcpCalling: false,
    glowActiveSince: 0,
    lastGlowMeta: null, // { mode, risk }
    glowFade: null, // { mode, risk, startedAt }
    activateMorph: null, // { startedAt, durationMs }
    noteCountDisplay: null, // number | null（用于消息数字逐格递减动画）
    noteCountTone: "cobalt",
    noteCountTickAt: 0,
    dotAbsorbUntil: 0,
    toast: null,
    repoUpdate: {
      checked: false,
      checking: false,
      updating: false,
      hasUpdate: false,
      info: null,
      error: "",
    },
  };

  if (transport.mode !== "extension") {
    try { localStorage.removeItem("gemini_bridge_skip_web_consent_v2"); } catch {}
  }

  const APPROVAL_SOUND_KEY = "gemini_bridge_approval_sound_v1";
  const APPROVAL_SOUND_VOLUME_KEY = "gemini_bridge_approval_sound_volume_v1";
  const APPROVAL_POPUP_KEY = "gemini_bridge_approval_popup_v1";
  const SOUND_STAMP_KEY = "gemini_bridge_sound_stamp_v1";
  const POPUP_STAMP_KEY = "gemini_bridge_popup_stamp_v1";
  let approvalAudioCtx = null;
  let lastSoundPlayedAt = 0;
  let lastPopupShownAt = 0;
  let approvalPopupActiveReal = false;
  let approvalsAlertSeeded = false;
  let webConsentAlertSeeded = false;
  const seenAlertApprovalIds = new Set();
  const seenAlertWebConsentEls = new WeakSet();
  const seenAlertWebConsentFps = new Map();

  let unsubApprovalSoundStorage = null;
  if (typeof transport.getApprovalSound === "function") {
    Promise.resolve(transport.getApprovalSound())
      .then((enabled) => {
        if (destroyed) return;
        const nextVal = enabled !== false;
        if (nextVal !== state.approvalSound) {
          state.approvalSound = nextVal;
          renderTop();
        }
      })
      .catch(() => {});
  } else {
    try {
      state.approvalSound = globalThis.localStorage?.getItem(APPROVAL_SOUND_KEY) !== "0";
    } catch {}
  }
  if (typeof transport.onApprovalSoundChange === "function") {
    unsubApprovalSoundStorage = transport.onApprovalSoundChange((nextVal) => {
      if (destroyed) return;
      const enabled = nextVal !== false;
      if (enabled === state.approvalSound) return;
      state.approvalSound = enabled;
      renderTop();
    });
  }

  let unsubApprovalSoundVolumeStorage = null;
  function clampSoundVolume(val) {
    const n = Number(val);
    return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 80;
  }
  if (typeof transport.getApprovalSoundVolume === "function") {
    Promise.resolve(transport.getApprovalSoundVolume())
      .then((val) => {
        if (destroyed) return;
        const clamped = clampSoundVolume(val);
        if (clamped !== state.approvalSoundVolume) {
          state.approvalSoundVolume = clamped;
          renderTop();
        }
      })
      .catch(() => {});
  } else {
    try {
      const saved = globalThis.localStorage?.getItem(APPROVAL_SOUND_VOLUME_KEY);
      if (saved !== null && saved !== undefined && saved !== "") {
        state.approvalSoundVolume = clampSoundVolume(saved);
      }
    } catch {}
  }
  if (typeof transport.onApprovalSoundVolumeChange === "function") {
    unsubApprovalSoundVolumeStorage = transport.onApprovalSoundVolumeChange((nextVal) => {
      if (destroyed) return;
      const clamped = clampSoundVolume(nextVal);
      if (clamped === state.approvalSoundVolume) return;
      state.approvalSoundVolume = clamped;
      renderTop();
    });
  }

  let unsubCookieSyncMetaStorage = null;
  if (typeof transport.onBrowserCookiesMetaChange === "function") {
    unsubCookieSyncMetaStorage = transport.onBrowserCookiesMetaChange((meta) => {
      if (destroyed || !meta || typeof meta !== "object") return;
      state.cookieSync = {
        loaded: true,
        busy: false,
        hasSynced: Boolean(meta.hasSynced),
        count: Number(meta.count || 0),
        syncedAt: Number(meta.syncedAt || 0),
      };
      renderTop();
    });
  }

  let cookieRead = 0;
  let cursorRead = 0;
  function refreshCookieSyncStatus() {
    if (state.cookieSync.busy) return;
    const generation = ++cookieRead;
    if (typeof transport.getBrowserCookiesStatus !== "function") return;
    Promise.resolve(transport.getBrowserCookiesStatus())
      .then((res) => {
        if (destroyed || generation !== cookieRead || !res) return;
        state.cookieSync = {
          status: res.status,
          loaded: true,
          busy: false,
          hasSynced: Boolean(res.hasSynced),
          count: Number(res.count || 0),
          syncedAt: Number(res.syncedAt || 0),
        };
        renderTop();
      })
      .catch(() => { if (!destroyed) showToast("Cookie 状态读取失败", "error"); });
  }

  function refreshBrowserCursorStatus() {
    if (state.browserCursor.busy) return;
    const generation = ++cursorRead;
    if (typeof transport.getBrowserCursorStatus !== "function") return;
    Promise.resolve(transport.getBrowserCursorStatus())
      .then((res) => {
        if (destroyed || generation !== cursorRead) return;
        if (typeof res?.cursorEnabled !== "boolean") throw new Error("未返回轨迹设置");
        state.browserCursor = {
          loaded: true,
          busy: false,
          enabled: res.cursorEnabled !== false,
        };
        renderTop();
      })
      .catch(() => { if (!destroyed) showToast("轨迹设置读取失败", "error"); });
  }

  let queueGeneration = 0;
  function refreshSubagentQueue() {
    const generation = ++queueGeneration;
    if (typeof transport.listSubagentTasks !== "function") return;
    state.subagentQueue = { ...state.subagentQueue, loading: true };
    Promise.resolve(transport.listSubagentTasks("", 20))
      .then((res) => {
        if (destroyed || generation !== queueGeneration || !res) return;
        state.subagentQueue = {
          ...state.subagentQueue,
          loaded: true,
          loading: false,
          tasks: Array.isArray(res.tasks) ? res.tasks : [],
          counts: res.counts && typeof res.counts === "object" ? res.counts : {},
          settings: res.settings && typeof res.settings === "object"
            ? {
                revision: res.settings.revision,
                orchestratorEnabled: Boolean(res.settings.orchestratorEnabled),
                delegateBrowser: res.settings.delegateBrowser !== false,
                delegateHeavy: res.settings.delegateHeavy !== false,
              }
            : state.subagentQueue.settings,
        };
        renderTop();
      })
      .catch(() => {
        if (destroyed || generation !== queueGeneration) return;
        state.subagentQueue = { ...state.subagentQueue, loading: false };
        showToast("子代理队列读取失败，保留上次数据", "error");
        renderTop();
      });
  }

  async function updateSubagentOrchestrator(patch) {
    if (typeof transport.setSubagentSettings !== "function") return;
    try {
      const res = await transport.setSubagentSettings({ ...patch, revision: state.subagentQueue.settings?.revision });
      ++queueGeneration;
      if (destroyed) return;
      if (!res?.settings) throw new Error("设置未确认");
      const next = res.settings;
      state.subagentQueue = { ...state.subagentQueue, loading: false, settings: next };
      showToast(
        next.orchestratorEnabled ? "已开启主代理编排模式：Neon 会自觉把执行活派给 Helium（双端互通）" : "已关闭主代理编排模式：恢复单窗直接执行",
        "ok"
      );
      renderTop();
    } catch (err) {
      if (!destroyed) showToast(`保存编排设置失败：${err?.message || err}`, "error");
    }
  }

  async function toggleBrowserCursorTrace() {
    if (state.browserCursor.busy || typeof transport.setBrowserCursorEnabled !== "function") return;
    ++cursorRead;
    const target = !state.browserCursor.enabled;
    state.browserCursor = { ...state.browserCursor, busy: true };
    renderTop();
    try {
      const res = await transport.setBrowserCursorEnabled(target);
      if (destroyed) return;
      if (typeof res?.cursorEnabled !== "boolean") throw new Error("轨迹设置未确认");
      const enabled = res.cursorEnabled;
      state.browserCursor = { loaded: true, busy: false, enabled };
      showToast(enabled ? "已开启内置浏览器 AI 鼠标轨迹与点击波纹（实时生效）" : "已关闭内置浏览器 AI 鼠标轨迹（实时生效）", "ok");
    } catch (err) {
      if (destroyed) return;
      state.browserCursor = { ...state.browserCursor, busy: false };
      showToast(`切换鼠标轨迹失败：${err?.message || err}`, "error");
    }
    renderTop();
  }

  async function runSyncBrowserCookies() {
    if (state.cookieSync.busy || typeof transport.syncBrowserCookies !== "function") return;
    ++cookieRead;
    state.cookieSync = { ...state.cookieSync, busy: true };
    renderTop();
    try {
      const res = await transport.syncBrowserCookies();
      if (destroyed) return;
      if (res?.openedWindow) {
        state.cookieSync = { ...state.cookieSync, busy: false };
        showToast("已弹出授权窗口，点「授权并同步全部 Cookies」即可完成", "info");
      } else if (res?.synced) {
        state.cookieSync = {
          loaded: true,
          busy: false,
          hasSynced: true,
          count: Number(res.count || 0),
          syncedAt: Number(res.syncedAt || Date.now() / 1000),
        };
        showToast(`已为内置浏览器同步 ${state.cookieSync.count} 条 Cookies`, "ok");
      } else {
        state.cookieSync = { ...state.cookieSync, busy: false };
        showToast("未完成 Cookies 同步，请重试", "error");
      }
      renderTop();
    } catch (err) {
      if (!destroyed) {
        state.cookieSync = { ...state.cookieSync, busy: false };
        showToast(`同步失败：${err?.message || "未知错误"}`, "error");
        renderTop();
      }
    }
  }

  async function runClearBrowserCookies() {
    if (state.cookieSync.busy || typeof transport.clearBrowserCookies !== "function") return;
    ++cookieRead;
    state.cookieSync = { ...state.cookieSync, busy: true };
    renderTop();
    try {
      const result = await transport.clearBrowserCookies();
      if (destroyed) return;
      state.cookieSync = {
        loaded: true,
        busy: false,
        hasSynced: false,
        count: 0,
        syncedAt: 0,
      };
      showToast(result?.pending ? "已请求清理，下次访问内置浏览器时生效" : "已清空内置浏览器继承的 Cookies", "ok");
      renderTop();
    } catch (err) {
      if (!destroyed) {
        state.cookieSync = { ...state.cookieSync, busy: false };
        showToast(`清空失败：${err?.message || "未知错误"}`, "error");
        renderTop();
      }
    }
  }

  function setApprovalSoundVolume(val) {
    const clamped = clampSoundVolume(val);
    state.approvalSoundVolume = clamped;
    if (typeof transport.setApprovalSoundVolume === "function") {
      Promise.resolve(transport.setApprovalSoundVolume(clamped)).catch(() => {});
    } else {
      try {
        globalThis.localStorage?.setItem(APPROVAL_SOUND_VOLUME_KEY, String(clamped));
      } catch {}
    }
  }

  let unsubApprovalPopupStorage = null;
  if (typeof transport.getApprovalPopup === "function") {
    Promise.resolve(transport.getApprovalPopup())
      .then((enabled) => {
        if (destroyed) return;
        const nextVal = enabled !== false;
        if (nextVal !== state.approvalPopup) {
          state.approvalPopup = nextVal;
          renderTop();
        }
      })
      .catch(() => {});
  } else {
    try {
      state.approvalPopup = globalThis.localStorage?.getItem(APPROVAL_POPUP_KEY) !== "0";
    } catch {}
  }
  if (typeof transport.onApprovalPopupChange === "function") {
    unsubApprovalPopupStorage = transport.onApprovalPopupChange((nextVal) => {
      if (destroyed) return;
      const enabled = nextVal !== false;
      if (enabled === state.approvalPopup) return;
      state.approvalPopup = enabled;
      if (!enabled) dismissApprovalPopup(true);
      renderTop();
    });
  }

  function setApprovalSound(enabled) {
    state.approvalSound = Boolean(enabled);
    if (typeof transport.setApprovalSound === "function") {
      Promise.resolve(transport.setApprovalSound(state.approvalSound)).catch(() => {});
    } else {
      try {
        globalThis.localStorage?.setItem(APPROVAL_SOUND_KEY, state.approvalSound ? "1" : "0");
      } catch {}
    }
  }

  function setApprovalPopup(enabled) {
    state.approvalPopup = Boolean(enabled);
    if (!state.approvalPopup) dismissApprovalPopup(true);
    if (typeof transport.setApprovalPopup === "function") {
      Promise.resolve(transport.setApprovalPopup(state.approvalPopup)).catch(() => {});
    } else {
      try {
        globalThis.localStorage?.setItem(APPROVAL_POPUP_KEY, state.approvalPopup ? "1" : "0");
      } catch {}
    }
  }

  function dismissApprovalPopup(clearSystem = false) {
    if (clearSystem) {
      approvalPopupActiveReal = false;
      if (typeof transport.clearApprovalNotifications === "function") {
        Promise.resolve(transport.clearApprovalNotifications()).catch(() => {});
      }
    }
  }

  function showApprovalPopup(options = {}) {
    const force = Boolean(options?.force);
    if (!force && !state.approvalPopup) return false;
    const now = Date.now();
    if (!force && now - lastPopupShownAt < 1200) return false;
    const dedupKey = typeof options?.dedupKey === "string" ? options.dedupKey : "";
    if (!force && dedupKey) {
      try {
        const stamp = JSON.parse(globalThis.localStorage?.getItem(POPUP_STAMP_KEY) || "null");
        if (stamp?.key === dedupKey && now >= stamp.at && now - stamp.at < 15000) return false;
      } catch {}
    }
    const level = options?.level === "high" ? "high" : "normal";
    const title = String(
      options?.title || (level === "high" ? "高危操作等待授权" : "Gemini Bridge 等待授权")
    ).trim();
    const detail = String(
      options?.detail || "有待确认的权限请求，点击即可切回当前对话处理。"
    ).trim();
    const withSound = options?.sound !== undefined ? Boolean(options.sound) : (!force && state.approvalSound);
    const isApprovalKind = options?.kind !== "notice";
    lastPopupShownAt = now;
    if (!force) {
      approvalPopupActiveReal = isApprovalKind;
      if (dedupKey) {
        try {
          globalThis.localStorage?.setItem(POPUP_STAMP_KEY, JSON.stringify({ key: dedupKey, at: now }));
        } catch {}
      }
    }
    if (typeof transport.notifyApproval === "function") {
      Promise.resolve(
        transport.notifyApproval({
          title,
          message: detail,
          dedupKey,
          level,
          sound: withSound && state.approvalSoundVolume > 0,
          volume: state.approvalSoundVolume,
          silent: !(withSound && state.approvalSoundVolume > 0),
          force,
        })
      ).catch(() => {});
      return true;
    }
    return false;
  }

  function clearApprovalPopupIfIdle() {
    if (!approvalPopupActiveReal) return;
    if (activeApprovals().length === 0 && state.detectedConsentCards.length === 0) {
      dismissApprovalPopup(true);
    }
  }

  function ensureApprovalAudioContext() {
    const AudioCtor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof AudioCtor !== "function") return null;
    if (!approvalAudioCtx || approvalAudioCtx.state === "closed") {
      try {
        approvalAudioCtx = new AudioCtor();
      } catch {
        return null;
      }
    }
    return approvalAudioCtx;
  }

  function unlockApprovalAudio() {
    if (!state.approvalSound) return;
    const ctx = ensureApprovalAudioContext();
    if (ctx && ctx.state === "suspended" && typeof ctx.resume === "function") {
      try { Promise.resolve(ctx.resume()).catch(() => {}); } catch {}
    }
  }

  function playApprovalChime(level = "normal", options = {}) {
    const force = Boolean(options?.force);
    if (!force && !state.approvalSound) return false;
    const volPct = clampSoundVolume(options?.volume ?? state.approvalSoundVolume);
    if (volPct <= 0) return true;
    const now = Date.now();
    if (!force && now - lastSoundPlayedAt < 1200) return false;
    const dedupKey = typeof options?.dedupKey === "string" ? options.dedupKey : "";
    // 浏览器扩展模式优先走本机 Windows 原生音频，后台/最小化也能 100% 响亮发声
    if (typeof transport.playNativeSound === "function") {
      if (!force && dedupKey) {
        try {
          const stamp = JSON.parse(globalThis.localStorage?.getItem(SOUND_STAMP_KEY) || "null");
          if (stamp?.key === dedupKey && now >= stamp.at && now - stamp.at < 15000) return false;
        } catch {}
      }
      lastSoundPlayedAt = now;
      if (!force && dedupKey) {
        try { globalThis.localStorage?.setItem(SOUND_STAMP_KEY, JSON.stringify({ key: dedupKey, at: now })); } catch {}
      }
      Promise.resolve(transport.playNativeSound(level === "high" ? "high" : "normal", volPct)).catch(() => {});
      return true;
    }
    const ctx = ensureApprovalAudioContext();
    if (!ctx || typeof ctx.createOscillator !== "function" || typeof ctx.createGain !== "function") {
      return false;
    }
    const volScale = volPct / 100;
    const scheduleNotes = () => {
      const at = Date.now();
      if (destroyed || ctx !== approvalAudioCtx || ctx.state !== "running" || at - now > 3000 ||
          (!force && (!state.approvalSound || at - lastSoundPlayedAt < 1200))) return false;
      if (!force && dedupKey) {
        try {
          const stamp = JSON.parse(globalThis.localStorage?.getItem(SOUND_STAMP_KEY) || "null");
          if (stamp?.key === dedupKey && at >= stamp.at && at - stamp.at < 15000) return false;
        } catch {}
      }
      try {
        const baseTime = (Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0) + 0.015;
        const notes =
          level === "high"
            ? [
                { freq: 698.46, offset: 0, dur: 0.17, gain: Math.max(0.002, 0.42 * volScale), type: "triangle" },
                { freq: 880.0, offset: 0.13, dur: 0.17, gain: Math.max(0.002, 0.45 * volScale), type: "triangle" },
                { freq: 1046.5, offset: 0.26, dur: 0.32, gain: Math.max(0.002, 0.48 * volScale), type: "sine" },
              ]
            : [
                { freq: 659.25, offset: 0, dur: 0.18, gain: Math.max(0.002, 0.40 * volScale), type: "triangle" },
                { freq: 880.0, offset: 0.14, dur: 0.34, gain: Math.max(0.002, 0.45 * volScale), type: "sine" },
              ];
        for (const n of notes) {
          const osc = ctx.createOscillator();
          const gainNode = ctx.createGain();
          osc.type = n.type;
          if (osc.frequency?.setValueAtTime) {
            osc.frequency.setValueAtTime(n.freq, baseTime + n.offset);
          } else if (osc.frequency) {
            osc.frequency.value = n.freq;
          }
          if (gainNode.gain?.setValueAtTime) {
            gainNode.gain.setValueAtTime(0.0001, baseTime + n.offset);
            gainNode.gain.exponentialRampToValueAtTime?.(n.gain, baseTime + n.offset + 0.018);
            gainNode.gain.exponentialRampToValueAtTime?.(0.0001, baseTime + n.offset + n.dur);
          }
          osc.onended = () => {
            osc.disconnect?.();
            gainNode.disconnect?.();
          };
          osc.connect(gainNode);
          gainNode.connect(ctx.destination);
          osc.start(baseTime + n.offset);
          osc.stop(baseTime + n.offset + n.dur + 0.02);
        }
      } catch { return false; }
      lastSoundPlayedAt = at;
      if (!force && dedupKey) {
        try { globalThis.localStorage?.setItem(SOUND_STAMP_KEY, JSON.stringify({ key: dedupKey, at })); } catch {}
      }
      return true;
    };
    const play = () => {
      if (!force && dedupKey && globalThis.navigator?.locks?.request) {
        navigator.locks.request(SOUND_STAMP_KEY, { ifAvailable: true }, lock => lock && scheduleNotes())
          .catch(() => scheduleNotes());
        return true;
      }
      return scheduleNotes();
    };
    if (ctx.state === "running") return play();
    if (typeof ctx.resume !== "function") return false;
    try {
      Promise.resolve(ctx.resume()).then(play).catch(() => {});
      return true;
    } catch { return false; }
  }

  const defaultConnectorName = normalizeConnectorName(transport.defaultConnectorName || "Gemini Bridge") || "Gemini Bridge";
  state.connectorNameDraft = defaultConnectorName;

  function effectiveConnectorName() {
    const cleaned = normalizeConnectorName(state.connectorName);
    if (cleaned && !isNonConnectorMenuText(cleaned)) return cleaned;
    return defaultConnectorName;
  }

  function setConnectorName(nextName) {
    const raw = normalizeConnectorName(nextName);
    const cleaned = isNonConnectorMenuText(raw) ? "" : raw;
    state.connectorName = cleaned;
    state.connectorNameDraft = cleaned || defaultConnectorName;
    if (typeof transport.setConnectorName === "function") {
      Promise.resolve(transport.setConnectorName(cleaned)).catch(() => {});
    } else if (transport.mode !== "extension") {
      try {
        localStorage.setItem("gemini_bridge_connector_name", cleaned);
      } catch {}
    }
  }

  let unsubConnectorStorage = null;
  if (typeof transport.getConnectorName === "function") {
    Promise.resolve(transport.getConnectorName())
      .then((saved) => {
        if (destroyed) return;
        const raw = normalizeConnectorName(saved);
        const cleaned = isNonConnectorMenuText(raw) ? "" : raw;
        if (raw && !cleaned && typeof transport.setConnectorName === "function") {
          Promise.resolve(transport.setConnectorName("")).catch(() => {});
        }
        if (cleaned !== state.connectorName) {
          state.connectorName = cleaned;
          state.connectorNameDraft = cleaned || defaultConnectorName;
          scanWebConsent();
          renderTop();
          renderBottom();
        }
      })
      .catch(() => {});
  } else if (transport.mode !== "extension") {
    try {
      const saved = normalizeConnectorName(localStorage.getItem("gemini_bridge_connector_name") || "");
      state.connectorName = saved;
      state.connectorNameDraft = saved || defaultConnectorName;
    } catch {}
  }
  if (typeof transport.onConnectorNameChange === "function") {
    unsubConnectorStorage = transport.onConnectorNameChange((nextVal) => {
      if (destroyed) return;
      const cleaned = normalizeConnectorName(nextVal);
      if (cleaned === state.connectorName) return;
      state.connectorName = cleaned;
      state.connectorNameDraft = cleaned || defaultConnectorName;
      scanWebConsent();
      renderTop();
      renderBottom();
    });
  }

  // 注入轻量接管隐藏样式：被正上方流光卡片接管的原卡直接不占位置，点击瞬间离屏实体盒确保事件生效；
  // 一键激活工具期间临时静默隐藏原生 @ 菜单（保留几何与点击性，肉眼零闪烁）；
  // 回复内本机路径旁轻量「打开位置」小图标按钮样式（深浅色通用，不干扰正文选中复制）
  let hijackStyle = document.getElementById("gemini-bridge-hijack-style");
  if (!hijackStyle) {
    hijackStyle = document.createElement("style");
    hijackStyle.id = "gemini-bridge-hijack-style";
    hijackStyle.textContent =
      '[data-gb-hijacked="1"]{display:none !important;}' +
      '[data-gb-hijacked="clicking"]{position:fixed !important;left:-9999px !important;top:-9999px !important;opacity:0 !important;pointer-events:none !important;}' +
      '[data-gb-chat-scroller="1"]::after{content:"";display:block;width:100%;height:var(--gb-chat-clearance,0px);flex:0 0 auto;pointer-events:none;}' +
      '[data-gb-activating-mention="1"] .cdk-overlay-container,[data-gb-activating-mention="1"] .cdk-overlay-pane,[data-gb-activating-mention="1"] [role="menu"],[data-gb-activating-mention="1"] [role="listbox"]{opacity:0 !important;pointer-events:none !important;transition:none !important;animation:none !important;}' +
      '.gb-path-reveal-btn{display:inline-flex;align-items:center;justify-content:center;vertical-align:middle;width:19px;height:19px;margin:0 2px 0 4px;padding:0;border-radius:5px;border:1px solid color-mix(in srgb,currentColor 18%,transparent);background:color-mix(in srgb,currentColor 7%,transparent);color:inherit;opacity:.68;cursor:pointer;line-height:1;transition:opacity .15s ease,background-color .15s ease,border-color .15s ease,color .15s ease,transform .12s ease;}' +
      '.gb-path-reveal-btn:hover{opacity:1;color:#3367e8;border-color:rgba(51,103,232,.48);background:rgba(51,103,232,.14);}' +
      '.gb-path-reveal-btn:active{transform:scale(.94);}' +
      '.gb-path-reveal-btn[data-state="busy"]{opacity:.48;cursor:wait;}' +
      '.gb-path-reveal-btn[data-state="ok"]{opacity:1;color:#1ea362;border-color:rgba(30,163,98,.48);background:rgba(30,163,98,.14);}' +
      '.gb-path-reveal-btn[data-state="error"]{opacity:1;color:#d93829;border-color:rgba(217,56,41,.48);background:rgba(217,56,41,.14);}' +
      '.gb-path-reveal-toast{position:fixed;z-index:2147483645;max-width:340px;padding:6px 10px;border-radius:8px;font-size:12px;line-height:1.4;font-family:system-ui,-apple-system,sans-serif;color:#fff;background:rgba(20,24,33,.92);border:1px solid rgba(255,255,255,.14);box-shadow:0 8px 24px rgba(0,0,0,.28);pointer-events:none;}' +
      '.gb-path-reveal-toast[data-tone="error"]{background:rgba(166,34,26,.95);border-color:rgba(255,180,170,.3);}';
    (document.head || document.documentElement).append(hijackStyle);
  }

  const overlayInstanceId = `gb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    if (typeof CustomEvent === "function" && typeof document.dispatchEvent === "function") {
      document.dispatchEvent(new CustomEvent("gemini-bridge:overlay-replace", { detail: { instanceId: overlayInstanceId } }));
    }
  } catch {}
  for (const staleHost of [...document.querySelectorAll("[data-gemini-bridge-host]")]) {
    staleHost.remove();
  }

  const topHost = document.createElement("div");
  topHost.setAttribute("data-gemini-bridge-host", "top");
  const bottomHost = document.createElement("div");
  bottomHost.setAttribute("data-gemini-bridge-host", "bottom");

  const topShadow = topHost.attachShadow({ mode: shadowMode });
  const bottomShadow = bottomHost.attachShadow({ mode: shadowMode });

  const topStyle = document.createElement("style");
  topStyle.textContent = OVERLAY_CSS;
  const bottomStyle = document.createElement("style");
  bottomStyle.textContent = OVERLAY_CSS;

  const topRoot = el("div", { class: "gb-root", "data-theme": state.theme });
  const bottomRoot = el("div", { class: "gb-root", "data-theme": state.theme });
  const particleLayer = el("div", { class: "gb-particle-layer", "aria-hidden": "true" });

  topShadow.append(topStyle, topRoot);
  bottomShadow.append(bottomStyle, bottomRoot);

  // 阻止浮窗内输入框按键与审批/交互点击向宿主页冒泡（防止触发 Gemini 全局快捷键或误触宿主页点击逻辑）
  const isolateOverlayEvents = (rootNode) => {
    if (!rootNode?.addEventListener) return;
    const stopIfEditable = (ev) => {
      const path = typeof ev.composedPath === "function" ? ev.composedPath() : [ev.target];
      if (path.some(isEditableElement)) {
        ev.stopPropagation?.();
      }
    };
    const stopBubble = (ev) => {
      ev.stopPropagation?.();
    };
    rootNode.addEventListener("keydown", stopIfEditable);
    rootNode.addEventListener("keypress", stopIfEditable);
    rootNode.addEventListener("keyup", stopIfEditable);
    rootNode.addEventListener("click", stopBubble);
    rootNode.addEventListener("pointerdown", stopBubble);
    rootNode.addEventListener("pointerup", stopBubble);
    rootNode.addEventListener("mousedown", stopBubble);
    rootNode.addEventListener("mouseup", stopBubble);
  };
  isolateOverlayEvents(topRoot);
  isolateOverlayEvents(bottomRoot);

  let toastTimer = null;
  let pollTimer = null;
  let liveTimer = null;
  let countdownTimer = null;
  let recentCallTimer = null;
  let recentCallFadeTimer = null;
  let activateMorphTimer = null;
  let noteDecrementTimer = null;
  let dotAbsorbTimer = null;
  let islandHoverTimer = null;
  let islandHovered = false;
  let destroyed = false;
  const overlayTimers = new Set();
  function setTimeout(callback, delay) {
    if (destroyed) return null;
    const id = globalThis.setTimeout(() => {
      overlayTimers.delete(id);
      if (!destroyed) return callback();
    }, delay);
    overlayTimers.add(id);
    return id;
  }
  function clearTimeout(id) {
    overlayTimers.delete(id);
    globalThis.clearTimeout(id);
  }

  function applyIslandCompactInPlace(compact) {
    const curBar = bottomRoot.querySelector(".gb-bar");
    const extraEl = curBar?.querySelector(".gb-island-extra");
    if (!curBar || !extraEl || curBar.getAttribute("data-island") !== "true") return false;
    curBar.setAttribute("data-island-compact", String(compact));
    curBar.setAttribute("aria-expanded", String(!compact));
    curBar.setAttribute("aria-label", compact ? "展开 Gemini Bridge 控制台" : "Gemini Bridge 控制台");
    if (compact) {
      curBar.setAttribute("role", "button");
      curBar.setAttribute("tabindex", "0");
    } else {
      curBar.removeAttribute("role");
      curBar.removeAttribute("tabindex");
    }
    extraEl.setAttribute("aria-hidden", String(compact));
    return true;
  }

  function setIslandExpanded(nextExpanded) {
    const val = Boolean(nextExpanded);
    if (state.islandExpanded === val) return;
    state.islandExpanded = val;
    const islandMode = !cachedFound?.explicit && lastIsHomeMode;
    if (islandMode && !shuttleState.active && !hasUrgentIslandActivityNow()) {
      if (applyIslandCompactInPlace(!val)) {
        syncAnchors(false);
        return;
      }
    }
    renderBottom();
  }

  const onIslandMouseEnter = () => {
    islandHovered = true;
    if (destroyed || !lastIsHomeMode || cachedFound?.explicit || shuttleState.active) return;
    clearTimeout(islandHoverTimer);
    islandHoverTimer = setTimeout(() => {
      if (destroyed || !lastIsHomeMode || state.islandExpanded) return;
      setIslandExpanded(true);
    }, 80);
  };
  const onIslandMouseLeave = () => {
    islandHovered = false;
    clearTimeout(islandHoverTimer);
    if (destroyed || !state.islandExpanded) return;
    islandHoverTimer = setTimeout(() => {
      if (destroyed || islandHovered || !state.islandExpanded) return;
      setIslandExpanded(false);
    }, 340);
  };
  bottomRoot.addEventListener("mouseenter", onIslandMouseEnter);
  bottomRoot.addEventListener("mouseleave", onIslandMouseLeave);

  const DEFAULT_REPO_URL = "https://github.com/SDAS123F/Gemini-Bridge";

  function localExtensionVersion() {
    const plus = String(state.dashboard?.capabilities?.plusVersion ?? "").trim();
    if (plus) return plus;
    const fromTransport = String(transport.extensionVersion ?? "").trim();
    if (fromTransport) return fromTransport;
    try {
      const ext = globalThis.browser ?? globalThis.chrome;
      return String(ext?.runtime?.getManifest?.()?.version ?? "").trim();
    } catch {
      return "";
    }
  }

  const CTX_LIMIT_STORAGE_KEY = "gemini_bridge_ctx_limit_v1";
  let ctxLimitTokens = (() => {
    try {
      const saved = Number(localStorage.getItem(CTX_LIMIT_STORAGE_KEY));
      if (saved === 128000 || saved === 256000 || saved === 1000000) return saved;
    } catch {}
    return 256000;
  })();

  function setCtxLimitTokens(val) {
    ctxLimitTokens = val;
    try {
      localStorage.setItem(CTX_LIMIT_STORAGE_KEY, String(val));
    } catch {}
  }

  function formatTokensShort(n) {
    const v = Math.max(0, Math.round(Number(n) || 0));
    if (v >= 1000000) return `${(v / 1000000).toFixed(2)}M`;
    if (v >= 10000) return `${(v / 1000).toFixed(0)}K`;
    if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
    return String(v);
  }

  function estimateTextTokens(text) {
    if (!text) return 0;
    let cjk = 0;
    let other = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (
        (code >= 0x4e00 && code <= 0x9fff) ||
        (code >= 0x3400 && code <= 0x4dbf) ||
        (code >= 0x3000 && code <= 0x30ff) ||
        (code >= 0xff00 && code <= 0xffef)
      ) {
        cjk++;
      } else {
        other++;
      }
    }
    return Math.round(cjk * 0.72 + other * 0.28);
  }

  // 同一标签页内持久化当前对话起始时间（防止 F5 刷新/重载扩展导致免凭证模式下的工具统计归零），切往其他对话时按访问边界隔离
  const ACTIVE_VISIT_KEY = "gemini_bridge_active_visit_v1";
  const HOME_SENT_KEY = "gemini_bridge_home_sent_v1";
  const CHAT_CONTEXT_PATH_RE = /^\/(?:u\/\d+\/)?(?:app|gem\/[\w-]{1,80})\/[\w-]{1,160}$/;

  function readSessionJson(key) {
    try {
      const raw = globalThis.sessionStorage?.getItem?.(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function writeSessionJson(key, val) {
    try {
      if (val == null) globalThis.sessionStorage?.removeItem?.(key);
      else globalThis.sessionStorage?.setItem?.(key, JSON.stringify(val));
    } catch {}
  }

  function persistHomeSentAt(ts) {
    homeSentAt = ts;
    writeSessionJson(HOME_SENT_KEY, { at: ts });
  }

  function consumePendingHomeSentAt(now) {
    if (homeSentAt && now - homeSentAt < 600000) {
      const val = homeSentAt;
      homeSentAt = 0;
      writeSessionJson(HOME_SENT_KEY, null);
      return val;
    }
    const savedHome = readSessionJson(HOME_SENT_KEY);
    if (savedHome && Number.isFinite(savedHome.at) && savedHome.at > 0 && now - savedHome.at < 600000) {
      homeSentAt = 0;
      writeSessionJson(HOME_SENT_KEY, null);
      return savedHome.at;
    }
    homeSentAt = 0;
    writeSessionJson(HOME_SENT_KEY, null);
    return null;
  }

  let visitPath = location.pathname || "/";
  let homeSentAt = 0;
  let visitStarted = (() => {
    const now = Date.now();
    const saved = readSessionJson(ACTIVE_VISIT_KEY);
    if (
      saved &&
      saved.path === visitPath &&
      Number.isFinite(saved.since) &&
      saved.since > 0 &&
      saved.since <= now + 60000
    ) {
      return saved.since;
    }
    if (!isHomeUrlPath(visitPath)) {
      const fromHome = consumePendingHomeSentAt(now);
      const started = fromHome ?? now;
      writeSessionJson(ACTIVE_VISIT_KEY, { path: visitPath, since: started });
      return started;
    }
    writeSessionJson(ACTIVE_VISIT_KEY, { path: visitPath, since: now });
    return now;
  })();
  let activityKey = null;
  let contextTotals = null;
  let refreshGeneration = 0;

  function ensureChatStartedAt(pathname) {
    if (pathname !== visitPath) {
      const now = Date.now();
      const pendingHome = isHomeUrlPath(visitPath) ? consumePendingHomeSentAt(now) : null;
      if (!isHomeUrlPath(visitPath)) {
        homeSentAt = 0;
        writeSessionJson(HOME_SENT_KEY, null);
      }
      visitStarted = pendingHome ?? now;
      visitPath = pathname;
      writeSessionJson(ACTIVE_VISIT_KEY, { path: pathname, since: visitStarted });
      activityKey = null;
      contextTotals = null;
      ctxMetricsCache = null;
    }
    return visitStarted;
  }

  let ctxMetricsCache = null;
  function estimateGeminiContextMetrics(force = false) {
    const limit = ctxLimitTokens;
    const curPath = location.pathname || "/";
    const acts = Array.isArray(state.activities) ? state.activities : [];
    const chatStartedAt = ensureChatStartedAt(curPath);
    const latestActId = acts[0]?.id || "";
    const cacheKey = `${curPath}|${limit}|${acts.length}|${latestActId}`;
    const now = Date.now();
    if (!force && ctxMetricsCache && ctxMetricsCache.key === cacheKey && now - ctxMetricsCache.at < 2500) {
      return ctxMetricsCache.value;
    }
    const baseTokens = 12000; // 系统指令 + MCP 工具定义固定底噪估算
    let turns = 0;
    let textTokens = 0;
    let imageCount = 0;
    try {
      if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
        const userNodes = document.querySelectorAll("user-query, [data-message-author-role='user'], .query-text");
        const modelNodes = document.querySelectorAll("model-response, [data-message-author-role='model'], message-content");
        const seen = new Set();
        const collect = (nodes, countAsTurn) => {
          for (const node of nodes) {
            if (!node || seen.has(node)) continue;
            // querySelectorAll 按文档前序返回，沿 parentElement 向上 O(depth) 去重，避免 O(N²) contains 扫描
            let dup = false;
            let p = node.parentElement;
            while (p) {
              if (seen.has(p)) {
                dup = true;
                break;
              }
              p = p.parentElement;
            }
            if (dup) continue;
            seen.add(node);
            // 严禁读取 innerText（长对话会触发同步全页布局重排导致主线程卡顿），改用零重排 textContent
            const txt = String(node.textContent || "").trim();
            if (!txt) continue;
            if (countAsTurn) turns++;
            textTokens += estimateTextTokens(txt);
            const imgs = node.querySelectorAll ? node.querySelectorAll("img").length : 0;
            imageCount += imgs;
          }
        };
        collect(userNodes, true);
        collect(modelNodes, false);
      }
    } catch {}
    // 工具载荷按当前对话隔离 + 优先累加后端真实返回值估算的 estTokens（不存正文，老记录回退 850）
    let toolTokens = 0;
    let toolCallsCount = 0;
    let usedExactTokens = false;
    if (turns > 0 && !isHomeUrlPath(curPath)) {
      if (contextTotals) {
        toolCallsCount = contextTotals.calls;
        toolTokens = contextTotals.tokens;
        usedExactTokens = contextTotals.estimated > 0;
      }
      for (const a of contextTotals ? [] : acts) {
        if (a?.estTokens === 0 || (a?.estTokens == null && a?.status !== "succeeded")) continue;
        if (!a || a.action === "policy.save" || a.action === "policy_save") continue;
        const aPath = typeof a.sessionPath === "string" ? a.sessionPath.trim() : "";
        if (aPath) {
          if (aPath !== curPath) continue;
        } else {
          const createdMs = a.createdAt ? Date.parse(a.createdAt) : NaN;
          if (!Number.isFinite(createdMs) || createdMs < chatStartedAt) continue;
        }
        toolCallsCount += 1;
        if (typeof a.estTokens === "number" && Number.isFinite(a.estTokens) && a.estTokens >= 0) {
          toolTokens += a.estTokens;
          usedExactTokens = true;
        } else {
          toolTokens += 850;
        }
      }
    }
    const imageTokens = Math.min(imageCount, 30) * 260;
    const totalTokens = baseTokens + textTokens + toolTokens + imageTokens;
    const pct = Math.min(100, (totalTokens / limit) * 100);
    const level = pct >= 75 ? "danger" : pct >= 50 ? "warn" : "ok";
    const value = {
      turns,
      baseTokens,
      textTokens,
      toolTokens,
      toolCallsCount,
      usedExactTokens,
      imageTokens,
      totalTokens,
      limitTokens: limit,
      pct,
      level,
    };
    ctxMetricsCache = { key: cacheKey, at: now, value };
    return value;
  }

  async function fillComposerWithBridgePrompt(promptText, toastMsg) {
    const pillEl = cachedFound?.pill || findComposerPill(document)?.pill || null;
    const editor = findComposerEditor(document, pillEl);
    if (!editor) {
      showToast("未找到 Gemini 输入框，请先点击对话输入区域", "error");
      return;
    }
    if (!hasConnectorMentionInEditor(editor, effectiveConnectorName())) {
      await triggerActivateConnector();
    }
    const freshEditor = findComposerEditor(document, cachedFound?.pill || findComposerPill(document)?.pill || null);
    if (!freshEditor) return;
    moveCaretToEnd(freshEditor, document);
    const cur = getEditorPlainText(freshEditor);
    const prefix = cur.trim() ? " " : "";
    if (freshEditor.tagName === "TEXTAREA" || freshEditor.tagName === "INPUT") {
      const curVal = String(freshEditor.value ?? "");
      if (typeof freshEditor.setRangeText === "function") {
        freshEditor.setRangeText(prefix + promptText, curVal.length, curVal.length, "end");
      } else {
        freshEditor.value = curVal + prefix + promptText;
      }
      freshEditor.dispatchEvent?.(new Event("input", { bubbles: true }));
    } else {
      appendPlainLine(freshEditor, document, prefix + promptText);
      freshEditor.dispatchEvent?.(new Event("input", { bubbles: true }));
    }
    freshEditor.focus?.();
    closeDrawerWithSmoothIsland();
    showToast(toastMsg || "指令已填入输入框，按回车发送即可", "ok");
  }

  const PENDING_MEM_INJECT_KEY = "gemini_bridge_pending_mem_inject_v1";
  let pendingMemInjectBusy = false;
  function requestTaskMode() {
    const editor = findComposerEditor(document, cachedFound?.pill || findComposerPill(document)?.pill || null);
    return ensureGeminiTaskModeOnNewChat(document, location, editor);
  }

  async function tryConsumePendingMemoryInject() {
    if (pendingMemInjectBusy || destroyed) return false;
    let raw = null;
    try {
      raw = globalThis.sessionStorage?.getItem(PENDING_MEM_INJECT_KEY);
    } catch {}
    if (!raw) return false;
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      try {
        globalThis.sessionStorage?.removeItem(PENDING_MEM_INJECT_KEY);
      } catch {}
      return false;
    }
    if (!parsed || !parsed.promptText || Date.now() - Number(parsed.at || 0) > 25_000) {
      try {
        globalThis.sessionStorage?.removeItem(PENDING_MEM_INJECT_KEY);
      } catch {}
      return false;
    }
    const pillEl = cachedFound?.pill || findComposerPill(document)?.pill || null;
    const editor = findComposerEditor(document, pillEl);
    if (!editor) return false;
    // 若是从旧对话跳转新对话，等路由切到 /app（或已离开原路径）再注入，避免贴回旧对话
    if (!isBlankNewChatPath(location.pathname) || document.hidden || stripInvisibleEditorText(getEditorPlainText(editor))) {
      return false;
    }
    pendingMemInjectBusy = true;
  try {
    globalThis.sessionStorage?.removeItem(PENDING_MEM_INJECT_KEY);
  } catch {}
  try {
    if (parsed.switchTaskMode) {
      await requestTaskMode();
    }
    await fillComposerWithBridgePrompt(parsed.promptText, parsed.toastMsg || "已自动注入选中记忆，按回车发送即可");
    return true;
  } finally {
    pendingMemInjectBusy = false;
  }
}

async function injectMemoryInNewChat(promptText, toastMsg, opts = {}) {
  const switchTaskMode = Boolean(opts?.switchTaskMode);
  const curPath = location.pathname || "/";
  // 若本来就在空白 /app 新对话页且输入框为空，直接注入无需刷新页面
  if (isBlankNewChatPath(curPath)) {
    const editor = findComposerEditor(document, cachedFound?.pill || findComposerPill(document)?.pill || null);
    if (editor && !stripInvisibleEditorText(getEditorPlainText(editor))) {
      if (switchTaskMode) {
        await requestTaskMode();
      }
      await fillComposerWithBridgePrompt(promptText, toastMsg);
      return;
    }
  }
  try {
    globalThis.sessionStorage?.setItem(
      PENDING_MEM_INJECT_KEY,
      JSON.stringify({ promptText, toastMsg, fromPath: curPath, switchTaskMode, at: Date.now() })
    );
  } catch {}
    closeDrawerWithSmoothIsland();
    showToast("正在打开新对话并自动注入记忆…", "info");
    // 优先触发页面内原生的「新对话」SPA 跳转（极快不整页刷新），找不到再跳转 /app
    const newChatBtn =
      document.querySelector('a[href="/app"]') ||
      document.querySelector('[data-test-id="new-chat-button"] a, [data-test-id="new-chat-button"] button') ||
      document.querySelector('button[aria-label*="New chat" i], button[aria-label*="新对话"]');
    if (newChatBtn && typeof newChatBtn.click === "function") {
      newChatBtn.click();
      // SPA 切换后短轮询等待新输入框挂载并自动消费注入
      let tries = 0;
      const poll = () => {
        if (destroyed || tries++ > 20) return;
        tryConsumePendingMemoryInject().then((done) => {
          if (!done && !destroyed) setTimeout(poll, 220);
        });
      };
      setTimeout(poll, 260);
    } else {
      try {
        location.assign("/app");
      } catch {}
    }
  }

  async function loadMemoryVault(force = false) {
    const mv = state.memoryVault;
    if (mv.loading) return;
    if (mv.loaded && !force) return;
    if (typeof transport.listMemoryVault !== "function") {
      mv.error = "当前环境未提供记忆库检索接口（请确认本机 Bridge 已更新）";
      mv.loaded = true;
      renderTop();
      return;
    }
    mv.loading = true;
    mv.error = "";
    renderTop();
    try {
      const data = await transport.listMemoryVault({ limit: 300 });
      mv.memories = Array.isArray(data?.memories) ? data.memories : [];
      mv.projects = Array.isArray(data?.projects) ? data.projects : [];
      mv.checkpoints = Array.isArray(data?.checkpoints) ? data.checkpoints : [];
      mv.loaded = true;
      if (data?.memoryInfo && state.dashboard) {
        state.dashboard = { ...state.dashboard, memoryInfo: data.memoryInfo };
      }
    } catch (err) {
      mv.error = err?.message || "读取本机记忆库失败，请确认本机服务在线";
    } finally {
      mv.loading = false;
      if (!destroyed) renderAll();
    }
  }

  function canCheckRepoUpdate() {
    const dash = state.dashboard;
    return Boolean(dash?.capabilities?.repoUpdate) && typeof transport.checkRepoUpdate === "function";
  }

  async function runRepoUpdateCheck(force = false) {
    if (!canCheckRepoUpdate() || state.repoUpdate.checking || state.repoUpdate.updating) return null;
    state.repoUpdate.checking = true;
    state.repoUpdate.error = "";
    if (force) renderTop();
    try {
      const res = await transport.checkRepoUpdate(Boolean(force));
      if (destroyed) return res;
      const slug = String(res?.repoSlug ?? "");
      const relUrl = String(res?.releaseUrl ?? "");
      if ((slug && slug !== "SDAS123F/Gemini-Bridge") || /sword-new-new/i.test(relUrl)) {
        state.repoUpdate.checked = true;
        state.repoUpdate.hasUpdate = false;
        state.repoUpdate.info = null;
        return null;
      }
      state.repoUpdate.checked = true;
      if (res?.ok) {
        const curVer = String(res.currentVersion || localExtensionVersion() || "");
        const latestVer = String(res.latestVersion || res.latestTag || "");
        const hasNew = Boolean(
          res.hasUpdate ?? (curVer && latestVer && compareReleaseVersions(latestVer, curVer) > 0)
        );
        state.repoUpdate.hasUpdate = hasNew;
        state.repoUpdate.info = res;
        state.repoUpdate.error = "";
        if (force) {
          showToast(
            hasNew
              ? `发现 SDAS123F 增强版（非原版）新版本 v${latestVer.replace(/^v/i, "")}`
              : `当前已是 SDAS123F 增强版最新（v${curVer.replace(/^v/i, "")}）`,
            hasNew ? "info" : "ok"
          );
        }
      } else {
        state.repoUpdate.hasUpdate = false;
        state.repoUpdate.error = res?.error || "检查更新失败";
        if (force) showToast(state.repoUpdate.error, "error");
      }
      renderTop();
      renderBottom();
      return res;
    } catch (err) {
      if (!destroyed) {
        state.repoUpdate.error = err?.message || "检查更新失败";
        if (force) showToast(state.repoUpdate.error, "error");
        renderTop();
      }
      return null;
    } finally {
      if (!destroyed) state.repoUpdate.checking = false;
    }
  }

  async function runRepoApplyUpdate() {
    const info = state.repoUpdate.info;
    if (!info?.downloadUrl || state.repoUpdate.updating || typeof transport.applyRepoUpdate !== "function") {
      return;
    }
    state.repoUpdate.updating = true;
    state.repoUpdate.error = "";
    renderTop();
    try {
      const targetVer = String(info.latestVersion || info.latestTag || "");
      const res = await transport.applyRepoUpdate(info.downloadUrl, targetVer);
      if (destroyed) return;
      state.repoUpdate.hasUpdate = false;
      state.repoUpdate.updating = false;
      state.repoUpdate.info = {
        ...info,
        currentVersion: res?.version || targetVer,
        hasUpdate: false,
      };
      showToast(
        `已自动更新至 SDAS123F 增强版 v${String(res?.version || targetVer).replace(/^v/i, "")}！正在重载扩展…`,
        "ok"
      );
      renderTop();
      renderBottom();
      if (res?.reloadExtension && typeof transport.reloadExtension === "function") {
        setTimeout(() => {
          transport.reloadExtension?.().catch?.(() => {});
        }, 500);
      }
    } catch (err) {
      if (!destroyed) {
        state.repoUpdate.updating = false;
        state.repoUpdate.error = err?.message || "自动更新失败";
        showToast(state.repoUpdate.error, "error");
        renderTop();
      }
    }
  }

  function renderRepoUpdateBannerNode() {
    const info = state.repoUpdate.info;
    if (!state.repoUpdate.hasUpdate || !info) return null;
    const latestVer = String(info.latestVersion || info.latestTag || "").replace(/^v/i, "");
    const curVer = String(info.currentVersion || localExtensionVersion() || "").replace(/^v/i, "");

    const applyBtn = el("button", {
      type: "button",
      class: "gb-btn-primary",
      "data-action": "apply-repo-update",
      disabled: state.repoUpdate.updating || typeof transport.applyRepoUpdate !== "function",
      text: state.repoUpdate.updating ? "自动更新中…" : "自动更新到最新版",
    });
    applyBtn.addEventListener("click", (ev) => {
      if (transport.mode === "extension" && ev && !ev.isTrusted) return;
      runRepoApplyUpdate();
    });

    const notesLink = info.releaseUrl
      ? el("a", {
          class: "gb-version-link",
          href: info.releaseUrl,
          target: "_blank",
          rel: "noopener noreferrer",
          text: "更新说明",
        })
      : null;

    return el("div", { class: "gb-update-banner", "data-section": "repo-update-banner" }, [
      el("div", { class: "gb-update-info" }, [
        el("div", { class: "gb-update-title" }, [
          el("span", { text: `发现 SDAS123F 增强版更新 · v${latestVer}` }),
        ]),
        el("div", {
          class: "gb-update-sub",
          text: `来自 SDAS123F/Gemini-Bridge（非 Sword-New-New 原版 · 当前 v${curVer || "0.1.6"}）· 自动保留本地配置与记忆库`,
        }),
      ]),
      el("div", { class: "gb-update-actions" }, [notesLink, applyBtn].filter(Boolean)),
    ]);
  }

  function renderVersionFooterNode() {
    const curVer = localExtensionVersion();
    const verLabel = curVer ? `v${curVer.replace(/^v/i, "")}` : "本地版";
    const repoLink = el("a", {
      class: "gb-version-link",
      href: DEFAULT_REPO_URL,
      target: "_blank",
      rel: "noopener noreferrer",
      text: "GitHub (SDAS123F)",
    });

    const actionNodes = [];
    if (canCheckRepoUpdate()) {
      const chkBtn = el("button", {
        type: "button",
        class: "gb-version-link",
        "data-action": "check-repo-update",
        disabled: state.repoUpdate.checking || state.repoUpdate.updating,
        text: state.repoUpdate.checking ? "检查中…" : "检查更新",
      });
      chkBtn.addEventListener("click", () => runRepoUpdateCheck(true));
      actionNodes.push(chkBtn);
    }
    actionNodes.push(repoLink);

    return el("div", { class: "gb-version-foot", "data-section": "repo-version-footer" }, [
      el("span", {
        class: "gb-version-meta",
        text: `Gemini Bridge Plus（SDAS123F 增强版 · 非原版） ${verLabel}`,
      }),
      el("span", { class: "gb-version-actions" }, actionNodes),
    ]);
  }

  function showToast(text, tone = "info") {
    state.toast = { text, tone };
    renderTop();
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      state.toast = null;
      renderTop();
    }, 3000);
  }

  function setTheme(nextTheme) {
    state.theme = nextTheme;
    topRoot.setAttribute("data-theme", nextTheme);
    bottomRoot.setAttribute("data-theme", nextTheme);
  }


  function closeDrawerWithSmoothIsland() {
    state.drawerTab = null;
    state.moreSettingsOpen = false;
    state.projectMenuOpen = false;
    state.riskConfirm = null;
    state.workspaceAddForm = null;
    state.removingProjectConfirmId = null;
    state.connectorPicker = null;
    const shouldSmoothCollapse = Boolean(
      lastIsHomeMode && !islandHovered && !state.islandExpanded && !cachedFound?.explicit && !shuttleState.active
    );
    if (shouldSmoothCollapse) {
      state.islandExpanded = true;
      renderAll();
      requestAnimationFrame(() => {
        if (!destroyed && !islandHovered && !state.drawerTab && !state.connectorPicker) setIslandExpanded(false);
      });
      return;
    }
    renderAll();
  }

  function openOrToggleDrawer(tab) {
    if (state.drawerTab === tab) {
      closeDrawerWithSmoothIsland();
      return;
    }
    state.drawerTab = tab;
    // 每次打开设置卡片一律默认显示摘要！
    state.moreSettingsOpen = false;
    state.projectMenuOpen = false;
    state.riskConfirm = null;
    state.workspaceAddForm = null;
    state.removingProjectConfirmId = null;
    state.connectorPicker = null;
    if (tab === "records" || tab === "notes" || tab === "context") {
      refreshAll(false, true);
    }
    if (tab === "context") {
      state.ctxPicker.mode = null;
      loadMemoryVault(false);
    }
    if (tab === "memory") {
      loadMemoryVault(true);
    }
    if (tab === "subagent") {
      refreshSubagentQueue();
    }
    renderAll();
  }

  const ACTIVATED_PATHS_KEY = "gemini_bridge_activated_paths_v1";
  const DEACTIVATED_PATHS_KEY = "gemini_bridge_deactivated_paths_v1";
  const AUTO_REMENTION_KEY = "gemini_bridge_auto_remention_v1";
  const MENTION_TURNS_KEY = "gemini_bridge_mention_turns_v1";
  const mentionTurnByPath = new Map();
  try {
    state.autoRemention = globalThis.localStorage?.getItem(AUTO_REMENTION_KEY) !== "0";
    const rawTurns = globalThis.localStorage?.getItem(MENTION_TURNS_KEY);
    if (rawTurns) {
      const parsedTurns = JSON.parse(rawTurns);
      if (parsedTurns && typeof parsedTurns === "object") {
        for (const [k, v] of Object.entries(parsedTurns)) {
          if (typeof k === "string" && k.startsWith("/") && Number.isFinite(v)) {
            mentionTurnByPath.set(k, Number(v));
          }
        }
      }
    }
  } catch {}
  function setAutoRemention(enabled) {
    state.autoRemention = Boolean(enabled);
    if (!state.autoRemention) state.autoRementionTurnKey = null;
    try {
      globalThis.localStorage?.setItem(AUTO_REMENTION_KEY, state.autoRemention ? "1" : "0");
    } catch {}
  }
  function getMentionTurn(pathname) {
    return mentionTurnByPath.get(pathname) ?? 0;
  }
  function setMentionTurn(pathname, turnIndex) {
    if (!pathname || isHomeUrlPath(pathname)) return;
    mentionTurnByPath.set(pathname, Math.max(0, Number(turnIndex) || 0));
    try {
      const entries = [...mentionTurnByPath.entries()].slice(-100);
      globalThis.localStorage?.setItem(MENTION_TURNS_KEY, JSON.stringify(Object.fromEntries(entries)));
    } catch {}
  }
  let homeDraftKey = null;
  let pendingHomeTicket = null;
  const firstUserTurn = () => document.querySelector("user-query, [data-message-author-role='user']");
  function bindSentHomeTicket(pathname) {
    const pending = pendingHomeTicket;
    if (!pending || isHomeUrlPath(pathname)) return;
    if ((pending.expires && Date.now() > pending.expires) || !/^\/(?:u\/\d+\/)?app\/[\w-]+$/.test(pathname) ||
        (pending.path && pending.path !== pathname)) {
      pendingHomeTicket = null;
      return;
    }
    pending.path = pathname;
    pending.expires ??= Date.now() + 30000;
    const first = firstUserTurn();
    const firstText = first?.textContent || "";
    if (!firstText.includes(pending.marker) && !extractTicketTokens(firstText).some((t) => t.toLowerCase() === pending.token.toLowerCase())) {
      return;
    }
    pendingHomeTicket = null;
    // Bind only if the user's sent message contains this tab's pending ticket.
    // The explicit fill action also retries this local binding after reload.
    transport.chatTicket(pending.cid, pathname, pending.token)
      .then(() => {
        activityKey = null;
        if (!destroyed) return refreshAll(false, false);
      })
      .catch(() => {});
  }
  async function fillCurrentChatTicket(pathname, cid, fallbackDraftToken = null, { headerMode = false } = {}) {
    const editor = findComposerEditor(document, cachedFound?.pill || null);
    if (!editor || !cid) throw new Error("请先选择连接并打开聊天输入框。");
    let key = pathname;
    let draftToken;
    let reply;
    if (isHomeUrlPath(pathname)) {
      homeDraftKey ??= "draft:" + crypto.randomUUID();
      key = homeDraftKey;
      draftToken = extractTicketTokens(getEditorPlainText(editor))[0] || fallbackDraftToken || undefined;
    } else {
      reply = await transport.chatTicket(cid, key, null, true);
      if (location.pathname !== pathname || destroyed) throw new Error("聊天已切换，请重新填入。");
      if (!reply.sessionToken) {
        const firstTurn = firstUserTurn();
        if (!firstTurn) throw new Error("请等聊天记录加载后再点「填入凭证」。");
        draftToken = extractTicketTokens(firstTurn.textContent || "")[0];
      }
    }
    if (!reply?.sessionToken) reply = await transport.chatTicket(cid, key, draftToken);
    if (destroyed || location.pathname !== pathname || cid !== state.selectedConnectionId ||
        !editor.isConnected || editor !== findComposerEditor(document, cachedFound?.pill || null)) {
      throw new Error("聊天或输入框已切换，请在当前聊天重新点「填入凭证」。");
    }
    fillChatTicketDraft(editor, reply.sessionToken, document, { headerMode });
    if (isHomeUrlPath(pathname)) {
      pendingHomeTicket = { cid, token: reply.sessionToken, marker: formatTicketMarker(reply.sessionToken) };
    }
    showToast("会话编号已填入草稿，请检查后发送", "ok");
    refreshAll(false, true);
  }
  function readPathListFromStorage(key, fallbackStorage = null) {
    const out = [];
    try {
      const raw = globalThis.localStorage?.getItem(key) ?? fallbackStorage?.getItem?.(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const p of parsed) {
            if (typeof p === "string" && p.startsWith("/")) out.push(p);
          }
        }
      }
    } catch {}
    return out;
  }

  function loadPathSet(key, targetSet, fallbackStorage = null) {
    for (const p of readPathListFromStorage(key, fallbackStorage)) {
      targetSet.add(p);
    }
  }

  function syncActivationStateFromStorage() {
    try {
      state.autoRemention = globalThis.localStorage?.getItem(AUTO_REMENTION_KEY) !== "0";
      if (!state.autoRemention) state.autoRementionTurnKey = null;
    } catch {}
    const latestActivated = readPathListFromStorage(ACTIVATED_PATHS_KEY);
    const latestDeactivated = readPathListFromStorage(DEACTIVATED_PATHS_KEY);
    state.activatedChatPaths.clear();
    state.deactivatedChatPaths.clear();
    for (const p of latestActivated) state.activatedChatPaths.add(p);
    for (const p of latestDeactivated) {
      state.deactivatedChatPaths.add(p);
      state.activatedChatPaths.delete(p);
    }
  }

  loadPathSet(ACTIVATED_PATHS_KEY, state.activatedChatPaths, globalThis.sessionStorage);
  loadPathSet(DEACTIVATED_PATHS_KEY, state.deactivatedChatPaths);
  for (const p of state.deactivatedChatPaths) {
    state.activatedChatPaths.delete(p);
  }

  function persistPathSet(key, targetSet, maxItems = 100) {
    try {
      const arr = [...targetSet].slice(-maxItems);
      globalThis.localStorage?.setItem(key, JSON.stringify(arr));
    } catch {}
  }

  function markChatPathActivated(pathname) {
    if (!pathname || isHomeUrlPath(pathname)) return;
    // 多窗口同时使用时先合并 localStorage 最新列表，避免后写覆盖抹掉其他窗口刚激活的会话
    const latestActivated = new Set([...readPathListFromStorage(ACTIVATED_PATHS_KEY), ...state.activatedChatPaths]);
    const latestDeactivated = new Set([...readPathListFromStorage(DEACTIVATED_PATHS_KEY), ...state.deactivatedChatPaths]);
    const removedDeactivated = latestDeactivated.delete(pathname);
    for (const p of latestDeactivated) latestActivated.delete(p);
    latestActivated.delete(pathname);
    latestActivated.add(pathname);

    state.activatedChatPaths.clear();
    for (const p of latestActivated) state.activatedChatPaths.add(p);
    state.deactivatedChatPaths.clear();
    for (const p of latestDeactivated) state.deactivatedChatPaths.add(p);

    if (removedDeactivated || state.deactivatedChatPaths.size > 0) {
      persistPathSet(DEACTIVATED_PATHS_KEY, state.deactivatedChatPaths);
    }
    persistPathSet(ACTIVATED_PATHS_KEY, state.activatedChatPaths);
  }

  function unmarkChatPathActivated(pathname) {
    if (!pathname) return;
    const latestActivated = new Set([...readPathListFromStorage(ACTIVATED_PATHS_KEY), ...state.activatedChatPaths]);
    const latestDeactivated = new Set([...readPathListFromStorage(DEACTIVATED_PATHS_KEY), ...state.deactivatedChatPaths]);
    latestActivated.delete(pathname);
    if (!isHomeUrlPath(pathname)) {
      latestDeactivated.delete(pathname);
      latestDeactivated.add(pathname);
    }
    for (const p of latestDeactivated) latestActivated.delete(p);

    state.activatedChatPaths.clear();
    for (const p of latestActivated) state.activatedChatPaths.add(p);
    state.deactivatedChatPaths.clear();
    for (const p of latestDeactivated) state.deactivatedChatPaths.add(p);

    persistPathSet(DEACTIVATED_PATHS_KEY, state.deactivatedChatPaths);
    persistPathSet(ACTIVATED_PATHS_KEY, state.activatedChatPaths);
  }

  function getLiveComposerPill() {
    if (cachedFound?.pill && cachedFound.pill.isConnected !== false) {
      return cachedFound.pill;
    }
    const fresh = findComposerPill(document);
    if (fresh?.pill) cachedFound = fresh;
    return fresh?.pill || null;
  }

  function isTargetInComposerInput(target, pillEl, editor) {
    if (!target || !editor) return false;
    if (target === editor || editor.contains?.(target)) return true;
    if (!pillEl || (target !== pillEl && !pillEl.contains?.(target))) return false;
    if (target.closest?.('button, a, [role="button"], [role="menuitem"], [role="option"], input[type="file"]')) {
      return false;
    }
    return true;
  }

  function inspectChatTurns(doc, targetName) {
    if (!doc?.querySelectorAll) return { userTurns: 0, lastMentionTurn: 0, hasMentioned: false };
    const turns = doc.querySelectorAll("user-query, [data-message-author-role='user']");
    if (!turns || turns.length === 0) return { userTurns: 0, lastMentionTurn: 0, hasMentioned: false };
    const wanted = String(targetName ?? "").trim().toLowerCase();
    let userTurns = 0;
    let lastMentionTurn = 0;
    for (const turn of turns) {
      const txt = String(turn?.textContent ?? "");
      if (!txt.trim()) continue;
      userTurns++;
      TICKET_MARKER.lastIndex = 0;
      const hasTicket = TICKET_MARKER.test(txt);
      TICKET_MARKER.lastIndex = 0;
      if (hasTicket || (wanted && txt.toLowerCase().includes(wanted))) {
        lastMentionTurn = userTurns;
      }
    }
    return { userTurns, lastMentionTurn, hasMentioned: lastMentionTurn > 0 };
  }

  function hasSentConnectorInChat(doc, targetName) {
    return inspectChatTurns(doc, targetName).hasMentioned;
  }

  const AMNESIA_REPLY_RE =
    /(无法直接?(?:访问|读取|查看|操作|修改|打开).{0,12}(?:本地|本机|电脑|磁盘|桌面|文件夹?|目录|路径)|没有.{0,8}(?:访问|读取|操作).{0,8}(?:本地|本机|电脑|文件|磁盘).{0,6}权限|不能直接?(?:操作|读取|修改|打开).{0,10}(?:你|您)的?(?:电脑|本地|本机|文件)|请(?:手动|先)?.{0,6}(?:上传|发给我|复制到对话框))/;

  function detectModelWorkspaceAmnesia(doc) {
    if (!doc?.querySelectorAll) return false;
    try {
      const responses = doc.querySelectorAll("model-response, [data-message-author-role='model']");
      if (!responses || responses.length === 0) return false;
      const last = responses[responses.length - 1];
      const txt = String(last?.textContent ?? "").trim();
      if (!txt || txt.length > 6000) return false;
      return AMNESIA_REPLY_RE.test(txt);
    } catch {
      return false;
    }
  }

  const TUNNEL_TIMEOUT_CODE_RE = /\b(DEADLINE_EXCEEDED|URL_UNREACHABLE|ETIMEDOUT|ECONNREFUSED|502\s*Bad\s*Gateway|504\s*Gateway\s*Timeout)\b/i;
  const TUNNEL_TIMEOUT_ZH_RE =
    /(?:(?:连接|请求)超时.{0,24}(?:未收到响应|Bridge|MCP|Tailscale|隧道|本机)|(?:Bridge|Tailscale|Funnel|MCP|隧道).{0,18}(?:没连上|未连上|断开|超时|离线|连接被拒绝)|连不上.{0,12}(?:你的)?(?:本机|电脑|Bridge|Tailscale))/i;

  function isTailscaleServiceOrigin(origin = "") {
    try {
      const host = new URL(String(origin || "").trim()).hostname.toLowerCase();
      return host.endsWith(".ts.net") && host.length > 7;
    } catch {
      return false;
    }
  }

  function canRefreshTunnel() {
    const origin = state.dashboard?.service?.origin || "";
    const supported = Boolean(state.dashboard?.capabilities?.tunnelRefresh) || isTailscaleServiceOrigin(origin);
    return supported && typeof transport.refreshTunnel === "function";
  }

  function buildTunnelFixCommand() {
    const port = Number(state.dashboard?.service?.port || 47645) || 47645;
    return `tailscale down; tailscale up; tailscale funnel --bg ${port}`;
  }

  function raiseTunnelAlert({ key, kind, title, detail }) {
    if (!key || state.dismissedTunnelAlertKeys.has(key)) return false;
    if (state.tunnelAlert?.key === key) return false;
    const origin = String(state.dashboard?.service?.origin || "");
    const port = Number(state.dashboard?.service?.port || 47645) || 47645;
    state.tunnelAlert = {
      key,
      kind,
      title,
      detail,
      isTailscale: isTailscaleServiceOrigin(origin),
      origin,
      port,
      error: "",
    };
    if (kind === "timeout") {
      playApprovalChime("normal", { dedupKey: `tunnel:${key}` });
    }
    renderTop();
    return true;
  }

  const TOOL_LIMIT_RE =
    /(?:本轮工具调用次数已用完|工具调用次数已(?:用完|达上限|达到上限)|(?:reached|exceeded|hit)\s+(?:the\s+)?(?:maximum\s+)?tool\s*calls?\s*limit|maximum\s+number\s+of\s+tool\s+calls)/i;
  let toolLimitTrackedPath = location.pathname || "/";
  let toolLimitArmedPath = null;
  let toolLimitArmedLastNode = null;
  let toolLimitArmedLastText = "";
  let pendingHomeToolLimitArmAt = 0;
  const seenToolLimitKeys = new Set();

  function queryModelResponseNodes() {
    if (!document?.querySelectorAll) return [];
    const primary = document.querySelectorAll("model-response, [data-message-author-role='model']");
    if (primary && primary.length > 0) return primary;
    return document.querySelectorAll("message-content");
  }

  function syncToolLimitPath(curPath = location.pathname || "/") {
    if (curPath === toolLimitTrackedPath) return;
    const prevPath = toolLimitTrackedPath;
    toolLimitTrackedPath = curPath;
    toolLimitArmedLastNode = null;
    toolLimitArmedLastText = "";
    if (isHomeUrlPath(curPath)) {
      toolLimitArmedPath = null;
      return;
    }
    const now = Date.now();
    const fromHomeSend =
      isHomeUrlPath(prevPath) &&
      ((pendingHomeToolLimitArmAt > 0 && now - pendingHomeToolLimitArmAt < 3 * 60 * 1000) ||
        (homeSentAt > 0 && now - homeSentAt < 3 * 60 * 1000));
    if (fromHomeSend) {
      pendingHomeToolLimitArmAt = 0;
      toolLimitArmedPath = curPath;
    } else {
      // 切进旧聊天记录默认不武装，避免旧历史消息异步渲染后误报弹窗和提示音
      toolLimitArmedPath = null;
    }
  }

  function armToolLimitOnUserSend() {
    if (destroyed) return;
    const curPath = location.pathname || "/";
    syncToolLimitPath(curPath);
    if (isHomeUrlPath(curPath)) {
      pendingHomeToolLimitArmAt = Date.now();
      return;
    }
    try {
      const responses = queryModelResponseNodes();
      const last = responses && responses.length > 0 ? responses[responses.length - 1] : null;
      const txt = last ? String(last.textContent ?? "").trim() : "";
      if (last && TOOL_LIMIT_RE.test(txt.slice(-400))) {
        seenToolLimitKeys.add(`tool_limit:${curPath}#${responses.length}`);
      }
      toolLimitArmedPath = curPath;
      toolLimitArmedLastNode = last;
      toolLimitArmedLastText = txt;
    } catch {
      toolLimitArmedPath = curPath;
      toolLimitArmedLastNode = null;
      toolLimitArmedLastText = "";
    }
  }

  function armToolLimitForActiveTurn(curPath = location.pathname || "/") {
    if (destroyed) return;
    syncToolLimitPath(curPath);
    if (isHomeUrlPath(curPath)) return;
    if (toolLimitArmedPath === curPath) return;
    try {
      const responses = queryModelResponseNodes();
      const last = responses && responses.length > 0 ? responses[responses.length - 1] : null;
      const txt = last ? String(last.textContent ?? "").trim() : "";
      if (last && TOOL_LIMIT_RE.test(txt.slice(-400))) {
        seenToolLimitKeys.add(`tool_limit:${curPath}#${responses.length}`);
        toolLimitArmedLastNode = last;
        toolLimitArmedLastText = txt;
      } else {
        toolLimitArmedLastNode = null;
        toolLimitArmedLastText = "";
      }
    } catch {
      toolLimitArmedLastNode = null;
      toolLimitArmedLastText = "";
    }
    toolLimitArmedPath = curPath;
  }

  function seedToolLimitAlerts() {
    if (destroyed) return;
    const curPath = location.pathname || "/";
    toolLimitTrackedPath = curPath;
    toolLimitArmedPath = null;
    toolLimitArmedLastNode = null;
    toolLimitArmedLastText = "";
    if (isHomeUrlPath(curPath)) return;
    try {
      const responses = queryModelResponseNodes();
      if (!responses || responses.length === 0) return;
      const last = responses[responses.length - 1];
      const tail = String(last?.textContent ?? "").trim().slice(-400);
      if (tail && TOOL_LIMIT_RE.test(tail)) {
        seenToolLimitKeys.add(`tool_limit:${curPath}#${responses.length}`);
      }
    } catch {}
  }

  function scanToolLimitInReply() {
    if (destroyed) return false;
    const curPath = location.pathname || "/";
    syncToolLimitPath(curPath);
    if (isHomeUrlPath(curPath)) return false;
    if (isGeminiGenerating(document) || state.domMcpCalling) {
      armToolLimitForActiveTurn(curPath);
    }
    if (!state.approvalSound && !state.approvalPopup) return false;
    const dash = state.dashboard;
    if (!dash || dash?.service?.state !== "ready") return false;
    try {
      const responses = queryModelResponseNodes();
      if (!responses || responses.length === 0) return false;
      const last = responses[responses.length - 1];
      const txt = String(last?.textContent ?? "").trim();
      const tail = txt.slice(-400);
      const matched = Boolean(tail && TOOL_LIMIT_RE.test(tail));
      const key = `tool_limit:${curPath}#${responses.length}`;
      // 未武装（如刚打开或点进旧聊天记录）：历史消息无论何时加载出来，都仅静默记基线不提醒
      if (toolLimitArmedPath !== curPath) {
        if (matched) seenToolLimitKeys.add(key);
        return false;
      }
      // 刚发送完但新回复尚未挂载时，跳过发送前已存在的旧回复节点
      if (toolLimitArmedLastNode && last === toolLimitArmedLastNode && txt === toolLimitArmedLastText) {
        return false;
      }
      if (!matched || seenToolLimitKeys.has(key)) return false;
      seenToolLimitKeys.add(key);
      if (seenToolLimitKeys.size > 48) {
        const oldest = seenToolLimitKeys.values().next().value;
        if (oldest) seenToolLimitKeys.delete(oldest);
      }
      const popupTriggered = showApprovalPopup({
        kind: "notice",
        level: "normal",
        title: "Gemini 本轮工具次数已用完",
        detail: "本轮工具调用次数已达上限，点此切回页面回复「继续」即可接着执行。",
        sound: state.approvalSound,
        dedupKey: key,
      });
      if (!popupTriggered || typeof transport.playNativeSound !== "function") {
        playApprovalChime("normal", { dedupKey: key });
      }
      return true;
    } catch {
      return false;
    }
  }

  function scanTunnelTimeoutInReply() {
    if (destroyed) return false;
    const dash = state.dashboard;
    // 仅在本机 Bridge 服务本身在线、且当前会话已激活时才判定为「公网隧道断连/僵死」
    if (!dash || dash?.service?.state !== "ready") return false;
    const curPath = location.pathname || "/";
    if (isHomeUrlPath(curPath) || !isConnectorActiveNow()) return false;
    if (!document?.querySelectorAll) return false;
    try {
      const responses = document.querySelectorAll("model-response, [data-message-author-role='model']");
      if (!responses || responses.length === 0) return false;
      const last = responses[responses.length - 1];
      const txt = String(last?.textContent ?? "").trim();
      if (!txt || txt.length > 5000) return false;
      // 仅排除含多行代码块（<pre> / ~~~）的长日志讨论，允许 Gemini 正常行内 <code>（如 `DEADLINE_EXCEEDED`、`file_access_scope`）
      if (last.querySelector?.("pre") || txt.includes("~~~") ||
          !/(?:Gemini\s*Bridge|\bBridge\b|Tailscale|\bFunnel\b|公网隧道|本机\s*MCP)/i.test(txt) ||
          !/(?:超时|连不上|未连上|没连上|连接失败|无法连接|未收到响应|连接被拒绝|断开|离线|timed?\s*out|failed to connect|unreachable)/i.test(txt)) return false;
      const codeMatch = txt.match(TUNNEL_TIMEOUT_CODE_RE);
      const zhMatch = !codeMatch ? txt.match(TUNNEL_TIMEOUT_ZH_RE) : null;
      if (!codeMatch && !zhMatch) return false;

      const reasonTag = codeMatch ? codeMatch[1].toUpperCase() : "TIMEOUT";
      const key = `reply:${curPath}#${responses.length}:${reasonTag}`;
      const origin = String(dash?.service?.origin || "");
      const isTs = isTailscaleServiceOrigin(origin);
      const detail = isTs
        ? `本机 Gemini Bridge 服务正常在线，但云端访问你的 Tailscale 固定域名触发了 ${reasonTag}（常见于电脑休眠醒来或路由 IP 变化后 Funnel 隧道僵死）。点击下方按钮一键重连后让 Gemini 重试即可。`
        : `本机 Gemini Bridge 服务正常在线，但云端访问公网入口触发了 ${reasonTag}。请检查当前公网隧道/代理，或重新打开「启动 Gemini Bridge.bat」后再让 Gemini 重试。`;
      return raiseTunnelAlert({
        key,
        kind: "timeout",
        title: "公网隧道疑似超时（本机服务正常，但云端连不上）",
        detail,
      });
    } catch {
      return false;
    }
  }

  async function runRefreshTunnel() {
    if (state.tunnelRefreshing || typeof transport.refreshTunnel !== "function") return;
    state.tunnelRefreshing = true;
    if (state.tunnelAlert) state.tunnelAlert.error = "";
    renderTop();
    try {
      const res = await transport.refreshTunnel();
      if (destroyed) return;
      if (state.tunnelAlert?.key) {
        state.dismissedTunnelAlertKeys.add(state.tunnelAlert.key);
      }
      state.tunnelAlert = null;
      showToast(res?.message || "Tailscale 公网隧道已重连刷新，请让 Gemini 重试连接", "ok");
      await refreshAll(false, true);
    } catch (err) {
      if (destroyed) return;
      const msg = err?.message || "刷新 Tailscale 隧道失败，请在系统托盘手动断开重连 Tailscale。";
      if (state.tunnelAlert) {
        state.tunnelAlert.error = msg;
      }
      showToast(msg, "error");
    } finally {
      if (!destroyed) {
        state.tunnelRefreshing = false;
        renderTop();
      }
    }
  }

  function isConnectorActiveNow() {
    if (state.connectorDraftActive) return true;
    const curPath = location.pathname || "/";
    if (!isHomeUrlPath(curPath)) {
      if (state.activatedChatPaths.has(curPath)) return true;
      if (!state.deactivatedChatPaths.has(curPath)) {
        if (currentChatSession()) return true;
        if (hasSentConnectorInChat(document, effectiveConnectorName())) {
          // 历史消息里已发过连接器但未落盘（如首页首条发送时抢切回旧对话），自动补录持久化
          markChatPathActivated(curPath);
          return true;
        }
      }
    }
    return false;
  }

  function commitPendingDraftActivation() {
    if (!state.connectorDraftActive && !state.pendingChatActivated) return;
    const curPath = location.pathname || "/";
    if (isHomeUrlPath(curPath)) {
      if (state.connectorDraftActive) state.pendingHomeActivatedAt = Date.now();
    } else if (state.connectorDraftActive || state.pendingChatActivated?.path === curPath) {
      markChatPathActivated(curPath);
      state.pendingChatActivated = null;
      const { userTurns } = inspectChatTurns(document, effectiveConnectorName());
      setMentionTurn(curPath, userTurns + 1);
      state.autoRementionTurnKey = null;
    }
  }

  const ACTIVATE_MORPH_MS = 1150;

  function prefersReducedMotion() {
    try {
      return Boolean(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    } catch {
      return false;
    }
  }

  function triggerActivateMorph() {
    if (prefersReducedMotion()) return;
    state.activateMorph = { startedAt: performance.now(), durationMs: ACTIVATE_MORPH_MS };
    clearTimeout(activateMorphTimer);
    activateMorphTimer = setTimeout(() => {
      state.activateMorph = null;
      activateMorphTimer = null;
      if (!destroyed) renderBottom(true);
    }, ACTIVATE_MORPH_MS + 40);
  }

  function triggerDotAbsorbFlash() {
    if (destroyed || prefersReducedMotion()) return;
    state.dotAbsorbUntil = performance.now() + 620;
    clearTimeout(dotAbsorbTimer);
    dotAbsorbTimer = setTimeout(() => {
      state.dotAbsorbUntil = 0;
      dotAbsorbTimer = null;
      if (!destroyed) renderBottom(true);
    }, 640);
    renderBottom(true);
  }

  function launchNoteParticlesToDot(tone = "cobalt") {
    if (destroyed || prefersReducedMotion()) return;
    const notesBtn = bottomRoot.querySelector('[data-action="open-notes"]');
    const dotEl = bottomRoot.querySelector(".gb-dot");
    if (!notesBtn || !dotEl) return;
    const hostRect = bottomHost.getBoundingClientRect?.();
    const srcRect = notesBtn.getBoundingClientRect?.();
    const dstRect = dotEl.getBoundingClientRect?.();
    if (
      !hostRect ||
      !srcRect ||
      !dstRect ||
      hostRect.width <= 0 ||
      srcRect.width <= 0 ||
      dstRect.width <= 0
    ) {
      return;
    }
    const sx = srcRect.left + srcRect.width / 2 - hostRect.left;
    const sy = srcRect.top + srcRect.height / 2 - hostRect.top;
    const tx = dstRect.left + dstRect.width / 2 - hostRect.left;
    const ty = dstRect.top + dstRect.height / 2 - hostRect.top;
    const dist = Math.hypot(tx - sx, ty - sy);
    if (!Number.isFinite(dist) || dist < 12) return;

    const count = 7;
    let maxEndMs = 0;
    for (let i = 0; i < count; i++) {
      const size = 2.6 + (i % 3) * 0.7;
      const angle = ((i / count) * Math.PI * 2) - 0.6;
      const burstR = 8 + (i % 3) * 4.5;
      const bx = sx + Math.cos(angle) * burstR;
      const by = sy + Math.sin(angle) * burstR;
      const arcLift = (i % 2 === 0 ? -1 : 1) * (10 + (i % 3) * 5);
      const mx = (sx + tx) * 0.5 + (i - 3) * 6;
      const my = (sy + ty) * 0.5 + arcLift;
      const delay = i * 42;
      const dur = 860 + (i % 3) * 85;
      if (delay + dur > maxEndMs) maxEndMs = delay + dur;

      const p = el("span", {
        class: "gb-note-particle",
        "data-tone": tone === "warn" ? "warn" : "cobalt",
      });
      p.style.width = `${size}px`;
      p.style.height = `${size}px`;
      p.style.setProperty("--sx", `${(sx - size / 2).toFixed(1)}px`);
      p.style.setProperty("--sy", `${(sy - size / 2).toFixed(1)}px`);
      p.style.setProperty("--bx", `${(bx - size / 2).toFixed(1)}px`);
      p.style.setProperty("--by", `${(by - size / 2).toFixed(1)}px`);
      p.style.setProperty("--mx", `${(mx - size / 2).toFixed(1)}px`);
      p.style.setProperty("--my", `${(my - size / 2).toFixed(1)}px`);
      p.style.setProperty("--tx", `${(tx - size / 2).toFixed(1)}px`);
      p.style.setProperty("--ty", `${(ty - size / 2).toFixed(1)}px`);
      p.style.setProperty("--delay", `${delay}ms`);
      p.style.setProperty("--dur", `${dur}ms`);
      particleLayer.append(p);
      setTimeout(() => p.remove(), delay + dur + 80);
    }
    setTimeout(() => triggerDotAbsorbFlash(), Math.max(420, maxEndMs - 140));
  }

  function syncNoteCountDisplay(actualCount, hasSteer) {
    if (hasSteer) state.noteCountTone = "warn";
    else if (actualCount > 0) state.noteCountTone = "cobalt";

    if (state.noteCountDisplay === null || prefersReducedMotion()) {
      clearTimeout(noteDecrementTimer);
      noteDecrementTimer = null;
      state.noteCountDisplay = actualCount;
      return state.noteCountDisplay;
    }

    if (actualCount >= state.noteCountDisplay) {
      clearTimeout(noteDecrementTimer);
      noteDecrementTimer = null;
      state.noteCountDisplay = actualCount;
      return state.noteCountDisplay;
    }

    // 真实排队数减少时，按 165ms 节拍逐个递减，归零瞬间炸成粒子飞向最左侧光点
    if (!noteDecrementTimer) {
      const stepDown = () => {
        noteDecrementTimer = null;
        if (destroyed) return;
        const latestQueued = (Array.isArray(state.dashboard?.ownerNotes) ? state.dashboard.ownerNotes : []).filter(
          (n) => n.status === "queued"
        );
        const target = latestQueued.length;
        if (state.noteCountDisplay === null || state.noteCountDisplay <= target) {
          state.noteCountDisplay = target;
          return;
        }
        const nextVal = state.noteCountDisplay - 1;
        state.noteCountDisplay = nextVal;
        state.noteCountTickAt = performance.now();
        const hitZero = nextVal === 0 && target === 0;
        const particleTone = state.noteCountTone;
        if (hitZero) {
          // 先在旧 DOM 上锁定按钮与光点坐标发射粒子，再重绘归零态
          launchNoteParticlesToDot(particleTone);
        }
        renderBottom(true);
        if (nextVal > target) {
          noteDecrementTimer = setTimeout(stepDown, 260);
        }
      };
      noteDecrementTimer = setTimeout(stepDown, 220);
    }
    return state.noteCountDisplay;
  }

  function syncConnectorActiveState(triggerRender = true) {
    const prev = isConnectorActiveNow();
    const curPath = location.pathname || "/";
    const targetName = effectiveConnectorName();
    const editor = findComposerEditor(document, getLiveComposerPill());
    const inDraft = Boolean(editor && hasConnectorMentionInEditor(editor, targetName));
    state.connectorDraftActive = inDraft;
    if (inDraft && isHomeUrlPath(curPath)) {
      state.pendingHomeActivatedAt = Date.now();
    } else if (state.pendingChatActivated) {
      const pending = state.pendingChatActivated;
      if (pending.path !== curPath || Date.now() - pending.at > 15 * 60 * 1000) {
        state.pendingChatActivated = null;
      } else if (!inDraft) {
        // 即使发送按钮/Enter 被编辑器拦截，只要草稿发出后页面新增了用户轮次或模型开始调用/回复，即补录已激活
        const { userTurns } = inspectChatTurns(document, targetName);
        if (userTurns > pending.userTurns || state.domMcpCalling || isGeminiGenerating(document)) {
          markChatPathActivated(curPath);
          setMentionTurn(curPath, Math.max(userTurns, pending.userTurns + 1));
          state.autoRementionTurnKey = null;
          state.pendingChatActivated = null;
        }
      }
    }
    const next = isConnectorActiveNow();
    if (!prev && next && inDraft) {
      triggerActivateMorph();
    }
    if (triggerRender && next !== prev) {
      renderBottom();
    }
    return next;
  }

  function triggerDeactivateConnector() {
    const targetName = effectiveConnectorName();
    const curPath = location.pathname || "/";
    const res = deactivateGeminiConnector({
      doc: document,
      pillEl: getLiveComposerPill(),
      targetName,
    });
    state.connectorDraftActive = false;
    state.pendingHomeActivatedAt = 0;
    state.pendingChatActivated = null;
    pendingHomeTicket = null;
    unmarkChatPathActivated(curPath);
    state.connectorPicker = null;
    showToast(
      res.removedFromEditor ? `已取消激活并移除「${targetName}」` : `已取消激活「${targetName}」`,
      "info"
    );
    renderAll();
    return res;
  }

  async function triggerActivateConnector(overrideName = "", options = {}) {
    const { quietAuto = false, reason = "" } = options || {};
    if (state.activatingConnector) return { status: "busy" };
    const targetName = normalizeConnectorName(overrideName) || effectiveConnectorName();
    state.activatingConnector = true;
    const activationPath = location.pathname;
    const activationCid = state.selectedConnectionId;
    state.connectorPicker = null;
    renderBottom();
    renderTop();
    try {
      const shouldFillTicket = Boolean(state.dashboard?.capabilities?.sessionTickets && transport.chatTicket);
      let ticketFilledInHook = false;
      // 仅当用户尚未显式保存连接名（仍为空默认态）且非显式指定覆盖名时，才允许单候选自动兜底并覆盖记住连接名
      const hasExplicitConnectorName = Boolean(
        normalizeConnectorName(overrideName) || normalizeConnectorName(state.connectorName)
      );
      const res = await activateGeminiConnector({
        doc: document,
        pillEl: getLiveComposerPill(),
        targetName,
        allowSingleAutoFallback: !hasExplicitConnectorName,
        autoGuard: quietAuto ? (editor, expected) =>
          !destroyed && !document.hidden && state.autoRemention &&
          location.pathname === activationPath && state.selectedConnectionId === activationCid &&
          isConnectorActiveNow() && editor === options.editor && editor.isConnected !== false &&
          (expected === ""
            ? stripInvisibleEditorText(getEditorPlainText(editor)) === "" && !hasAnyMentionChipInEditor(editor, targetName)
            : (stripInvisibleEditorText(getEditorPlainText(editor)) === expected || hasConnectorMentionInEditor(editor, targetName))) : null,
        beforeRestore: shouldFillTicket
          ? async ({ stashedDraft }) => {
              if (destroyed || location.pathname !== activationPath || state.selectedConnectionId !== activationCid) return;
              const stashedToken = stashedDraft ? extractTicketTokens(stashedDraft)[0] || null : null;
              await fillCurrentChatTicket(activationPath, activationCid, stashedToken, { headerMode: true });
              ticketFilledInHook = true;
            }
          : null,
      });
      if (destroyed || location.pathname !== activationPath || state.selectedConnectionId !== activationCid) return res;
      if (res.status === "activated" || res.status === "already_active") {
        if (res.autoDetected && res.name) {
          setConnectorName(res.name);
        }
        const wasActivated = isConnectorActiveNow();
        state.connectorDraftActive = true;
        const curPath = location.pathname || "/";
        if (isHomeUrlPath(curPath)) {
          state.pendingHomeActivatedAt = Date.now();
          state.pendingChatActivated = null;
        } else {
          // 记录草稿激活时的轮次快照，发出消息后即使发送事件被编辑器吞掉也能自动补录已激活
          state.pendingChatActivated = {
            path: curPath,
            userTurns: inspectChatTurns(document, res.name || targetName).userTurns,
            at: Date.now(),
          };
        }
        if (!wasActivated || res.status === "activated") {
          triggerActivateMorph();
        }
        if (quietAuto) {
          if (res.status === "activated" && reason === "amnesia") {
            showToast(`检测到模型忘记工作区，已自动续挂「${res.name}」`, "ok");
          }
        } else if (shouldFillTicket && !ticketFilledInHook) {
          await fillCurrentChatTicket(activationPath, activationCid);
        } else if (ticketFilledInHook) {
          // fillCurrentChatTicket 已提示「凭证已填入草稿，请检查后发送」
        } else if (res.status === "already_active") {
          showToast(`当前输入框已挂载「${res.name}」，可直接发送`, "ok");
        } else if (res.autoDetected) {
          showToast(`已自动识别并激活「${res.name}」（已记住）`, "ok");
        } else {
          showToast(`已激活「${res.name}」，可直接提问`, "ok");
        }
      } else if (!quietAuto && res.status === "needs_choice") {
        state.connectorPicker = {
          candidates: res.candidates || [],
          draft: effectiveConnectorName(),
          error: "",
        };
        showToast("检测到多个自定义连接，请点选一次以记住", "info");
      } else if (!quietAuto && res.status === "no_editor") {
        showToast("未找到 Gemini 输入框，请先切到对话输入区域", "error");
      } else if (!quietAuto && res.status === "menu_timeout") {
        showToast("未能唤起 Gemini @ 菜单，请先点一下输入框后再试", "error");
      } else if (!quietAuto && res.status === "click_missed") {
        showToast(`已在 @ 菜单找到「${res.name || targetName}」但未能自动选中，请点一下输入框或直接 @ 点选`, "error");
      } else if (!quietAuto) {
        const seenHint =
          Array.isArray(res.availableApps) && res.availableApps.length > 0
            ? `（当前识别到：${res.availableApps.slice(0, 4).join("、")}）`
            : "";
        state.connectorPicker = {
          candidates: [],
          draft: effectiveConnectorName(),
          error: `菜单中未找到「${targetName}」${seenHint}，请确认已在 Gemini 关联本机 MCP，或在下方核对连接名称。`,
        };
      }
      return res;
    } catch (err) {
      if (!destroyed && !quietAuto) showToast(err?.message || "激活工具失败", "error");
      return { status: "error", message: err?.message || "" };
    } finally {
      if (destroyed) return;
      state.activatingConnector = false;
      renderAll();
    }
  }

  let autoRementionPending = false;
  let autoRementionMismatchNotified = false;
  const autoRementionRetries = new Map();
  function maybeAutoRementionInLongChat({ trigger = "idle" } = {}) {
    if (!state.autoRemention || destroyed || document.hidden) return false;
    if (state.activatingConnector || autoRementionPending) return false;
    if (state.connectorPicker || state.riskConfirm || state.drawerTab) return false;
    const dash = state.dashboard;
    if (!dash || dash?.service?.state !== "ready") return false;
    // Gemini 正在生成回答、调工具或存在待处理审批/网页确认卡期间，严禁触碰输入框自动续挂 @（防中途误触停止）
    if (
      isGeminiGenerating(document) ||
      state.domMcpCalling ||
      activeApprovals().length > 0 ||
      state.detectedConsentCards.length > 0 ||
      (Array.isArray(dash?.activeCalls) && dash.activeCalls.some((c) => c && isCurrentSessionItem(c)))
    ) {
      return false;
    }
    const curPath = location.pathname || "/";
    if (isHomeUrlPath(curPath)) return false;
    // 侧边栏刚切换对话后立刻点击输入框时，先同步一次路由状态，避免因 220ms 轮询延迟被误判跳过
    if (curPath !== lastPathname) {
      syncAnchors(false);
      if (curPath !== lastPathname) return false;
    }
    if (!isConnectorActiveNow() || state.deactivatedChatPaths.has(curPath)) return false;

    const pillEl = getLiveComposerPill();
    const editor = findComposerEditor(document, pillEl);
    if (!editor) return false;
    const targetName = effectiveConnectorName();
    if (hasAnyMentionChipInEditor(editor, targetName)) return false;
    // 仅在输入框为空时静默预插，避免抢占用户正在输入的光标或文本（忽略 Quill 残留零宽字符）
    if (stripInvisibleEditorText(getEditorPlainText(editor)).length > 0) return false;

    // 避免打断页面上其他正在输入的可编辑控件
    const activeEl = document.activeElement;
    if (trigger !== "focusin" && activeEl && activeEl !== editor && isEditableElement(activeEl)) {
      return false;
    }

    const { userTurns } = inspectChatTurns(document, targetName);
    const amnesia = !state.domMcpCalling && (dash?.activeCalls?.length ?? 0) === 0 && detectModelWorkspaceAmnesia(document);
    // 已明确记录为已激活的对话页（含刚从侧边栏切入、历史 DOM 还在异步加载的情况），真人点空框即可直接续挂 @
    const knownActivatedChat = state.activatedChatPaths.has(curPath) || Boolean(currentChatSession());
    if (userTurns < 1 && !amnesia && !knownActivatedChat) return false;

    const turnKey = `${curPath}#${userTurns}`;
    if (state.autoRementionTurnKey === turnKey) return false;
    const retryInfo = autoRementionRetries.get(turnKey);
    if (retryInfo && (retryInfo.count >= 2 || Date.now() - retryInfo.lastAt < 700)) return false;

    autoRementionPending = true;
    Promise.resolve()
      .then(async () => {
        if (destroyed || document.hidden || (location.pathname || "/") !== curPath || stripInvisibleEditorText(getEditorPlainText(editor))) {
          return;
        }
        const res = await triggerActivateConnector("", { quietAuto: true, editor, reason: amnesia ? "amnesia" : "per_turn" });
        if (destroyed) return;
        const st = res?.status;
        if (st === "activated" || st === "already_active") {
          state.autoRementionTurnKey = turnKey;
          autoRementionRetries.delete(turnKey);
        } else if (st === "needs_choice" || st === "not_found") {
          state.autoRementionTurnKey = turnKey;
          if (!autoRementionMismatchNotified) {
            autoRementionMismatchNotified = true;
            showToast(
              st === "needs_choice"
                ? "检测到多个自定义连接，请在设置 → 高级设置填写「Gemini 连接名称」以启用自动 @"
                : `自动续挂未找到「${targetName}」，请在设置 → 高级设置核对「Gemini 连接名称」`,
              "info"
            );
          }
        } else if (st === "menu_timeout" || st === "click_missed") {
          const prev = autoRementionRetries.get(turnKey);
          const nextCount = (prev?.count || 0) + 1;
          autoRementionRetries.set(turnKey, { count: nextCount, lastAt: Date.now() });
          if (autoRementionRetries.size > 32) {
            const oldestKey = autoRementionRetries.keys().next().value;
            if (oldestKey) autoRementionRetries.delete(oldestKey);
          }
        } else {
          // cancelled / error：仅短暂冷却，不把整轮永久锁死
          const prev = autoRementionRetries.get(turnKey);
          autoRementionRetries.set(turnKey, { count: prev?.count || 0, lastAt: Date.now() });
        }
      })
      .catch(() => {})
      .finally(() => {
        autoRementionPending = false;
      });
    return true;
  }

  function canAddWorkspace(dash = state.dashboard) {
    return Boolean(dash?.capabilities?.workspaceAdd) && typeof transport.addWorkspace === "function";
  }

  function canRemoveWorkspace(dash = state.dashboard) {
    return Boolean(dash?.capabilities?.workspaceRemove) && typeof transport.removeWorkspace === "function";
  }

  function canSetDefaultWorkspace(dash = state.dashboard) {
    if (!dash || dash.service?.state !== "ready") return false;
    if (Boolean(dash?.capabilities?.workspaceSetDefault) && typeof transport.setDefaultWorkspace === "function") {
      return true;
    }
    return Boolean(dash?.capabilities?.workspaceAdd) && typeof transport.addWorkspace === "function";
  }

  function isSessionTicketsDisabled(dash = state.dashboard) {
    return typeof dash?.preferences?.disableSessionTickets === "boolean"
      ? dash.preferences.disableSessionTickets
      : !dash?.capabilities?.sessionTickets;
  }

  function openWorkspaceAddForm() {
    const dash = state.dashboard;
    if (!canAddWorkspace(dash)) return;
    state.drawerTab = "settings";
    state.projectMenuOpen = false;
    state.riskConfirm = null;
    state.removingProjectConfirmId = null;
    const projs = dash?.projects ?? [];
    // 若尚无工作区，或仅剩安装器创建的初始默认占位 workspace，新增工作区时默认勾选「设为默认」
    const onlyInitialWorkspace =
      projs.length === 1 && projs[0]?.id === "workspace" && projs[0]?.isDefault === true;
    state.workspaceAddForm = {
      path: "",
      name: "",
      makeDefault: projs.length === 0 || onlyInitialWorkspace,
      submitting: false,
      error: "",
    };
    renderAll();
  }

  async function applyDefaultWorkspace(project, { closeMenu = true } = {}) {
    const targetId = String(project?.id ?? "").trim();
    if (!targetId || state.settingDefaultProjectId || !canSetDefaultWorkspace(state.dashboard)) return false;
    state.settingDefaultProjectId = targetId;
    if (closeMenu) state.projectMenuOpen = false;
    renderTop();
    try {
      const dash = state.dashboard;
      let synced = false;
      if (Boolean(dash?.capabilities?.workspaceSetDefault) && typeof transport.setDefaultWorkspace === "function") {
        try {
          await transport.setDefaultWorkspace(targetId);
          synced = true;
        } catch (err) {
          if (err?.code !== "unsupported") throw err;
        }
      }
      if (!synced) {
        if (project?.path && typeof transport.addWorkspace === "function") {
          await transport.addWorkspace(project.path, targetId, true);
          synced = true;
        } else if (typeof transport.setDefaultWorkspace === "function") {
          await transport.setDefaultWorkspace(targetId);
          synced = true;
        }
      }
      if (destroyed) return false;
      state.settingDefaultProjectId = null;
      if (synced) {
        state.selectedProjectId = targetId;
        await refreshAll(true, false);
        if (destroyed) return false;
        if (state.dashboard?.projects?.some((item) => item.id === targetId)) {
          state.selectedProjectId = targetId;
          syncPolicySelection(true);
          renderAll();
        }
        showToast(`已切换默认工作区为「${targetId}」`);
      }
      return synced;
    } catch (err) {
      if (destroyed) return false;
      state.settingDefaultProjectId = null;
      renderTop();
      showToast(err?.message || `切换默认工作区「${targetId}」失败，请重试。`, "error");
      return false;
    }
  }

  async function submitWorkspaceAdd() {
    const form = state.workspaceAddForm;
    if (!form || form.submitting) return;
    if (typeof transport.addWorkspace !== "function") {
      form.error = "当前扩展环境暂不支持添加工作区。";
      renderTop();
      return;
    }
    const rawPath = String(form.path ?? "").trim();
    const rawName = String(form.name ?? "").trim();
    const makeDefault = Boolean(form.makeDefault);
    if (!rawPath) {
      form.error = "请填写本机已有目录的绝对路径。";
      renderTop();
      return;
    }
    form.submitting = true;
    form.error = "";
    renderTop();
    try {
      const added = await transport.addWorkspace(rawPath, rawName, makeDefault);
      if (destroyed) return;
      const nextId = typeof added?.id === "string" && added.id ? added.id : "";
      if (nextId) state.selectedProjectId = nextId;
      state.workspaceAddForm = null;
      state.projectMenuOpen = false;
      state.riskConfirm = null;
      await refreshAll(true, false);
      if (destroyed) return;
      if (nextId && state.dashboard?.projects?.some((p) => p.id === nextId)) {
        state.selectedProjectId = nextId;
        syncPolicySelection(true);
        renderAll();
      }
      showToast(
        added?.isDefault
          ? `工作区「${nextId || rawPath}」已就绪并设为默认`
          : `工作区「${nextId || rawPath}」已添加并选中`
      );
    } catch (err) {
      if (destroyed) return;
      if (state.workspaceAddForm) {
        state.workspaceAddForm.submitting = false;
        state.workspaceAddForm.error = err?.message || "添加工作区失败，请检查目录路径后重试。";
        renderTop();
      }
    }
  }

  async function confirmRemoveWorkspace(projectId) {
    const targetId = String(projectId ?? "").trim();
    if (!targetId || state.removingProjectId || !canRemoveWorkspace(state.dashboard)) return;
    state.removingProjectId = targetId;
    renderTop();
    try {
      const res = await transport.removeWorkspace(targetId);
      if (destroyed) return;
      state.removingProjectConfirmId = null;
      state.removingProjectId = null;
      state.projectMenuOpen = false;
      state.riskConfirm = null;
      if (state.selectedProjectId === targetId) {
        const nextDefault = typeof res?.defaultProjectId === "string" && res.defaultProjectId ? res.defaultProjectId : "";
        state.selectedProjectId = nextDefault;
      }
      await refreshAll(true, false);
      if (destroyed) return;
      const remaining = state.dashboard?.projects ?? [];
      if (!remaining.some((p) => p.id === state.selectedProjectId)) {
        state.selectedProjectId = remaining.find((p) => p.isDefault)?.id || remaining[0]?.id || "";
      }
      syncPolicySelection(true);
      renderAll();
      showToast(`已从列表移除工作区「${targetId}」（本地目录未删除）`);
    } catch (err) {
      if (destroyed) return;
      state.removingProjectId = null;
      renderTop();
      showToast(err?.message || "移除工作区失败，请重试。", "error");
    }
  }

  let observedPill = null;
  let paddedContainer = null;
  let paddedOrigBottom = "";
  let topPadContainer = null;
  let topPadOrig = "";
  let topPadBasePx = 0;
  let cachedScroller = null;
  let lastChatClearance = 0;
  let lastIsHomeMode = isHomePage(document, null);
  let lastPathname = location.pathname || "/";
  let lastStableRect = null;
  const shuttleState = {
    active: false,
    targetIsHome: lastIsHomeMode,
    rafId: 0,
    cx: 0,
    y: 0,
    w: 0,
    startY: 0,
    vcx: 0,
    vy: 0,
    vwVel: 0,
    dirY: 1,
    minSafeW: 220,
    passedTarget: false,
    compactSwitched: false,
    lastTs: 0,
    elapsedMs: 0,
    holdFrames: 0,
  };
  let hasInitialAnchor = false;
  let handoffChecked = false;
  let bottomBaseStyled = false;
  let lastSavedHandoffSig = "";
  let trackRaf = 0;
  let trackUntil = 0;
  let routeWatchTimer = null;

  // 节点与样式缓存：避免动画期间每帧全页 querySelectorAll 与 getComputedStyle 导致主线程掉帧
  let cachedFound = null;
  let cachedModes = null;
  let cachedHeadingEl = null;
  let cachedBaseZ = 992;
  let lastDomScanAt = 0;
  let lastModesScanAt = 0;
  let lastMetaScanAt = 0;
  let lastSilentSig = "";

  const pillResizeObserver =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          syncAnchors(false);
        })
      : null;

  const topResizeObserver =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          syncChatBottomClearance();
        })
      : null;
  topResizeObserver?.observe(topHost);

  function restorePaddedContainer() {
    if (!paddedContainer) return;
    paddedContainer.style.paddingBottom = paddedOrigBottom;
    paddedContainer.removeAttribute("data-gb-padded");
    paddedContainer = null;
    paddedOrigBottom = "";
  }

  function restoreChatClearance() {
    if (topPadContainer) {
      topPadContainer.style.paddingTop = topPadOrig;
      topPadContainer = null;
      topPadOrig = "";
      topPadBasePx = 0;
    }
    if (cachedScroller) {
      cachedScroller.removeAttribute("data-gb-chat-scroller");
      cachedScroller.style.removeProperty("--gb-chat-clearance");
    }
    lastChatClearance = 0;
  }

  function syncChatBottomClearance() {
    // 仅会话页（非本地预览页、非首页）需要给聊天滚动区腾出卡片高度留白，避免最新回答藏在卡片后面
    if (cachedFound?.explicit || lastIsHomeMode || !cachedFound?.pill?.isConnected) {
      if (lastChatClearance !== 0 || topPadContainer) restoreChatClearance();
      return;
    }

    const topRect = topHost.getBoundingClientRect();
    const topH = Math.ceil(topRect.height);
    const desired = topH > 4 ? topH + 22 : 0;

    if (!cachedScroller || !cachedScroller.isConnected) {
      cachedScroller = findChatScroller(document);
    }
    const scroller = cachedScroller;

    if (desired === 0) {
      if (lastChatClearance !== 0 || topPadContainer) restoreChatClearance();
      return;
    }

    if (
      desired === lastChatClearance &&
      (topPadContainer?.isConnected || scroller?.getAttribute("data-gb-chat-scroller") === "1")
    ) {
      return;
    }

    const prevClearance = lastChatClearance;
    const wasNearBottom = Boolean(
      scroller &&
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= Math.max(150, prevClearance + 48)
    );

    const pill = cachedFound.pill;
    const inputWrap = pill.closest("input-container") || pill.closest(".input-area-container");
    let usedPaddingTop = false;

    // 方案 1：优先给流内底部输入容器加 padding-top，直接把聊天滚动区物理底边抬到审批卡上方
    if (inputWrap && inputWrap.isConnected) {
      const pos = getComputedStyle(inputWrap).position;
      if (pos !== "absolute" && pos !== "fixed") {
        const pillTopBefore = pill.getBoundingClientRect().top;
        if (topPadContainer !== inputWrap) {
          if (topPadContainer) topPadContainer.style.paddingTop = topPadOrig;
          topPadContainer = inputWrap;
          topPadOrig = inputWrap.style.paddingTop || "";
          topPadBasePx = parseFloat(getComputedStyle(inputWrap).paddingTop) || 0;
        }
        inputWrap.style.paddingTop = `${Math.round(topPadBasePx + desired)}px`;

        const pillTopAfter = pill.getBoundingClientRect().top;
        const scrollerBottomAfter = scroller ? scroller.getBoundingClientRect().bottom : 0;
        const topHostTop = topHost.getBoundingClientRect().top;
        const pushedPill = Math.abs(pillTopAfter - pillTopBefore) > 6;
        const stillOverlaps = Boolean(scroller && scrollerBottomAfter > topHostTop + 14);

        if (!pushedPill && !stillOverlaps) {
          usedPaddingTop = true;
          if (scroller) {
            scroller.removeAttribute("data-gb-chat-scroller");
            scroller.style.removeProperty("--gb-chat-clearance");
          }
        } else {
          // 若页面改为绝对定位叠层或挤动输入框，立刻还原并切到方案 2
          inputWrap.style.paddingTop = topPadOrig;
          topPadContainer = null;
          topPadOrig = "";
          topPadBasePx = 0;
        }
      }
    }

    // 方案 2（通用兜底）：通过聊天滚动容器 ::after 末尾占位撑开滚动底部，绝不漏挡最新回答
    if (!usedPaddingTop && scroller) {
      scroller.setAttribute("data-gb-chat-scroller", "1");
      scroller.style.setProperty("--gb-chat-clearance", `${desired}px`);
    }

    lastChatClearance = desired;

    // 若用户原本正在看最底部最新回答，卡片弹出或变高时自动顺滑把回答顶出卡片上方
    if (scroller && wasNearBottom && desired > prevClearance) {
      scroller.scrollTop += desired - prevClearance;
    }
  }

  // 清理旧版本在首页「对话 / 任务」旁挂载的独立 Bridge 按钮，保持首页原有居中对称排版
  for (const staleBtn of document.querySelectorAll("[data-gb-bridge-mode-btn]")) {
    staleBtn.remove();
  }

  function hasUrgentIslandActivityNow() {
    const mcpSignal = getActiveMcpSignal();
    const active = activeApprovals();
    return Boolean(
      (mcpSignal.active && !mcpSignal.passiveGlow) ||
        active.length > 0 ||
        state.detectedConsentCards.length > 0 ||
        state.drawerTab ||
        state.connectorPicker
    );
  }

  function persistDockState(rect, isHome, force = false) {
    if (!rect || cachedFound?.explicit) return;
    const sig = `${Math.round(rect.left)}:${Math.round(rect.top)}:${Math.round(rect.width)}:${isHome ? 1 : 0}`;
    if (!force && sig === lastSavedHandoffSig) return;
    lastSavedHandoffSig = sig;
    saveDockHandoff(rect, isHome);
  }

  function applyBottomRestStyle({
    left,
    top,
    width,
    zIndex,
    opacity = 1,
    pointerEvents = "auto",
    withTransition = false,
  }) {
    if (!bottomBaseStyled) {
      bottomHost.style.cssText =
        "position:fixed;left:0;top:0;margin:0;box-sizing:border-box;transform-origin:50% 50%;will-change:transform,width;";
      bottomBaseStyled = true;
    }
    const shrinking = Boolean(lastStableRect && width < lastStableRect.width - 4);
    const nextTransition = withTransition
      ? shrinking
        ? "transform 320ms cubic-bezier(0.22,1,0.36,1), width 320ms cubic-bezier(0.22,1,0.36,1), opacity 180ms ease"
        : "transform 360ms cubic-bezier(0.32,1.24,0.62,1), width 360ms cubic-bezier(0.32,1.24,0.62,1), opacity 180ms ease"
      : "none";
    const nextTransform = `translate3d(${left}px,${top}px,0)`;
    const nextWidth = `${width}px`;
    const nextZ = String(zIndex);
    const nextOpacity = String(opacity);
    if (bottomHost.style.transition !== nextTransition) bottomHost.style.transition = nextTransition;
    if (bottomHost.style.transform !== nextTransform) bottomHost.style.transform = nextTransform;
    if (bottomHost.style.width !== nextWidth) bottomHost.style.width = nextWidth;
    if (bottomHost.style.zIndex !== nextZ) bottomHost.style.zIndex = nextZ;
    if (bottomHost.style.opacity !== nextOpacity) bottomHost.style.opacity = nextOpacity;
    if (bottomHost.style.pointerEvents !== pointerEvents) bottomHost.style.pointerEvents = pointerEvents;
  }

  function measureIslandWidth(maxWidth, forceCompact = false) {
    const bar = bottomRoot.querySelector(".gb-bar");
    const domCompact = bar?.getAttribute("data-island-compact") === "true";
    const isCompact = forceCompact || domCompact;
    const brandEl = bar?.querySelector(".gb-brand-pill");
    const extraEl = bar?.querySelector(".gb-island-extra");
    let natural = isCompact ? 142 : 344;
    if (brandEl && extraEl) {
      // 首页顶部灵动岛统一单结构：严格按品牌宽与右侧抽屉宽精准计算，紧凑态左右 14px+1px 完全对称
      const bw = brandEl.scrollWidth || brandEl.getBoundingClientRect().width;
      const ew = extraEl.scrollWidth || extraEl.getBoundingClientRect().width;
      if (bw > 20) {
        if (isCompact) {
          natural = Math.ceil(bw + 30);
        } else {
          natural = ew > 4 ? Math.ceil(bw + ew + 28) : Math.ceil(bw + 30);
        }
      }
    } else {
      const leftEl = bar?.querySelector(".gb-bar-left");
      const rightEl = bar?.querySelector(".gb-bar-right");
      if (leftEl) {
        const lw = leftEl.scrollWidth || leftEl.getBoundingClientRect().width;
        const rw = rightEl ? rightEl.scrollWidth || rightEl.getBoundingClientRect().width : 0;
        if (lw > 20) {
          natural = rw > 8 ? Math.ceil(lw + rw + 48) : Math.ceil(lw + 32);
        }
      }
    }
    const minW = isCompact ? Math.min(126, maxWidth) : Math.min(200, maxWidth);
    return Math.round(Math.min(Math.max(natural, minW), maxWidth));
  }

  function cancelShuttle() {
    if (shuttleState.rafId) {
      cancelAnimationFrame(shuttleState.rafId);
      shuttleState.rafId = 0;
    }
    shuttleState.active = false;
  }

  function snapshotBottomRect() {
    const r = bottomHost.getBoundingClientRect();
    if (r.width >= 120 && r.height >= 20 && r.bottom > -20 && r.top < window.innerHeight + 20) {
      return { left: r.left, top: r.top, width: r.width };
    }
    return lastStableRect ? { ...lastStableRect } : null;
  }

  function resolveLiveTarget(targetIsHome) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let found = cachedFound;
    const pillRectNow = found?.pill?.isConnected ? found.pill.getBoundingClientRect() : null;
    if (
      !found?.pill?.isConnected ||
      !isVisibleRect(pillRectNow, 120, 24) ||
      (!targetIsHome && pillRectNow.bottom < vh * 0.78)
    ) {
      const fresh = findComposerPill(document);
      if (fresh) {
        found = fresh;
        cachedFound = fresh;
      }
    }

    if (targetIsHome) {
      if (paddedContainer) restorePaddedContainer();
      let centerX = estimateMainCenterX(document, vw);
      let maxW = Math.min(680, vw - 28);
      if (found?.pill) {
        const pr = found.pill.getBoundingClientRect();
        if (isVisibleRect(pr, 120, 24)) {
          maxW = Math.round(Math.min(Math.max(pr.width, 300), vw - 24));
          const pLeft = Math.round(Math.max(12, Math.min(pr.left, vw - maxW - 12)));
          centerX = pLeft + maxW / 2;
        }
      }
      const wantCompact = !state.islandExpanded && !hasUrgentIslandActivityNow();
      const barWidth = measureIslandWidth(maxW, wantCompact);
      const barLeft = Math.round(Math.max(12, Math.min(centerX - barWidth / 2, vw - barWidth - 12)));
      return { cx: barLeft + barWidth / 2, top: 14, width: barWidth, pillSettled: true };
    }

    if (found?.pill) {
      const pill = found.pill;
      let pillRect = pill.getBoundingClientRect();
      if (isVisibleRect(pillRect, 120, 24)) {
        const atBottom = pillRect.bottom >= vh * 0.78;
        if (atBottom) {
          const inputWrap = pill.closest("input-container") || pill.closest(".input-area-container");
          if (inputWrap && vh - pillRect.bottom < 46) {
            if (paddedContainer !== inputWrap || inputWrap.style.paddingBottom !== "48px") {
              if (paddedContainer !== inputWrap) {
                restorePaddedContainer();
                paddedContainer = inputWrap;
                paddedOrigBottom = inputWrap.style.paddingBottom || "";
                inputWrap.setAttribute("data-gb-padded", "1");
              }
              inputWrap.style.paddingBottom = "48px";
              pillRect = pill.getBoundingClientRect();
            }
          }
        }
        const pillWidth = Math.round(Math.min(Math.max(pillRect.width, 300), vw - 24));
        const pillLeft = Math.round(Math.max(12, Math.min(pillRect.left, vw - pillWidth - 12)));
        // 输入框未彻底落底前先直奔视口底边，绝不把屏幕中段/输入框上方误当终点；落底后精确锁在输入框下沿 +6px
        const bottomTop = atBottom
          ? Math.round(Math.min(pillRect.bottom + 6, vh - 42))
          : Math.round(Math.max(60, vh - 44));
        return {
          cx: pillLeft + pillWidth / 2,
          top: bottomTop,
          width: pillWidth,
          pillSettled: atBottom,
        };
      }
    }

    const centerX = estimateMainCenterX(document, vw);
    const barWidth = Math.round(Math.min(720, vw - 28));
    const barLeft = Math.round(Math.max(12, Math.min(centerX - barWidth / 2, vw - barWidth - 12)));
    return {
      cx: barLeft + barWidth / 2,
      top: Math.round(Math.max(60, vh - 44)),
      width: barWidth,
      pillSettled: false,
    };
  }

  function startIslandShuttle(targetIsHome) {
    const fromRect = shuttleState.active
      ? { left: shuttleState.cx - shuttleState.w / 2, top: shuttleState.y, width: shuttleState.w }
      : lastStableRect || snapshotBottomRect();

    const wasActive = shuttleState.active;
    if (shuttleState.rafId) {
      cancelAnimationFrame(shuttleState.rafId);
      shuttleState.rafId = 0;
    }
    if (!fromRect) {
      shuttleState.active = false;
      return;
    }

    clearTimeout(islandHoverTimer);
    if (targetIsHome) state.islandExpanded = false;

    const barEl = bottomRoot.querySelector(".gb-bar");
    if (barEl) {
      // 保留起始形态 1 帧避免闪跳，起飞后切为目标形态随飞行平滑变色
      barEl.setAttribute("data-island", String(!targetIsHome));
    }

    shuttleState.active = true;
    shuttleState.targetIsHome = targetIsHome;
    shuttleState.cx = fromRect.left + fromRect.width / 2;
    shuttleState.y = fromRect.top;
    shuttleState.w = fromRect.width;
    shuttleState.startY = fromRect.top;
    shuttleState.compactSwitched = false;
    if (!wasActive) {
      shuttleState.vcx = 0;
      shuttleState.vy = 0;
      shuttleState.vwVel = 0;
    }
    shuttleState.dirY = targetIsHome ? -1 : 1;
    shuttleState.passedTarget = false;
    shuttleState.lastTs = 0;
    shuttleState.elapsedMs = 0;
    // 新会话 -> 旧会话跨过 1 帧让已缓存旧会话先完成大批量排版，保证飞行全程可见且不被主线程尖峰吞掉
    shuttleState.holdFrames = wasActive ? 0 : 1;

    // 切为逐帧实时弹簧控制（关闭 CSS transition 避免打架），飞行全程维持最顶层绝不被任何页面图层遮挡
    bottomBaseStyled = false;
    const startLeft = Math.round(shuttleState.cx - shuttleState.w / 2);
    const startTop = Math.round(shuttleState.y);
    const startWidth = Math.round(shuttleState.w);
    bottomHost.style.cssText =
      `position:fixed;left:0;top:0;margin:0;box-sizing:border-box;opacity:1;` +
      `transform-origin:50% 50%;will-change:transform,width;transition:none;z-index:${SHUTTLE_Z};`;
    bottomHost.style.width = `${startWidth}px`;
    bottomHost.style.transform = `translate3d(${startLeft}px,${startTop}px,0)`;

    // 去程保持畅快的展开过冲弹性；返程使用略高阻尼平滑收束，避免宽度收窄撞死限幅截平
    const kPos = targetIsHome ? 225 : 240;
    const cPos = targetIsHome ? 21.0 : 20.0;
    const kW = targetIsHome ? 210 : 220;
    const cW = targetIsHome ? 24.5 : 16.5;

    const step = (ts) => {
      shuttleState.rafId = 0;
      if (!shuttleState.active) return;

      if (shuttleState.holdFrames > 0) {
        shuttleState.holdFrames -= 1;
        shuttleState.lastTs = ts;
        shuttleState.rafId = requestAnimationFrame(step);
        return;
      }

      const target = resolveLiveTarget(shuttleState.targetIsHome);
      const curBar = bottomRoot.querySelector(".gb-bar");
      if (!shuttleState.targetIsHome) {
        if (curBar && curBar.getAttribute("data-island") !== "false") {
          renderBottom(true);
        }
      } else {
        // 返程前半程先切深色灵动岛材质并柔和淡出右侧按钮；飞过中段宽度缩窄时再切为对称紧凑小药丸
        if (curBar && curBar.getAttribute("data-island") !== "true") {
          renderBottom(true);
        } else if (!shuttleState.compactSwitched) {
          const spanY = Math.max(1, Math.abs(shuttleState.startY - target.top));
          const progY = Math.max(0, Math.min(1, Math.abs(shuttleState.startY - shuttleState.y) / spanY));
          if (progY >= 0.56 || shuttleState.w <= Math.max(target.width + 130, 270) || shuttleState.elapsedMs >= 160) {
            shuttleState.compactSwitched = true;
            curBar?.removeAttribute("data-shuttle-returning");
            if (!applyIslandCompactInPlace(true)) {
              renderBottom(true);
            }
          }
        }
      }

      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rawDt = shuttleState.lastTs ? (ts - shuttleState.lastTs) / 1000 : 1 / 60;
      shuttleState.lastTs = ts;
      // dt 限幅 <= 25ms：即使遇到已缓存会话 300ms 排版卡顿也不会跳过动画，且 60Hz/144Hz 手感完全一致
      const dt = Math.max(0.002, Math.min(0.025, rawDt));
      shuttleState.elapsedMs += dt * 1000;

      const minSafeW = shuttleState.targetIsHome
        ? Math.max(118, Math.min(fromRect.width, target.width) - 10)
        : Math.max(124, Math.min(fromRect.width, target.width) - 4);

      // 2 子步半隐式欧拉弹簧积分
      const h = dt / 2;
      for (let s = 0; s < 2; s++) {
        shuttleState.vy += (kPos * (target.top - shuttleState.y) - cPos * shuttleState.vy) * h;
        shuttleState.y += shuttleState.vy * h;

        shuttleState.vcx += (kPos * (target.cx - shuttleState.cx) - cPos * shuttleState.vcx) * h;
        shuttleState.cx += shuttleState.vcx * h;

        shuttleState.vwVel += (kW * (target.width - shuttleState.w) - cW * shuttleState.vwVel) * h;
        shuttleState.w += shuttleState.vwVel * h;
      }

      // 仅对“越过终点后的过冲”做软垫限幅：上飞不超顶边，下潜停在输入框下方软弹绝不撞进输入框
      if (shuttleState.dirY > 0) {
        const capY = Math.min(vh - 34, target.top + 11);
        if (shuttleState.y > capY) {
          shuttleState.y = capY;
          if (shuttleState.vy > 0) shuttleState.vy *= -0.05;
        }
        if (shuttleState.y >= target.top) shuttleState.passedTarget = true;
      } else {
        const capY = Math.max(4, target.top - 10);
        if (shuttleState.y < capY) {
          shuttleState.y = capY;
          if (shuttleState.vy < 0) shuttleState.vy *= -0.05;
        }
        if (shuttleState.y <= target.top) shuttleState.passedTarget = true;
      }

      const renderW = Math.max(minSafeW, Math.min(vw - 16, shuttleState.w));
      const renderX = Math.max(8, Math.min(vw - renderW - 8, shuttleState.cx - renderW / 2));
      const renderY = Math.max(4, Math.min(vh - 34, shuttleState.y));

      // 苹果灵动岛果冻形变：高速飞行纵向拉伸 + 撞停过冲横向轻压 + 回正
      const speedRatio = Math.min(1, Math.abs(shuttleState.vy) / 3000);
      const signedOver = shuttleState.passedTarget
        ? Math.max(-1, Math.min(1, ((shuttleState.y - target.top) * shuttleState.dirY) / 10))
        : 0;
      const sx = 1 - 0.052 * speedRatio + 0.058 * signedOver;
      const sy = 1 + 0.095 * speedRatio - 0.095 * signedOver;

      bottomHost.style.width = `${renderW.toFixed(1)}px`;
      bottomHost.style.transform = `translate3d(${renderX.toFixed(1)}px,${renderY.toFixed(1)}px,0) scale(${sx.toFixed(4)},${sy.toFixed(4)})`;

      const settled =
        target.pillSettled &&
        Math.abs(target.top - shuttleState.y) < 0.4 &&
        Math.abs(target.cx - shuttleState.cx) < 0.5 &&
        Math.abs(target.width - shuttleState.w) < 0.6 &&
        Math.abs(shuttleState.vy) < 4.5 &&
        Math.abs(shuttleState.vcx) < 4.5 &&
        Math.abs(shuttleState.vwVel) < 4.5;

      if (settled || shuttleState.elapsedMs > 1500) {
        shuttleState.active = false;
        shuttleState.compactSwitched = true;
        renderBottom(true);
        const finalTarget = resolveLiveTarget(shuttleState.targetIsHome);
        const finalLeft = Math.round(
          Math.max(12, Math.min(finalTarget.cx - finalTarget.width / 2, vw - finalTarget.width - 12))
        );
        lastStableRect = { left: finalLeft, top: finalTarget.top, width: finalTarget.width };
        persistDockState(lastStableRect, shuttleState.targetIsHome, true);
        // 落地后立刻降回安全层级（仍低于原生 @/+ 弹窗层）并锁定精确位置
        syncAnchors(false);
        return;
      }

      shuttleState.rafId = requestAnimationFrame(step);
    };

    shuttleState.rafId = requestAnimationFrame(step);
  }

  function syncAnchors(forceRescan = false) {
    const now = performance.now();
    const curPath = location.pathname || "/";
    const pathChanged = curPath !== lastPathname;
    if (pathChanged) {
      homeDraftKey = null;
      if (isHomeUrlPath(curPath)) pendingHomeTicket = null;
      const prevPath = lastPathname;
      lastPathname = curPath;
      ensureChatStartedAt(curPath);
      syncToolLimitPath(curPath);
      const hadTunnelAlert = Boolean(state.tunnelAlert);
      state.tunnelAlert = null;
      state.autoRementionTurnKey = null;
      forceRescan = true;
      // 上一个会话的光晕不能在新会话里继续渐隐。
      state.glowActiveSince = 0;
      state.lastGlowMeta = null;
      state.glowFade = null;
      cancelGlow();
      state.domMcpCalling = false;
      ensureRunningPoll();
      // 首页激活工具后发出首条消息跳进具体对话时，自动将该会话记为已激活
      if (
        isHomeUrlPath(prevPath) &&
        !isHomeUrlPath(curPath) &&
        state.pendingHomeActivatedAt > 0 &&
        Date.now() - state.pendingHomeActivatedAt < 10 * 60 * 1000
      ) {
        markChatPathActivated(curPath);
        state.pendingHomeActivatedAt = 0;
      } else if (isHomeUrlPath(curPath)) {
        state.pendingHomeActivatedAt = 0;
      }
      syncConnectorActiveState(false);
      renderBottom(true);
      if (state.drawerTab || hadTunnelAlert) renderTop();
    }

    // 低频同步主题与弹窗层 z-index（至多 1.5 秒查一次，绝不在 rAF 中反复调 getComputedStyle）
    if (forceRescan || now - lastMetaScanAt > 1500) {
      bindSentHomeTicket(curPath);
      lastMetaScanAt = now;
      if (transport.mode === "extension") {
        const detected = detectPageTheme(document);
        if (detected && detected !== state.theme) {
          setTheme(detected);
        }
      }
      cachedBaseZ = computeSafeZIndex(document);
    }

    // 优先复用已缓存的输入胶囊节点；路由切换或节点卸载时立刻重扫
    const pillStale = !cachedFound?.pill || !cachedFound.pill.isConnected;
    const needDomScan = pathChanged || pillStale || (forceRescan && now - lastDomScanAt > 350);
    if (needDomScan) {
      lastDomScanAt = now;
      cachedFound = findComposerPill(document);
    }
    let found = cachedFound;

    // 1) 本地预览页：保持原有流内插入
    if (found?.explicit && found.pill.parentElement) {
      cancelShuttle();
      restorePaddedContainer();
      bottomBaseStyled = false;
      const composer = found.pill;
      if (topHost.parentElement !== composer.parentElement || topHost.nextSibling !== composer) {
        topHost.style.cssText = "width:100%;margin:0 auto 10px;position:relative;z-index:20;";
        composer.parentElement.insertBefore(topHost, composer);
      }
      if (bottomHost.parentElement !== composer.parentElement || composer.nextSibling !== bottomHost) {
        bottomHost.style.cssText = "width:100%;margin:8px auto 0;position:relative;z-index:20;";
        composer.parentElement.insertBefore(bottomHost, composer.nextSibling);
      }
      topRoot.style.removeProperty("--gb-top-max-h");
      if (needDomScan || !cachedModes?.container?.isConnected) {
        cachedModes = findModesInfo(document, null);
      }
      return;
    }

    // 2) 真实 Gemini 网页：挂载到 document.body，静止时严控 z-index 低于原生弹窗，穿梭时临时置顶并用弹性弹簧飞行
    if (topHost.parentElement !== document.body) document.body.append(topHost);
    if (bottomHost.parentElement !== document.body) document.body.append(bottomHost);
    const baseZ = cachedBaseZ;
    const topZ = baseZ + 4;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // 若旧输入胶囊短暂隐藏或已卸载，立刻重扫；若暂无可见胶囊，不提前 return，直接落入无 pill 分支避免漏掉返程路由翻转
    let pillRect = null;
    if (found?.pill) {
      pillRect = found.pill.getBoundingClientRect();
      if (!isVisibleRect(pillRect, 120, 24)) {
        const fresh = findComposerPill(document);
        if (fresh?.pill && fresh.pill !== found.pill) {
          cachedFound = fresh;
          found = fresh;
          pillRect = fresh.pill.getBoundingClientRect();
        } else if (!fresh?.pill) {
          cachedFound = null;
          found = null;
          pillRect = null;
        } else {
          return;
        }
      }
    }

    if (found?.pill && pillRect) {
      const pill = found.pill;
      if (pillResizeObserver && observedPill !== pill) {
        if (observedPill) pillResizeObserver.unobserve(observedPill);
        pillResizeObserver.observe(pill);
        observedPill = pill;
      }

      const modeRefNode = cachedModes?.refBtn || cachedModes?.container;
      const modesInvalid =
        cachedModes &&
        (!cachedModes.container?.isConnected ||
          (cachedModes.refBtn && !cachedModes.refBtn.isConnected) ||
          !isVisibleRect(modeRefNode.getBoundingClientRect(), 20, 16));
      const homePathNow = isHomeUrlPath(curPath);
      const needModesRescan =
        needDomScan || modesInvalid || (homePathNow && !cachedModes && now - lastModesScanAt > 90);
      if (needModesRescan) {
        lastModesScanAt = now;
        cachedModes = findModesInfo(document, pillRect);
        cachedHeadingEl = cachedModes ? findHomeHeadingEl(document, pillRect) : null;
      }
      const modes = cachedModes;
      const isHomeMode = isHomePage(document, modes);
      const modeFlipped = hasInitialAnchor && isHomeMode !== lastIsHomeMode;
      lastIsHomeMode = isHomeMode;

      // 会话页（非首页）且输入框贴近视口底边时，给输入外框补足底部呼吸间距
      if (!isHomeMode) {
        const inputWrap = pill.closest("input-container") || pill.closest(".input-area-container");
        if (inputWrap && vh - pillRect.bottom < 46) {
          if (paddedContainer !== inputWrap || inputWrap.style.paddingBottom !== "48px") {
            if (paddedContainer !== inputWrap) {
              restorePaddedContainer();
              paddedContainer = inputWrap;
              paddedOrigBottom = inputWrap.style.paddingBottom || "";
              inputWrap.setAttribute("data-gb-padded", "1");
            }
            inputWrap.style.paddingBottom = "48px";
            pillRect = pill.getBoundingClientRect();
          }
        }
      } else if (paddedContainer) {
        restorePaddedContainer();
        pillRect = pill.getBoundingClientRect();
      }

      const pillWidth = Math.round(Math.min(Math.max(pillRect.width, 300), vw - 24));
      const pillLeft = Math.round(Math.max(12, Math.min(pillRect.left, vw - pillWidth - 12)));
      const centerX = pillLeft + pillWidth / 2;

      let barWidth;
      let barLeft;
      let bottomTop;
      let nextTopCss;
      let maxDrawerH;

      if (isHomeMode) {
        // 首页灵动岛态：紧凑胶囊停泊在主内容区顶部正中（top: 14px），抽屉紧贴灵动岛正下方展开
        const drawerTop = 60;
        const drawerWidth = Math.round(Math.min(Math.max(pillWidth, 520), vw - 28));
        const drawerLeft = Math.round(Math.max(12, Math.min(centerX - drawerWidth / 2, vw - drawerWidth - 12)));
        maxDrawerH = Math.max(200, Math.min(480, Math.floor(vh - drawerTop - 22)));
        nextTopCss =
          `position:fixed;left:${drawerLeft}px;top:${drawerTop}px;width:${drawerWidth}px;` +
          `z-index:${topZ};margin:0;box-sizing:border-box;pointer-events:none;`;
      } else {
        // 会话工作台态：审批卡与抽屉贴在输入框正上方
        const topBottom = Math.round(Math.min(Math.max(58, vh - pillRect.top + 10), Math.max(58, vh - 190)));
        maxDrawerH = Math.max(160, Math.min(480, Math.floor(vh - topBottom - 16)));
        nextTopCss =
          `position:fixed;left:${pillLeft}px;bottom:${topBottom}px;width:${pillWidth}px;` +
          `z-index:${topZ};margin:0;box-sizing:border-box;pointer-events:none;`;
      }

      if (topHost.style.cssText !== nextTopCss) topHost.style.cssText = nextTopCss;
      if (topRoot.style.getPropertyValue("--gb-top-max-h") !== `${maxDrawerH}px`) {
        topRoot.style.setProperty("--gb-top-max-h", `${maxDrawerH}px`);
      }

      // 跨文档跳转/整页重载接力：若刚从另一形态跳转回来，首次挂载即续播平滑穿梭动画
      if (!handoffChecked && !hasInitialAnchor) {
        handoffChecked = true;
        const handoff = consumeDockHandoff(isHomeMode);
        if (handoff) {
          lastStableRect = { left: handoff.left, top: handoff.top, width: handoff.width };
          hasInitialAnchor = true;
          startIslandShuttle(isHomeMode);
          syncChatBottomClearance();
          return;
        }
      }

      if (modeFlipped) {
        startIslandShuttle(isHomeMode);
      } else if (!shuttleState.active) {
        const barEl = bottomRoot.querySelector(".gb-bar");
        if (barEl && barEl.getAttribute("data-island") !== String(isHomeMode)) {
          renderBottom(true);
        }
        if (isHomeMode) {
          barWidth = measureIslandWidth(pillWidth);
          barLeft = Math.round(Math.max(12, Math.min(centerX - barWidth / 2, vw - barWidth - 12)));
          bottomTop = 14;
        } else {
          barWidth = pillWidth;
          barLeft = pillLeft;
          const atBottom = pillRect.bottom >= vh * 0.78;
          bottomTop = atBottom
            ? Math.round(Math.min(pillRect.bottom + 6, vh - 42))
            : Math.round(Math.max(60, vh - 44));
        }
        applyBottomRestStyle({
          left: barLeft,
          top: bottomTop,
          width: barWidth,
          zIndex: baseZ,
          opacity: 1,
          pointerEvents: "auto",
          withTransition: hasInitialAnchor,
        });
        lastStableRect = { left: barLeft, top: bottomTop, width: barWidth };
        persistDockState(lastStableRect, isHomeMode);
      }

      if (!hasInitialAnchor) {
        requestAnimationFrame(() => {
          hasInitialAnchor = true;
        });
      }
      syncChatBottomClearance();
    } else {
      restorePaddedContainer();
      restoreChatClearance();
      const homeUrl = isHomePage(document, null);
      const modeFlipped = hasInitialAnchor && homeUrl !== lastIsHomeMode;
      lastIsHomeMode = homeUrl;
      const centerX = estimateMainCenterX(document, vw);

      if (homeUrl) {
        const drawerWidth = Math.round(Math.min(680, vw - 28));
        const drawerLeft = Math.round(Math.max(12, Math.min(centerX - drawerWidth / 2, vw - drawerWidth - 12)));
        topHost.style.cssText =
          `position:fixed;left:${drawerLeft}px;top:60px;width:${drawerWidth}px;z-index:${topZ};pointer-events:none;`;
        topRoot.style.setProperty("--gb-top-max-h", `${Math.max(200, Math.min(480, vh - 82))}px`);
      } else {
        const barWidth = Math.round(Math.min(720, vw - 28));
        const barLeft = Math.round(Math.max(12, Math.min(centerX - barWidth / 2, vw - barWidth - 12)));
        topHost.style.cssText =
          `position:fixed;left:${barLeft}px;bottom:58px;width:${barWidth}px;z-index:${topZ};pointer-events:none;`;
        topRoot.style.setProperty("--gb-top-max-h", "468px");
      }

      if (!handoffChecked && !hasInitialAnchor && homeUrl) {
        handoffChecked = true;
        const handoff = consumeDockHandoff(true);
        if (handoff) {
          lastStableRect = { left: handoff.left, top: handoff.top, width: handoff.width };
          hasInitialAnchor = true;
          startIslandShuttle(true);
          return;
        }
      }

      if (modeFlipped) {
        startIslandShuttle(homeUrl);
      } else if (!shuttleState.active) {
        const barEl = bottomRoot.querySelector(".gb-bar");
        if (barEl && barEl.getAttribute("data-island") !== String(homeUrl)) {
          renderBottom(true);
        }
        if (homeUrl) {
          // 首页刚刷新且输入胶囊尚未挂载时：直接一步就位顶部灵动岛，彻底消除闪底再跳上
          const barWidth = measureIslandWidth(Math.min(680, vw - 28));
          const barLeft = Math.round(Math.max(12, Math.min(centerX - barWidth / 2, vw - barWidth - 12)));
          applyBottomRestStyle({
            left: barLeft,
            top: 14,
            width: barWidth,
            zIndex: baseZ,
            opacity: 1,
            pointerEvents: "auto",
            withTransition: hasInitialAnchor,
          });
          lastStableRect = { left: barLeft, top: 14, width: barWidth };
          persistDockState(lastStableRect, true);
          if (!hasInitialAnchor) {
            requestAnimationFrame(() => {
              hasInitialAnchor = true;
            });
          }
        } else {
          // 旧对话页刷新初始几十毫秒：先隐身等输入框落位，避免首帧底部乱闪
          const barWidth = Math.round(Math.min(720, vw - 28));
          const barLeft = Math.round(Math.max(12, Math.min(centerX - barWidth / 2, vw - barWidth - 12)));
          const bottomTop = Math.round(Math.max(60, vh - 46));
          applyBottomRestStyle({
            left: barLeft,
            top: bottomTop,
            width: barWidth,
            zIndex: baseZ,
            opacity: hasInitialAnchor ? 1 : 0,
            pointerEvents: hasInitialAnchor ? "auto" : "none",
            withTransition: hasInitialAnchor,
          });
          if (hasInitialAnchor) {
            lastStableRect = { left: barLeft, top: bottomTop, width: barWidth };
            persistDockState(lastStableRect, false);
          }
        }
      }
    }
  }

  function scheduleTrack(durationMs = 320, rescanFirst = false) {
    if (destroyed || document.hidden) return;
    if (rescanFirst) syncAnchors(true);
    const endAt = performance.now() + durationMs;
    if (endAt > trackUntil) trackUntil = endAt;
    if (trackRaf) return;
    const tick = () => {
      if (destroyed || document.hidden) {
        trackRaf = 0;
        return;
      }
      syncAnchors(false);
      if (performance.now() < trackUntil) {
        trackRaf = requestAnimationFrame(tick);
      } else {
        trackRaf = 0;
      }
    };
    trackRaf = requestAnimationFrame(tick);
  }

  function syncPolicySelection(forceReset = false) {
    const dash = state.dashboard;
    if (!dash) return;
    if (syncConnectionSelection(state)) forceReset = true;
    if (dash.projects.length === 0) {
      state.selectedProjectId = "";
      state.policyDraft = null;
      state.policyBaseline = null;
      state.policyRevision = 0;
      state.policyDirty = false;
      return;
    }
    if (!dash.projects.some((p) => p.id === state.selectedProjectId)) {
      forceReset = true;
      const def = dash.projects.find((p) => p.isDefault) ?? dash.projects[0];
      state.selectedProjectId = def.id;
    }
    const project = dash.projects.find((p) => p.id === state.selectedProjectId);
    const installedPlugins = Array.isArray(dash.plugins) ? dash.plugins : [];
    const matched = dash.policies.find(
      (entry) =>
        entry.projectId === state.selectedProjectId &&
        entry.policy?.connectionId === state.selectedConnectionId
    );
    const withCommand = supportsCommandPolicy(dash, matched?.policy);
    const serverPolicy = normalizePolicy(
      matched?.policy,
      state.selectedConnectionId,
      project,
      installedPlugins,
      withCommand
    );
    const serverRevision = matched?.revision ?? 0;
    if (forceReset || !state.policyDirty || !state.policyDraft) {
      state.policyBaseline = JSON.stringify(serverPolicy);
      state.policyDraft = JSON.parse(state.policyBaseline);
      state.policyRevision = serverRevision;
      state.policyDirty = false;
      if (state.policySaveState === "error") {
        state.policySaveState = "idle";
        state.policySaveMessage = "";
        state.policySaveCode = null;
      }
    }
  }

  function activeApprovals() {
    return state.approvals.filter((a) => a.status === "pending" || a.status === "running");
  }

  async function submitDecision(item, decision) {
    if (!item || state.decidingIds.has(item.id)) return;
    state.allowMenuItemId = null;
    state.decidingIds.add(item.id);
    renderTop();
    try {
      const updated = await transport.decideApproval(item.id, decision);
      const idx = state.approvals.findIndex((x) => x.id === item.id);
      if (idx >= 0 && updated) state.approvals[idx] = updated;

      await refreshAll(decision === "allow_all" || decision === "allow_similar", true);
      ensureRunningPoll();
    } catch (error) {
      if (error?.code === "already_decided" || error?.code === "revision_conflict") {
        showToast(error?.message || "状态已更新，正在刷新", "error");
        await refreshAll(false, true);
      } else {
        showToast(error?.message || "操作失败", "error");
      }
    } finally {
      state.decidingIds.delete(item.id);
      renderAll();
    }
  }

  async function submitStopCall(callId) {
    if (!callId || state.stoppingCallIds.has(callId) || typeof transport.stopCall !== "function") return;
    state.stoppingCallIds.add(callId);
    renderAll();
    try {
      await transport.stopCall(callId);
      showToast("已在本机停止正在运行的命令");
      await refreshAll(false, true);
    } catch (error) {
      if (error?.code === "not_found" || error?.code === "already_finished") {
        await refreshAll(false, true);
      } else {
        showToast(error?.message || "停止命令失败", "error");
      }
    } finally {
      state.stoppingCallIds.delete(callId);
      renderAll();
    }
  }

  async function submitEnqueueNote() {
    const text = (state.noteDraft ?? "").trim();
    if (!text || state.noteSubmitting || typeof transport.enqueueNote !== "function") return;
    state.noteSubmitting = true;
    renderTop();
    try {
      const curPath = location.pathname || "/";
      const curSess = currentChatSession(state.dashboard);
      const useSessionScope = Boolean(!isHomeUrlPath(curPath) && curSess && state.noteScope !== "global");
      const targetCid = useSessionScope
        ? curSess.cid || state.selectedConnectionId || state.dashboard?.connections?.[0]?.id || "*"
        : state.noteCid || "*";
      const opts = useSessionScope ? { sessionPath: curPath, scope: "session" } : { scope: "global" };
      await transport.enqueueNote(text, state.noteMode, targetCid, opts);
      state.noteDraft = "";
      showToast(
        state.noteMode === "steer"
          ? "已发送转向指令，将在下一步操作前送达"
          : useSessionScope
            ? "已加入本会话补充队列，将随下一次工具结果送达"
            : "已加入全局补充队列，将随下一次工具结果送达",
        "ok"
      );
      await refreshAll(false, true);
    } catch (error) {
      showToast(error?.message || "发送插话失败", "error");
    } finally {
      state.noteSubmitting = false;
      renderAll();
    }
  }

  async function submitCancelNote(noteId) {
    if (!noteId || state.cancellingNoteIds.has(noteId) || typeof transport.cancelNote !== "function") return;
    state.cancellingNoteIds.add(noteId);
    renderTop();
    try {
      const res = await transport.cancelNote(noteId);
      showToast(res?.note ? "已撤回插话" : "该条插话已送达或已失效");
      await refreshAll(false, true);
    } catch (error) {
      showToast(error?.message || "撤回插话失败", "error");
    } finally {
      state.cancellingNoteIds.delete(noteId);
      renderAll();
    }
  }

  function currentChatSession(dash = state.dashboard) {
    if (dash?.capabilities?.sessionTickets === false) return null;
    const cid = state.selectedConnectionId || dash?.connections?.[0]?.id || "";
    const curPath = location.pathname || "/";
    if (!cid || isHomeUrlPath(curPath)) return null;
    const list = Array.isArray(dash?.chatSessions) ? dash.chatSessions : [];
    return list.find((s) => s.cid === cid && s.path === curPath) || null;
  }

  async function submitSessionMode(mode) {
    const dash = state.dashboard;
    const cid = state.selectedConnectionId || dash?.connections?.[0]?.id || "";
    const curPath = location.pathname || "/";
    if (!cid || isHomeUrlPath(curPath) || state.sessionModeSaving || typeof transport.setSessionMode !== "function") {
      return;
    }
    state.sessionModeSaving = true;
    renderTop();
    try {
      await transport.setSessionMode(cid, curPath, mode);
      const label = SESSION_MODE_OPTIONS.find((o) => o.value === mode)?.label || mode;
      showToast(`当前会话已设为「${label}」`, "ok");
      await refreshAll(false, true);
    } catch (error) {
      showToast(error?.message || "切换会话权限失败", "error");
    } finally {
      state.sessionModeSaving = false;
      renderAll();
    }
  }

  async function savePolicyObject(policyObj, successLabel) {
    if (!policyObj || !state.selectedProjectId) return false;
    state.policySaveState = "saving";
    state.policySaveMessage = "";
    state.policySaveCode = null;
    renderAll();
    try {
      const saved = await transport.saveProjectPolicy(
        state.selectedProjectId,
        policyObj,
        state.policyRevision
      );
      state.policyRevision = saved?.revision ?? state.policyRevision + 1;
      state.policyBaseline = JSON.stringify(saved?.policy ?? policyObj);
      state.policyDraft = JSON.parse(state.policyBaseline);
      state.policyDirty = false;
      state.policySaveState = "saved";
      await refreshAll(true, true);
      state.policySaveState = "saved";
      return true;
    } catch (error) {
      state.policySaveState = "error";
      state.policySaveCode = error?.code ?? null;
      state.policySaveMessage =
        error?.code === "revision_conflict"
          ? "权限已被更新，请刷新后再试。"
          : `保存失败：${error?.message || "未知错误"}`;
      showToast(state.policySaveMessage, "error");
      return false;
    } finally {
      renderAll();
    }
  }

  async function applyApproveMode() {
    const dash = state.dashboard;
    if (!dash || !state.selectedProjectId) return;
    const project = dash.projects.find((p) => p.id === state.selectedProjectId);
    const installedPlugins = Array.isArray(dash.plugins) ? dash.plugins : [];
    const withCommand = supportsCommandPolicy(dash, state.policyDraft);
    const nextPolicy = buildPresetPolicy("approve", state.selectedConnectionId, project, installedPlugins, withCommand);
    state.policyDraft = nextPolicy;
    state.policyDirty = JSON.stringify(nextPolicy) !== state.policyBaseline;
    if (dash.enforcement !== "active") {
      renderAll();
      return;
    }
    const ok = await savePolicyObject(nextPolicy, "已切回「审批」模式");
    if (ok) {
      renderAll();
    }
  }

  async function executeRiskConfirm() {
    const req = state.riskConfirm;
    if (!req || !req.checked) return;
    state.riskConfirm = null;


    if (req.kind === "auto_all") {
      const dash = state.dashboard;
      if (!dash || !state.selectedProjectId) return;
      const project = dash.projects.find((p) => p.id === state.selectedProjectId);
      const installedPlugins = Array.isArray(dash.plugins) ? dash.plugins : [];
      const withCommand = supportsCommandPolicy(dash, state.policyDraft);
      const nextPolicy = buildPresetPolicy("auto", state.selectedConnectionId, project, installedPlugins, withCommand);
      state.policyDraft = nextPolicy;
      state.policyDirty = JSON.stringify(nextPolicy) !== state.policyBaseline;
      if (dash.enforcement !== "active") {
        renderAll();
        return;
      }
      const ok = await savePolicyObject(nextPolicy);
      if (ok) {
        renderAll();
      }
    }
  }

  const { renderApprovalCard, renderRiskConfirmBox, renderTri } = createApprovalCards({
    state, transport, activeApprovals, executeRiskConfirm, renderAll, renderTop, submitDecision, submitStopCall,
  });
  const { renderWorkspaceAddBox, renderSetupGuideContent } = createSetupForms({
    state, transport, refreshAll, renderAll, setTimeout, showToast, submitWorkspaceAdd,
  });

  const records = createRecordView({state, transport, renderTop, schedule:setTimeout, cancel:clearTimeout,
    disposed: () => destroyed});

  function renderDrawer() {
    if (!state.drawerTab) {
      state.lastAnimatedDrawerTab = null;
      return null;
    }
    const animateDrawer = state.drawerTab !== state.lastAnimatedDrawerTab;
    state.lastAnimatedDrawerTab = state.drawerTab;
    const svcReady = !state.transportError && state.dashboard?.service?.state === "ready";
    const needsPair =
      svcReady &&
      state.dashboard?.enforcement === "active" &&
      (state.dashboard?.connections?.length ?? 0) === 0;
    // 若原先打开着安装/配对引导抽屉，重新检测后已在线且已配对，则自动无缝切到权限设置
    if (state.drawerTab === "setup" && svcReady && !needsPair) {
      state.drawerTab = "settings";
    }
    const isSetup = state.drawerTab === "setup";
    const isSettings = state.drawerTab === "settings";
    const isNotes = state.drawerTab === "notes";
    const isContext = state.drawerTab === "context";
    const isGuide = state.drawerTab === "guide";
    const isMemory = state.drawerTab === "memory";
    const isWorkspace = state.drawerTab === "workspace";
    const isSubagent = state.drawerTab === "subagent";
    const drawerTitle = isSetup
      ? needsPair
        ? "配对 Gemini 网页"
        : "连接本机服务"
      : isSettings
        ? "权限设置"
        : isNotes
          ? "中途插话"
          : isContext
            ? "上下文窗口与压缩"
            : isMemory
              ? "可视化记忆库"
              : isWorkspace
                ? "选择优先工作区"
                : isSubagent
                  ? "子代理队列（Neon ↔ Helium）"
                  : isGuide
                    ? "用法说明"
                    : "最近记录";
    const drawer = el("section", {
      class: "gb-drawer",
      role: "dialog",
      "aria-label": drawerTitle,
      "data-animate": animateDrawer ? "true" : null,
    });

    const dash = state.dashboard;
    const titleWrap = el("div", { class: "gb-drawer-title" }, [
      svgIcon(
        isSetup
          ? "terminal"
          : isSettings
            ? "sliders"
            : isNotes
              ? "message"
              : isContext
                ? "bolt"
                : isMemory || isWorkspace
                  ? "folder"
                  : isGuide
                    ? "book"
                    : "clock",
        14
      ),
      el("span", { text: drawerTitle }),
    ]);

    const allowWorkspaceAdd = canAddWorkspace(dash);
    const allowWorkspaceRemove = canRemoveWorkspace(dash);
    const hasInteractiveProjectMenu = Boolean(
      isSettings &&
        dash &&
        dash.service?.state === "ready" &&
        (dash.projects.length > 1 || (dash.projects.length === 1 && (allowWorkspaceAdd || allowWorkspaceRemove)))
    );

    if (hasInteractiveProjectMenu) {
      const chev = svgIcon("chevRight", 11, "gb-chev");
      chev.setAttribute("data-open", String(state.projectMenuOpen));
      const trigger = el(
        "button",
        {
          type: "button",
          class: "gb-proj-trigger",
          "aria-haspopup": "listbox",
          "aria-expanded": String(state.projectMenuOpen),
          "aria-label": allowWorkspaceAdd ? "切换或管理工作区" : "切换或管理项目",
        },
        [el("span", { text: state.selectedProjectId || dash.projects[0]?.id || "" }), chev]
      );
      trigger.addEventListener("click", () => {
        state.projectMenuOpen = !state.projectMenuOpen;
        if (!state.projectMenuOpen) state.removingProjectConfirmId = null;
        renderTop();
      });

      const wrap = el("div", { class: "gb-select-wrap" }, [trigger]);
      if (state.projectMenuOpen) {
        const menu = el("div", { class: "gb-proj-menu", role: "listbox", "aria-label": "选择工作区" });
        for (const p of dash.projects) {
          const selected = p.id === state.selectedProjectId;
          const confirmingThis = allowWorkspaceRemove && state.removingProjectConfirmId === p.id;
          const busyRemovingThis = state.removingProjectId === p.id;
          if (confirmingThis) {
            const confirmBtn = el("button", {
              type: "button",
              class: "gb-proj-confirm-ok",
              "data-action": "confirm-workspace-remove",
              "data-project-id": p.id,
              disabled: busyRemovingThis,
              title: "仅从工作区列表移除，不会删除磁盘目录",
              text: busyRemovingThis ? "移除中…" : "确认移除",
            });
            confirmBtn.addEventListener("click", (ev) => {
              ev.stopPropagation();
              confirmRemoveWorkspace(p.id);
            });
            const cancelBtn = el("button", {
              type: "button",
              class: "gb-proj-confirm-cancel",
              "data-action": "cancel-workspace-remove",
              disabled: busyRemovingThis,
              text: "取消",
            });
            cancelBtn.addEventListener("click", (ev) => {
              ev.stopPropagation();
              state.removingProjectConfirmId = null;
              renderTop();
            });
            menu.append(
              el("div", { class: "gb-proj-confirm-row", role: "group", "aria-label": `确认移除工作区 ${p.id}` }, [
                el("span", {
                  class: "gb-proj-confirm-text",
                  title: `仅从列表移除「${p.id}」，不删除本地文件夹`,
                  text: `移除「${p.id}」？`,
                }),
                el("div", { class: "gb-proj-confirm-acts" }, [confirmBtn, cancelBtn]),
              ])
            );
            continue;
          }

          const item = el(
            "button",
            {
              type: "button",
              class: "gb-proj-item",
              role: "option",
              "aria-selected": String(selected),
              title: p.path || p.id,
            },
            [
              el("span", { class: "gb-proj-item-main" }, [
                el("span", { class: "gb-proj-item-name", text: p.id }),
                p.isDefault ? el("span", { class: "gb-proj-default", text: "默认" }) : null,
              ]),
              selected ? el("span", { class: "gb-chip-dot" }) : null,
            ]
          );
          item.addEventListener("click", () => {
            state.selectedProjectId = p.id;
            state.projectMenuOpen = false;
            state.riskConfirm = null;
            state.workspaceAddForm = null;
            state.removingProjectConfirmId = null;
            syncPolicySelection(true);
            renderAll();
            // 免会话编号模式下，底栏切换工作区同步更新后端默认工作区，避免界面显示与实际工具指向脱节
            if (!p.isDefault && isSessionTicketsDisabled(dash) && canSetDefaultWorkspace(dash)) {
              applyDefaultWorkspace(p, { closeMenu: true });
            }
          });

          const showExplicitSetDefault =
            !p.isDefault && !isSessionTicketsDisabled(dash) && canSetDefaultWorkspace(dash);

          if (!allowWorkspaceRemove && !showExplicitSetDefault) {
            menu.append(item);
          } else {
            const rowChildren = [item];
            if (showExplicitSetDefault) {
              const setDefBtn = el("button", {
                type: "button",
                class: "gb-proj-setdef-btn",
                "data-action": "set-workspace-default",
                "data-project-id": p.id,
                disabled: Boolean(state.settingDefaultProjectId),
                title: `将「${p.id}」设为新对话默认工作区`,
                text: state.settingDefaultProjectId === p.id ? "切换中…" : "设为默认",
              });
              setDefBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                applyDefaultWorkspace(p, { closeMenu: true });
              });
              rowChildren.push(setDefBtn);
            }
            if (allowWorkspaceRemove) {
              const delBtn = el(
                "button",
                {
                  type: "button",
                  class: "gb-proj-del-btn",
                  "data-action": "request-workspace-remove",
                  "data-project-id": p.id,
                  disabled: Boolean(state.removingProjectId),
                  title: `移除工作区「${p.id}」（仅从列表移除，不删本地目录）`,
                  "aria-label": `移除工作区 ${p.id}`,
                },
                [svgIcon("trash", 12)]
              );
              delBtn.addEventListener("click", (ev) => {
                ev.stopPropagation();
                state.removingProjectConfirmId = p.id;
                renderTop();
              });
              rowChildren.push(delBtn);
            }
            menu.append(el("div", { class: "gb-proj-row" }, rowChildren));
          }
        }
        if (allowWorkspaceAdd) {
          menu.append(el("div", { class: "gb-proj-sep", role: "separator" }));
          const addItem = el(
            "button",
            {
              type: "button",
              class: "gb-proj-item gb-proj-add",
              "data-action": "open-workspace-add",
            },
            [el("span", { text: "＋ 添加工作区" })]
          );
          addItem.addEventListener("click", () => openWorkspaceAddForm());
          menu.append(addItem);
        }
        wrap.append(menu);
      }
      titleWrap.append(wrap);
    } else if (isSettings && dash && dash.service?.state === "ready" && dash.projects.length === 0 && allowWorkspaceAdd && !state.workspaceAddForm) {
      const addTrigger = el(
        "button",
        {
          type: "button",
          class: "gb-proj-trigger",
          "data-accent": "cobalt",
          "data-action": "open-workspace-add",
          "aria-label": "添加工作区",
        },
        [el("span", { text: "＋ 添加工作区" })]
      );
      addTrigger.addEventListener("click", () => openWorkspaceAddForm());
      titleWrap.append(addTrigger);
    } else if (isSettings && state.selectedProjectId) {
      titleWrap.append(el("span", { class: "gb-chip", text: state.selectedProjectId }));
    }

    const headActions = [];
    if (isSettings && svcReady && !needsPair) {
      const recordsSwitchBtn = el(
        "button",
        {
          type: "button",
          class: "gb-mini-btn",
          "data-action": "open-records-drawer",
          title: "查看最近记录",
          "aria-label": "查看最近记录",
        },
        [svgIcon("clock", 14)]
      );
      recordsSwitchBtn.addEventListener("click", () => openOrToggleDrawer("records"));
      headActions.push(recordsSwitchBtn);
    }

    const closeBtn = el("button", { type: "button", class: "gb-mini-btn", title: "关闭 (Esc)", "aria-label": "关闭" }, [
      svgIcon("close", 14),
    ]);
    closeBtn.addEventListener("click", () => {
      closeDrawerWithSmoothIsland();
    });
    headActions.push(closeBtn);

    drawer.append(
      el("div", { class: "gb-drawer-head" }, [
        titleWrap,
        headActions.length > 1
          ? el("div", { style: "display:inline-flex;align-items:center;gap:4px;" }, headActions)
          : closeBtn,
      ])
    );
    const body = el("div", { class: "gb-drawer-body" });

    const renderSessionTicketsToggleRow = () => {
      const canToggleTickets =
        typeof transport.setSessionTicketsDisabled === "function" &&
        Boolean(
          dash?.capabilities?.preferencesToggle ||
          dash?.capabilities?.sessionTicketsToggle ||
          typeof dash?.preferences?.disableSessionTickets === "boolean"
        );
      if (!canToggleTickets) return null;
      const ticketsDisabled =
        typeof dash?.preferences?.disableSessionTickets === "boolean"
          ? dash.preferences.disableSessionTickets
          : !dash?.capabilities?.sessionTickets;
      const ticketsToggle = el("button", {
        type: "button",
        class: "gb-toggle-pill",
        role: "switch",
        "data-action": "toggle-disable-session-tickets",
        "aria-checked": String(ticketsDisabled),
        "aria-label": "免会话编号（关闭 GB-... 凭证填入）",
        disabled: state.sessionTicketsSaving,
      });
      ticketsToggle.addEventListener("click", async (event) => {
        if (event.isTrusted !== true || state.sessionTicketsSaving) return;
        const nextDisabled = !ticketsDisabled;
        state.sessionTicketsSaving = true;
        renderTop();
        try {
          const res = await transport.setSessionTicketsDisabled(nextDisabled);
          if (destroyed) return;
          if (res?.requiresRestart) {
            showToast(
              nextDisabled
                ? "已保存：免会话编号已开启，请重启本机服务后立即生效"
                : "已保存：已恢复会话编号校验，请重启本机服务后立即生效",
              "info"
            );
          } else {
            showToast(
              nextDisabled
                ? "已关闭会话编号（GB-...），无需再填入凭证（已持久保存）"
                : "已开启会话编号（GB-...）按对话隔离权限",
              "ok"
            );
          }
          await refreshAll(false, false);
        } catch (err) {
          if (!destroyed) showToast(err?.message || "保存会话编号设置失败", "error");
        } finally {
          if (!destroyed) {
            state.sessionTicketsSaving = false;
            renderAll();
          }
        }
      });
      return el("div", { class: "gb-switch-row", "data-on": String(ticketsDisabled) }, [
        el("div", { class: "gb-switch-left" }, [
          el("span", { class: "gb-icon-badge", "data-tone": ticketsDisabled ? "cobalt" : "neutral" }, [
            svgIcon("key", 13),
          ]),
          el("div", { class: "gb-switch-info" }, [
            el("div", { class: "gb-switch-title", text: "免会话编号（关闭 GB-... 凭证）" }),
            el("div", {
              style: "font-size:11px;color:var(--ink-muted);margin-top:2px;",
              text: "开启后不再要求在对话首句填入「会话编号：GB-...」，通过桌面快捷方式（cli app）或脚本启动均持久生效",
            }),
          ]),
        ]),
        ticketsToggle,
      ]);
    };

    if (isSetup || state.transportError) {
      body.append(renderSetupGuideContent());
    } else if (!dash) {
      body.append(el("div", { class: "gb-empty", text: "读取中…" }));
    } else if (isSettings) {
      renderSettingsDrawer({
        allowWorkspaceAdd, applyApproveMode, body, canRefreshTunnel, clampSoundVolume,
        currentChatSession, dash, defaultConnectorName, effectiveConnectorName, openWorkspaceAddForm,
        playApprovalChime, refreshAll, refreshBrowserCursorStatus, refreshCookieSyncStatus, renderAll,
        renderRepoUpdateBannerNode, renderRiskConfirmBox, renderSessionTicketsToggleRow,
        renderSetupGuideContent, renderTop, renderTri, renderVersionFooterNode, renderWorkspaceAddBox,
        runClearBrowserCookies, runRefreshTunnel, runSyncBrowserCookies, savePolicyObject,
        setApprovalPopup, setApprovalSound, setApprovalSoundVolume, setAutoRemention,
        setConnectorName, showApprovalPopup, showToast, state, submitSessionMode, syncPolicySelection,
        toggleBrowserCursorTrace, transport
      });
    } else if (isContext) {
      renderContextDrawer({
        body, closeDrawerWithSmoothIsland, dash, estimateGeminiContextMetrics,
        fillComposerWithBridgePrompt, formatTokensShort, injectMemoryInNewChat, loadMemoryVault,
        openOrToggleDrawer, refreshAll, renderAll, renderTop, setCtxLimitTokens, showToast, state,
        transport, triggerActivateConnector, isDestroyed: () => destroyed
      });
    } else if (isGuide) {
      renderGuideDrawer({
        body, fillComposerWithBridgePrompt, renderTop, state
      });
    } else if (isWorkspace) {
      renderWorkspaceDrawer({
        applyDefaultWorkspace, body, canAddWorkspace, canSetDefaultWorkspace,
        closeDrawerWithSmoothIsland, dash, fillComposerWithBridgePrompt, injectMemoryInNewChat,
        openWorkspaceAddForm, showToast, state, syncPolicySelection, transport
      });
    } else if (isSubagent) {
      renderSubagentDrawer({
        body, closeDrawerWithSmoothIsland, dash, fillComposerWithBridgePrompt, injectMemoryInNewChat,
        refreshSubagentQueue, renderTop, requestTaskMode, showToast, state, transport,
        updateSubagentOrchestrator
      });
    } else if (isMemory) {
      renderMemoryDrawer({
        body, fillComposerWithBridgePrompt, injectMemoryInNewChat, loadMemoryVault, refreshAll,
        renderTop, showToast, state, transport, isDestroyed: () => destroyed
      });
    } else if (isNotes) {
      renderNotesDrawer({
        body, currentChatSession, dash, renderTop, state, submitCancelNote, submitEnqueueNote,
        transport
      });
    } else {
      renderRecordsDrawer({body, state, records, submitStopCall});
    }

    drawer.append(body);
    return drawer;
  }

  function syncHijackedCards(cards) {
    const shouldHide = new Set();
    for (const c of cards) {
      const hostEl = c.hideEl || c.cardEl;
      if (hostEl && hostEl.isConnected && !state.revealedCardEls.has(hostEl)) {
        shouldHide.add(hostEl);
      }
    }
    for (const elNode of document.querySelectorAll('[data-gb-hijacked="1"]')) {
      if (!shouldHide.has(elNode)) {
        elNode.removeAttribute("data-gb-hijacked");
      }
    }
    for (const hostEl of shouldHide) {
      if (hostEl.getAttribute("data-gb-hijacked") !== "1" && hostEl.getAttribute("data-gb-hijacked") !== "clicking") {
        hostEl.setAttribute("data-gb-hijacked", "1");
      }
    }
  }

  function safeClickHiddenCardButton(card, targetBtn) {
    const hostEl = card.hideEl || card.cardEl;
    const wasHidden = Boolean(hostEl && hostEl.getAttribute("data-gb-hijacked") === "1");
    if (hostEl) {
      hostEl.setAttribute("data-gb-hijacked", "clicking");
    }
    targetBtn.click();
    if (hostEl) {
      setTimeout(() => {
        if (hostEl.getAttribute("data-gb-hijacked") === "clicking") {
          hostEl.removeAttribute("data-gb-hijacked");
          if (wasHidden) scanWebConsent();
        }
      }, 360);
    }
  }

  function actOnWebConsentCard(card, kind, event) {
    if (!event?.isTrusted || document.hidden || !document.hasFocus?.() ||
        !state.detectedConsentCards.includes(card)) return;
    if (!card) return;
    const targetBtn =
      kind === "once"
        ? card.buttons.onceEl || card.buttons.unspecifiedEl
        : kind === "persistent"
          ? card.buttons.persistentEl
          : card.buttons.denyEl;
    if (!targetBtn || !targetBtn.isConnected) {
      scanWebConsent();
      return;
    }
    const hostEl = card.hideEl || card.cardEl;
    state.handledCardEls.add(card.cardEl);
    if (hostEl) state.handledCardEls.add(hostEl);
    state.detectedConsentCards = state.detectedConsentCards.filter(
      (c) => c.cardEl !== card.cardEl && (c.hideEl || c.cardEl) !== hostEl
    );
    safeClickHiddenCardButton(card, targetBtn);
    syncHijackedCards(state.detectedConsentCards);
    renderTop();
    renderBottom();
    // 网页卡放行后，后端可能会在 0.5~1.3 秒内生成需要本机确认的二次审批卡，主动快刷衔接
    if (kind === "once" || kind === "persistent") {
      setTimeout(() => refreshAll(false, true), 450);
      setTimeout(() => refreshAll(false, true), 1300);
    }
  }

  function renderWebConsentCard() {
    const queue = state.detectedConsentCards;
    if (queue.length === 0 || state.webCardMinimized) {
      state.lastAnimatedWebFp = null;
      return null;
    }
    if (state.webConsentIndex >= queue.length) state.webConsentIndex = 0;
    const cardData = queue[state.webConsentIndex];
    const highRisk = Boolean(cardData.risky);
    const shouldAnimateEnter = state.lastAnimatedWebFp !== cardData.fingerprint;
    state.lastAnimatedWebFp = cardData.fingerprint;

    const durMs = 5600;
    const delayStr = `-${((performance.now() % durMs) / 1000).toFixed(3)}s`;
    const haloOrbit = el("div", { class: "gb-approval-orbit" });
    haloOrbit.style.animationDelay = delayStr;
    const ringOrbit = el("div", { class: "gb-approval-orbit" });
    ringOrbit.style.animationDelay = delayStr;

    const inner = el("div", { class: "gb-approval-body" });
    const card = el(
      "section",
      {
        class: "gb-approval",
        "data-risk": highRisk ? "high" : "normal",
        "data-status": "pending",
        "data-animate": String(shouldAnimateEnter),
        role: "region",
        "aria-label": `网页确认：${cardData.title}`,
      },
      [
        el("div", { class: "gb-approval-halo", "aria-hidden": "true" }, [haloOrbit]),
        el("div", { class: "gb-approval-ring", "aria-hidden": "true" }, [ringOrbit]),
        inner,
      ]
    );

    const headRight = el("div", { class: "gb-apr-right" }, [
      el("span", { class: "gb-chip", "data-tone": highRisk ? "danger" : "warn", text: "网页确认" }),
    ]);

    if (queue.length > 1) {
      const prevBtn = el("button", { type: "button", class: "gb-mini-btn", title: "上一条", "aria-label": "上一条" }, [
        svgIcon("chevLeft", 13),
      ]);
      prevBtn.addEventListener("click", () => {
        state.webConsentIndex = (state.webConsentIndex - 1 + queue.length) % queue.length;
        renderTop();
      });
      const nextBtn = el("button", { type: "button", class: "gb-mini-btn", title: "下一条", "aria-label": "下一条" }, [
        svgIcon("chevRight", 13),
      ]);
      nextBtn.addEventListener("click", () => {
        state.webConsentIndex = (state.webConsentIndex + 1) % queue.length;
        renderTop();
      });
      headRight.append(
        el("div", { class: "gb-pager" }, [
          prevBtn,
          el("span", { class: "gb-pager-num", text: `${state.webConsentIndex + 1}/${queue.length}` }),
          nextBtn,
        ])
      );
    }

    const collapseBtn = el("button", { type: "button", class: "gb-mini-btn", title: "收起", "aria-label": "收起" }, [
      svgIcon("minus", 14),
    ]);
    collapseBtn.addEventListener("click", () => {
      state.webCardMinimized = true;
      renderTop();
      renderBottom();
    });
    headRight.append(collapseBtn);

    inner.append(
      el("div", { class: "gb-apr-head" }, [
        el("div", { class: "gb-apr-title-wrap" }, [
          el("span", { class: "gb-icon-badge", "data-tone": highRisk ? "danger" : "cobalt" }, [
            svgIcon(highRisk ? "alert" : "cloud", 13),
          ]),
          el("h3", { class: "gb-apr-title", text: cardData.title }),
        ]),
        headRight,
      ])
    );

    const cmdBox = el("div", { class: "gb-cmd-box" });
    if (cardData.source) {
      cmdBox.append(el("div", { class: "gb-cmd-path", text: cardData.source }));
    }
    const subText =
      cardData.detailText ||
      "放行后由本机服务按规则执行或发起二次审批。";
    cmdBox.append(el("p", { class: "gb-cmd-impact", text: subText }));
    inner.append(cmdBox);

    const hostEl = cardData.hideEl || cardData.cardEl;
    const isRevealed = Boolean(hostEl && state.revealedCardEls.has(hostEl));
    const leftFoot = el("div", { class: "gb-apr-left" });
    const locateBtn = el("button", {
      type: "button",
      class: "gb-link-btn",
      text: isRevealed ? "隐藏原卡" : "显示原卡",
    });
    locateBtn.addEventListener("click", () => {
      if (!hostEl) return;
      if (state.revealedCardEls.has(hostEl)) {
        state.revealedCardEls.delete(hostEl);
        syncHijackedCards(state.detectedConsentCards);
      } else {
        state.revealedCardEls.add(hostEl);
        syncHijackedCards(state.detectedConsentCards);
        hostEl.scrollIntoView?.({ behavior: "smooth", block: "center" });
      }
      renderTop();
    });
    leftFoot.append(locateBtn);

    const actions = el("div", { class: "gb-apr-actions" });
    if (cardData.buttons.onceEl || cardData.buttons.unspecifiedEl) {
      const onceBtn = el("button", {
        type: "button",
        class: "gb-btn-primary",
        text: cardData.buttons.onceEl ? "允许一次" : "允许",
      });
      onceBtn.addEventListener("click", (event) => actOnWebConsentCard(cardData, "once", event));
      actions.append(onceBtn);
    }
    if (cardData.buttons.persistentEl) {
      const persistBtn = el("button", {
        type: "button",
        class: "gb-btn-tonal",
        text: "始终允许",
      });
      persistBtn.addEventListener("click", (event) => actOnWebConsentCard(cardData, "persistent", event));
      actions.append(persistBtn);
    }
    if (cardData.buttons.denyEl) {
      const denyBtn = el("button", {
        type: "button",
        class: "gb-btn-danger",
        text: "拒绝",
      });
      denyBtn.addEventListener("click", (event) => actOnWebConsentCard(cardData, "deny", event));
      actions.append(denyBtn);
    }

    inner.append(el("div", { class: "gb-apr-foot" }, [leftFoot, actions]));
    return card;
  }

  function renderConnectorPickerCard() {
    const picker = state.connectorPicker;
    if (!picker) return null;

    const closeBtn = el("button", { type: "button", class: "gb-mini-btn", title: "关闭 (Esc)", "aria-label": "关闭" }, [
      svgIcon("close", 14),
    ]);
    closeBtn.addEventListener("click", () => {
      state.connectorPicker = null;
      renderAll();
    });

    const card = el("div", { class: "gb-connector-picker", "data-card": "connector-picker" }, [
      el("div", { class: "gb-connector-picker-head" }, [
        el("span", { class: "gb-connector-picker-title" }, [
          svgIcon("plug", 14),
          el("span", {
            text: picker.candidates.length > 0 ? "选择要激活的 Gemini 连接" : "核对 Gemini 连接名称",
          }),
        ]),
        closeBtn,
      ]),
    ]);

    if (picker.error) {
      card.append(el("p", { class: "gb-connector-picker-sub", style: "color:var(--warn);", text: picker.error }));
    } else {
      card.append(
        el("p", {
          class: "gb-connector-picker-sub",
          text: "在 @ 菜单中发现了多个自定义连接，点选一次即可记住并在以后一键激活：",
        })
      );
    }

    if (picker.candidates.length > 0) {
      const chips = el("div", { class: "gb-connector-chips" });
      for (const name of picker.candidates) {
        const chipBtn = el("button", {
          type: "button",
          class: "gb-connector-chip",
          "data-connector-choice": name,
          text: name,
        });
        chipBtn.addEventListener("click", () => {
          setConnectorName(name);
          triggerActivateConnector(name);
        });
        chips.append(chipBtn);
      }
      card.append(chips);
    }

    const input = el("input", {
      type: "text",
      class: "gb-ws-input",
      value: picker.draft ?? effectiveConnectorName(),
      placeholder: `输入你在 Gemini 中起的名字（默认 ${defaultConnectorName}）`,
      "aria-label": "自定义连接名称",
      "data-field": "connector-picker-name",
    });
    input.addEventListener("input", () => {
      if (state.connectorPicker) state.connectorPicker.draft = input.value;
    });
    const applyCustom = () => {
      const next = normalizeConnectorName(input.value);
      setConnectorName(next);
      triggerActivateConnector(effectiveConnectorName());
    };
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        applyCustom();
      }
    });
    const confirmBtn = el("button", {
      type: "button",
      class: "gb-btn-primary",
      "data-action": "confirm-connector-name",
      text: "保存并激活",
    });
    confirmBtn.addEventListener("click", applyCustom);
    card.append(el("div", { class: "gb-connector-inline-form" }, [input, confirmBtn]));
    return card;
  }

  function isTypingInNoteInput() {
    const activeEl = topRoot.getRootNode?.()?.activeElement;
    return activeEl?.getAttribute?.("data-gb-note-input") === "1";
  }

  function renderTunnelAlertCard() {
    const alert = state.tunnelAlert;
    if (!alert) return null;
    const actions = [];
    if (alert.isTailscale && canRefreshTunnel()) {
      const btn = el("button", {
        type: "button",
        class: "gb-btn-primary",
        "data-action": "tunnel-refresh",
        disabled: state.tunnelRefreshing,
        text: state.tunnelRefreshing ? "正在重连 Tailscale 隧道…" : "一键重连 Tailscale 隧道",
      });
      btn.addEventListener("click", () => runRefreshTunnel());
      actions.push(btn);
    }
    if (alert.isTailscale) {
      const copyBtn = el("button", {
        type: "button",
        class: "gb-btn-ghost",
        "data-action": "tunnel-copy-cmd",
        text: "复制修复命令",
      });
      copyBtn.addEventListener("click", () => {
        const cmd = buildTunnelFixCommand();
        navigator.clipboard?.writeText?.(cmd).catch(() => {});
        showToast("已复制 Tailscale 重连命令", "info");
      });
      actions.push(copyBtn);
    }
    const dismissBtn = el("button", {
      type: "button",
      class: "gb-btn-ghost",
      "data-action": "tunnel-dismiss",
      disabled: state.tunnelRefreshing,
      text: "知道了",
    });
    dismissBtn.addEventListener("click", () => {
      state.dismissedTunnelAlertKeys.add(alert.key);
      state.tunnelAlert = null;
      renderTop();
    });
    actions.push(dismissBtn);

    const card = el("div", { class: "gb-tunnel-alert", role: "status", "data-tunnel-alert": alert.kind }, [
      el("div", { class: "gb-tunnel-alert-head" }, [
        el("div", { class: "gb-tunnel-alert-title" }, [
          el("span", { class: "gb-icon-badge", "data-tone": "warn" }, [svgIcon("alert", 13)]),
          el("span", { text: alert.title }),
        ]),
      ]),
      el("div", { class: "gb-tunnel-alert-desc", text: alert.detail }),
      ...(alert.error ? [el("div", { class: "gb-tunnel-alert-err", text: alert.error })] : []),
      el("div", { class: "gb-tunnel-alert-actions" }, actions),
    ]);
    return card;
  }

  function renderTop() {
    const activeEl = topRoot.getRootNode?.()?.activeElement;
    const keepNoteFocus = activeEl?.getAttribute?.("data-gb-note-input") === "1";
    const activeDataField = !keepNoteFocus ? activeEl?.getAttribute?.("data-field") : "";
    const keepFieldSelector = keepNoteFocus
      ? '[data-gb-note-input="1"]'
      : activeDataField && /^[a-zA-Z0-9_-]+$/.test(activeDataField)
        ? `[data-field="${activeDataField}"]`
        : "";
    const selStart = keepFieldSelector ? activeEl.selectionStart : null;
    const selEnd = keepFieldSelector ? activeEl.selectionEnd : null;
    const prevDrawerBody = topRoot.querySelector?.(".gb-drawer-body");
    const prevDrawerScrollTop = prevDrawerBody ? Number(prevDrawerBody.scrollTop || 0) : 0;

    const stack = el("div", { class: "gb-stack" });
    if (state.toast) {
      stack.append(el("div", { class: "gb-toast", "data-tone": state.toast.tone, text: state.toast.text }));
    }
    const pickerNode = renderConnectorPickerCard();
    if (pickerNode) stack.append(pickerNode);
    const drawerNode = renderDrawer();
    if (drawerNode) stack.append(drawerNode);
    const approvalNode = renderApprovalCard();
    if (approvalNode) {
      stack.append(approvalNode);
    } else {
      const webNode = renderWebConsentCard();
      if (webNode) {
        stack.append(webNode);
      } else {
        const tunnelNode = renderTunnelAlertCard();
        if (tunnelNode) stack.append(tunnelNode);
      }
    }

    // 用户正在插话输入框打字或使用输入法组词时，若无审批/提示/弹窗抢占，原地仅刷新插话列表而不销毁 textarea
    if (
      keepNoteFocus &&
      state.drawerTab === "notes" &&
      !state.noteSubmitting &&
      !state.toast &&
      !pickerNode &&
      !approvalNode &&
      !stack.querySelector(".gb-web-card")
    ) {
      const curWrap = topRoot.querySelector(".gb-notes-wrap");
      const nextWrap = stack.querySelector(".gb-notes-wrap");
      if (curWrap && nextWrap) {
        const curList = curWrap.querySelector(".gb-notes-list, .gb-empty");
        const nextList = nextWrap.querySelector(".gb-notes-list, .gb-empty");
        if (curList && nextList) {
          curList.replaceWith(nextList);
        } else if (!curList && nextList) {
          curWrap.append(nextList);
        }
        syncChatBottomClearance();
        return;
      }
    }

    topRoot.replaceChildren(stack);
    if (prevDrawerScrollTop > 0) {
      const nextDrawerBody = topRoot.querySelector?.(".gb-drawer-body");
      if (nextDrawerBody) {
        nextDrawerBody.scrollTop = prevDrawerScrollTop;
      }
    }
    if (keepFieldSelector) {
      const nextInput = topRoot.querySelector(keepFieldSelector);
      if (nextInput && !nextInput.disabled) {
        try {
          nextInput.focus?.({ preventScroll: true });
        } catch {
          nextInput.focus?.();
        }
        if (selStart !== null && selEnd !== null && typeof nextInput.setSelectionRange === "function") {
          try {
            nextInput.setSelectionRange(selStart, selEnd);
          } catch {}
        }
      }
    }
    syncChatBottomClearance();
  }

  function formatLiveCallLabel(action, summary = "") {
    const base = action ? formatAction(action) : "MCP 调用中";
    const clean = String(summary || "").replace(/\s+/g, " ").trim();
    if (!clean) return base;
    if (clean === base || clean === action) return base;
    if (action && clean.startsWith(`${action} · `)) {
      const tail = clean.slice(action.length + 3).trim();
      return tail ? `${base} · ${tail}` : base;
    }
    if (clean.startsWith(`${base} · `)) return clean;
    return `${base} · ${clean}`;
  }

  const RECENT_CALL_FADE_MS = 1200;

  function isCurrentSessionItem(item) {
    return !item?.sessionPath || item.sessionPath === (location.pathname || "/");
  }

  function getLegacyRunningApproval() {
    // 新版以 activeCalls 为准；全局审批队列可能没有会话路径。
    if (Array.isArray(state.dashboard?.activeCalls)) return null;
    return state.approvals.find((item) => item.status === "running" && isCurrentSessionItem(item));
  }

  function triggerRecentMcpGlow(action, risk = "normal", durationMs = 4800, summary = "", sessionPath = null) {
    const now = Date.now();
    const fadeMs = Math.min(RECENT_CALL_FADE_MS, Math.max(400, Math.floor(durationMs * 0.35)));
    const fadeAt = now + Math.max(800, durationMs - fadeMs);
    const until = fadeAt + fadeMs;
    state.recentMcpCall = {
      action,
      risk,
      summary: String(summary || "").trim(),
      sessionPath,
      fadeAt,
      fadeMs,
      until,
    };
    clearTimeout(recentCallFadeTimer);
    clearTimeout(recentCallTimer);
    recentCallFadeTimer = setTimeout(() => {
      if (state.recentMcpCall && Date.now() >= state.recentMcpCall.fadeAt && Date.now() < state.recentMcpCall.until) {
        renderBottom();
      }
    }, Math.max(0, fadeAt - now) + 20);
    recentCallTimer = setTimeout(() => {
      if (state.recentMcpCall && Date.now() >= state.recentMcpCall.until) {
        state.recentMcpCall = null;
        renderBottom();
      }
    }, Math.max(0, until - now) + 60);
  }

  function isGeminiGenerating(doc) {
    return isGeminiGeneratingInDoc(doc);
  }

  function scanDomMcpActivity() {
    if (transport.mode !== "extension") return false;
    const generating = isGeminiGenerating(document);
    let calling = false;
    if (generating) {
      const responses = document.querySelectorAll("model-response");
      const lastResp = responses[responses.length - 1];
      if (lastResp) {
        const keywords = ["gemini bridge"];
        for (const conn of state.dashboard?.connections ?? []) {
          const lbl = (conn?.label || "").trim().toLowerCase();
          if (lbl.length >= 3 && !keywords.includes(lbl)) keywords.push(lbl);
        }
        const spinners = lastResp.querySelectorAll(
          'remy-tool-call, [class*="tool-call"], [class*="extension-call"], mat-progress-spinner, mat-progress-bar, [role="progressbar"]'
        );
        for (const sp of spinners) {
          if (topHost.contains(sp) || bottomHost.contains(sp)) continue;
          const r = sp.getBoundingClientRect();
          if (!isVisibleRect(r, 8, 8)) continue;
          if (sp.tagName.toLowerCase().startsWith("remy-")) {
            calling = true;
            break;
          }
          let cur = sp;
          for (let d = 0; d < 4 && cur && cur !== lastResp; d++) {
            const txt = (cur.textContent || "").trim().toLowerCase();
            if (txt.length > 0 && txt.length <= 280 && keywords.some((k) => txt.includes(k))) {
              calling = true;
              break;
            }
            cur = cur.parentElement;
          }
          if (calling) break;
        }
      }
    }
    if (calling !== state.domMcpCalling) {
      state.domMcpCalling = calling;
      renderBottom();
    }
    if (generating || calling) {
      armToolLimitForActiveTurn();
    }
    return generating || calling;
  }

  function getActiveMcpSignal() {
    const dash = state.dashboard;
    // 1) 后端若直接上报正在进行中的调用列表（向前兼容）
    const activeCalls = Array.isArray(dash?.activeCalls)
      ? dash.activeCalls.filter((call) => call && isCurrentSessionItem(call))
      : [];
    if (activeCalls.length > 0) {
      const stoppable = activeCalls.find((call) => call.stoppable && call.id);
      const first = stoppable || activeCalls[0];
      const act = first?.action || first?.tool || "";
      return {
        active: true,
        mode: "running",
        risk: isHighRiskItem({ action: act, risk: first?.risk }) ? "high" : "normal",
        label: formatLiveCallLabel(act, first?.summary || first?.command || ""),
        stopCallId: stoppable ? stoppable.id : null,
      };
    }

    // 2) 本机审批队列中正在执行
    const runningApp = getLegacyRunningApproval();
    if (runningApp) {
      const appDetail =
        runningApp.command ||
        (Array.isArray(runningApp.targets) && runningApp.targets[0] ? String(runningApp.targets[0]) : "");
      return {
        active: true,
        mode: "running",
        risk: isHighRiskItem(runningApp) ? "high" : "normal",
        label: formatLiveCallLabel(runningApp.action, appDetail),
      };
    }

    // 3) 网页 DOM 检测到当前回答正在调我方 MCP 工具
    if (state.domMcpCalling) {
      return {
        active: true,
        mode: "running",
        risk: "normal",
        label: "MCP 调用中",
      };
    }

    // 4) 待确认的本机审批或网页确认卡（与上方确认卡片同步转速和相位）
    const pendingApp = state.approvals.find((a) => a.status === "pending");
    if (pendingApp) {
      return {
        active: true,
        mode: "pending",
        risk: isHighRiskItem(pendingApp) ? "high" : "normal",
        label: null,
      };
    }
    if (state.detectedConsentCards.length > 0) {
      const hasRisky = state.detectedConsentCards.some((c) => c.risky);
      return {
        active: true,
        mode: "pending",
        risk: hasRisky ? "high" : "normal",
        label: null,
      };
    }

    // 5) 自动放行的近期 MCP 调用余韵脉冲（保持数秒后平滑渐隐消失）
    if (state.recentMcpCall && isCurrentSessionItem(state.recentMcpCall) && Date.now() < state.recentMcpCall.until) {
      const now = Date.now();
      const fading = Number.isFinite(state.recentMcpCall.fadeAt) && now >= state.recentMcpCall.fadeAt;
      const fadeElapsedMs = fading ? Math.max(0, now - state.recentMcpCall.fadeAt) : 0;
      return {
        active: true,
        mode: "running",
        risk: state.recentMcpCall.risk || "normal",
        label: formatLiveCallLabel(state.recentMcpCall.action, state.recentMcpCall.summary),
        fading,
        fadeElapsedMs,
      };
    }
    const latestAct = state.activities[0];
    if (!Array.isArray(dash?.activeCalls) && latestAct?.status === "running" && isCurrentSessionItem(latestAct)) {
      const ageMs = latestAct.createdAt ? Date.now() - Date.parse(latestAct.createdAt) : 0;
      if (!Number.isFinite(ageMs) || ageMs < 5 * 60 * 1000) {
        return {
          active: true,
          mode: "running",
          risk: isHighRiskItem(latestAct) ? "high" : "normal",
          label: formatLiveCallLabel(latestAct.action, latestAct.summary),
        };
      }
    }

    // 6) 当前会话或输入框处于「已激活」状态：外圈流光持续轻柔流转（未激活则不转；真正调用工具时上方分支自动加速）
    if (isConnectorActiveNow()) {
      return {
        active: true,
        mode: "pending",
        risk: "normal",
        label: null,
        passiveGlow: true,
      };
    }

    return { active: false, mode: "idle", risk: "normal", label: null };
  }

  const { renderBottom, cancelGlow } = createIslandBar({
    state, transport, bottomRoot, particleLayer, shuttleState, setTimeout, clearTimeout,
    isIsland: () => !cachedFound?.explicit && lastIsHomeMode,
    cancelHover: () => clearTimeout(islandHoverTimer),
    activeApprovals, getActiveMcpSignal, canAddWorkspace, currentChatSession, effectiveConnectorName,
    estimateGeminiContextMetrics, fillCurrentChatTicket, formatTokensShort, isConnectorActiveNow,
    openOrToggleDrawer, refreshSubagentQueue, renderAll, renderTop, setIslandExpanded, showToast,
    submitStopCall, syncAnchors, syncNoteCountDisplay, triggerActivateConnector, triggerDeactivateConnector,
  });

  function renderAll() {
    syncAnchors();
    renderTop();
    renderBottom();
  }

  function scanWebConsent(candidates = null) {
    const cards = scanGeminiConsentCards(document, topHost, candidates).filter((c) => !bottomHost.contains(c.cardEl));

    // 仅处理属于当前已配置 Bridge 连接的网页确认卡，以及严格指向本机 Bridge origin 的中转命令卡；其他云端应用与陌生命令保留原生确认
    const allowedConsentSources = [effectiveConnectorName()];
    const bridgeOrigin = state.dashboard?.service?.origin || "";
    const now = Date.now();
    const remaining = [];
    const prevSig = state.detectedConsentCards.map((c) => c.fingerprint).join("|");
    const prevCount = state.detectedConsentCards.length;
    for (const card of cards) {
      if (!isBridgeConsentCard(card, allowedConsentSources, { bridgeOrigin })) continue;
      const hostEl = card.hideEl || card.cardEl;
      if (state.handledCardEls.has(card.cardEl) || (hostEl && state.handledCardEls.has(hostEl))) continue;
      remaining.push(card);
    }
    const nextSig = remaining.map((c) => c.fingerprint).join("|");
    state.detectedConsentCards = remaining;
    syncHijackedCards(remaining);
    if (remaining.length > prevCount) state.webCardMinimized = false;
    for (const [fp, ts] of seenAlertWebConsentFps.entries()) {
      if (now - ts > 15000) seenAlertWebConsentFps.delete(fp);
    }
    const newlyAlertableCards = [];
    for (const card of remaining) {
      const hostEl = card.hideEl || card.cardEl;
      const seenEl = seenAlertWebConsentEls.has(card.cardEl) || (hostEl && seenAlertWebConsentEls.has(hostEl));
      const seenFp = seenAlertWebConsentFps.has(card.fingerprint);
      if (!seenEl && !seenFp) newlyAlertableCards.push(card);
      seenAlertWebConsentEls.add(card.cardEl);
      if (hostEl) seenAlertWebConsentEls.add(hostEl);
      seenAlertWebConsentFps.set(card.fingerprint, now);
    }
    if (!webConsentAlertSeeded) {
      webConsentAlertSeeded = true;
    } else if (newlyAlertableCards.length > 0) {
      armToolLimitForActiveTurn();
      const hasRisky = newlyAlertableCards.some((c) => Boolean(c.risky));
      const firstCard = newlyAlertableCards[0];
      const dedupKey = `web:${firstCard.fingerprint}`;
      const detail = firstCard.summary || firstCard.action || firstCard.appName || "Gemini 网页端请求确认工具调用";
      const popupTriggered = showApprovalPopup({
        level: hasRisky ? "high" : "normal",
        title: hasRisky ? "高危网页操作等待确认" : "Gemini 网页端等待授权",
        detail: newlyAlertableCards.length > 1 ? `${detail}（共 ${newlyAlertableCards.length} 项待确认）` : detail,
        sound: state.approvalSound,
        dedupKey,
      });
      // 若桌面弹窗已连带播放本机原生提示音，则不再重复播放避免重音；否则照常播放提示音
      if (!popupTriggered || typeof transport.playNativeSound !== "function") {
        playApprovalChime(hasRisky ? "high" : "normal", { dedupKey });
      }
    }
    clearApprovalPopupIfIdle();
    if (nextSig !== prevSig) {
      renderTop();
      renderBottom();
    }
  }

  let pathRevealToastEl = null;
  let pathRevealToastTimer = null;

  function canRevealPath() {
    const dash = state.dashboard;
    return Boolean(dash?.capabilities?.pathReveal) && typeof transport.revealPath === "function";
  }

  function canAttachPath() {
    const dash = state.dashboard;
    return Boolean(dash?.capabilities?.pathAttach) && typeof transport.readAttachment === "function";
  }

  const ATTACHABLE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg|pdf|txt|md|csv|json|docx|xlsx|pptx)$/i;
  function isAttachableLocalPath(targetPath) {
    return ATTACHABLE_EXT_RE.test(String(targetPath || "").trim());
  }

  function clearPathRevealToast() {
    clearTimeout(pathRevealToastTimer);
    pathRevealToastTimer = null;
    pathRevealToastEl?.remove?.();
    pathRevealToastEl = null;
  }

  function showPathRevealToast(anchorEl, message, tone = "info") {
    clearPathRevealToast();
    if (!message || !document.body) return;
    const toast = document.createElement("div");
    toast.className = "gb-path-reveal-toast";
    toast.setAttribute("data-gb-path-toast", "1");
    toast.setAttribute("data-tone", tone);
    toast.setAttribute("role", "status");
    toast.textContent = message;
    const rect = anchorEl?.getBoundingClientRect?.();
    if (rect && rect.width > 0 && rect.height > 0) {
      const vw = window.innerWidth || 1280;
      const left = Math.max(12, Math.min(vw - 352, rect.left));
      const top = rect.top > 48 ? rect.top - 38 : rect.bottom + 8;
      toast.style.left = `${Math.round(left)}px`;
      toast.style.top = `${Math.round(top)}px`;
    } else {
      toast.style.right = "16px";
      toast.style.bottom = "16px";
    }
    document.body.append(toast);
    pathRevealToastEl = toast;
    pathRevealToastTimer = setTimeout(() => clearPathRevealToast(), tone === "error" ? 3200 : 1800);
  }

  function clearRevealablePathButtons() {
    clearPathRevealToast();
    for (const btn of document.querySelectorAll('[data-gb-path-reveal="1"], [data-gb-path-attach="1"]')) {
      btn.remove();
    }
  }

  function setPathBtnVisual(btn, visual, idleIcon = "folder") {
    btn.setAttribute("data-state", visual);
    const iconName = visual === "ok" ? "check" : visual === "error" ? "alert" : idleIcon;
    btn.replaceChildren(svgIcon(iconName, 12));
  }

  function setRevealButtonVisual(btn, visual) {
    setPathBtnVisual(btn, visual, "folder");
  }

  async function attachLocalFileToComposer(fileData) {
    const pillEl = cachedFound?.pill || findComposerPill(document)?.pill || null;
    const editor = findComposerEditor(document, pillEl);
    if (!editor) {
      throw new Error("未找到 Gemini 输入框，请先切到对话页面后再试。");
    }
    const FileCtor = globalThis.File;
    const DTCtor = globalThis.DataTransfer;
    if (typeof FileCtor !== "function" || typeof DTCtor !== "function") {
      throw new Error("当前浏览器环境不支持本地附件模拟粘贴。");
    }
    const file = new FileCtor([fileData.bytes], fileData.fileName || "attachment.png", {
      type: fileData.mimeType || "application/octet-stream",
    });
    const dt = new DTCtor();
    dt.items.add(file);

    editor.focus?.();
    let handled = false;
    if (typeof globalThis.ClipboardEvent === "function") {
      try {
        const pasteEv = new globalThis.ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        });
        if (!pasteEv.clipboardData && dt) {
          try {
            Object.defineProperty(pasteEv, "clipboardData", { value: dt });
          } catch {}
        }
        handled = editor.dispatchEvent(pasteEv) === false;
      } catch {
        handled = false;
      }
    }
    if (!handled && typeof globalThis.DragEvent === "function") {
      try {
        const dropTarget = pillEl || editor;
        const dropEv = new globalThis.DragEvent("drop", {
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        });
        handled = dropTarget.dispatchEvent(dropEv) === false;
      } catch {
        handled = false;
      }
    }
    if (!handled) {
      const fileInput =
        pillEl?.querySelector?.('input[type="file"]') ||
        pillEl?.parentElement?.querySelector?.('input[type="file"]') ||
        document.querySelector('input[type="file"]');
      if (fileInput) {
        try {
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event("change", { bubbles: true }));
          handled = true;
        } catch {}
      }
    }
    return { handled, fileName: file.name };
  }

  function createPathAttachButton(targetPath) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "gb-path-reveal-btn";
    btn.setAttribute("data-gb-path-attach", "1");
    btn.setAttribute("data-gb-path", targetPath);
    btn.setAttribute("data-state", "idle");
    btn.setAttribute("title", `直接附带进 Gemini 输入框（Nano Banana 生图/读文档免手动拖拽）：${targetPath}`);
    btn.setAttribute("aria-label", `附带进输入框 ${targetPath}`);
    btn.append(svgIcon("paperclip", 12));

    let resetTimer = null;
    btn.addEventListener("click", async (event) => {
      if (transport.mode === "extension" && event && event.isTrusted !== true) {
        return;
      }
      event?.preventDefault?.();
      event?.stopPropagation?.();
      if (btn.getAttribute("data-state") === "busy") return;
      if (!canAttachPath()) return;
      clearTimeout(resetTimer);
      btn.setAttribute("data-state", "busy");
      const currentPath = btn.getAttribute("data-gb-path") || targetPath;
      try {
        const fileData = await transport.readAttachment(currentPath, state.selectedProjectId || null);
        await attachLocalFileToComposer(fileData);
        setPathBtnVisual(btn, "ok", "paperclip");
        btn.setAttribute("title", `已附带进输入框：${fileData.fileName}`);
        showPathRevealToast(btn, `已将「${fileData.fileName}」附带进输入框，检查后发送即可`, "info");
        resetTimer = setTimeout(() => {
          setPathBtnVisual(btn, "idle", "paperclip");
          btn.setAttribute("title", `直接附带进 Gemini 输入框（Nano Banana 生图/读文档免手动拖拽）：${currentPath}`);
        }, 1800);
      } catch (err) {
        const msg = err?.message || "无法将该文件附带进输入框。";
        setPathBtnVisual(btn, "error", "paperclip");
        btn.setAttribute("title", msg);
        showPathRevealToast(btn, msg, "error");
        resetTimer = setTimeout(() => {
          setPathBtnVisual(btn, "idle", "paperclip");
          btn.setAttribute("title", `直接附带进 Gemini 输入框（Nano Banana 生图/读文档免手动拖拽）：${currentPath}`);
        }, 2800);
      }
    });
    return btn;
  }

  function createPathRevealButton(targetPath) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "gb-path-reveal-btn";
    btn.setAttribute("data-gb-path-reveal", "1");
    btn.setAttribute("data-gb-path", targetPath);
    btn.setAttribute("data-state", "idle");
    btn.setAttribute("title", `在文件管理器中显示：${targetPath}`);
    btn.setAttribute("aria-label", `在文件管理器中显示 ${targetPath}`);
    btn.append(svgIcon("folder", 12));

    let resetTimer = null;
    btn.addEventListener("click", async (event) => {
      // 防御网页恶意脚本伪造点击：真实扩展环境下仅响应用户真实点击
      if (transport.mode === "extension" && event && event.isTrusted !== true) {
        return;
      }
      event?.preventDefault?.();
      event?.stopPropagation?.();
      if (btn.getAttribute("data-state") === "busy") return;
      if (!canRevealPath()) return;
      clearTimeout(resetTimer);
      btn.setAttribute("data-state", "busy");
      const currentPath = btn.getAttribute("data-gb-path") || targetPath;
      try {
        await transport.revealPath(currentPath, state.selectedProjectId || null);
        setRevealButtonVisual(btn, "ok");
        btn.setAttribute("title", `已在文件管理器中定位：${currentPath}`);
        resetTimer = setTimeout(() => {
          setRevealButtonVisual(btn, "idle");
          btn.setAttribute("title", `在文件管理器中显示：${currentPath}`);
        }, 1500);
      } catch (err) {
        const msg = err?.message || "无法在文件管理器中打开该路径。";
        setRevealButtonVisual(btn, "error");
        btn.setAttribute("title", msg);
        showPathRevealToast(btn, msg, "error");
        resetTimer = setTimeout(() => {
          setRevealButtonVisual(btn, "idle");
          btn.setAttribute("title", `在文件管理器中显示：${currentPath}`);
        }, 2800);
      }
    });
    return btn;
  }

  const revealScanCache = new WeakMap();

  function scanRevealablePaths() {
    const allowReveal = canRevealPath();
    const allowAttach = canAttachPath();
    if (!allowReveal && !allowAttach) {
      clearRevealablePathButtons();
      return;
    }
    const projects = state.dashboard?.projects ?? [];
    const hasWorkspace = projects.length > 0;
    const projectsKey = `${projects.map((p) => `${p?.id || ""}:${p?.path || ""}`).join("|")}|R:${allowReveal ? 1 : 0}|A:${allowAttach ? 1 : 0}`;
    const blockParentDirs = new Map();
    const codes = document.querySelectorAll("code");
    for (const codeEl of codes) {
      if (!codeEl || !codeEl.parentElement) continue;
      if (topHost.contains(codeEl) || bottomHost.contains(codeEl)) continue;
      let cursorSib = codeEl.nextSibling;
      let existingReveal = null;
      let existingAttach = null;
      while (cursorSib && cursorSib.nodeType === 1) {
        if (cursorSib.getAttribute?.("data-gb-path-reveal") === "1" && !existingReveal) {
          existingReveal = cursorSib;
          cursorSib = cursorSib.nextSibling;
          continue;
        }
        if (cursorSib.getAttribute?.("data-gb-path-attach") === "1" && !existingAttach) {
          existingAttach = cursorSib;
          cursorSib = cursorSib.nextSibling;
          continue;
        }
        break;
      }
      const hasBtn = Boolean(existingReveal || existingAttach);
      const rawText = codeEl.textContent || "";

      const cached = revealScanCache.get(codeEl);
      if (cached && cached.projectsKey === projectsKey && cached.rawText === rawText && cached.hasBtn === hasBtn) {
        if (cached.insideExcluded) continue;
        const curParentDir = cached.blockEl ? blockParentDirs.get(cached.blockEl) || "" : "";
        if (cached.parentDir === curParentDir) {
          if (cached.blockEl && cached.nextDir) blockParentDirs.set(cached.blockEl, cached.nextDir);
          continue;
        }
      }

      const insideModelReply = isCodeInModelReply(codeEl);
      const insideExcluded =
        !insideModelReply ||
        Boolean(
          codeEl.closest?.(
            'pre, a, button, textarea, input, [contenteditable="true"], [contenteditable=""], [data-gb-hijacked], remy-confirmation-card, remy-confirmation-card-v2, [data-preview-consent-card]'
          )
        );
      const blockEl = insideExcluded
        ? null
        : codeEl.closest?.("li, p, td, th, blockquote, h1, h2, h3, h4, h5, h6") || codeEl.parentElement;
      const parentDir = blockEl ? blockParentDirs.get(blockEl) || "" : "";
      const resolvedPath = insideExcluded
        ? null
        : extractRevealableLocalPath(rawText, { projects, hasWorkspace, parentDir });

      if (!resolvedPath) {
        existingReveal?.remove?.();
        existingAttach?.remove?.();
        revealScanCache.set(codeEl, {
          projectsKey,
          rawText,
          insideExcluded,
          blockEl,
          parentDir,
          nextDir: "",
          hasBtn: false,
        });
        continue;
      }
      const nextDir = blockEl ? extractRevealParentDir(resolvedPath) || "" : "";
      if (blockEl && nextDir) {
        blockParentDirs.set(blockEl, nextDir);
      }
      const wantReveal = allowReveal;
      const wantAttach = allowAttach && isAttachableLocalPath(resolvedPath);

      if (wantReveal) {
        if (existingReveal) {
          if (existingReveal.getAttribute("data-gb-path") !== resolvedPath) {
            existingReveal.setAttribute("data-gb-path", resolvedPath);
            existingReveal.setAttribute("title", `在文件管理器中显示：${resolvedPath}`);
            existingReveal.setAttribute("aria-label", `在文件管理器中显示 ${resolvedPath}`);
          }
        } else {
          existingReveal = createPathRevealButton(resolvedPath);
          codeEl.parentElement.insertBefore(existingReveal, codeEl.nextSibling);
        }
      } else {
        existingReveal?.remove?.();
        existingReveal = null;
      }

      if (wantAttach) {
        if (existingAttach) {
          if (existingAttach.getAttribute("data-gb-path") !== resolvedPath) {
            existingAttach.setAttribute("data-gb-path", resolvedPath);
            existingAttach.setAttribute("title", `直接附带进 Gemini 输入框（Nano Banana 生图/读文档免手动拖拽）：${resolvedPath}`);
            existingAttach.setAttribute("aria-label", `附带进输入框 ${resolvedPath}`);
          }
        } else {
          existingAttach = createPathAttachButton(resolvedPath);
          const anchorAfter = existingReveal || codeEl;
          codeEl.parentElement.insertBefore(existingAttach, anchorAfter.nextSibling);
        }
      } else {
        existingAttach?.remove?.();
        existingAttach = null;
      }

      revealScanCache.set(codeEl, {
        projectsKey,
        rawText,
        insideExcluded: false,
        blockEl,
        parentDir,
        nextDir,
        hasBtn: Boolean(existingReveal || existingAttach),
      });
    }
  }

  function ensureRunningPoll() {
    const hasRunning = Boolean(getLegacyRunningApproval());
    if (hasRunning && !pollTimer) {
      pollTimer = setInterval(async () => {
        await refreshAll(false, true);
        if (!getLegacyRunningApproval()) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }, 1200);
    } else if (!hasRunning && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function refreshAll(resetDraft = false, silent = false) {
    if (state.loading && silent) return;
    const generation = ++refreshGeneration;
    state.loading = true;
    try {
      const dash = await transport.getDashboard();
      if (destroyed || generation !== refreshGeneration) return;
      const oldDefault = state.dashboard?.projects?.find((project) => project.isDefault)?.id;
      const nextDefault = dash?.projects?.find((project) => project.isDefault)?.id;
      if (nextDefault && oldDefault && oldDefault !== nextDefault && !state.policyDirty &&
          (state.selectedProjectId === oldDefault || isSessionTicketsDisabled(dash))) {
        state.selectedProjectId = nextDefault;
      }
      const prev = state.dashboard?.stateRevision || {};
      const rev = dash?.stateRevision || {};
      state.dashboard = dash;
      if (rev.queue !== prev.queue || rev.settings !== prev.settings) refreshSubagentQueue();
      if (rev.cursor !== prev.cursor) refreshBrowserCursorStatus();
      if (rev.cookies !== prev.cookies) refreshCookieSyncStatus();
      state.transportError = null;

      const hasDashSummary =
        Object.prototype.hasOwnProperty.call(dash ?? {}, "lastToolCall") ||
        Array.isArray(dash?.activeCalls);
      const needApprovals =
        !silent ||
        (dash?.pendingCount ?? 0) > 0 ||
        state.approvals.some((a) => a.status === "pending" || a.status === "running");
      const path = location.pathname || "/";
      const since = ensureChatStartedAt(path);
      const context = Number.isInteger(dash?.activitySeq) && CHAT_CONTEXT_PATH_RE.test(path)
        ? { chatPath: path, since } : null;
      const revision = dash?.activitySeq ?? dash?.lastToolCall?.id ?? "";
      const key = JSON.stringify([path, since, revision, dash?.lastToolCall?.sessionPath]);
      const needActivity = !silent || !hasDashSummary || key !== activityKey ||
        (dash?.activitySeq == null && state.drawerTab === "records");

      const [appRes, actRes] = await Promise.all([
        needApprovals ? transport.listApprovals().catch(() => ({ items: [] })) : Promise.resolve(null),
        needActivity ? transport.listActivity(null, context).catch(() => null) : Promise.resolve(null),
      ]);
      if (destroyed || generation !== refreshGeneration) return;
      const prevPending = activeApprovals().length;
      if (appRes) {
        state.approvals = appRes.items ?? [];
      } else if ((dash?.pendingCount ?? 0) === 0) {
        state.approvals = [];
      }
      if (seenAlertApprovalIds.size > 512) {
        for (const id of seenAlertApprovalIds) {
          if (seenAlertApprovalIds.size <= 256) break;
          seenAlertApprovalIds.delete(id);
        }
      }
      if (activeApprovals().length > prevPending) state.cardMinimized = false;
      if (!approvalsAlertSeeded) {
        for (const a of state.approvals) {
          if (a?.id) seenAlertApprovalIds.add(a.id);
        }
        approvalsAlertSeeded = true;
      } else {
        const newlyPending = [];
        for (const a of state.approvals) {
          if (!a?.id) continue;
          const isNew = !seenAlertApprovalIds.has(a.id);
          seenAlertApprovalIds.add(a.id);
          if (isNew && a.status === "pending") newlyPending.push(a);
        }
        if (newlyPending.length > 0) {
          armToolLimitForActiveTurn();
          const hasHigh = newlyPending.some((a) => isHighRiskItem(a));
          const firstItem = newlyPending[0];
          const dedupKey = `app:${firstItem.id}`;
          const detail = firstItem.summary || firstItem.action || "本机操作等待审批";
          const popupTriggered = showApprovalPopup({
            level: hasHigh ? "high" : "normal",
            title: hasHigh ? "高危本机操作等待审批" : "Gemini Bridge 等待审批",
            detail: newlyPending.length > 1 ? `${detail}（共 ${newlyPending.length} 项待处理）` : detail,
            sound: state.approvalSound,
            dedupKey,
          });
          if (!popupTriggered || typeof transport.playNativeSound !== "function") {
            playApprovalChime(hasHigh ? "high" : "normal", { dedupKey });
          }
        }
      }
      clearApprovalPopupIfIdle();

      if (hasDashSummary) {
        const lt = isCurrentSessionItem(dash?.lastToolCall) ? dash?.lastToolCall : null;
        if (!state.lastToolCallSeeded) {
          if (lt?.id) state.seenToolCallIds.add(lt.id);
          state.lastToolCallSeeded = true;
        } else if (lt?.id && !state.seenToolCallIds.has(lt.id)) {
          state.seenToolCallIds.add(lt.id);
          if (lt.action !== "policy.save" && lt.action !== "policy_save") {
            const ageMs = lt.createdAt ? Date.now() - Date.parse(lt.createdAt) : 0;
            if (!Number.isFinite(ageMs) || ageMs < 20000) {
              const callRisk =
                lt.status === "denied" || lt.status === "failed" || isHighRiskItem(lt)
                  ? "high"
                  : "normal";
              triggerRecentMcpGlow(lt.action, callRisk, 5600, lt.summary || "", lt.sessionPath);
            }
          }
        }
      }

      if (actRes && path === (location.pathname || "/") && visitStarted === since) {
        activityKey = key;
        contextTotals = actRes.contextTotals ?? null;
        ctxMetricsCache = null;
        const freshActs = actRes.items ?? [];
        if (!state.activitySeeded) {
          for (const x of freshActs) state.seenActivityIds.add(x.id);
          state.activitySeeded = true;
        } else {
          let newestFresh = null;
          for (const x of freshActs) {
            if (!state.seenActivityIds.has(x.id)) {
              state.seenActivityIds.add(x.id);
              if (!newestFresh && isCurrentSessionItem(x)) newestFresh = x;
            }
          }
          // 若后端尚未提供 lastToolCall，则用 activity 增量兜底点亮光晕
          if (!hasDashSummary && newestFresh && newestFresh.action !== "policy.save" && newestFresh.action !== "policy_save") {
            const ageMs = newestFresh.createdAt ? Date.now() - Date.parse(newestFresh.createdAt) : 0;
            if (!Number.isFinite(ageMs) || ageMs < 20000) {
              const callRisk =
                newestFresh.status === "denied" || newestFresh.status === "failed" || isHighRiskItem(newestFresh)
                  ? "high"
                  : "normal";
              triggerRecentMcpGlow(newestFresh.action, callRisk, 5600, newestFresh.summary || "", newestFresh.sessionPath);
            }
          }
        }
        if (silent && state.activities.length > freshActs.length && state.drawerTab === "records") {
          const seen = new Set(freshActs.map((x) => x.id));
          state.activities = [...freshActs, ...state.activities.filter((x) => !seen.has(x.id))].slice(0, 120);
        } else {
          state.activities = freshActs;
          state.activityNextCursor = actRes.nextCursor ?? null;
        }
      }
      if (destroyed) return;
      syncPolicySelection(resetDraft);
      ensureRunningPoll();
    } catch (error) {
      if (destroyed || generation !== refreshGeneration) return;
      activityKey = contextTotals = ctxMetricsCache = null;
      state.transportError = error?.message || "未连接到本机服务";
      state.dashboard = null;
      state.approvals = [];
      state.activities = [];
      state.activityNextCursor = null;
    } finally {
      if (destroyed || generation !== refreshGeneration) return;
      state.loading = false;
      syncConnectorActiveState(false);
      const nextSig = JSON.stringify({
        path: location.pathname || "/",
        err: state.transportError,
        tickets: state.dashboard?.capabilities?.sessionTickets,
        disabled: state.dashboard?.preferences?.disableSessionTickets,
        autoMem: state.dashboard?.memoryInfo
          ? [
              state.dashboard.memoryInfo.enabled,
              state.dashboard.memoryInfo.memoryDir,
              state.dashboard.memoryInfo.memoryCount,
              state.dashboard.memoryInfo.pinnedCount,
              state.dashboard.memoryInfo.checkpointCount,
              state.dashboard.memoryInfo.trackedFilesCount,
            ]
          : null,
        contextTotals,
        st: state.dashboard?.service?.state,
        enf: state.dashboard?.enforcement,
        proj: state.selectedProjectId,
        projs: (state.dashboard?.projects ?? []).map((p) => `${p.id}:${p.isDefault ? 1 : 0}`),
        wsAdd: Boolean(state.dashboard?.capabilities?.workspaceAdd),
        pathReveal: Boolean(state.dashboard?.capabilities?.pathReveal),
        rev: state.policyRevision,
        conns: state.dashboard?.connections?.map(c => [c.id, c.label, c.revocable, c.policyCount, Boolean(c.lastSeenAt)]),
        selectedConnectionId: state.selectedConnectionId,
        activeCalls: (state.dashboard?.activeCalls ?? []).map((c) => [c?.id || c?.action || c?.tool, c?.sessionPath]),
        lastTool: state.dashboard?.lastToolCall
          ? [state.dashboard.lastToolCall.id, state.dashboard.lastToolCall.connectionId, state.dashboard.lastToolCall.status, state.dashboard.lastToolCall.sessionPath]
          : null,
        apps: state.approvals.map((a) => `${a.id}:${a.status}`),
        notes: (state.dashboard?.ownerNotes ?? []).map((n) => [n.id, n.status, n.from]),
        acts: state.activities.slice(0, 30).map(a => [a.id, a.status, a.estTokens, a.sessionPath]),
      });
      const sigChanged = !silent || nextSig !== lastSilentSig;
      if (sigChanged) {
        lastSilentSig = nextSig;
        if (silent && state.workspaceAddForm) {
          renderBottom();
        } else if (
          silent &&
          isTypingInNoteInput() &&
          activeApprovals().length === 0 &&
          state.detectedConsentCards.length === 0
        ) {
          renderBottom();
          renderTop();
        } else {
          renderAll();
        }
      }
      if (!document.hidden && sigChanged) {
        scanRevealablePaths();
      }
      if (!state.repoUpdate.checked && canCheckRepoUpdate()) {
        runRepoUpdateCheck(false);
      }
    }
  }

  const onKeyDown = (event) => {
    unlockApprovalAudio();
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      const path = event.composedPath?.() ?? [event.target];
      const inOverlay = path.some((n) => n === topHost || n === bottomHost);
      if (!inOverlay) {
        if (event.isTrusted === true && path.some(isEditableElement)) {
          if (isHomeUrlPath()) persistHomeSentAt(Date.now());
          armToolLimitOnUserSend();
        }
        commitPendingDraftActivation();
      }
      // 发送首条消息启动会话时，跟随输入框下滑动画贴身过渡
      scheduleTrack(620, true);
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const path = event.composedPath?.() ?? [event.target];
    if (path.some(isEditableElement)) return;
    if (event.key === "Escape") {
      if (state.allowMenuItemId) {
        state.allowMenuItemId = null;
        renderTop();
      } else if (state.projectMenuOpen) {
        state.projectMenuOpen = false;
        renderTop();
      } else if (state.workspaceAddForm) {
        if (!state.workspaceAddForm.submitting) {
          state.workspaceAddForm = null;
          renderAll();
        }
      } else if (state.riskConfirm) {
        state.riskConfirm = null;
        renderTop();
      } else if (state.connectorPicker) {
        state.connectorPicker = null;
        renderAll();
      } else if (state.drawerTab) {
        closeDrawerWithSmoothIsland();
      } else if (state.islandExpanded) {
        clearTimeout(islandHoverTimer);
        setIslandExpanded(false);
      }
    }
  };
  document.addEventListener("keydown", onKeyDown, true);

  const onResize = () => scheduleTrack(200, true);
  const onPopState = () => scheduleTrack(640, true);
  const onPageShow = () => scheduleTrack(640, true);
  const onPageHide = () => {
    const rect = shuttleState.active
      ? { left: shuttleState.cx - shuttleState.w / 2, top: shuttleState.y, width: shuttleState.w }
      : lastStableRect || snapshotBottomRect();
    persistDockState(rect, lastIsHomeMode, true);
  };
  const onTransitionEnd = () => syncAnchors(false);
  const mountedAt = Date.now();
  let lastWindowFocusAt = 0;
  let pointerUpFallbackTimer = null;
  const onPageClick = (event) => {
    unlockApprovalAudio();
    const target = event.target;
    if (
      target === topHost ||
      target === bottomHost ||
      topHost.contains(target) ||
      bottomHost.contains(target)
    ) {
      return;
    }
    const clickedBtn = target?.closest?.("button");
    if (clickedBtn) {
      const btnHint = `${clickedBtn.getAttribute?.("aria-label") || ""} ${clickedBtn.textContent || ""}`.toLowerCase();
      if (
        btnHint.includes("send") ||
        btnHint.includes("发送") ||
        btnHint.includes("submit") ||
        btnHint.includes("提交") ||
        clickedBtn.className?.includes?.("send")
      ) {
        if (event.isTrusted === true) {
          if (isHomeUrlPath()) persistHomeSentAt(Date.now());
          armToolLimitOnUserSend();
        }
        if (state.connectorDraftActive || isHomeUrlPath()) {
          commitPendingDraftActivation();
        }
      }
    }
    // 提前刷新停泊坐标接力（防止点击 <a> 发起新对话触发跨文档重载时丢掉起飞位置）
    onPageHide();
    if (state.allowMenuItemId || state.projectMenuOpen) {
      state.allowMenuItemId = null;
      state.projectMenuOpen = false;
      renderTop();
    }
    if (state.islandExpanded && !state.drawerTab) {
      clearTimeout(islandHoverTimer);
      setIslandExpanded(false);
    }
    // 兼容输入框未失焦或点击输入胶囊空白边沿进入下一轮的场景（严格要求真实用户点击）
    if (event?.isTrusted === true && globalThis.navigator?.userActivation?.isActive !== false) {
      const pillEl = getLiveComposerPill();
      const editor = findComposerEditor(document, pillEl);
      if (isTargetInComposerInput(target, pillEl, editor)) {
        maybeAutoRementionInLongChat({ trigger: "focusin" });
      }
    }
    scheduleTrack(620, true);
  };
  let pointerDownInEditor = false;
  let pointerDownResetTimer = null;
  const onPointerDown = (event) => {
    if (destroyed || event?.isTrusted !== true) return;
    unlockApprovalAudio();
    const target = event?.target;
    if (!target || topHost.contains(target) || bottomHost.contains(target)) return;
    const pillEl = getLiveComposerPill();
    const editor = findComposerEditor(document, pillEl);
    if (isTargetInComposerInput(target, pillEl, editor)) {
      pointerDownInEditor = true;
      clearTimeout(pointerDownResetTimer);
      pointerDownResetTimer = setTimeout(() => {
        pointerDownInEditor = false;
        pointerDownResetTimer = null;
      }, 500);
    }
  };
  const onPointerEnd = (event) => {
    const wasInEditor = pointerDownInEditor;
    pointerDownInEditor = false;
    clearTimeout(pointerDownResetTimer);
    pointerDownResetTimer = null;
    // 双窗口切回首击输入框时，若微拖动导致未派发 click、但之前 focusin 已被 pointerDownInEditor 让位，补一次轻量兜底
    if (wasInEditor && !destroyed && event?.type === "pointerup" && event?.isTrusted === true) {
      clearTimeout(pointerUpFallbackTimer);
      pointerUpFallbackTimer = setTimeout(() => {
        pointerUpFallbackTimer = null;
        if (destroyed || document.hidden) return;
        maybeAutoRementionInLongChat({ trigger: "focusin" });
      }, 45);
    }
  };
  const onFocusIn = (event) => {
    if (destroyed) return;
    // 严格仅响应真实用户交互聚焦；允许刚切回窗口（window focus 650ms 内）免受 userActivation=false 误拦截
    const recentlyFocusedWindow = Date.now() - lastWindowFocusAt < 650;
    if (event?.isTrusted !== true) return;
    if (globalThis.navigator?.userActivation?.isActive === false && !recentlyFocusedWindow) return;
    // 鼠标点击输入框时，focusin 早于 mouseup/click 触发，让随后的 click 阶段在 Quill 选区稳定后再插入 @
    if (pointerDownInEditor) return;
    const target = event?.target;
    if (!target || topHost.contains(target) || bottomHost.contains(target)) return;
    const pillEl = getLiveComposerPill();
    const editor = findComposerEditor(document, pillEl);
    if (editor && (target === editor || editor.contains?.(target))) {
      maybeAutoRementionInLongChat({ trigger: "focusin" });
    }
  };
  const onWindowFocus = (event) => {
    if (destroyed) return;
    syncActivationStateFromStorage();
    syncConnectorActiveState(true);
    if (event?.isTrusted !== true || document.hidden) return;
    lastWindowFocusAt = Date.now();
    // 切回已有焦点的第二窗口（如 Alt+Tab 或点窗口标题栏）时，若光标原本停在空输入框内，自动补挂 @
    if (Date.now() - mountedAt < 400 || pointerDownInEditor) return;
    const pillEl = getLiveComposerPill();
    const editor = findComposerEditor(document, pillEl);
    const activeEl = document.activeElement;
    if (editor && activeEl && (activeEl === editor || editor.contains?.(activeEl))) {
      maybeAutoRementionInLongChat({ trigger: "focusin" });
    }
  };
  const onStorageSync = (event) => {
    if (destroyed) return;
    const k = event?.key;
    if (k !== null && k !== undefined && k !== ACTIVATED_PATHS_KEY && k !== DEACTIVATED_PATHS_KEY && k !== AUTO_REMENTION_KEY) {
      return;
    }
    syncActivationStateFromStorage();
    syncConnectorActiveState(true);
    renderBottom();
    if (state.drawerTab) renderTop();
  };
  window.addEventListener("resize", onResize, { passive: true });
  window.addEventListener("popstate", onPopState);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("beforeunload", onPageHide);
  window.addEventListener("focus", onWindowFocus);
  window.addEventListener("storage", onStorageSync);
  document.addEventListener("transitionend", onTransitionEnd, true);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointerup", onPointerEnd, true);
  document.addEventListener("pointercancel", onPointerEnd, true);
  document.addEventListener("click", onPageClick, true);
  document.addEventListener("focusin", onFocusIn, true);

  let pendingVisibleRescan = false;
  let mutateTimer = null;
  let hiddenConsentTimer = null;
  let lastHiddenScanAt = 0;

  let lastPollWallClock = Date.now();
  const onVisibilityChange = () => {
    lastPollWallClock = Date.now();
    if (destroyed) return;
    if (document.hidden) {
      if (trackRaf) {
        cancelAnimationFrame(trackRaf);
        trackRaf = 0;
      }
      clearTimeout(mutateTimer);
      return;
    }
    clearTimeout(hiddenConsentTimer);
    hiddenConsentTimer = null;
    const hadPending = pendingVisibleRescan;
    pendingVisibleRescan = false;
    syncAnchors(true);
    if (hadPending || (location.pathname || "/") !== lastPathname) {
      scheduleTrack(320, false);
    }
    scanWebConsent();
    scanRevealablePaths();
    scanTunnelTimeoutInReply();
    scanToolLimitInReply();
    scanDomMcpActivity();
    syncActivationStateFromStorage();
    syncConnectorActiveState(true);
    // 同浏览器切回已打开的另一个 Gemini 标签页时，若焦点原本就在空输入框内，自动续挂 @
    lastWindowFocusAt = Date.now();
    if (Date.now() - mountedAt >= 400 && !pointerDownInEditor) {
      const pillEl = getLiveComposerPill();
      const editor = findComposerEditor(document, pillEl);
      const activeEl = document.activeElement;
      if (editor && activeEl && (activeEl === editor || editor.contains?.(activeEl))) {
        maybeAutoRementionInLongChat({ trigger: "focusin" });
      }
    }
    if (transport.mode === "extension" && !state.loading) {
      refreshAll(false, true);
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  routeWatchTimer = setInterval(() => {
    if (destroyed || document.hidden) return;
    if ((location.pathname || "/") !== lastPathname) {
      scheduleTrack(620, true);
    }
  }, 220);

  const CONSENT_CARD_SELECTOR = "remy-confirmation-card-v2, remy-confirmation-card, [data-preview-consent-card]";
  const MAX_INSTANT_CONSENT_CHECKS = 24;
  const observer = new MutationObserver((records) => {
    if (document.hidden) {
      pendingVisibleRescan = true;
      if (state.approvalSound || state.approvalPopup) {
        // MutationObserver 不受 Chrome 后台标签页 setTimeout 节流：超过 300ms 立即同步扫描，避免等到切回标签页才响
        const now = Date.now();
        if (now - lastHiddenScanAt >= 300) {
          lastHiddenScanAt = now;
          clearTimeout(hiddenConsentTimer);
          hiddenConsentTimer = null;
          scanWebConsent();
          scanToolLimitInReply();
        } else if (!hiddenConsentTimer) {
          hiddenConsentTimer = setTimeout(() => {
            hiddenConsentTimer = null;
            if (!destroyed && document.hidden && (state.approvalSound || state.approvalPopup)) {
              lastHiddenScanAt = Date.now();
              scanWebConsent();
              scanToolLimitInReply();
            }
          }, 320);
        }
      }
      return;
    }
    let external = false;
    const instantButtons = new Set();
    let instantConsent = false;
    let checkedAdded = 0;
    for (const rec of records) {
      const t = rec.target;
      if (!t) continue;
      if (t === topHost || t === bottomHost || topHost.contains(t) || bottomHost.contains(t)) continue;
      if (
        t instanceof Element &&
        (t.hasAttribute("data-gb-bridge-mode-btn") ||
          t.hasAttribute("data-gb-path-reveal") ||
          t.hasAttribute("data-gb-path-toast") ||
          t.hasAttribute("data-gb-approval-popup"))
      ) {
        continue;
      }
      const addedNodes = rec.addedNodes;
      if (addedNodes && addedNodes.length > 0) {
        let allBridgeNodes = true;
        for (let i = 0; i < addedNodes.length; i++) {
          const n = addedNodes[i];
          if (
            !(n instanceof Element) ||
            (!n.hasAttribute("data-gb-path-reveal") &&
              !n.hasAttribute("data-gb-path-toast") &&
              !n.hasAttribute("data-gb-approval-popup"))
          ) {
            allBridgeNodes = false;
            break;
          }
        }
        if (allBridgeNodes) continue;
      }
      external = true;
      if (!instantConsent && addedNodes && addedNodes.length > 0 && checkedAdded < MAX_INSTANT_CONSENT_CHECKS) {
        for (let i = 0; i < addedNodes.length && checkedAdded < MAX_INSTANT_CONSENT_CHECKS; i++) {
          const added = addedNodes[i];
          if (!(added instanceof Element)) continue;
          checkedAdded += 1;
          const tag = added.tagName;
          if (
            tag === "REMY-CONFIRMATION-CARD-V2" ||
            tag === "REMY-CONFIRMATION-CARD" ||
            added.hasAttribute?.("data-preview-consent-card") ||
            added.matches?.(CONSENT_CARD_SELECTOR)
          ) {
            for (const btn of added.querySelectorAll('button, [role="button"]')) instantButtons.add(btn);
            instantConsent = true;
            break;
          }
          // 仅对浅层/小型新增子树做即时探测，切会话挂载大段历史 DOM 时交给防抖后的统一扫描，避免阻塞主线程
          if (added.childElementCount > 0 && added.childElementCount <= 12) {
            if (added.querySelector?.(CONSENT_CARD_SELECTOR)) {
              for (const btn of added.querySelectorAll('button, [role="button"]')) instantButtons.add(btn);
              instantConsent = true;
              break;
            }
          }
        }
      }
    }
    if (!external) return;
    // 路由切换（新对话 <-> 旧对话）0ms 立即启动穿梭跟踪，不被流式打字防抖推迟
    if ((location.pathname || "/") !== lastPathname) {
      scheduleTrack(560, true);
    }
    // 发现网页确认卡刚挂载时 0ms 同步隐藏接管，彻底消除首帧闪烁
    if (instantConsent) {
      scanWebConsent(state.detectedConsentCards.length || !instantButtons.size ? null : instantButtons);
    }
    clearTimeout(mutateTimer);
    // 流式输出文字等高频 DOM 变化时仅做防抖单次轻量检查，不再每帧触发 rAF 扫描
    mutateTimer = setTimeout(() => {
      if (destroyed || document.hidden) {
        if (document.hidden) pendingVisibleRescan = true;
        return;
      }
      if (state.drawerTab === "context") {
        ctxMetricsCache = null;
        renderTop();
      }
      syncAnchors(true);
      scanWebConsent();
      scanRevealablePaths();
      scanTunnelTimeoutInReply();
      scanToolLimitInReply();
      scanDomMcpActivity();
      syncConnectorActiveState(true);
      tryConsumePendingMemoryInject();
    }, 260);
  });
  observer.observe(document.body, { childList: true, subtree: true });

  countdownTimer = setInterval(() => {
    if (destroyed || document.hidden) return;
    for (const node of topShadow.querySelectorAll("[data-countdown-for]")) {
      const exp = node.getAttribute("data-expires-at");
      if (exp) node.textContent = formatRemaining(exp);
    }
  }, 1000);

  if (transport.mode === "extension") {
    const scheduleLivePoll = () => {
      if (destroyed) return;
      const busy =
        !document.hidden &&
        (scanDomMcpActivity() ||
          state.dashboard?.activeCalls?.some((call) => call && isCurrentSessionItem(call)) ||
          getLegacyRunningApproval());
      const delay = document.hidden
        ? state.approvalSound || state.approvalPopup
          ? 2500
          : 6000
        : busy
          ? 850
          : 3000;
      liveTimer = setTimeout(async () => {
        if (destroyed) return;
        const nowTs = Date.now();
        const wallGap = nowTs - lastPollWallClock;
        lastPollWallClock = nowTs;
        // 检测系统休眠/合盖唤醒（墙钟跳跃超过 5 分钟）：提醒 Tailscale 用户按需一键刷新隧道
        if (
          !document.hidden && wallGap > 5 * 60 * 1000 &&
          state.dashboard?.service?.state === "ready" &&
          isTailscaleServiceOrigin(state.dashboard?.service?.origin || "")
        ) {
          raiseTunnelAlert({
            key: `wake:${Math.floor(nowTs / 60000)}`,
            kind: "wake",
            title: "检测到电脑刚从休眠恢复",
            detail:
              "电脑休眠或网络切换后，Tailscale Funnel 公网隧道偶尔会半僵死导致 Gemini 连接超时。若待会儿提示连不上，可点下方一键重连。",
          });
        }
        const allowPoll = !document.hidden || state.approvalSound || state.approvalPopup;
        if (document.hidden && allowPoll) {
          scanWebConsent();
          scanToolLimitInReply();
        }
        if (allowPoll && !state.loading && state.decidingIds.size === 0 && state.policySaveState !== "saving") {
          await refreshAll(false, true);
        }
        scheduleLivePoll();
      }, delay);
    };
    scheduleLivePoll();
  }

  renderBottom();
  syncAnchors();
  scheduleTrack(600);
  refreshAll(true, false);
  scanWebConsent();
  seedToolLimitAlerts();

  function destroyOverlay() {
    if (destroyed) return;
    destroyed = true;
    for (const id of overlayTimers) clearTimeout(id);
    document.removeEventListener?.("gemini-bridge:overlay-replace", onOverlayReplace);
    unsubApprovalSoundStorage?.();
    unsubApprovalSoundVolumeStorage?.();
    unsubApprovalPopupStorage?.();
    unsubCookieSyncMetaStorage?.();
    unsubConnectorStorage?.();
    dismissApprovalPopup(false);
    bottomRoot.removeEventListener("mouseenter", onIslandMouseEnter);
    bottomRoot.removeEventListener("mouseleave", onIslandMouseLeave);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("resize", onResize);
    window.removeEventListener("popstate", onPopState);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("beforeunload", onPageHide);
    window.removeEventListener("focus", onWindowFocus);
    window.removeEventListener("storage", onStorageSync);
    document.removeEventListener("transitionend", onTransitionEnd, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("pointerup", onPointerEnd, true);
    document.removeEventListener("pointercancel", onPointerEnd, true);
    clearTimeout(pointerDownResetTimer);
    clearTimeout(pointerUpFallbackTimer);
    document.removeEventListener("click", onPageClick, true);
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    observer.disconnect();
    pillResizeObserver?.disconnect();
    topResizeObserver?.disconnect();
    if (trackRaf) cancelAnimationFrame(trackRaf);
    cancelShuttle();
    restorePaddedContainer();
    restoreChatClearance();
    for (const elNode of document.querySelectorAll("[data-gb-hijacked]")) {
      elNode.removeAttribute("data-gb-hijacked");
    }
    clearRevealablePathButtons();
    document.documentElement?.removeAttribute?.("data-gb-activating-mention");
    hijackStyle?.remove();
    clearInterval(pollTimer);
    clearInterval(routeWatchTimer);
    clearTimeout(liveTimer);
    clearTimeout(recentCallTimer);
    clearTimeout(recentCallFadeTimer);
    cancelGlow();
    clearTimeout(activateMorphTimer);
    clearTimeout(noteDecrementTimer);
    clearTimeout(dotAbsorbTimer);
    clearTimeout(islandHoverTimer);
    clearTimeout(hiddenConsentTimer);
    hiddenConsentTimer = null;
    clearInterval(countdownTimer);
    try {
      Promise.resolve(approvalAudioCtx?.close?.()).catch(() => {});
    } catch {}
    approvalAudioCtx = null;
    topHost.remove();
    bottomHost.remove();
  }

  const onOverlayReplace = (ev) => {
    if (ev?.detail?.instanceId === overlayInstanceId) return;
    destroyOverlay();
  };
  document.addEventListener?.("gemini-bridge:overlay-replace", onOverlayReplace);

  // 若刚通过「🚀 新对话注入」跳到新页面，挂载后自动消费待注入记忆
  setTimeout(() => {
    if (!destroyed) tryConsumePendingMemoryInject();
  }, 240);

  return {
    refresh: (reset = false) => refreshAll(reset, false),
    setTheme,
    openDrawer: (tab) => {
      state.drawerTab = tab;
      state.moreSettingsOpen = false;
      state.riskConfirm = null;
      renderAll();
    },
    rescanConsent: () => scanWebConsent(),
    rescanPaths: () => scanRevealablePaths(),
    rescanTunnelAlert: () => scanTunnelTimeoutInReply(),
    rescanToolLimit: () => scanToolLimitInReply(),
    activateConnector: (overrideName = "") => triggerActivateConnector(overrideName),
    deactivateConnector: () => triggerDeactivateConnector(),
    destroy: destroyOverlay,
  };
}
