// Gemini Bridge 页内嵌入式控制台（极简减法版 · Shadow DOM 隔离）
// 1. 输入框下方：极简单行条（品牌与状态点 + 项目/模式 + 仅出现时才显示的待确认徽章 + 记录 / 设置）
// 2. 输入框上方审批卡：标题与路径 + 默认收起的「查看改动」+「允许一次 / 后端提供的长期放行选项 / 拒绝」
// 3. 设置卡片：每次打开默认只显示摘要（「审批 / 完全放开」+「自动跳过网页自带确认卡」开关 + 折叠的「更多设置」）；
//    开启「完全放开」或「自动跳过网页自带确认卡」均弹出统一的勾选确认框，打钩后才可点确认。

import { scanGeminiConsentCards } from "./consent_detector.js";
import {
  describePolicySummary,
  el,
  formatAction,
  formatInstallCommand,
  formatRemaining,
  formatTime,
  isHighRiskItem,
  isWindowsPlatform,
  sampleProjectPath,
} from "./renderers.js";

const TRI_OPTIONS = [
  { value: "allow", label: "允许" },
  { value: "ask", label: "询问" },
  { value: "deny", label: "禁止" },
];

const STATUS_META = {
  pending: { label: "待确认", tone: "cobalt" },
  approved: { label: "已批准", tone: "ok" },
  running: { label: "执行中", tone: "cobalt" },
  succeeded: { label: "已完成", tone: "ok" },
  failed: { label: "失败", tone: "danger" },
  denied: { label: "已拒绝", tone: "danger" },
  cancelled: { label: "已取消", tone: "neutral" },
  interrupted: { label: "已中断", tone: "neutral" },
  expired: { label: "已过期", tone: "neutral" },
  stale: { label: "已失效", tone: "neutral" },
};

const OWNER_NOTE_STATUS_META = {
  queued: { label: "排队中", tone: "cobalt" },
  unassigned: { label: "未指定会话", tone: "warn" },
  delivered: { label: "已送达", tone: "ok" },
  cancelled: { label: "已撤回", tone: "neutral" },
  expired: { label: "已过期", tone: "neutral" },
};

const SESSION_MODE_OPTIONS = [
  { value: "inherit", label: "继承默认" },
  { value: "readonly", label: "仅只读" },
  { value: "ask", label: "每次询问" },
  { value: "disabled", label: "暂停工具" },
];

const SESSION_MODE_BADGE = {
  readonly: "只读",
  ask: "询问",
  disabled: "暂停",
};

const RISK_PROMPT_LOCAL =
  "开启后 Gemini 将可自由读写本机文件并执行命令，不再询问；同时会联动开启「自动跳过网页权限确认」（含运行命令/脚本确认卡）。";
const RISK_PROMPT_CLOUD =
  "此功能将自动处理当前本机连接的网页权限确认（含运行命令/脚本确认卡），其他云端应用仍保留网页确认。本机写入、删除及命令执行仍受 Bridge 权限系统约束。";
const RISK_CHECK_TEXT = "我已了解上述风险并自行承担后果";
const POLICY_LINKS = [
  {
    label: "Connected Apps 政策 ↗",
    href: "https://developers.google.com/connected-apps/connected-apps-policy",
  },
  {
    label: "Gemini 使用准则 ↗",
    href: "https://support.google.com/gemini/answer/18481641",
  },
];

const ICON_PATHS = {
  shield: [
    ["path", { d: "M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6l7-3Z" }],
    ["path", { d: "M9.2 12.2l1.9 1.9 3.8-4.1" }],
  ],
  bolt: [["path", { d: "M13 2L4.5 13.5h6L9.5 22 19.5 10.5h-6L13 2Z" }]],
  cloud: [
    ["path", { d: "M7.5 18.5h9.5a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.2 9.2 3.8 3.8 0 0 0 7.5 18.5Z" }],
  ],
  alert: [
    ["path", { d: "M12 3.5L21 19.5H3L12 3.5Z" }],
    ["path", { d: "M12 10v4.2" }],
    ["circle", { cx: "12", cy: "16.8", r: "0.75", fill: "currentColor", stroke: "none" }],
  ],
  clock: [
    ["circle", { cx: "12", cy: "12", r: "8.5" }],
    ["path", { d: "M12 7.5V12l3 2" }],
  ],
  sliders: [
    ["path", { d: "M4 7h10M18 7h2M4 17h4M12 17h8" }],
    ["circle", { cx: "16", cy: "7", r: "2" }],
    ["circle", { cx: "10", cy: "17", r: "2" }],
  ],
  close: [["path", { d: "M6.5 6.5l11 11M17.5 6.5l-11 11" }]],
  minus: [["path", { d: "M6 12h12" }]],
  chevLeft: [["path", { d: "M14.5 6.5L9 12l5.5 5.5" }]],
  chevRight: [["path", { d: "M9.5 6.5L15 12l-5.5 5.5" }]],
  edit: [
    ["path", { d: "M12 20h8" }],
    ["path", { d: "M16.5 4.5a2.1 2.1 0 0 1 3 3L8.5 18.5l-4 1 1-4 11-11Z" }],
  ],
  trash: [
    ["path", { d: "M4.5 7h15M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2" }],
    ["path", { d: "M7 7l.8 11.5a1.5 1.5 0 0 0 1.5 1.5h5.4a1.5 1.5 0 0 0 1.5-1.5L17 7" }],
  ],
  terminal: [
    ["rect", { x: "3.5", y: "5", width: "17", height: "14", rx: "2.5" }],
    ["path", { d: "M7.5 10l2.8 2.5-2.8 2.5M12.5 15h4" }],
  ],
  power: [
    ["path", { d: "M12 3.5v7.5" }],
    ["path", { d: "M7.2 6.8a7 7 0 1 0 9.6 0" }],
  ],
  spark: [
    [
      "path",
      {
        d: "M12 2.5C12.7 7.8 16.2 11.3 21.5 12C16.2 12.7 12.7 16.2 12 21.5C11.3 16.2 7.8 12.7 2.5 12C7.8 11.3 11.3 7.8 12 2.5Z",
        fill: "currentColor",
        stroke: "none",
      },
    ],
  ],
  plus: [["path", { d: "M12 5v14M5 12h14" }]],
  check: [["path", { d: "M5 12.5l4.5 4.5L19 7.5" }]],
  plug: [
    ["path", { d: "M12 22v-5" }],
    ["path", { d: "M9 8V2" }],
    ["path", { d: "M15 8V2" }],
    ["path", { d: "M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z" }],
  ],
  folder: [
    ["path", { d: "M3.5 7.5a2 2 0 0 1 2-2h4.2l1.8 2H18.5a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9Z" }],
  ],
  paperclip: [
    ["path", { d: "M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" }],
  ],
  message: [
    ["path", { d: "M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.9A8 8 0 1 1 21 12Z" }],
  ],
  key: [
    ["circle", { cx: "7.5", cy: "15.5", r: "4.5" }],
    ["path", { d: "M10.8 12.2L20 3M16.5 6.5l2.5 2.5M14 9l2 2" }],
  ],
  book: [
    ["path", { d: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20" }],
    ["path", { d: "M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" }],
  ],
  bell: [
    ["path", { d: "M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" }],
    ["path", { d: "M13.73 21a2 2 0 0 1-3.46 0" }],
  ],
  popup: [
    ["rect", { x: "3", y: "4", width: "18", height: "14", rx: "2.5" }],
    ["path", { d: "M3 9h18" }],
    ["path", { d: "M8 14h5" }],
  ],
};

function svgIcon(name, size = 14, extraClass = "") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.85");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  if (extraClass) svg.setAttribute("class", extraClass);
  for (const [tag, attrs] of ICON_PATHS[name] ?? []) {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    svg.append(n);
  }
  return svg;
}

function actionIconName(action) {
  if (!action) return "terminal";
  if (action === "delete" || action === "delete_file") return "trash";
  if (action === "power" || action === "shutdown_pc" || action === "suspend_pc") return "power";
  if (
    action === "write" ||
    action === "write_file" ||
    action === "write_project_files" ||
    action === "apply_patch" ||
    action === "patch_project_files"
  ) return "edit";
  return "terminal";
}

const OVERLAY_CSS = `
:host {
  all: initial;
  display: block;
  width: 100%;
  font: 13px/1.5 "Google Sans", "Inter", "Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif;
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
}

@keyframes gb-enter {
  from {
    opacity: 0;
    transform: translateY(5px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes gb-spin {
  to { transform: rotate(360deg); }
}

@keyframes gb-orbit {
  from { transform: translate(-50%, -50%) rotate(0deg); }
  to { transform: translate(-50%, -50%) rotate(360deg); }
}

.gb-root {
  --bg: #17191f;
  --bg-grad: linear-gradient(180deg, rgba(28, 30, 38, 0.96) 0%, rgba(20, 22, 27, 0.98) 100%);
  --bg-deep: #101217;
  --bg-elev: #22252e;
  --bg-hover: #2b2f3a;
  --border: rgba(255, 255, 255, 0.075);
  --border-strong: rgba(255, 255, 255, 0.145);
  --inner-highlight: inset 0 1px 0 rgba(255, 255, 255, 0.065);
  --ink: #f1f3f8;
  --ink-sec: #b9c0ce;
  --ink-muted: #7f8798;
  --cobalt: #3b71f3;
  --cobalt-grad: linear-gradient(180deg, #4b80ff 0%, #3164e3 100%);
  --cobalt-hover: linear-gradient(180deg, #5a8bff 0%, #3d70f0 100%);
  --cobalt-soft: rgba(75, 128, 255, 0.14);
  --cobalt-soft-grad: linear-gradient(155deg, rgba(75, 128, 255, 0.19) 0%, rgba(51, 103, 232, 0.08) 100%);
  --cobalt-ink: #a4c6ff;
  --ok: #6fd8a0;
  --ok-soft: rgba(111, 216, 160, 0.14);
  --warn: #f5c96e;
  --warn-soft: rgba(245, 201, 110, 0.14);
  --auto: #e6b76c;
  --auto-ink: #f3d299;
  --auto-soft: rgba(230, 183, 108, 0.12);
  --auto-border: rgba(230, 183, 108, 0.30);
  --auto-glow: rgba(230, 183, 108, 0.24);
  --danger: #f48c84;
  --danger-soft: rgba(244, 140, 132, 0.13);
  --danger-soft-grad: linear-gradient(155deg, rgba(238, 96, 86, 0.19) 0%, rgba(217, 48, 37, 0.08) 100%);
  --danger-solid: linear-gradient(180deg, #e5493f 0%, #c92d23 100%);
  --code-accent: #f4cd78;
  --diff-add-bg: rgba(111, 216, 160, 0.11);
  --diff-add-ink: #82e3af;
  --diff-del-bg: rgba(244, 140, 132, 0.12);
  --diff-del-ink: #f89f97;
  --diff-hunk-bg: rgba(138, 180, 248, 0.1);
  --diff-hunk-ink: #a4c6ff;
  --shadow: 0 18px 44px -12px rgba(0, 0, 0, 0.62), 0 2px 8px rgba(0, 0, 0, 0.28);
  --shadow-bar: 0 6px 20px -8px rgba(0, 0, 0, 0.45);
  --mono: "JetBrains Mono", "Roboto Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  color: var(--ink);
  width: 100%;
  box-sizing: border-box;
}

.gb-root[data-theme="light"] {
  --bg: #ffffff;
  --bg-grad: linear-gradient(180deg, #ffffff 0%, #f9fafd 100%);
  --bg-deep: #f3f6fb;
  --bg-elev: #ebf0f8;
  --bg-hover: #e1e8f3;
  --border: rgba(15, 23, 42, 0.085);
  --border-strong: rgba(15, 23, 42, 0.16);
  --inner-highlight: inset 0 1px 0 rgba(255, 255, 255, 0.9);
  --ink: #11141c;
  --ink-sec: #485060;
  --ink-muted: #727b8e;
  --cobalt: #3367e8;
  --cobalt-grad: linear-gradient(180deg, #4276f5 0%, #2a5cd9 100%);
  --cobalt-hover: linear-gradient(180deg, #4f81fa 0%, #3466e5 100%);
  --cobalt-soft: rgba(51, 103, 232, 0.1);
  --cobalt-soft-grad: linear-gradient(155deg, rgba(51, 103, 232, 0.12) 0%, rgba(51, 103, 232, 0.04) 100%);
  --cobalt-ink: #1f4ec7;
  --ok: #1d7a4a;
  --ok-soft: rgba(29, 122, 74, 0.11);
  --warn: #9f5900;
  --warn-soft: rgba(217, 130, 14, 0.13);
  --auto: #9c6a18;
  --auto-ink: #7d530e;
  --auto-soft: rgba(168, 114, 24, 0.10);
  --auto-border: rgba(168, 114, 24, 0.28);
  --auto-glow: rgba(168, 114, 24, 0.18);
  --danger: #c6352e;
  --danger-soft: rgba(198, 53, 46, 0.1);
  --danger-soft-grad: linear-gradient(155deg, rgba(217, 48, 37, 0.12) 0%, rgba(217, 48, 37, 0.04) 100%);
  --danger-solid: linear-gradient(180deg, #df3f35 0%, #c1281e 100%);
  --code-accent: #8f4f00;
  --diff-add-bg: rgba(29, 122, 74, 0.1);
  --diff-add-ink: #17603b;
  --diff-del-bg: rgba(198, 53, 46, 0.1);
  --diff-del-ink: #a5241e;
  --diff-hunk-bg: rgba(51, 103, 232, 0.08);
  --diff-hunk-ink: #2758d4;
  --shadow: 0 14px 36px -10px rgba(15, 23, 42, 0.15), 0 2px 8px rgba(15, 23, 42, 0.06);
  --shadow-bar: 0 4px 14px -6px rgba(15, 23, 42, 0.1);
}

*, *::before, *::after { box-sizing: border-box; }
button, select, input { font: inherit; color: inherit; }
button { cursor: pointer; }
button:disabled { cursor: not-allowed; opacity: 0.42; }
:focus-visible { outline: 2px solid var(--cobalt); outline-offset: 2px; }

.gb-stack {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.gb-stack > * {
  pointer-events: auto;
}

/* ========================================================
 * 1. 精致待审批卡（钴蓝 / 珊瑚红流光旋转光晕 + 丝滑边框）
 * ======================================================== */
.gb-approval {
  --orbit-dur: 5.6s;
  --orbit-grad: conic-gradient(
    from 0deg,
    rgba(62, 118, 255, 0.14) 0deg,
    rgba(62, 118, 255, 0.16) 195deg,
    rgba(59, 113, 243, 0.56) 248deg,
    rgba(104, 162, 255, 0.88) 286deg,
    rgba(168, 208, 255, 0.98) 312deg,
    rgba(68, 126, 255, 0.62) 338deg,
    rgba(62, 118, 255, 0.14) 360deg
  );
  position: relative;
  isolation: isolate;
  border-radius: 18px;
  padding: 1.5px;
  box-shadow: var(--shadow);
}

.gb-approval[data-animate="true"] {
  animation: gb-enter 160ms cubic-bezier(0.2, 0.85, 0.25, 1);
}

.gb-approval[data-status="running"] {
  --orbit-dur: 3.4s;
}

.gb-approval[data-risk="high"] {
  --orbit-grad: conic-gradient(
    from 0deg,
    rgba(235, 92, 82, 0.14) 0deg,
    rgba(235, 92, 82, 0.16) 195deg,
    rgba(229, 73, 63, 0.58) 248deg,
    rgba(244, 128, 118, 0.88) 286deg,
    rgba(255, 184, 176, 0.96) 312deg,
    rgba(235, 92, 82, 0.62) 338deg,
    rgba(235, 92, 82, 0.14) 360deg
  );
}

.gb-approval-halo,
.gb-approval-ring {
  position: absolute;
  pointer-events: none;
  overflow: hidden;
}

.gb-approval-halo {
  inset: -2px;
  border-radius: 20px;
  filter: blur(10px);
  opacity: 0.48;
  z-index: -2;
}

.gb-root[data-theme="light"] .gb-approval-halo {
  opacity: 0.34;
}

.gb-approval-ring {
  inset: 0;
  border-radius: 18px;
  z-index: -1;
}

.gb-approval-orbit {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 150%;
  min-width: 960px;
  min-height: 960px;
  aspect-ratio: 1;
  background: var(--orbit-grad);
  transform: translate(-50%, -50%) rotate(0deg);
  animation: gb-orbit var(--orbit-dur) linear infinite;
  will-change: transform;
}

.gb-approval-body {
  position: relative;
  border-radius: 16.5px;
  background: var(--bg);
  padding: 13px 15px;
}

@media (prefers-reduced-motion: reduce) {
  .gb-approval-orbit {
    animation: none;
    background: color-mix(in srgb, var(--cobalt) 42%, transparent);
  }
  .gb-approval[data-risk="high"] .gb-approval-orbit {
    background: color-mix(in srgb, var(--danger) 46%, transparent);
  }
}

.gb-apr-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 9px;
}

.gb-apr-title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.gb-icon-badge {
  width: 24px;
  height: 24px;
  border-radius: 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  background: var(--cobalt-soft);
  color: var(--cobalt-ink);
}
.gb-icon-badge[data-tone="auto"] { background: var(--auto-soft); color: var(--auto-ink); }
.gb-icon-badge[data-tone="danger"] { background: var(--danger-soft); color: var(--danger); }
.gb-icon-badge[data-tone="neutral"] { background: var(--bg-elev); color: var(--ink-sec); }

.gb-apr-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 560;
  letter-spacing: -0.01em;
  color: var(--ink);
  min-width: 0;
}

.gb-apr-right {
  display: flex;
  align-items: center;
  gap: 3px;
  flex: none;
}

.gb-pager {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 4px;
  border-radius: 999px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  margin-right: 2px;
}

.gb-pager-num {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--ink-sec);
  padding: 0 2px;
}

.gb-mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-muted);
  transition: background-color 0.14s ease, color 0.14s ease;
}
.gb-mini-btn:hover:not(:disabled) { background: var(--bg-elev); color: var(--ink); }

.gb-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 560;
  background: var(--bg-elev);
  color: var(--ink-sec);
  white-space: nowrap;
}
.gb-chip[data-tone="cobalt"] { background: var(--cobalt-soft); color: var(--cobalt-ink); }
.gb-chip[data-tone="ok"] { background: var(--ok-soft); color: var(--ok); }
.gb-chip[data-tone="warn"] { background: var(--warn-soft); color: var(--warn); }
.gb-chip[data-tone="auto"] { background: var(--auto-soft); color: var(--auto-ink); }
.gb-chip[data-tone="danger"] { background: var(--danger-soft); color: var(--danger); }

.gb-chip-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}

.gb-cmd-box {
  position: relative;
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-left: 2.5px solid color-mix(in srgb, var(--cobalt) 70%, transparent);
  border-radius: 11px;
  padding: 8px 12px;
  margin-bottom: 10px;
}
.gb-approval[data-risk="high"] .gb-cmd-box {
  border-left-color: color-mix(in srgb, var(--danger) 75%, transparent);
}

.gb-cmd-path {
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 500;
  color: var(--code-accent);
  overflow-wrap: anywhere;
  line-height: 1.45;
}

.gb-cmd-code {
  display: flex;
  align-items: baseline;
  gap: 7px;
  font-family: var(--mono);
  font-size: 12.5px;
  font-weight: 520;
  color: var(--ink);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  line-height: 1.5;
}
.gb-cmd-prompt {
  color: var(--cobalt-ink);
  font-weight: 650;
  user-select: none;
  flex: none;
}
.gb-approval[data-risk="high"] .gb-cmd-prompt {
  color: var(--danger);
}
.gb-cmd-cwd {
  margin-top: 4px;
  font-family: var(--mono);
  font-size: 11px;
  color: var(--ink-muted);
  overflow-wrap: anywhere;
}

.gb-cmd-impact {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--ink-sec);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.gb-diff-box {
  margin-bottom: 10px;
  border-radius: 11px;
  overflow: hidden;
  background: var(--bg-deep);
  border: 1px solid var(--border);
}

.gb-diff-pre {
  margin: 0;
  padding: 7px 0;
  max-height: 164px;
  overflow: auto;
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.5;
  tab-size: 2;
  scrollbar-width: thin;
}

.gb-diff-line { display: block; padding: 0 11px; white-space: pre; }
.gb-diff-line[data-kind="add"] { background: var(--diff-add-bg); color: var(--diff-add-ink); }
.gb-diff-line[data-kind="del"] { background: var(--diff-del-bg); color: var(--diff-del-ink); }
.gb-diff-line[data-kind="hunk"] { background: var(--diff-hunk-bg); color: var(--diff-hunk-ink); }

.gb-apr-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.gb-apr-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.gb-apr-actions {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-left: auto;
}

.gb-chev {
  transition: transform 0.16s ease;
  flex: none;
}
.gb-chev[data-open="true"] { transform: rotate(90deg); }

.gb-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.02);
  color: var(--ink-sec);
  font-size: 11.5px;
  font-weight: 500;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.gb-link-btn:hover { background: var(--bg-elev); border-color: var(--border-strong); color: var(--ink); }

.gb-btn-primary,
.gb-btn-tonal,
.gb-btn-danger,
.gb-btn-danger-solid,
.gb-btn-ghost {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  border-radius: 999px;
  font-size: 12.5px;
  line-height: 1;
  transition: transform 0.1s ease, filter 0.15s ease, background-color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}
.gb-btn-primary:active:not(:disabled),
.gb-btn-tonal:active:not(:disabled),
.gb-btn-danger:active:not(:disabled),
.gb-btn-danger-solid:active:not(:disabled) {
  transform: scale(0.975);
}

.gb-btn-primary {
  padding: 0 16px;
  border: 0;
  background: var(--cobalt-grad);
  color: #ffffff;
  font-weight: 580;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22), 0 4px 12px -4px rgba(51, 103, 232, 0.55);
}
.gb-btn-primary:hover:not(:disabled) {
  background: var(--cobalt-hover);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), 0 6px 16px -4px rgba(51, 103, 232, 0.65);
}

.gb-btn-tonal {
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  color: var(--ink);
  font-weight: 520;
}
.gb-btn-tonal:hover:not(:disabled) { background: var(--bg-hover); border-color: rgba(255, 255, 255, 0.22); }

/* 极简分裂放行按钮：左半直接放行，右半小箭头切换「允许同类」↔「允许所有命令」 */
.gb-split-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}
.gb-split-btn {
  display: inline-flex;
  align-items: stretch;
  height: 30px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  overflow: hidden;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.gb-split-btn:hover {
  border-color: rgba(255, 255, 255, 0.24);
}
.gb-root[data-theme="light"] .gb-split-btn:hover {
  border-color: rgba(18, 22, 31, 0.24);
}
.gb-split-main,
.gb-split-caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  background: transparent;
  color: var(--ink);
  font-size: 12.5px;
  line-height: 1;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.gb-split-main {
  padding: 0 10px 0 13px;
  font-weight: 520;
  white-space: nowrap;
}
.gb-split-caret {
  width: 26px;
  padding: 0 2px 0 0;
  border-left: 1px solid var(--border);
  color: var(--ink-sec);
}
.gb-split-main:hover:not(:disabled),
.gb-split-caret:hover:not(:disabled),
.gb-split-caret[aria-expanded="true"] {
  background: var(--bg-hover);
  color: var(--ink);
}
.gb-split-caret svg {
  transition: transform 0.16s ease;
  transform: rotate(90deg);
}
.gb-split-caret[aria-expanded="true"] svg {
  transform: rotate(-90deg);
}
.gb-split-menu {
  position: absolute;
  bottom: calc(100% + 7px);
  right: 0;
  min-width: 204px;
  padding: 5px;
  border-radius: 13px;
  background: var(--bg);
  border: 1px solid var(--border-strong);
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.44), 0 0 0 1px rgba(255, 255, 255, 0.04);
  display: flex;
  flex-direction: column;
  gap: 2px;
  z-index: 40;
  animation: gb-enter 0.14s ease both;
}
.gb-root[data-theme="light"] .gb-split-menu {
  box-shadow: 0 12px 28px rgba(18, 22, 31, 0.16);
}
.gb-split-opt {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--ink);
  text-align: left;
  transition: background-color 0.12s ease;
}
.gb-split-opt:hover {
  background: var(--bg-elev);
}
.gb-split-opt[aria-checked="true"] {
  background: var(--cobalt-soft);
}
.gb-split-opt-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.gb-split-opt-title {
  font-size: 12px;
  font-weight: 560;
  color: var(--ink);
}
.gb-split-opt[aria-checked="true"] .gb-split-opt-title {
  color: var(--cobalt-ink);
}
.gb-split-opt-hint {
  font-size: 10.5px;
  color: var(--ink-muted);
  line-height: 1.35;
}
.gb-split-check {
  font-size: 11px;
  color: var(--cobalt-ink);
  font-weight: 650;
  padding-top: 1px;
  flex: none;
}

/* 设置抽屉内已放行同类命令前缀小标签 */
.gb-prefix-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  padding: 2px 0 6px;
}
.gb-prefix-label {
  font-size: 11px;
  color: var(--ink-muted);
}
.gb-prefix-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px 2px 8px;
  border-radius: 999px;
  background: var(--cobalt-soft);
  color: var(--cobalt-ink);
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.3;
}
.gb-prefix-del {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  font-size: 12px;
  line-height: 1;
  opacity: 0.72;
}
.gb-prefix-del:hover:not(:disabled) {
  opacity: 1;
  background: rgba(255, 255, 255, 0.14);
}

.gb-btn-danger {
  padding: 0 14px;
  border: 1px solid color-mix(in srgb, var(--danger) 24%, transparent);
  background: var(--danger-soft);
  color: var(--danger);
  font-weight: 560;
}
.gb-btn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger) 22%, transparent);
  border-color: color-mix(in srgb, var(--danger) 42%, transparent);
}

.gb-btn-danger-solid {
  padding: 0 18px;
  border: 0;
  background: var(--danger-solid);
  color: #ffffff;
  font-weight: 580;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 4px 14px -4px rgba(217, 48, 37, 0.55);
}
.gb-btn-danger-solid:hover:not(:disabled) { filter: brightness(1.08); }
.gb-btn-danger-solid:disabled { box-shadow: none; }

.gb-btn-ghost {
  padding: 0 12px;
  border: 0;
  background: transparent;
  color: var(--ink-muted);
  font-size: 12px;
  font-weight: 500;
}
.gb-btn-ghost:hover:not(:disabled) { background: var(--bg-elev); color: var(--ink); }

.gb-running-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 4px;
  color: var(--ink-sec);
  font-size: 12.5px;
  font-weight: 500;
}

.gb-spinner {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 1.75px solid var(--border-strong);
  border-top-color: var(--ink);
  animation: gb-spin 0.78s linear infinite;
  flex: none;
}

@media (prefers-reduced-motion: reduce) {
  .gb-spinner { animation: none; }
}

/* ========================================================
 * 2. 轻量弹出抽屉（权限设置 / 最近记录）+ 统一勾选确认框
 * ======================================================== */
.gb-drawer {
  background: var(--bg);
  border: 1px solid var(--border-strong);
  border-radius: 18px;
  box-shadow:
    0 0 26px -8px rgba(75, 128, 255, 0.18),
    var(--shadow);
  overflow: visible;
  display: flex;
  flex-direction: column;
  max-height: var(--gb-top-max-h, 468px);
}

.gb-drawer[data-animate="true"] {
  animation: gb-enter 160ms cubic-bezier(0.2, 0.85, 0.25, 1);
}

.gb-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px 10px 15px;
  border-bottom: 1px solid var(--border);
}

.gb-drawer-title {
  font-size: 13px;
  font-weight: 580;
  letter-spacing: -0.01em;
  color: var(--ink);
  display: flex;
  align-items: center;
  gap: 8px;
}

.gb-drawer-body {
  padding: 14px 15px;
  overflow: auto;
  scrollbar-width: thin;
}

.gb-select-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.gb-proj-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px 0 10px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 560;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}
.gb-proj-trigger:hover { background: var(--bg-hover); }
.gb-proj-trigger[data-accent="cobalt"] {
  background: var(--cobalt-soft);
  border-color: color-mix(in srgb, var(--cobalt) 42%, var(--border));
  color: var(--cobalt-ink);
}
.gb-proj-trigger[data-accent="cobalt"]:hover {
  background: color-mix(in srgb, var(--cobalt) 22%, transparent);
}

.gb-proj-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  min-width: 212px;
  max-width: 300px;
  padding: 4px;
  border-radius: 12px;
  background: var(--bg);
  border: 1px solid var(--border-strong);
  box-shadow: var(--inner-highlight), var(--shadow);
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 2px;
  animation: gb-enter 120ms cubic-bezier(0.2, 0.85, 0.25, 1);
}

.gb-proj-row {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
}

.gb-proj-row > .gb-proj-item {
  flex: 1;
  min-width: 0;
}

.gb-proj-del-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--ink-muted);
  opacity: 0.68;
  transition: background-color 0.12s ease, color 0.12s ease, opacity 0.12s ease;
}
.gb-proj-row:hover .gb-proj-del-btn,
.gb-proj-del-btn:focus-visible {
  opacity: 1;
}
.gb-proj-del-btn:hover:not(:disabled) {
  background: var(--danger-soft);
  color: var(--danger);
  opacity: 1;
}
.gb-proj-del-btn:disabled {
  opacity: 0.38;
  cursor: wait;
}
.gb-proj-setdef-btn {
  flex: none;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--ink-muted);
  font-size: 11px;
  line-height: 20px;
  white-space: nowrap;
  opacity: 0.78;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease, opacity 0.12s ease;
}
.gb-proj-row:hover .gb-proj-setdef-btn,
.gb-proj-setdef-btn:focus-visible {
  opacity: 1;
}
.gb-proj-setdef-btn:hover:not(:disabled) {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent);
  opacity: 1;
}
.gb-proj-setdef-btn:disabled {
  opacity: 0.45;
  cursor: wait;
}

.gb-proj-confirm-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  padding: 5px 8px;
  border-radius: 8px;
  background: var(--danger-soft);
  border: 1px solid color-mix(in srgb, var(--danger) 28%, transparent);
}
.gb-proj-confirm-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 560;
  color: var(--danger);
}
.gb-proj-confirm-acts {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}
.gb-proj-confirm-ok,
.gb-proj-confirm-cancel {
  height: 22px;
  padding: 0 7px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 560;
  line-height: 1;
}
.gb-proj-confirm-ok {
  border: 0;
  background: var(--danger-solid);
  color: #fff;
}
.gb-proj-confirm-ok:hover:not(:disabled) { filter: brightness(1.08); }
.gb-proj-confirm-ok:disabled { opacity: 0.55; cursor: wait; }
.gb-proj-confirm-cancel {
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  color: var(--ink-sec);
}
.gb-proj-confirm-cancel:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--ink);
}

.gb-proj-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 6px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--ink-sec);
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.gb-proj-item:hover { background: var(--bg-elev); color: var(--ink); }
.gb-proj-item[aria-selected="true"] {
  background: var(--cobalt-soft);
  color: var(--cobalt-ink);
  font-weight: 580;
}
.gb-proj-item-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}
.gb-proj-item-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gb-proj-default {
  flex: none;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--bg-elev);
  border: 1px solid var(--border);
  font-size: 10px;
  font-weight: 550;
  color: var(--ink-muted);
}
.gb-proj-sep {
  height: 1px;
  margin: 3px 6px;
  background: var(--border);
}
.gb-proj-add {
  color: var(--cobalt-ink);
  font-weight: 560;
  justify-content: flex-start;
  gap: 6px;
}
.gb-proj-add:hover {
  background: var(--cobalt-soft);
  color: var(--cobalt-ink);
}

.gb-select {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  color: var(--ink);
  font-size: 11.5px;
  font-weight: 550;
  cursor: pointer;
}
.gb-select option { background: var(--bg); color: var(--ink); }

.gb-mode-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 10px;
}
@media (max-width: 520px) {
  .gb-mode-grid { grid-template-columns: 1fr; }
}

.gb-mode-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 12px 13px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--bg-deep);
  text-align: left;
  transition: border-color 0.16s ease, background-color 0.16s ease, transform 0.14s ease, box-shadow 0.16s ease;
}
.gb-mode-card:hover:not(:disabled) {
  background: var(--bg-elev);
  border-color: var(--border-strong);
  transform: translateY(-1px);
}
.gb-mode-card[aria-checked="true"] {
  background: var(--cobalt-soft);
  border-color: color-mix(in srgb, var(--cobalt) 52%, transparent);
  box-shadow: 0 0 18px -6px rgba(59, 113, 243, 0.34);
}
.gb-mode-card[data-auto="true"][aria-checked="true"] {
  background: var(--auto-soft);
  border-color: color-mix(in srgb, var(--auto) 48%, transparent);
  box-shadow: 0 0 18px -6px var(--auto-glow);
}
.gb-mode-card[data-danger="true"][aria-checked="true"] {
  background: var(--danger-soft);
  border-color: color-mix(in srgb, var(--danger) 50%, transparent);
  box-shadow: 0 0 18px -6px rgba(229, 73, 63, 0.32);
}

.gb-mode-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
}

.gb-mode-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 580;
  color: var(--ink);
}
.gb-mode-desc {
  font-size: 11.5px;
  color: var(--ink-muted);
  line-height: 1.48;
}
.gb-mode-card[aria-checked="true"] .gb-mode-desc { color: var(--ink-sec); }

.gb-custom-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  margin-bottom: 10px;
  border-radius: 11px;
  background: var(--bg-deep);
  border: 1px solid var(--border-strong);
  font-size: 12px;
  color: var(--ink-sec);
  line-height: 1.45;
}
.gb-custom-summary[data-elevated="true"] {
  background: var(--auto-soft);
  border-color: var(--auto-border);
  color: var(--auto-ink);
}

/* 摘要区单行开关：自动跳过网页权限确认 */
.gb-switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 13px;
  margin-bottom: 10px;
  border-radius: 13px;
  background: var(--bg-deep);
  border: 1px solid var(--border);
  transition: border-color 0.15s ease;
}
.gb-switch-row[data-on="true"] {
  border-color: color-mix(in srgb, var(--cobalt) 36%, var(--border));
}

.gb-switch-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.gb-switch-info { min-width: 0; }
.gb-switch-title { font-size: 12.5px; font-weight: 540; color: var(--ink); }
.gb-switch-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.gb-risk-tip {
  padding: 10px 12px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--cobalt) 10%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--cobalt) 22%, var(--border));
  color: var(--ink);
  font-size: 12px;
  line-height: 1.55;
}
.gb-risk-tip strong {
  display: block;
  margin-bottom: 3px;
  font-size: 12px;
  font-weight: 600;
  color: var(--cobalt-ink);
}
.gb-risk-tip p {
  margin: 0;
  color: var(--ink);
}

.gb-risk-warning {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--ink-muted);
}
.gb-risk-warning strong {
  display: block;
  font-size: 12px;
  font-weight: 600;
  color: var(--danger);
}
.gb-risk-warning p {
  margin: 0;
}
.gb-risk-warning a {
  color: var(--cobalt-ink);
  font-weight: 500;
  text-decoration: none;
  white-space: nowrap;
}
.gb-risk-warning a:hover {
  text-decoration: underline;
}

.gb-tunnel-alert {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: 14px;
  background: var(--bg-grad);
  border: 1px solid color-mix(in srgb, var(--warn, #e5a00d) 45%, var(--border-strong));
  box-shadow: var(--shadow, 0 8px 26px rgba(0, 0, 0, 0.24));
  animation: gb-enter 0.18s ease-out;
}
.gb-tunnel-alert-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.gb-tunnel-alert-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
}
.gb-tunnel-alert-desc {
  font-size: 12px;
  line-height: 1.55;
  color: var(--ink-sec, var(--ink-muted));
}
.gb-tunnel-alert-err {
  font-size: 11.5px;
  color: var(--danger);
}
.gb-tunnel-alert-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.gb-toggle-pill {
  position: relative;
  width: 40px;
  height: 22px;
  flex: none;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  padding: 0;
  transition: background-color 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
}
.gb-toggle-pill::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--ink-muted);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), background-color 0.18s ease;
}
.gb-toggle-pill[aria-checked="true"] {
  background: var(--cobalt-grad);
  border-color: transparent;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--cobalt) 18%, transparent);
}
.gb-toggle-pill[aria-checked="true"]::after {
  transform: translateX(18px);
  background: #ffffff;
}

/* 统一风险勾选确认盒（精致暗黑自定义复选框 + 均匀柔红光晕，未勾选不可点确认） */
.gb-risk-confirm {
  background: var(--bg-deep);
  border: 1px solid color-mix(in srgb, var(--danger) 44%, var(--border));
  border-radius: 14px;
  padding: 15px 16px;
  box-shadow: 0 0 22px -6px rgba(229, 73, 63, 0.24);
  display: flex;
  flex-direction: column;
  gap: 12px;
  animation: gb-enter 150ms cubic-bezier(0.2, 0.85, 0.25, 1);
}

.gb-risk-head {
  display: flex;
  align-items: center;
  gap: 9px;
}

.gb-risk-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--danger);
}

.gb-risk-msg {
  margin: 0;
  font-size: 13px;
  color: var(--ink);
  line-height: 1.58;
}

.gb-risk-check {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 11px;
  background: var(--bg);
  border: 1px solid var(--border);
  font-size: 12.5px;
  color: var(--ink-sec);
  cursor: pointer;
  user-select: none;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}
.gb-risk-check:hover {
  border-color: var(--border-strong);
  color: var(--ink);
}
.gb-risk-check[data-checked="true"] {
  border-color: color-mix(in srgb, var(--danger) 48%, transparent);
  background: color-mix(in srgb, var(--danger) 8%, var(--bg));
  color: var(--ink);
}

.gb-risk-check input[type="checkbox"] {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: 17px;
  height: 17px;
  margin: 0;
  flex: none;
  border-radius: 5px;
  border: 1.5px solid var(--border-strong);
  background: var(--bg-deep);
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}
.gb-risk-check:hover input[type="checkbox"] {
  border-color: color-mix(in srgb, var(--danger) 65%, var(--border-strong));
}
.gb-risk-check input[type="checkbox"]:checked {
  border-color: #df3f35;
  background: #df3f35;
  box-shadow: 0 0 0 3px rgba(223, 63, 53, 0.2);
}
.gb-risk-check input[type="checkbox"]:checked::after {
  content: "";
  position: absolute;
  left: 5px;
  top: 2px;
  width: 4.5px;
  height: 8.5px;
  border: solid #ffffff;
  border-width: 0 2px 2px 0;
  transform: rotate(42deg);
}

.gb-risk-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

/* 添加工作区表单 & 空状态卡片 */
.gb-empty-box {
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 18px 16px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
.gb-empty-title {
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ink);
}
.gb-empty-sub {
  margin: 0 0 4px;
  font-size: 12px;
  color: var(--ink-muted);
  line-height: 1.55;
}

.gb-ws-box {
  background: var(--bg-deep);
  border: 1px solid color-mix(in srgb, var(--cobalt) 36%, var(--border));
  border-radius: 14px;
  padding: 15px 16px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  animation: gb-enter 150ms cubic-bezier(0.2, 0.85, 0.25, 1);
}
.gb-ws-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.gb-ws-head-main {
  display: flex;
  align-items: center;
  gap: 9px;
}
.gb-ws-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--ink);
}
.gb-ws-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--ink-muted);
  line-height: 1.48;
}
.gb-ws-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.gb-ws-label {
  font-size: 11.5px;
  font-weight: 560;
  color: var(--ink-sec);
}
.gb-ws-input {
  width: 100%;
  box-sizing: border-box;
  height: 34px;
  padding: 0 11px;
  border-radius: 9px;
  border: 1px solid var(--border-strong);
  background: var(--bg);
  color: var(--ink);
  font: 12.5px/1.4 var(--mono);
  outline: none;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.gb-ws-input::placeholder {
  color: var(--ink-muted);
  font-family: inherit;
}
.gb-ws-input:focus {
  border-color: var(--cobalt);
  box-shadow: 0 0 0 3px var(--cobalt-soft);
}
.gb-ws-input:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.gb-ws-check {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 11px;
  border-radius: 10px;
  background: var(--bg);
  border: 1px solid var(--border);
  font-size: 12px;
  color: var(--ink-sec);
  cursor: pointer;
  user-select: none;
  transition: border-color 0.14s ease, background-color 0.14s ease, color 0.14s ease;
}
.gb-ws-check:hover {
  border-color: var(--border-strong);
  color: var(--ink);
}
.gb-ws-check[data-checked="true"] {
  border-color: color-mix(in srgb, var(--cobalt) 46%, transparent);
  background: color-mix(in srgb, var(--cobalt) 8%, var(--bg));
  color: var(--ink);
}
.gb-ws-check input[type="checkbox"] {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: 16px;
  height: 16px;
  margin: 0;
  flex: none;
  border-radius: 5px;
  border: 1.5px solid var(--border-strong);
  background: var(--bg-deep);
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}
.gb-ws-check input[type="checkbox"]:checked {
  border-color: var(--cobalt);
  background: var(--cobalt);
  box-shadow: 0 0 0 3px var(--cobalt-soft);
}
.gb-ws-check input[type="checkbox"]:checked::after {
  content: "";
  position: absolute;
  left: 4.5px;
  top: 1.5px;
  width: 4px;
  height: 8px;
  border: solid #ffffff;
  border-width: 0 2px 2px 0;
  transform: rotate(42deg);
}
.gb-ws-error {
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--danger-soft);
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.48;
}
.gb-ws-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.gb-more-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px 4px 4px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-muted);
  font-size: 12px;
  font-weight: 500;
  transition: color 0.14s ease, background-color 0.14s ease;
}
.gb-more-toggle:hover { color: var(--ink); background: var(--bg-elev); }

.gb-advanced-wrap {
  margin-top: 10px;
  padding-top: 11px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.gb-perm-cols {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 620px) {
  .gb-perm-cols { grid-template-columns: 1fr; }
}

.gb-box {
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-radius: 13px;
  padding: 11px 13px;
}
.gb-box-danger { border-color: color-mix(in srgb, var(--danger) 30%, var(--border)); }

.gb-box-title {
  margin: 0 0 8px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ink-muted);
}
.gb-box-danger .gb-box-title { color: var(--danger); }

.gb-prow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 0;
}
.gb-prow + .gb-prow { border-top: 1px solid var(--border); }
.gb-prow-info { min-width: 0; }
.gb-prow-name { font-size: 12.5px; font-weight: 520; color: var(--ink); }
.gb-prow-sub { font-size: 11px; color: var(--ink-muted); line-height: 1.35; }
.gb-prow-sub.warn { color: var(--danger); }

.gb-tri {
  display: inline-grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  background: var(--bg);
  border: 1px solid var(--border);
  flex: none;
}

.gb-tri-btn {
  padding: 3px 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-muted);
  font-size: 11px;
  font-weight: 500;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.gb-tri-btn:hover:not(:disabled) { color: var(--ink); }
.gb-tri-btn[aria-checked="true"][data-v="allow"] { background: var(--ok-soft); color: var(--ok); font-weight: 600; }
.gb-tri-btn[aria-checked="true"][data-v="ask"] { background: var(--cobalt-soft); color: var(--cobalt-ink); font-weight: 600; }
.gb-tri-btn[aria-checked="true"][data-v="deny"] { background: var(--danger-soft); color: var(--danger); font-weight: 600; }

.gb-perm-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.gb-list-row {
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 10px 12px;
  margin-bottom: 8px;
}
.gb-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 3px;
}
.gb-log-details { margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--border); }
.gb-log-details summary { cursor: pointer; font-size: 11.5px; color: var(--cobalt-ink); }
.gb-log-pre {
  margin: 6px 0 0;
  padding: 7px 9px;
  border-radius: 9px;
  background: var(--bg);
  border: 1px solid var(--border);
  font-family: var(--mono);
  font-size: 11px;
  max-height: 130px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.gb-empty {
  text-align: center;
  padding: 20px 12px;
  color: var(--ink-muted);
  font-size: 12.5px;
}

/* ========================================================
 * 3. 输入框下方精致浮岛单行控制条 + 同款旋转流光光晕（调用 MCP 时亮起）
 * ======================================================== */
.gb-bar-shell {
  --bar-orbit-dur: 3.4s;
  --bar-orbit-grad: conic-gradient(
    from 0deg,
    rgba(62, 118, 255, 0.14) 0deg,
    rgba(62, 118, 255, 0.16) 195deg,
    rgba(59, 113, 243, 0.56) 248deg,
    rgba(104, 162, 255, 0.88) 286deg,
    rgba(168, 208, 255, 0.98) 312deg,
    rgba(68, 126, 255, 0.62) 338deg,
    rgba(62, 118, 255, 0.14) 360deg
  );
  position: relative;
  isolation: isolate;
  width: 100%;
  border-radius: 999px;
  padding: 1.5px;
}

.gb-bar-shell[data-call-mode="pending"] {
  --bar-orbit-dur: 5.6s;
}

.gb-bar-shell[data-risk="high"] {
  --bar-orbit-grad: conic-gradient(
    from 0deg,
    rgba(235, 92, 82, 0.14) 0deg,
    rgba(235, 92, 82, 0.16) 195deg,
    rgba(229, 73, 63, 0.58) 248deg,
    rgba(244, 128, 118, 0.88) 286deg,
    rgba(255, 184, 176, 0.96) 312deg,
    rgba(235, 92, 82, 0.62) 338deg,
    rgba(235, 92, 82, 0.14) 360deg
  );
}

.gb-bar-halo,
.gb-bar-ring {
  --glow-op: 1;
  position: absolute;
  pointer-events: none;
  overflow: hidden;
  border-radius: 999px;
  opacity: var(--glow-op);
}

.gb-bar-halo {
  --glow-op: 0.54;
  inset: -2px;
  filter: blur(10px);
  z-index: -2;
}

.gb-root[data-theme="light"] .gb-bar-halo {
  --glow-op: 0.36;
}

.gb-bar-ring {
  inset: 0;
  z-index: -1;
}

.gb-bar-shell[data-glow="on"] .gb-bar-halo,
.gb-bar-shell[data-glow="on"] .gb-bar-ring {
  animation: gb-bar-glow-in 340ms ease-out both;
}

.gb-bar-shell[data-glow="fading"] .gb-bar-halo,
.gb-bar-shell[data-glow="fading"] .gb-bar-ring {
  animation: gb-bar-glow-out 1100ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

/* 上方弹出卡片时，下方灵动岛/控制条光晕暂停旋转，转为柔和对称的静止光环 */
.gb-bar-shell[data-glow-paused="true"] .gb-bar-orbit {
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  aspect-ratio: auto;
  transform: none;
  animation: none;
  background: linear-gradient(
    90deg,
    rgba(62, 118, 255, 0.24) 0%,
    rgba(104, 162, 255, 0.68) 32%,
    rgba(168, 208, 255, 0.84) 50%,
    rgba(104, 162, 255, 0.68) 68%,
    rgba(62, 118, 255, 0.24) 100%
  );
}
.gb-bar-shell[data-glow-paused="true"][data-risk="high"] .gb-bar-orbit {
  background: linear-gradient(
    90deg,
    rgba(235, 92, 82, 0.24) 0%,
    rgba(244, 128, 118, 0.68) 32%,
    rgba(255, 184, 176, 0.84) 50%,
    rgba(244, 128, 118, 0.68) 68%,
    rgba(235, 92, 82, 0.24) 100%
  );
}
.gb-bar-shell[data-glow-paused="true"] .gb-bar-halo {
  --glow-op: 0.34;
}
.gb-bar-shell[data-glow-paused="true"] .gb-bar-live-dot {
  animation: none;
}
.gb-root[data-theme="light"] .gb-bar-shell[data-glow-paused="true"] .gb-bar-halo {
  --glow-op: 0.22;
}

.gb-bar-orbit {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 150%;
  min-width: 960px;
  min-height: 960px;
  aspect-ratio: 1;
  background: var(--bar-orbit-grad);
  transform: translate(-50%, -50%) rotate(0deg);
  animation: gb-orbit var(--bar-orbit-dur) linear infinite;
  will-change: transform;
}

@keyframes gb-bar-glow-in {
  from { opacity: 0; }
  to { opacity: var(--glow-op, 1); }
}

@keyframes gb-bar-glow-out {
  from { opacity: var(--glow-op, 1); }
  to { opacity: 0; }
}

@keyframes gb-bar-border-return {
  from { border-color: transparent; }
  to { border-color: var(--border-strong); }
}

@keyframes gb-bar-island-border-return {
  from { border-color: transparent; }
  to { border-color: var(--island-border, rgba(255, 255, 255, 0.26)); }
}

@keyframes gb-live-pulse {
  0% { box-shadow: 0 0 0 0 rgba(104, 162, 255, 0.65); }
  70% { box-shadow: 0 0 0 5px rgba(104, 162, 255, 0); }
  100% { box-shadow: 0 0 0 0 rgba(104, 162, 255, 0); }
}

@media (prefers-reduced-motion: reduce) {
  .gb-bar-orbit {
    animation: none;
    background: color-mix(in srgb, var(--cobalt) 44%, transparent);
  }
  .gb-bar-shell[data-risk="high"] .gb-bar-orbit {
    background: color-mix(in srgb, var(--danger) 48%, transparent);
  }
}

.gb-bar {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px 5px 13px;
  border-radius: 999px;
  background: var(--bg);
  border: 1px solid var(--border-strong);
  box-shadow: 0 0 18px -8px rgba(75, 128, 255, 0.16), var(--shadow-bar);
  font-size: 11.5px;
  color: var(--ink-sec);
  white-space: nowrap;
  overflow: hidden;
  transition: background-color 260ms ease, border-color 720ms ease, box-shadow 780ms ease, padding 260ms ease;
}

/* 旋转光晕亮起时隐藏静态描边，让 1.5px 流动光环无缝充当机身发光边框；熄灭淡出期间柔和接回原边框 */
.gb-bar-shell[data-glow="on"] .gb-bar {
  border-color: transparent;
  box-shadow: none;
}

.gb-bar-shell[data-glow="on"] .gb-bar[data-island="true"] {
  border-color: transparent;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

.gb-bar-shell[data-glow="fading"] .gb-bar {
  animation: gb-bar-border-return 980ms ease both;
}

.gb-bar-shell[data-glow="fading"] .gb-bar[data-island="true"] {
  animation: gb-bar-island-border-return 980ms ease both;
}

.gb-bar-live-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  border: 0;
  background: transparent;
  max-width: 100%;
  min-width: 0;
  flex: 0 1 auto;
  animation: gb-enter 160ms cubic-bezier(0.2, 0.85, 0.25, 1);
}

.gb-bar-live-group[data-risk="high"] {
  background: transparent;
  border: 0;
}

.gb-bar-live {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 2px;
  border-radius: 0;
  background: transparent;
  border: 0;
  color: var(--ink-sec);
  font-size: 11.5px;
  font-weight: 480;
  white-space: nowrap;
  max-width: 100%;
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  animation: gb-enter 160ms cubic-bezier(0.2, 0.85, 0.25, 1);
}

.gb-bar-live-group .gb-bar-live {
  height: 100%;
  border: 0;
  border-radius: 0;
  background: transparent;
  padding: 0 2px;
  animation: none;
}

.gb-bar-live-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@keyframes gb-live-fade-out {
  from {
    opacity: 1;
    transform: translateY(0);
  }
  to {
    opacity: 0;
    transform: translateY(1px);
  }
}

.gb-bar-live[data-fading="true"] {
  animation: gb-live-fade-out 1200ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

.gb-bar-live[data-risk="high"] {
  background: transparent;
  border: 0;
  color: var(--danger);
  font-weight: 540;
}

.gb-bar-live-group[data-risk="high"] .gb-bar-live {
  background: transparent;
}

.gb-bar-live-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--cobalt);
  animation: gb-live-pulse 1.5s ease-out infinite;
}

.gb-bar-live[data-risk="high"] .gb-bar-live-dot {
  background: var(--danger);
}

.gb-stop-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 20px;
  padding: 0 6px;
  border: 1px solid color-mix(in srgb, var(--danger) 32%, transparent);
  border-radius: 999px;
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 11px;
  font-weight: 580;
  white-space: nowrap;
  flex: none;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, transform 0.1s ease;
}
.gb-stop-pill:hover:not(:disabled) {
  background: color-mix(in srgb, var(--danger) 24%, transparent);
}
.gb-stop-pill:active:not(:disabled) { transform: scale(0.94); }
.gb-stop-pill:disabled { opacity: 0.6; cursor: default; }
.gb-stop-sq {
  width: 6.5px;
  height: 6.5px;
  border-radius: 1.5px;
  background: currentColor;
  flex: none;
}

/* 顶部灵动岛形态（首页停泊）：同节点单结构，紧凑态与展开态通过外框宽 + 内部抽屉区双向对称过渡 */
.gb-bar[data-island="true"] {
  --island-border: rgba(255, 255, 255, 0.26);
  justify-content: flex-start;
  background: #090a0e;
  border-color: var(--island-border);
  padding: 5px 10px 5px 14px;
  gap: 0;
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.36);
}

.gb-root[data-theme="light"] .gb-bar[data-island="true"] {
  --island-border: rgba(15, 23, 42, 0.24);
  background: #ffffff;
  border-color: var(--island-border);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.1);
}

.gb-bar[data-island="true"] .gb-brand-pill {
  gap: 7px;
  margin-right: 0;
  font-size: 12px;
  line-height: 20px;
  flex: none;
}
.gb-bar[data-island="true"] .gb-brand-pill img,
.gb-bar[data-island="true"] .gb-brand-pill svg {
  width: 15px;
  height: 15px;
  flex: none;
}

/* 顶部灵动岛右侧抽屉区：展开时向外滑出显露，收回时留在 DOM 内向内滑回并淡出，绝不瞬间消失 */
.gb-bar[data-island="true"] .gb-island-extra {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  white-space: nowrap;
  padding-left: 7px;
  opacity: 1;
  transform: translateX(0);
  visibility: visible;
  transition:
    opacity 220ms ease 45ms,
    transform 340ms cubic-bezier(0.22, 1, 0.36, 1),
    visibility 0ms linear 0ms;
}

/* 顶部灵动岛默认收拢态：左右严格对称（左 14px + 图标与名称 + 右 14px），悬停/点击/有活动时双向抽屉展开/收回 */
.gb-bar[data-island="true"][data-island-compact="true"] {
  padding: 5px 14px;
  cursor: pointer;
}
.gb-bar[data-island="true"][data-island-compact="true"]:hover {
  background: #101219;
  border-color: rgba(255, 255, 255, 0.42);
}
.gb-root[data-theme="light"] .gb-bar[data-island="true"][data-island-compact="true"]:hover {
  background: #f8fafd;
  border-color: rgba(15, 23, 42, 0.38);
}
.gb-bar[data-island="true"][data-island-compact="true"] .gb-island-extra {
  opacity: 0;
  transform: translateX(-10px);
  visibility: hidden;
  pointer-events: none;
  transition:
    opacity 210ms ease 25ms,
    transform 300ms cubic-bezier(0.32, 0.94, 0.54, 1),
    visibility 0ms linear 250ms;
}
.gb-bar-btn-text-cap {
  display: inline-block;
  max-width: 148px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gb-bar[data-island="true"] .gb-bar-btn-text-cap {
  max-width: 164px;
}

/* 返程飞回顶部灵动岛前半程：平滑淡出右侧扩展抽屉，随后自然切回居中紧凑小药丸 */
.gb-bar[data-shuttle-returning="true"] .gb-island-extra,
.gb-bar[data-shuttle-returning="true"] .gb-bar-right,
.gb-bar[data-shuttle-returning="true"] .gb-island-sep,
.gb-bar[data-shuttle-returning="true"] .gb-dot {
  opacity: 0;
  transform: translateX(-8px);
  transition: opacity 150ms ease, transform 200ms ease;
  pointer-events: none;
}

.gb-bar-left {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  flex: 1 1 auto;
  min-width: 0;
  overflow: visible;
}

.gb-bar-left[data-records-trigger="true"] {
  height: 25px;
  padding: 0 8px 0 5px;
  margin-left: -5px;
  border-radius: 999px;
  cursor: pointer;
  transition: background-color 0.14s ease;
}

.gb-bar-left[data-records-trigger="true"]:hover {
  background: color-mix(in srgb, var(--bg-elev) 72%, transparent);
}

.gb-bar-left[data-records-trigger="true"][data-active="true"] {
  background: var(--bg-elev);
}

.gb-bar-left[data-records-trigger="true"]:hover .gb-bar-live {
  color: var(--ink);
}

.gb-bar-records-hint {
  font-size: 11px;
  font-weight: 450;
  color: var(--ink-muted);
  opacity: 0;
  transition: opacity 0.16s ease;
  pointer-events: none;
  user-select: none;
  white-space: nowrap;
}

.gb-bar-left[data-records-trigger="true"]:hover .gb-bar-records-hint,
.gb-bar-left[data-records-trigger="true"]:focus-visible .gb-bar-records-hint {
  opacity: 0.72;
}

.gb-bar-left[data-records-trigger="true"][data-active="true"] .gb-bar-records-hint {
  opacity: 0.88;
  color: var(--ink-sec);
}

.gb-bar-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: nowrap;
  flex: 0 0 auto;
}

.gb-island-sep {
  display: none;
  width: 1px;
  height: 14px;
  background: var(--border-strong);
  flex: none;
}

.gb-bar[data-island="true"] .gb-island-sep {
  display: inline-block;
}

.gb-brand-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 560;
  letter-spacing: -0.01em;
  color: var(--ink);
  margin-right: 2px;
}

.gb-bar-sep {
  width: 1px;
  height: 12px;
  background: var(--border-strong);
  margin: 0 2px;
  flex: none;
}

.gb-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink-muted);
  flex: none;
}
.gb-dot[data-s="ready"] {
  background: var(--ok);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 20%, transparent);
}
.gb-dot[data-s="calling"] {
  background: var(--cobalt);
  animation: gb-live-pulse 1.5s ease-out infinite;
}
.gb-dot[data-s="calling-paused"] {
  background: var(--cobalt);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--cobalt) 22%, transparent);
}
.gb-dot[data-s="calling-high"] {
  background: var(--danger);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 24%, transparent);
}
.gb-dot[data-s="offline"] { background: var(--warn); }
.gb-dot[data-s="error"] { background: var(--danger); }
.gb-dot[data-absorb="true"] {
  animation: gb-dot-absorb 620ms cubic-bezier(0.22, 1, 0.36, 1) both !important;
}

@keyframes gb-dot-absorb {
  0% {
    transform: scale(1);
    box-shadow: 0 0 0 2px color-mix(in srgb, var(--cobalt) 32%, transparent);
  }
  42% {
    transform: scale(1.65);
    box-shadow: 0 0 12px 3px color-mix(in srgb, var(--cobalt) 72%, transparent);
  }
  100% {
    transform: scale(1);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 20%, transparent);
  }
}

.gb-bar-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 25px;
  padding: 0 9px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--ink-muted);
  font-size: 11.5px;
  font-weight: 520;
  white-space: nowrap;
  flex: none;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.gb-bar-icon-btn {
  padding: 0 6px;
  min-width: 25px;
  justify-content: center;
  gap: 3px;
}
.gb-bar-count {
  display: inline-block;
  font-size: 10.5px;
  font-weight: 620;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.gb-bar-count[data-tick="true"] {
  animation: gb-count-step 250ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes gb-count-step {
  0% { opacity: 0.35; transform: translateY(-4px) scale(1.22); }
  100% { opacity: 1; transform: translateY(0) scale(1); }
}

/* 激活按钮形态变换：插头旋转融合成小点 -> 变色为绿 -> 展开成对号 */
.gb-bar-btn[data-morphing="true"] {
  animation: gb-act-btn-morph 1150ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes gb-act-btn-morph {
  0%, 36% {
    background: var(--cobalt-soft);
    border-color: color-mix(in srgb, var(--cobalt) 30%, transparent);
    color: var(--cobalt-ink);
  }
  64%, 100% {
    background: var(--ok-soft);
    border-color: color-mix(in srgb, var(--ok) 32%, transparent);
    color: var(--ok);
  }
}
.gb-act-morph {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 13px;
}
.gb-act-plug,
.gb-act-check,
.gb-act-dot {
  position: absolute;
  inset: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}
.gb-act-plug {
  color: var(--cobalt-ink);
  animation: gb-act-plug-spin 1150ms cubic-bezier(0.4, 0, 0.2, 1) both;
}
@keyframes gb-act-plug-spin {
  0% { opacity: 1; transform: rotate(0deg) scale(1); }
  34% { opacity: 0; transform: rotate(240deg) scale(0.12); }
  100% { opacity: 0; transform: rotate(240deg) scale(0); }
}
.gb-act-dot {
  width: 6px;
  height: 6px;
  margin: auto;
  border-radius: 50%;
  background: var(--cobalt);
  box-shadow: 0 0 8px color-mix(in srgb, var(--cobalt) 60%, transparent);
  animation: gb-act-dot-morph 1150ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes gb-act-dot-morph {
  0%, 18% { opacity: 0; transform: scale(0.2); background: var(--cobalt); }
  36% {
    opacity: 1;
    transform: scale(1.15);
    background: var(--cobalt);
    box-shadow: 0 0 8px color-mix(in srgb, var(--cobalt) 65%, transparent);
  }
  58% {
    opacity: 1;
    transform: scale(1.3);
    background: var(--ok);
    box-shadow: 0 0 12px color-mix(in srgb, var(--ok) 78%, transparent);
  }
  72%, 100% {
    opacity: 0;
    transform: scale(0.25);
    background: var(--ok);
    box-shadow: 0 0 0 transparent;
  }
}
.gb-act-check {
  color: var(--ok);
  animation: gb-act-check-expand 1150ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.gb-act-check svg path {
  stroke-dasharray: 28;
  stroke-dashoffset: 28;
  animation: gb-act-check-draw 1150ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
@keyframes gb-act-check-expand {
  0%, 58% { opacity: 0; transform: scale(0.3) rotate(-26deg); }
  82% { opacity: 1; transform: scale(1.12) rotate(4deg); }
  100% { opacity: 1; transform: scale(1) rotate(0deg); }
}
@keyframes gb-act-check-draw {
  0%, 60% { stroke-dashoffset: 28; }
  94%, 100% { stroke-dashoffset: 0; }
}

/* 消息归零粒子飞向最左侧光点层 */
.gb-particle-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: visible;
  z-index: 8;
}
.gb-note-particle {
  position: absolute;
  left: 0;
  top: 0;
  border-radius: 50%;
  background: var(--cobalt);
  box-shadow: 0 0 7px color-mix(in srgb, var(--cobalt) 85%, transparent);
  will-change: transform, opacity;
  animation: gb-particle-fly var(--dur, 580ms) cubic-bezier(0.32, 0.08, 0.24, 1) var(--delay, 0ms) forwards;
}
.gb-note-particle[data-tone="warn"] {
  background: var(--warn);
  box-shadow: 0 0 7px color-mix(in srgb, var(--warn) 85%, transparent);
}
@keyframes gb-particle-fly {
  0% {
    opacity: 0;
    transform: translate3d(var(--sx), var(--sy), 0) scale(0.4);
  }
  18% {
    opacity: 1;
    transform: translate3d(var(--bx), var(--by), 0) scale(1.15);
  }
  62% {
    opacity: 0.95;
    transform: translate3d(var(--mx), var(--my), 0) scale(0.9);
  }
  92% {
    opacity: 0.85;
    transform: translate3d(var(--tx), var(--ty), 0) scale(0.55);
  }
  100% {
    opacity: 0;
    transform: translate3d(var(--tx), var(--ty), 0) scale(0.15);
  }
}

@media (prefers-reduced-motion: reduce) {
  .gb-bar-btn[data-morphing="true"],
  .gb-act-plug,
  .gb-act-dot,
  .gb-act-check,
  .gb-act-check svg path,
  .gb-bar-count[data-tick="true"],
  .gb-dot[data-absorb="true"],
  .gb-note-particle {
    animation: none !important;
  }
}
.gb-bar-btn:hover { background: var(--bg-elev); color: var(--ink); }
.gb-bar-btn[data-active="true"] {
  background: var(--bg-elev);
  border-color: var(--border-strong);
  color: var(--ink);
}
.gb-bar-btn[data-tone="cobalt"] {
  background: var(--cobalt-soft);
  border-color: color-mix(in srgb, var(--cobalt) 26%, transparent);
  color: var(--cobalt-ink);
  font-weight: 580;
}
.gb-bar-btn[data-tone="cobalt"]:hover {
  background: color-mix(in srgb, var(--cobalt) 24%, transparent);
}
.gb-bar-btn[data-tone="warn"] {
  background: var(--warn-soft);
  border-color: color-mix(in srgb, var(--warn) 26%, transparent);
  color: var(--warn);
  font-weight: 560;
}
.gb-bar-btn[data-tone="auto"] {
  background: var(--auto-soft);
  border-color: var(--auto-border);
  color: var(--auto-ink);
  font-weight: 560;
}
.gb-bar-btn[data-tone="auto"]:hover {
  background: color-mix(in srgb, var(--auto) 20%, transparent);
  border-color: color-mix(in srgb, var(--auto) 44%, transparent);
}
.gb-bar-btn[data-tone="danger"] {
  background: var(--danger-soft);
  border-color: color-mix(in srgb, var(--danger) 28%, transparent);
  color: var(--danger);
  font-weight: 560;
}
.gb-bar-btn[data-tone="ok"] {
  background: var(--ok-soft);
  border-color: color-mix(in srgb, var(--ok) 32%, transparent);
  color: var(--ok);
  font-weight: 580;
}

.gb-connector-picker {
  width: 100%;
  max-width: 460px;
  align-self: center;
  padding: 13px 15px;
  border-radius: 16px;
  background: var(--bg-grad);
  border: 1px solid var(--border-strong);
  box-shadow: var(--inner-highlight), var(--shadow);
  display: flex;
  flex-direction: column;
  gap: 10px;
  animation: gb-enter 160ms cubic-bezier(0.2, 0.85, 0.25, 1);
}
.gb-connector-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.gb-connector-picker-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
}
.gb-connector-picker-sub {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-sec);
}
.gb-connector-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.gb-connector-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--cobalt) 34%, var(--border-strong));
  background: var(--cobalt-soft);
  color: var(--cobalt-ink);
  font-size: 12px;
  font-weight: 560;
  transition: background-color 0.14s ease, border-color 0.14s ease;
}
.gb-connector-chip:hover {
  background: color-mix(in srgb, var(--cobalt) 24%, transparent);
  border-color: color-mix(in srgb, var(--cobalt) 55%, transparent);
}
.gb-connector-inline-form {
  display: flex;
  align-items: center;
  gap: 8px;
}
.gb-connector-inline-form .gb-ws-input {
  flex: 1 1 auto;
  min-width: 0;
}
.gb-connector-inline-form .gb-btn-primary,
.gb-connector-inline-form .gb-btn-ghost {
  flex: none;
  white-space: nowrap;
}

.gb-toast {
  display: inline-flex;
  align-items: center;
  align-self: center;
  max-width: 100%;
  gap: 6px;
  padding: 7px 13px;
  border-radius: 999px;
  background: var(--bg-elev);
  border: 1px solid var(--border-strong);
  color: var(--ink);
  font-size: 12px;
  font-weight: 500;
  box-shadow: var(--inner-highlight), var(--shadow);
  animation: gb-enter 150ms cubic-bezier(0.2, 0.85, 0.25, 1);
}
.gb-toast[data-tone="ok"] {
  background: color-mix(in srgb, var(--ok) 18%, var(--bg-elev));
  border-color: color-mix(in srgb, var(--ok) 38%, var(--border-strong));
  color: var(--ok);
}
.gb-toast[data-tone="error"] {
  background: var(--danger-solid);
  border-color: transparent;
  color: #ffffff;
}

/* ========================================================
 * 4. 首次未安装 / 服务离线 3 步新手引导卡片
 * ======================================================== */
.gb-setup {
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.gb-setup-intro {
  margin: 0;
  font-size: 12.5px;
  color: var(--ink-sec);
  line-height: 1.55;
}

.gb-setup-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.gb-setup-step {
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 9px 11px;
}

.gb-setup-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.gb-setup-num {
  width: 19px;
  height: 19px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--cobalt-soft);
  color: var(--cobalt-ink);
  font-size: 11px;
  font-weight: 600;
  flex: none;
}

.gb-setup-title {
  font-size: 12.5px;
  font-weight: 560;
  color: var(--ink);
}

.gb-setup-cmd-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--bg);
  border: 1px solid var(--border);
}

.gb-setup-cmd {
  font-family: var(--mono);
  font-size: 11.5px;
  color: var(--code-accent);
  overflow-wrap: anywhere;
  line-height: 1.4;
}

.gb-copy-btn {
  flex: none;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--bg-elev);
  color: var(--ink);
  font-size: 11px;
  font-weight: 540;
}
.gb-copy-btn:hover { background: var(--bg-hover); }

.gb-setup-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

/* ========================================================
 * 5. 中途插话（owner_notes）与上下文压缩抽屉样式
 * ======================================================== */
.gb-ctx-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex: none;
  background: #10b981;
}
.gb-ctx-dot[data-level="warn"] { background: #f59e0b; }
.gb-ctx-dot[data-level="danger"] { background: #ef4444; }
.gb-ctx-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.gb-ctx-card {
  padding: 12px;
  border-radius: 12px;
  background: var(--bg-deep);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.gb-ctx-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.gb-ctx-big {
  font-size: 16px;
  font-weight: 650;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.gb-ctx-pct {
  font-size: 12px;
  font-weight: 600;
  color: #10b981;
  font-variant-numeric: tabular-nums;
}
.gb-ctx-pct[data-level="warn"] { color: #d97706; }
.gb-ctx-pct[data-level="danger"] { color: #dc2626; }
.gb-ctx-track {
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: var(--border);
  overflow: hidden;
}
.gb-ctx-fill {
  height: 100%;
  border-radius: 999px;
  background: #10b981;
  transition: width 0.25s ease, background-color 0.2s ease;
}
.gb-ctx-fill[data-level="warn"] { background: #f59e0b; }
.gb-ctx-fill[data-level="danger"] { background: #ef4444; }
.gb-ctx-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}
.gb-ctx-stat {
  padding: 6px 8px;
  border-radius: 8px;
  background: var(--bg);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.gb-ctx-stat-k {
  font-size: 10.5px;
  color: var(--ink-muted);
}
.gb-ctx-stat-v {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}
.gb-ctx-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.gb-ctx-btn-row {
  display: flex;
  gap: 6px;
}
.gb-ctx-btn-row > button {
  flex: 1;
}
.gb-ctx-subbtn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 8px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--ink-soft);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
}
.gb-ctx-subbtn:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--cobalt) 45%, transparent);
  color: var(--cobalt);
  background: color-mix(in srgb, var(--cobalt) 6%, var(--bg));
}
.gb-ctx-action-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px;
}
.gb-ctx-card-btn {
  appearance: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--bg-deep);
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, transform 0.12s ease;
}
.gb-ctx-card-btn:hover,
.gb-ctx-card-btn[data-active="true"] {
  border-color: color-mix(in srgb, var(--cobalt) 55%, transparent);
  background: color-mix(in srgb, var(--cobalt) 10%, var(--bg-deep));
}
.gb-ctx-picker {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, var(--cobalt) 38%, var(--border));
  background: var(--bg-deep);
}
.gb-ctx-picker-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.gb-ctx-picker-title {
  font-size: 12px;
  font-weight: 650;
  color: var(--ink);
}
.gb-ctx-picker-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 210px;
  overflow-y: auto;
  padding-right: 2px;
}
.gb-ctx-card-btn-t {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}
.gb-ctx-card-btn-d {
  font-size: 10.5px;
  color: var(--ink-muted);
  line-height: 1.3;
}
.gb-ctx-tip {
  font-size: 11px;
  line-height: 1.45;
  color: var(--ink-muted);
  margin: 0;
}
.gb-mem-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border-radius: 12px;
  border: 1px solid var(--border);
  background: var(--bg-deep);
}
.gb-mem-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.gb-mem-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}
.gb-mem-badge {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  color: var(--cobalt);
  background: color-mix(in srgb, var(--cobalt) 12%, transparent);
}
.gb-mem-path-box {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--ink-soft);
  word-break: break-all;
  line-height: 1.4;
}
.gb-mem-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 2px;
}
.gb-mem-input-row {
  display: flex;
  gap: 6px;
  align-items: center;
}
.gb-mem-input {
  flex: 1;
  min-width: 0;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--ink);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
}
.gb-mem-input:focus {
  outline: none;
  border-color: var(--cobalt);
}
.gb-mv-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.gb-mv-toolbar {
  display: flex;
  gap: 6px;
  align-items: center;
}
.gb-mv-search {
  flex: 1;
  min-width: 0;
  padding: 6px 9px;
  border-radius: 9px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--ink);
  font-size: 12px;
}
.gb-mv-search:focus {
  outline: none;
  border-color: var(--cobalt);
}
.gb-mv-tabs {
  display: flex;
  gap: 5px;
  align-items: center;
  flex-wrap: wrap;
}
.gb-mv-tab {
  appearance: none;
  border: 1px solid var(--border);
  background: var(--bg-deep);
  color: var(--ink-soft);
  border-radius: 999px;
  padding: 3px 9px;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}
.gb-mv-tab[data-active="true"] {
  border-color: color-mix(in srgb, var(--cobalt) 45%, transparent);
  background: color-mix(in srgb, var(--cobalt) 12%, transparent);
  color: var(--cobalt);
  font-weight: 600;
}
.gb-mv-filters {
  display: flex;
  gap: 5px;
  align-items: center;
  flex-wrap: wrap;
}
.gb-mv-select {
  margin-left: auto;
  max-width: 150px;
  padding: 3px 7px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--ink);
  font-size: 11px;
}
.gb-mv-batch {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--cobalt) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--cobalt) 28%, transparent);
  font-size: 11px;
  color: var(--ink);
}
.gb-mv-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 280px;
  overflow-y: auto;
  padding-right: 2px;
}
.gb-mv-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--bg-deep);
}
.gb-mv-card[data-selected="true"] {
  border-color: color-mix(in srgb, var(--cobalt) 55%, transparent);
  background: color-mix(in srgb, var(--cobalt) 7%, var(--bg-deep));
}
.gb-mv-card-head {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.gb-mv-chk {
  margin: 0;
  cursor: pointer;
  accent-color: var(--cobalt);
}
.gb-mv-kind {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg);
  border: 1px solid var(--border);
  color: var(--ink-soft);
}
.gb-mv-kind[data-kind="pin"] {
  color: var(--ok);
  border-color: color-mix(in srgb, var(--ok) 35%, transparent);
  background: color-mix(in srgb, var(--ok) 10%, transparent);
}
.gb-mv-kind[data-kind="pitfall"] {
  color: var(--warn);
  border-color: color-mix(in srgb, var(--warn) 35%, transparent);
  background: color-mix(in srgb, var(--warn) 10%, transparent);
}
.gb-mv-kind[data-kind="asset"] {
  color: var(--cobalt);
  border-color: color-mix(in srgb, var(--cobalt) 35%, transparent);
  background: color-mix(in srgb, var(--cobalt) 10%, transparent);
}
.gb-mv-proj {
  font-size: 10px;
  color: var(--ink-muted);
  max-width: 110px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gb-mv-actions {
  margin-left: auto;
  display: flex;
  gap: 4px;
  align-items: center;
}
.gb-mv-mini-btn {
  appearance: none;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--ink-soft);
  border-radius: 7px;
  padding: 2px 7px;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}
.gb-mv-mini-btn:hover {
  border-color: var(--cobalt);
  color: var(--cobalt);
}
.gb-mv-mini-btn[data-tone="primary"] {
  border-color: var(--cobalt);
  background: var(--cobalt);
  color: #fff;
  font-weight: 600;
}
.gb-mv-mini-btn[data-tone="primary"]:hover {
  opacity: 0.92;
  color: #fff;
}
.gb-mv-mini-btn[data-tone="ok"] {
  border-color: color-mix(in srgb, var(--ok) 40%, transparent);
  background: color-mix(in srgb, var(--ok) 12%, transparent);
  color: var(--ok);
  font-weight: 600;
}
.gb-mv-mini-btn[data-tone="danger"]:hover {
  border-color: var(--danger);
  color: var(--danger);
}
.gb-mv-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
  line-height: 1.35;
}
.gb-mv-snippet {
  margin: 0;
  font-size: 11px;
  color: var(--ink-muted);
  line-height: 1.4;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.gb-mv-form {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 10px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--bg-deep);
}
.gb-mv-textarea {
  width: 100%;
  min-height: 110px;
  resize: vertical;
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--ink);
  font-size: 12px;
  line-height: 1.45;
  box-sizing: border-box;
}
.gb-mv-textarea:focus {
  outline: none;
  border-color: var(--cobalt);
}
.gb-wiki-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.gb-wiki-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.gb-wiki-tab {
  border: 1px solid var(--border);
  background: var(--bg-deep);
  color: var(--ink-muted);
  border-radius: 999px;
  padding: 3px 9px;
  font-size: 11px;
  font-weight: 520;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}
.gb-wiki-tab[aria-pressed="true"] {
  background: var(--cobalt-soft);
  color: var(--cobalt-ink);
  border-color: transparent;
}
.gb-wiki-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-height: 310px;
  overflow-y: auto;
  padding-right: 2px;
}
.gb-wiki-item {
  padding: 9px 10px;
  border-radius: 10px;
  background: var(--bg-deep);
  border: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.gb-wiki-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.gb-wiki-title {
  font-size: 12.5px;
  font-weight: 620;
  color: var(--ink);
}
.gb-wiki-desc {
  font-size: 11px;
  line-height: 1.45;
  color: var(--ink-muted);
  margin: 0;
}
.gb-wiki-prompt {
  font-size: 11px;
  line-height: 1.45;
  color: var(--ink);
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 5px 8px;
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
}
.gb-wiki-fill-btn {
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--cobalt-ink);
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11px;
  font-weight: 560;
  cursor: pointer;
  flex: none;
  transition: background-color 0.14s ease;
}
.gb-wiki-fill-btn:hover {
  background: var(--cobalt-soft);
}

.gb-notes-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.gb-notes-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.gb-notes-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 999px;
  background: var(--bg-deep);
  border: 1px solid var(--border);
  gap: 2px;
}

.gb-notes-seg-btn {
  border: 0;
  background: transparent;
  color: var(--ink-muted);
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 11.5px;
  font-weight: 520;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.gb-notes-seg-btn[aria-pressed="true"][data-mode="note"] {
  background: var(--cobalt-soft);
  color: var(--cobalt-ink);
  font-weight: 600;
}

.gb-notes-seg-btn[aria-pressed="true"][data-mode="steer"] {
  background: var(--danger-soft);
  color: var(--danger);
  font-weight: 600;
}

.gb-notes-hint {
  margin: 0;
  font-size: 11.5px;
  color: var(--ink-muted);
  line-height: 1.45;
}

.gb-notes-hint[data-mode="steer"] {
  color: var(--danger);
}

.gb-notes-select {
  width: 100%;
  height: 30px;
  padding: 0 9px;
  border-radius: 9px;
  border: 1px solid var(--border-strong);
  background: var(--bg-deep);
  color: var(--ink);
  font: inherit;
  font-size: 12px;
}

.gb-notes-composer {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.gb-notes-textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 54px;
  resize: vertical;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid var(--border-strong);
  background: var(--bg-deep);
  color: var(--ink);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.45;
}

.gb-notes-textarea:focus {
  outline: none;
  border-color: var(--cobalt);
}

.gb-notes-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.gb-notes-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.gb-note-row {
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-radius: 11px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.gb-note-row[data-status="queued"][data-mode="steer"] {
  border-color: color-mix(in srgb, var(--danger) 40%, var(--border));
}

.gb-note-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.gb-note-tags {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.gb-note-time {
  font-size: 11px;
  color: var(--ink-muted);
}

.gb-note-text {
  margin: 0;
  font-size: 12.5px;
  color: var(--ink);
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.gb-note-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.gb-note-meta {
  font-size: 11px;
  color: var(--ink-muted);
  overflow-wrap: anywhere;
}

/* ========================================================
 * 6. 当前会话权限（session.mode）
 * ======================================================== */
.gb-session-box {
  background: var(--bg-deep);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 10px 11px;
  margin-bottom: 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.gb-session-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.gb-session-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink);
}

.gb-session-seg {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  background: var(--bg);
  border: 1px solid var(--border);
}

.gb-session-seg-btn {
  border: 0;
  background: transparent;
  color: var(--ink-muted);
  border-radius: 999px;
  padding: 4px 4px;
  font-size: 11px;
  font-weight: 520;
  cursor: pointer;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.gb-session-seg-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.gb-session-seg-btn[aria-pressed="true"] {
  background: var(--cobalt-soft);
  color: var(--cobalt-ink);
  font-weight: 600;
}

.gb-session-seg-btn[aria-pressed="true"][data-mode="disabled"] {
  background: var(--danger-soft);
  color: var(--danger);
}

.gb-session-hint {
  margin: 0;
  font-size: 11px;
  color: var(--ink-muted);
  line-height: 1.45;
}

/* ========================================================
 * 7. 仓库版本更新提醒（克制角标 + 设置抽屉横幅 + 底部版本行）
 * ======================================================== */
.gb-update-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cobalt);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--cobalt) 26%, transparent);
  flex: none;
  margin-left: 1px;
}

.gb-update-banner {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 11px;
  margin-bottom: 10px;
  border-radius: 12px;
  background: var(--cobalt-soft);
  border: 1px solid color-mix(in srgb, var(--cobalt) 30%, transparent);
}

.gb-update-banner-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.gb-update-banner-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 620;
  color: var(--cobalt-ink);
}

.gb-update-banner-ver {
  font-size: 11px;
  color: var(--ink-muted);
  font-family: var(--mono);
}

.gb-update-banner-sub {
  margin: 0;
  font-size: 11.5px;
  color: var(--ink-sec);
  line-height: 1.45;
}

.gb-update-banner-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.gb-update-link-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  padding: 0 11px;
  border-radius: 8px;
  background: var(--cobalt-grad);
  color: #fff;
  font-size: 11.5px;
  font-weight: 580;
  text-decoration: none;
  transition: filter 0.14s ease;
}

.gb-update-link-btn:hover {
  filter: brightness(1.06);
}

.gb-version-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px solid var(--border);
  font-size: 11px;
  color: var(--ink-muted);
}

.gb-version-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gb-version-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.gb-version-link {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--cobalt-ink);
  font-size: 11px;
  font-weight: 540;
  text-decoration: none;
  cursor: pointer;
}

.gb-version-link:hover:not(:disabled) {
  text-decoration: underline;
}

.gb-version-link:disabled {
  opacity: 0.5;
  cursor: default;
}

.gb-bar-btn { position: relative; }
.gb-update-dot {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--cobalt-ink);
  box-shadow: 0 0 0 1.5px var(--bg-panel);
  pointer-events: none;
}

.gb-update-banner {
  margin-bottom: 10px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--cobalt) 9%, var(--bg-elev));
  border: 1px solid color-mix(in srgb, var(--cobalt) 28%, var(--border));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.gb-update-info {
  min-width: 0;
  flex: 1;
}

.gb-update-title {
  font-size: 12.5px;
  font-weight: 620;
  color: var(--ink);
  display: flex;
  align-items: center;
  gap: 6px;
}

.gb-update-sub {
  font-size: 11px;
  color: var(--ink-muted);
  margin-top: 2px;
  line-height: 1.45;
}

.gb-update-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
`;

export function compareReleaseVersions(a, b) {
  const parse = (raw) => {
    const cleaned = String(raw ?? "").trim().replace(/^v/i, "");
    const m = cleaned.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/);
    if (!m) return null;
    const pre = m[4] || "";
    const parts = pre ? pre.split(".").map((s) => (/^\d+$/.test(s) ? Number(s) : s.toLowerCase())) : [];
    const tier = !pre ? 0 : parts[0] === "plus" ? 1 : -1;
    return {
      major: Number(m[1] || 0),
      minor: Number(m[2] || 0),
      patch: Number(m[3] || 0),
      tier,
      parts: tier === 1 ? parts.slice(1) : parts,
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return 0;
  for (const key of ["major", "minor", "patch", "tier"]) {
    if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
  }
  const len = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < len; i++) {
    const va = pa.parts[i];
    const vb = pb.parts[i];
    if (va === vb) continue;
    if (va === undefined) return -1;
    if (vb === undefined) return 1;
    if (typeof va !== typeof vb) return typeof va === "number" ? -1 : 1;
    if (typeof va === "number") return va > vb ? 1 : -1;
    return String(va) > String(vb) ? 1 : -1;
  }
  return 0;
}

function sanitizeCommandPrefixes(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

function supportsCommandPolicy(dash, rawPolicy = null) {
  return Boolean(
    dash?.capabilities?.command ||
      (rawPolicy && typeof rawPolicy === "object" && Object.prototype.hasOwnProperty.call(rawPolicy, "command"))
  );
}

function defaultPolicy(connectionId, project, installedPlugins = [], withCommand = false) {
  const tasks = {};
  for (const t of project?.tasks ?? []) tasks[t] = "deny";
  const plugins = {};
  for (const pl of installedPlugins) {
    if (pl?.permissionKey) plugins[pl.permissionKey] = "deny";
  }
  const base = {
    connectionId,
    read: "deny",
    write: "deny",
    delete: "deny",
    push: "deny",
    power: "deny",
    tasks,
    plugins,
  };
  if (withCommand) {
    base.command = "deny";
    base.commandAllowPrefixes = [];
  }
  return base;
}

function normalizePolicy(raw, connectionId, project, installedPlugins = [], withCommand = false) {
  const includeCommand = withCommand || Boolean(raw && Object.prototype.hasOwnProperty.call(raw, "command"));
  const base = defaultPolicy(connectionId, project, installedPlugins, includeCommand);
  if (!raw) return base;
  const pick = (v) => (v === "allow" || v === "ask" || v === "deny" ? v : "deny");
  const allowed = new Set(project?.tasks ?? []);
  const tasks = { ...base.tasks };
  if (raw.tasks && typeof raw.tasks === "object") {
    for (const [k, v] of Object.entries(raw.tasks)) {
      if (allowed.has(k)) tasks[k] = pick(v);
    }
  }
  const allowedPlugins = new Set(installedPlugins.map((pl) => pl?.permissionKey).filter(Boolean));
  const plugins = { ...base.plugins };
  if (raw.plugins && typeof raw.plugins === "object") {
    for (const [k, v] of Object.entries(raw.plugins)) {
      if (allowedPlugins.has(k)) plugins[k] = pick(v);
    }
  }
  const normalized = {
    connectionId: raw.connectionId || connectionId,
    read: pick(raw.read),
    write: pick(raw.write),
    delete: pick(raw.delete),
    push: pick(raw.push),
    power: pick(raw.power),
    tasks,
    plugins,
  };
  if (includeCommand) {
    normalized.command = pick(raw.command);
    normalized.commandAllowPrefixes = sanitizeCommandPrefixes(raw.commandAllowPrefixes);
  }
  return normalized;
}

// 审批模式：读取放行，其余均需确认
// 完全放开（自动放行）：全部核心、命令行、任务与已装插件权限均 allow（并同步联动自动跳过网页自带确认小卡）
function buildPresetPolicy(mode, connectionId, project, installedPlugins = [], withCommand = false) {
  const val = mode === "auto" ? "allow" : "ask";
  const tasks = {};
  for (const t of project?.tasks ?? []) tasks[t] = val;
  const plugins = {};
  for (const pl of installedPlugins) {
    if (pl?.permissionKey) plugins[pl.permissionKey] = val;
  }
  const policy = {
    connectionId,
    read: "allow",
    write: val,
    delete: val,
    push: val,
    power: val,
    tasks,
    plugins,
  };
  if (withCommand) {
    policy.command = val;
    policy.commandAllowPrefixes = [];
  }
  return policy;
}

function summarizeDiff(diffText) {
  const lines = diffText.split("\n");
  let add = 0;
  let del = 0;
  for (const l of lines) {
    if (l.startsWith("+") && !l.startsWith("+++")) add += 1;
    else if (l.startsWith("-") && !l.startsWith("---")) del += 1;
  }
  return { total: lines.length, add, del };
}

function isEditableElement(node) {
  if (!node || !(node instanceof HTMLElement)) return false;
  const tag = node.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (node.isContentEditable) return true;
  return false;
}

function isVisibleRect(rect, minW = 24, minH = 16) {
  return Boolean(
    rect &&
      rect.width >= minW &&
      rect.height >= minH &&
      rect.bottom > 0 &&
      rect.top < window.innerHeight &&
      rect.right > 0 &&
      rect.left < window.innerWidth
  );
}

function buttonCleanText(node) {
  if (!node) return "";
  const raw = (node.textContent ?? node.innerText ?? "").replace(/\s+/g, " ").trim();
  if (raw) return raw;
  return (node.getAttribute?.("aria-label") || "").trim();
}

function findComposerPill(rootDoc) {
  const explicit = rootDoc.querySelector("[data-gemini-bridge-composer]");
  if (explicit) return { pill: explicit, explicit: true };

  // 优先直接命中 Gemini 输入胶囊主体；会话页若短暂并存多个视图（如首页退出中+缓存旧会话进入），优先选最靠底部的可见输入框
  const preferLowest = !/^\/(?:u\/\d+\/)?(?:app\/?)?$/.test(location.pathname || "/");
  const maxW = Math.min(window.innerWidth * 0.94, 1000);
  for (const sel of ["input-area-v2", ".text-input-field"]) {
    let best = null;
    let bestBottom = -Infinity;
    for (const found of rootDoc.querySelectorAll(sel)) {
      const rect = found.getBoundingClientRect();
      if (isVisibleRect(rect, 220, 34) && rect.width <= maxW) {
        if (!preferLowest) return { pill: found, explicit: false };
        if (rect.bottom > bestBottom) {
          bestBottom = rect.bottom;
          best = found;
        }
      }
    }
    if (best) return { pill: best, explicit: false };
  }

  // 兜底：从真实可编辑输入框往上找最紧凑的输入胶囊外框（止于 input-container 之前）
  const boxes = [...rootDoc.querySelectorAll('rich-textarea, [contenteditable="true"][role="textbox"], textarea')];
  for (const box of boxes) {
    const aria = (box.getAttribute("aria-label") || "").toLowerCase();
    if (aria.includes("搜索") || aria.includes("search")) continue;
    const r = box.getBoundingClientRect();
    if (!isVisibleRect(r, 150, 20)) continue;
    let best = box;
    let cur = box.parentElement;
    for (let depth = 0; depth < 6 && cur && cur !== rootDoc.body; depth++) {
      const tag = cur.tagName.toLowerCase();
      if (tag === "input-container" || cur.classList?.contains("input-area-container")) break;
      const cr = cur.getBoundingClientRect();
      if (cr.width > Math.min(window.innerWidth * 0.92, 980) || cr.height > 260) break;
      if (cr.width >= 220 && cr.height >= 34) best = cur;
      cur = cur.parentElement;
    }
    return { pill: best, explicit: false };
  }
  return null;
}

function findModesInfo(rootDoc, pillRect) {
  const explicit = rootDoc.querySelector("[data-gemini-bridge-modes]");
  if (explicit) {
    const btns = [...explicit.querySelectorAll("button")].filter((b) => !b.hasAttribute("data-gb-bridge-mode-btn"));
    const refBtn = btns.find((b) => /^(task|任务)$/i.test(buttonCleanText(b))) || btns[btns.length - 1] || null;
    return { container: explicit, insertAfter: refBtn, refBtn };
  }

  const candidates = [...rootDoc.querySelectorAll('button, [role="tab"], [role="button"], [role="radio"]')];
  const chatBtns = [];
  const taskBtns = [];
  for (const b of candidates) {
    if (b.hasAttribute("data-gb-bridge-mode-btn")) continue;
    const rect = b.getBoundingClientRect();
    if (!isVisibleRect(rect, 24, 18)) continue;
    if (pillRect && (rect.top < pillRect.bottom - 16 || rect.top > pillRect.bottom + 180)) continue;
    const text = buttonCleanText(b);
    const aria = (b.getAttribute("aria-label") || "").trim();
    if (/^(chat|对话)$/i.test(text) || /^(chat|对话)$/i.test(aria)) chatBtns.push({ el: b, rect });
    else if (/^(task|任务)$/i.test(text) || /^(task|任务)$/i.test(aria)) taskBtns.push({ el: b, rect });
  }

  for (const c of chatBtns) {
    for (const t of taskBtns) {
      if (Math.abs(c.rect.top - t.rect.top) > 28) continue;
      if (Math.abs(c.rect.left - t.rect.left) > 320) continue;
      // 向上查找包含两者的最小公共祖先（兼容 Angular 给每个按钮包 wrapper 的场景）
      const ancestors = [];
      let p = c.el.parentElement;
      for (let i = 0; i < 4 && p && p !== rootDoc.body; i++) {
        ancestors.push(p);
        p = p.parentElement;
      }
      let cur = t.el;
      while (cur && cur !== rootDoc.body) {
        if (ancestors.includes(cur.parentElement)) {
          return { container: cur.parentElement, insertAfter: cur, refBtn: t.el };
        }
        cur = cur.parentElement;
      }
    }
  }
  return null;
}

function detectPageTheme(doc) {
  const bg = getComputedStyle(doc.body || doc.documentElement).backgroundColor || "";
  const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (!m) return null;
  const lum = 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]);
  return lum > 160 ? "light" : "dark";
}

const SHUTTLE_Z = 2147483000;

function computeSafeZIndex(doc) {
  const overlay = doc.querySelector(".cdk-overlay-container");
  if (overlay) {
    const z = parseInt(getComputedStyle(overlay).zIndex, 10);
    if (Number.isFinite(z) && z > 20) {
      return Math.max(10, z - 8);
    }
  }
  return 992;
}

const DOCK_HANDOFF_KEY = "gemini_bridge_dock_handoff_v1";

function saveDockHandoff(rect, isHome) {
  if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.width) || rect.width < 110) return;
  try {
    sessionStorage.setItem(
      DOCK_HANDOFF_KEY,
      JSON.stringify({
        left: Math.round(rect.left),
        top: Math.round(rect.top),
        width: Math.round(rect.width),
        isHome: Boolean(isHome),
        ts: Date.now(),
      })
    );
  } catch {}
}

function consumeDockHandoff(currentIsHome) {
  try {
    const raw = sessionStorage.getItem(DOCK_HANDOFF_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(DOCK_HANDOFF_KEY);
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== "object") return null;
    if (Date.now() - Number(saved.ts || 0) > 2500) return null;
    if (Boolean(saved.isHome) === Boolean(currentIsHome)) return null;
    if (!Number.isFinite(saved.left) || !Number.isFinite(saved.top) || !Number.isFinite(saved.width)) return null;
    if (saved.width < 110) return null;
    return { left: saved.left, top: saved.top, width: saved.width, isHome: Boolean(saved.isHome) };
  } catch {
    return null;
  }
}

function isHomeUrlPath(pathname = location.pathname || "/") {
  return /^\/(?:u\/\d+\/)?(?:app\/?)?$/.test(pathname);
}

function hasVisibleChatTurn(doc) {
  const turns = doc.querySelectorAll("user-query, model-response");
  if (!turns || turns.length === 0) return false;
  for (const node of turns) {
    if (!node.isConnected) continue;
    const cs = typeof getComputedStyle === "function" ? getComputedStyle(node) : null;
    if (cs && (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0")) continue;
    if (typeof node.getBoundingClientRect === "function") {
      const r = node.getBoundingClientRect();
      if (r && (r.width > 0 || r.height > 0)) return true;
      if (!cs) return true;
      continue;
    }
    return true;
  }
  return false;
}

function isHomePage(doc, modes) {
  if (!isHomeUrlPath(location.pathname || "/")) return false;
  if (modes) return true;
  return !hasVisibleChatTurn(doc);
}

function estimateMainCenterX(doc, vw) {
  for (const sel of ["bard-sidenav", "side-navigation-v2", "mat-sidenav"]) {
    const nav = doc.querySelector(sel);
    if (!nav) continue;
    const r = nav.getBoundingClientRect();
    if (r.width >= 48 && r.width < vw * 0.45 && r.left <= 8 && r.right > 40) {
      return (r.right + vw) / 2;
    }
  }
  return vw / 2;
}

function findChatScroller(doc) {
  for (const sel of [
    'infinite-scroller[data-test-id="chat-history-container"]',
    "infinite-scroller.chat-history",
    "chat-window-content infinite-scroller",
  ]) {
    const found = doc.querySelector(sel);
    if (found && found.clientHeight >= 160) return found;
  }
  const root = doc.querySelector("chat-window, main") || doc.body;
  let best = null;
  let bestArea = 0;
  for (const node of root.querySelectorAll("infinite-scroller, [class*='chat-history'], [class*='scroll']")) {
    const r = node.getBoundingClientRect();
    if (r.width < 320 || r.height < 180) continue;
    const oy = getComputedStyle(node).overflowY;
    if (oy !== "auto" && oy !== "scroll") continue;
    const area = r.width * r.height;
    if (area > bestArea) {
      bestArea = area;
      best = node;
    }
  }
  return best;
}

function findHomeHeadingEl(doc, pillRect) {
  if (!pillRect) return null;
  const headings = doc.querySelectorAll('h1, [role="heading"]');
  let best = null;
  let bestTop = Infinity;
  for (const h of headings) {
    const r = h.getBoundingClientRect();
    if (!isVisibleRect(r, 80, 20)) continue;
    // 欢迎标题位于输入胶囊上方 8~240px 内，且水平与输入胶囊重叠
    if (r.bottom > pillRect.top + 8 || r.top < Math.max(40, pillRect.top - 240)) continue;
    if (r.right < pillRect.left || r.left > pillRect.right) continue;
    if (r.top < bestTop) {
      bestTop = r.top;
      best = h;
    }
  }
  return best;
}

export const BUILTIN_GEMINI_APPS = new Set([
  "google keep",
  "google tasks",
  "google drive",
  "google 云端硬盘",
  "google calendar",
  "google 日历",
  "google contacts",
  "contacts",
  "联系人",
  "google photos",
  "google 相册",
  "gemini notebook",
  "notebook",
  "gmail",
  "google docs",
  "google 文档",
  "google sheets",
  "google 表格",
  "google slides",
  "google 幻灯片",
  "google workspace",
  "workspace",
  "google maps",
  "google 地图",
  "google flights",
  "google 机票",
  "google hotels",
  "google 酒店",
  "youtube",
  "youtube music",
  "verify ai",
  "google ads",
  "google flow",
  "androiddevsummit",
  "notebooklm",
  "google home",
  "google finance",
  "spotify",
  "whatsapp",
  "messages",
  "phone",
  "utilities",
  "openstax",
  "github",
]);

// Gemini 新版 @ 菜单内置的图像/摄影风格项（绝非自定义 MCP 连接器，无论锚点顺序如何都要排除出 customApps）
export const BUILTIN_GEMINI_STYLES = new Set([
  "monochrome",
  "goldenhour",
  "motionblur",
  "bluehour",
  "nighttime",
  "lightpatterns",
  "directflash",
  "vintagefilm",
  "cinematic",
  "filmnoir",
  "pastel",
  "polaroid",
  "watercolor",
  "oilpainting",
  "sketch",
  "cyberpunk",
  "minimalist",
  "hdr",
  "bokeh",
  "macro",
]);

// 已知内置或配套 Skill（绝非远程 MCP 连接器，防止无底部锚点时被误识别并覆盖用户配置的连接名）
export const BUILTIN_GEMINI_SKILLS = new Set([
  "gemini-bridge-local-code",
  "local-code-helper",
]);

function normalizeConnectorName(value) {
  return String(value ?? "")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/^@+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function compactConnectorName(value) {
  return normalizeConnectorName(value)
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function buildMentionFilterToken(wanted) {
  const clean = normalizeConnectorName(wanted);
  if (!clean) return "";
  // 兼容用户输入粘连驼峰名（如 "GeminiBridge" -> 首词 "Gemini"），避免带空格导致富文本 @ 面板关闭
  const spaced = clean.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  return spaced.split(/\s+/).find(Boolean) || clean;
}

function isSkillFooterText(text) {
  const s = String(text ?? "").trim().toLowerCase();
  return (
    /^查看所有\s*(?:skill|技能)/.test(s) ||
    /^view all\s*skills?/.test(s) ||
    /^see all\s*skills?/.test(s)
  );
}

function isAppFooterText(text) {
  const s = String(text ?? "").trim().toLowerCase();
  return (
    /^查看所有(?:关联|已链接|已連結)?(?:应用|應用程式|扩展程序|擴充功能|连接器|連接器)/.test(s) ||
    /^管理(?:关联|已链接|已連結)?(?:应用|應用程式|扩展程序|擴充功能|连接器|連接器)/.test(s) ||
    /^(?:view|see)\s+all\s*(?:connected\s*)?(?:apps|extensions|connectors)/.test(s) ||
    /^manage\s*(?:connected\s*)?(?:apps|extensions|connectors)/.test(s)
  );
}

function isOtherFooterText(text) {
  const s = String(text ?? "").trim().toLowerCase();
  return (
    /^(?:view|see)\s+all\s+(?:styles?|gems?|tools?|prompts?)/.test(s) ||
    /^查看所有\s*(?:风格|样式|風格|樣式|gem|工具)/.test(s)
  );
}

// Gemini 新版 @ 菜单纯分组标题（去掉了底部「查看所有...」链接后的新结构）
function classifyMentionSectionHeader(text) {
  const s = String(text ?? "")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  if (!s || s.length > 32) return null;
  if (/^(?:关联应用|已关联应用|已链接应用|已連結應用|連接器|连接器|应用|應用程式|connected\s+apps?|apps?|connectors?|extensions?)$/.test(s)) {
    return "app";
  }
  if (/^(?:风格|样式|風格|樣式|图像风格|影像風格|styles?|gems?)$/.test(s)) {
    return "other";
  }
  if (/^(?:技能|skills?)$/.test(s)) {
    return "skill";
  }
  return null;
}

function isNodeBeforeInDoc(a, b) {
  if (!a || !b || a === b) return false;
  if (typeof a.compareDocumentPosition === "function") {
    try {
      return Boolean(a.compareDocumentPosition(b) & 4);
    } catch {}
  }
  const ancestorsA = [];
  for (let cur = a; cur; cur = cur.parentElement) ancestorsA.push(cur);
  const setA = new Set(ancestorsA);
  let curB = b;
  let prevB = null;
  while (curB && !setA.has(curB)) {
    prevB = curB;
    curB = curB.parentElement;
  }
  if (!curB) return false;
  if (curB === a) return true;
  const idxInA = ancestorsA.indexOf(curB);
  const branchA = idxInA > 0 ? ancestorsA[idxInA - 1] : null;
  if (!branchA || !prevB) return false;
  const siblings = curB.children || [];
  for (const ch of siblings) {
    if (ch === branchA) return true;
    if (ch === prevB) return false;
  }
  return false;
}

const MENTION_CLICKABLE_CHILD_SELECTOR =
  'button, [role="menuitem"], [role="option"], [role="menuitemcheckbox"], [role="menuitemradio"], .mat-mdc-menu-item';

function hasMultipleClickableMentionChildren(elNode) {
  if (!elNode || typeof elNode.querySelectorAll !== "function") return false;
  const kids = elNode.querySelectorAll(MENTION_CLICKABLE_CHILD_SELECTOR);
  let visibleCount = 0;
  for (const kid of kids) {
    if (kid === elNode) continue;
    if (!isElementVisibleForMention(kid)) continue;
    visibleCount += 1;
    if (visibleCount >= 2) return true;
  }
  return false;
}

// Gemini 输入框「+」附件/工具菜单常驻项（非 @ 连接器，绝不能当成自定义 MCP 候选）
const NON_CONNECTOR_MENU_RE =
  /^(?:上传文件|上传图片|上传照片|从云端硬盘添加|从\s*google\s*云端硬盘添加|添加文件|导入代码|拍照|截图|upload\s+files?|upload\s+(?:image|photo)s?|add\s+from\s+(?:google\s+)?drive|import\s+code|take\s+photo|attach\s+files?)(?:[\s.,，。:：]|$)/i;

function isNonConnectorMenuText(text) {
  return NON_CONNECTOR_MENU_RE.test(String(text ?? "").trim());
}

function isLikelyIconElement(node) {
  if (!node) return false;
  const tag = node.tagName?.toLowerCase() || "";
  if (tag === "mat-icon" || tag === "svg" || node.getAttribute?.("aria-hidden") === "true") return true;
  const cls = String(node.className || "").toLowerCase();
  return /\bicon\b|mat-icon|material-icons|material-symbols/.test(cls);
}

export function parseMentionMenuItem(elNode) {
  if (!elNode) return null;
  // 拒绝包含多个可点击子项的外层容器（如外层 [role="listitem"] 包裹多个子按钮），防止吞掉子项并把文本拼入 altNames
  if (hasMultipleClickableMentionChildren(elNode)) return null;
  const aria = (elNode.getAttribute?.("aria-label") || "").trim();
  const rawInner = (elNode.innerText ?? elNode.textContent ?? "").trim();
  const rawText = rawInner || aria;
  if (!rawText) return null;

  // 纯分组标题（非具体可点项）不应被当作菜单项
  if (classifyMentionSectionHeader(rawText) && !elNode.matches?.('[role="menuitem"], [role="option"], button')) {
    return null;
  }

  const isSkillFooter = isSkillFooterText(rawText) || isSkillFooterText(aria);
  const isAppFooter = isAppFooterText(rawText) || isAppFooterText(aria);
  const isOtherFooter = isOtherFooterText(rawText) || isOtherFooterText(aria);

  // 收集多行/多标签候选名，避免图标 ligature（如 mat-icon.name）或附加徽章遮盖真实连接名
  const altSet = new Set();
  const addAlt = (raw) => {
    const clean = normalizeConnectorName(raw);
    if (clean) altSet.add(clean);
  };
  for (const src of [rawInner, aria]) {
    if (!src) continue;
    for (const line of String(src).split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      addAlt(trimmed);
      const commaIdx = trimmed.search(/[,，]/);
      if (commaIdx > 0) addAlt(trimmed.slice(0, commaIdx));
    }
  }

  let titleText = "";
  const titleCandidates = elNode.querySelectorAll?.(
    '[class*="title"], [class*="name"], [data-test-id*="title"], [data-test-id*="name"], strong, h3, h4'
  );
  if (titleCandidates) {
    for (const cand of titleCandidates) {
      if (isLikelyIconElement(cand) || cand.closest?.("mat-icon, svg, [aria-hidden=\"true\"]")) continue;
      const candText = normalizeConnectorName(cand.textContent || "");
      if (!candText) continue;
      if (!titleText) titleText = candText;
      addAlt(candText);
    }
  }
  if (!titleText) {
    const firstLine = (rawInner || aria)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) || "";
    const commaIdx = firstLine.search(/[,，]/);
    titleText = normalizeConnectorName(commaIdx > 0 ? firstLine.slice(0, commaIdx) : firstLine);
  }
  if (!titleText) return null;

  return {
    el: elNode,
    name: titleText,
    altNames: [...altSet],
    rawText,
    isSkillFooter,
    isAppFooter,
    isOtherFooter,
    isFooterNav: isSkillFooter || isAppFooter || isOtherFooter,
  };
}

function isElementVisibleForMention(elNode) {
  if (!elNode || !elNode.isConnected) return false;
  if (elNode.closest?.("[data-gemini-bridge-host]")) return false;
  if (elNode.getAttribute?.("aria-hidden") === "true" || elNode.hidden) return false;
  const rect = elNode.getBoundingClientRect?.();
  if (rect && (rect.width === 0 || rect.height === 0)) {
    // 兼容无布局测试 DOM（所有元素 rect 全 0 且无 innerWidth 约束时跳过纯 0 判定）
    const style = typeof getComputedStyle === "function" ? getComputedStyle(elNode) : null;
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    if (typeof window !== "undefined" && window.innerWidth > 0 && rect.width === 0 && rect.height === 0 && !elNode.hasAttribute?.("data-gb-test-visible")) {
      return false;
    }
  }
  return true;
}

function querySelectorAllDeep(root, selector) {
  const out = [];
  const visit = (node) => {
    if (!node || typeof node.querySelectorAll !== "function") return;
    for (const found of node.querySelectorAll(selector)) {
      out.push(found);
    }
    for (const child of node.querySelectorAll("*")) {
      if (child.shadowRoot && !child.hasAttribute?.("data-gemini-bridge-host")) {
        visit(child.shadowRoot);
      }
    }
  };
  visit(root);
  return out;
}

const MENTION_ITEM_SELECTOR = '[role="menuitem"], [role="option"], [role="menuitemcheckbox"], [role="menuitemradio"]';
const MENTION_CONTAINER_SELECTOR = '.cdk-overlay-container, [role="menu"], [role="listbox"]';
const MENTION_CONTAINER_LEAF_SELECTOR = '.mat-mdc-menu-item, button';
const MENTION_CONTAINER_FALLBACK_SELECTOR = '[role="listitem"]';

function collectVisibleMentionNodes(doc, { excludeNodes = null, includeShadow = false } = {}) {
  const seen = new Set();
  const out = [];
  const accept = (node) => {
    if (!node || seen.has(node)) return;
    if (excludeNodes && excludeNodes.has(node)) return;
    // 防外层容器吞掉已采集或可点击的子项
    if (hasMultipleClickableMentionChildren(node)) return;
    let p = node.parentElement;
    while (p) {
      if (seen.has(p)) return;
      p = p.parentElement;
    }
    if (typeof node.querySelectorAll === "function") {
      for (const existing of seen) {
        let cur = existing?.parentElement;
        while (cur) {
          if (cur === node) return;
          cur = cur.parentElement;
        }
      }
    }
    if (!isElementVisibleForMention(node)) return;
    seen.add(node);
    out.push(node);
  };
  // 阶段 1：先采集明确角色的叶子菜单项
  for (const node of doc.querySelectorAll(MENTION_ITEM_SELECTOR)) {
    accept(node);
  }
  // 阶段 2：菜单容器内优先采集真实按钮/MDC 菜单项，最后再补非容器型的 [role="listitem"]
  const containers = [...doc.querySelectorAll(MENTION_CONTAINER_SELECTOR)].filter(
    (box) => !box.closest?.("[data-gemini-bridge-host]")
  );
  for (const box of containers) {
    for (const node of box.querySelectorAll(MENTION_CONTAINER_LEAF_SELECTOR)) {
      accept(node);
    }
  }
  for (const box of containers) {
    for (const node of box.querySelectorAll(MENTION_CONTAINER_FALLBACK_SELECTOR)) {
      accept(node);
    }
  }
  if (includeShadow || out.length === 0) {
    for (const node of querySelectorAllDeep(doc, MENTION_ITEM_SELECTOR)) {
      accept(node);
    }
  }
  // 按真实文档顺序排列，确保分区切片（Skill / App / Style）与视觉从上到下一致
  if (out.length > 1) {
    out.sort((a, b) => (a === b ? 0 : isNodeBeforeInDoc(a, b) ? -1 : 1));
  }
  return out;
}

function collectMentionSectionHeaders(doc, rawNodes) {
  const roots = new Set();
  for (const box of doc.querySelectorAll(MENTION_CONTAINER_SELECTOR)) {
    if (!box.closest?.("[data-gemini-bridge-host]") && isElementVisibleForMention(box)) {
      roots.add(box);
    }
  }
  for (const node of rawNodes) {
    const ancestor = node.closest?.('[role="menu"], [role="listbox"], .cdk-overlay-pane, .cdk-overlay-container') || node.parentElement;
    if (ancestor && !ancestor.closest?.("[data-gemini-bridge-host]")) {
      roots.add(ancestor);
    }
  }
  const nodeSet = new Set(rawNodes);
  const headers = [];
  const seenHeader = new Set();
  for (const root of roots) {
    const candidates = root.querySelectorAll?.("*") || [];
    for (const elNode of candidates) {
      if (seenHeader.has(elNode) || nodeSet.has(elNode)) continue;
      if (elNode.closest?.("[data-gemini-bridge-host]")) continue;
      if (!isElementVisibleForMention(elNode)) continue;
      // 只认最内层纯标题节点，跳过包含菜单项或较深子树的大容器
      if (elNode.children && elNode.children.length > 2) continue;
      if (elNode.querySelector?.(MENTION_CLICKABLE_CHILD_SELECTOR)) continue;
      const text = (elNode.innerText ?? elNode.textContent ?? "").trim();
      const kind = classifyMentionSectionHeader(text);
      if (!kind) continue;
      seenHeader.add(elNode);
      headers.push({ el: elNode, kind, text });
    }
  }
  if (headers.length > 1) {
    headers.sort((a, b) => (a.el === b.el ? 0 : isNodeBeforeInDoc(a.el, b.el) ? -1 : 1));
  }
  return headers;
}

export function extractConnectorMenuCandidates(doc, { excludeNodes = null, includeShadow = false } = {}) {
  // 优先极速直查 Light DOM（Gemini @ 菜单位于 cdk-overlay-container 中），无果或按需时深度兜底 Shadow DOM
  const rawNodes = collectVisibleMentionNodes(doc, { excludeNodes, includeShadow });
  const parsed = rawNodes
    .map(parseMentionMenuItem)
    .filter((p) => p && !isNonConnectorMenuText(p.name) && !isNonConnectorMenuText(p.rawText));
  if (parsed.length === 0) {
    return { all: [], apps: [], customApps: [], skills: [], hasSectionBoundary: false };
  }

  // 同时支持旧版底部链接锚点（「查看所有 skill / 查看所有关联应用」）与新版纯分组标题（「关联应用 / 风格 / Skills」）
  const skillFooterIdx = parsed.findIndex((p) => p.isSkillFooter);
  const appFooterIdx = parsed.findIndex((p) => p.isAppFooter);
  const sectionHeaders = collectMentionSectionHeaders(doc, rawNodes);
  const appHeader = sectionHeaders.find((h) => h.kind === "app") || null;
  const skillHeader = sectionHeaders.find((h) => h.kind === "skill") || null;
  const otherHeader = sectionHeaders.find((h) => h.kind === "other") || null;
  const hasSectionBoundary = Boolean(
    skillFooterIdx >= 0 || appFooterIdx >= 0 || appHeader || skillHeader || otherHeader
  );

  const items = [];
  for (let i = 0; i < parsed.length; i++) {
    const p = parsed[i];
    if (p.isFooterNav) continue;
    let section = "app";
    if (skillFooterIdx >= 0 && i < skillFooterIdx) {
      section = "skill";
    } else if (appFooterIdx >= 0 && i > appFooterIdx) {
      section = "other";
    } else if (sectionHeaders.length > 0) {
      // 按菜单项之前最近的一个分组标题判定所属分区；若「关联应用」标题在后方且上方无其他标题，则上方默认归为 skill
      let nearestHeader = null;
      for (const h of sectionHeaders) {
        if (isNodeBeforeInDoc(h.el, p.el)) {
          nearestHeader = h;
        }
      }
      if (nearestHeader) {
        section = nearestHeader.kind;
      } else if (appHeader && isNodeBeforeInDoc(p.el, appHeader.el)) {
        section = "skill";
      }
    }
    items.push({ ...p, section });
  }

  const apps = items.filter((it) => it.section === "app");
  const skills = items.filter((it) => it.section === "skill");
  const isIgnoredBuiltin = (name) => {
    const lower = name.toLowerCase();
    return (
      BUILTIN_GEMINI_APPS.has(lower) ||
      BUILTIN_GEMINI_STYLES.has(lower) ||
      BUILTIN_GEMINI_SKILLS.has(lower)
    );
  };
  const customApps = apps.filter((it) => !isIgnoredBuiltin(it.name));
  return { all: items, apps, customApps, skills, hasSectionBoundary };
}

export function findComposerEditor(doc, pillEl = null) {
  const selectors = [
    '[contenteditable="true"][role="textbox"]',
    'rich-textarea [contenteditable="true"]',
    '[contenteditable="true"]',
    "textarea",
  ];
  const scopes = pillEl && pillEl.isConnected ? [pillEl, doc] : [doc];
  for (const scope of scopes) {
    for (const sel of selectors) {
      for (const candidate of scope.querySelectorAll(sel)) {
        if (candidate.closest?.("[data-gemini-bridge-host]")) continue;
        const aria = (candidate.getAttribute?.("aria-label") || "").toLowerCase();
        if (aria.includes("搜索") || aria.includes("search")) continue;
        const rect = candidate.getBoundingClientRect?.();
        if (rect && rect.width === 0 && rect.height === 0 && !candidate.hasAttribute?.("data-gb-test-visible")) {
          continue;
        }
        return candidate;
      }
    }
  }
  return null;
}

export function hasConnectorMentionInEditor(editor, name) {
  const norm = normalizeConnectorName(name).toLowerCase();
  if (!editor || !norm) return false;
  const raw =
    editor.tagName === "TEXTAREA" || editor.tagName === "INPUT"
      ? String(editor.value ?? "")
      : String(editor.textContent ?? "");
  // Gemini 官方提及芯片文本以 \ufeff<Name>\ufeff 形式存在于富文本编辑器中
  const lower = raw.toLowerCase();
  if (lower.includes(`\ufeff${norm}\ufeff`)) return true;
  // 若用户选用了同前缀连接（如 "Gemini Bridge PC"），或输入框里已带有同类/任意 @ 芯片标记，均视为已挂载以杜绝双重叠插
  const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\ufeff${escaped}(?:\\s+[^\\ufeff]+)?\\ufeff`, "i").test(raw)) return true;
  // 同时识别直接粘贴/输入的纯文本前缀 "@<Name>"（忽略前导零宽字符）
  const cleanPlain = stripInvisibleEditorText(raw);
  if (new RegExp(`^@${escaped}(?:\\s|$)`, "i").test(cleanPlain)) return true;
  const chipNodes = editor.querySelectorAll?.(
    '[contenteditable="false"], [class*="mention"], [class*="chip"], [data-mention], [data-extension-name]'
  );
  if (chipNodes) {
    for (const chip of chipNodes) {
      const chipText = normalizeConnectorName(chip.textContent || chip.getAttribute?.("data-extension-name") || "").toLowerCase();
      if (chipText === norm || (norm && chipText.startsWith(norm + " "))) return true;
    }
  }
  return false;
}

function hasAnyMentionChipInEditor(editor, targetName = "") {
  if (!editor) return false;
  if (targetName && hasConnectorMentionInEditor(editor, targetName)) return true;
  const raw = getEditorPlainText(editor);
  if (/\ufeff[^\ufeff]{1,80}\ufeff/.test(raw)) return true;
  const chips = editor.querySelectorAll?.('[data-mention], [data-extension-name], [contenteditable="false"], [class*="mention"], [class*="chip"]');
  return Boolean(chips && chips.length > 0);
}

function getEditorPlainText(editor) {
  if (!editor) return "";
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") return String(editor.value ?? "");
  return String(editor.textContent ?? "");
}

function stripInvisibleEditorText(text) {
  return String(text ?? "")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .trim();
}

function makeKeyEvent(type, key, code, shiftKey = false) {
  const Ctor = typeof globalThis.KeyboardEvent === "function" ? globalThis.KeyboardEvent : globalThis.Event;
  if (!Ctor) return null;
  try {
    return new Ctor(type, {
      key,
      code,
      shiftKey,
      bubbles: true,
      cancelable: true,
      composed: true,
    });
  } catch {
    return new Event(type, { bubbles: true, cancelable: true });
  }
}

function makeInputEvent(type, inputType, data) {
  const Ctor = typeof globalThis.InputEvent === "function" ? globalThis.InputEvent : globalThis.Event;
  if (!Ctor) return null;
  try {
    return new Ctor(type, {
      inputType,
      data,
      bubbles: true,
      cancelable: type === "beforeinput",
      composed: true,
    });
  } catch {
    return new Event(type, { bubbles: true });
  }
}

function findFirstEditableBlock(editor) {
  let target = editor;
  const children = editor?.children;
  if (children && children.length > 0) {
    const first = children[0];
    const tag = first?.tagName?.toLowerCase();
    if (tag === "p" || tag === "div") target = first;
  }
  return target;
}

function findLastEditableBlock(editor) {
  let target = editor;
  const children = editor?.children;
  if (children && children.length > 0) {
    const last = children[children.length - 1];
    const tag = last?.tagName?.toLowerCase();
    if (tag === "p" || tag === "div") target = last;
  }
  return target;
}

function moveCaretToStart(editor, doc, offset = 0) {
  if (!editor) return;
  editor.focus?.();
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const len = String(editor.value ?? "").length;
    const pos = Math.max(0, Math.min(offset, len));
    try {
      editor.setSelectionRange?.(pos, pos);
    } catch {}
    return;
  }
  const sel = globalThis.getSelection?.() || doc.defaultView?.getSelection?.();
  if (!sel || typeof doc.createRange !== "function") return;
  const range = doc.createRange();
  const block = findFirstEditableBlock(editor) || editor;
  const firstChild = block.firstChild;
  if (firstChild && firstChild.nodeType === 3) {
    const len = String(firstChild.nodeValue || "").length;
    range.setStart(firstChild, Math.max(0, Math.min(offset, len)));
  } else {
    range.setStart(block, 0);
  }
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

function moveCaretToEnd(editor, doc) {
  if (!editor) return;
  editor.focus?.();
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const len = String(editor.value ?? "").length;
    try {
      editor.setSelectionRange?.(len, len);
    } catch {}
    return;
  }
  const sel = globalThis.getSelection?.() || doc.defaultView?.getSelection?.();
  if (!sel || typeof doc.createRange !== "function") return;
  const range = doc.createRange();
  const block = findLastEditableBlock(editor) || editor;
  // 空 Quill 段落形如 <p><br></p>：光标应落在 <p> 偏移 0（<br> 之前），避免落在 <br> 之后偏位
  const hasRealText = String(block.textContent || "").length > 0;
  if (!hasRealText && block.firstChild && block.firstChild.nodeType === 1 && block.firstChild.tagName?.toLowerCase() === "br") {
    range.setStart(block, 0);
    range.collapse(true);
  } else {
    range.selectNodeContents(block);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

const TICKET_ID_PATTERN =
  "(?:GB-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})";
const TICKET_VALUE_RE = new RegExp(`^${TICKET_ID_PATTERN}$`, "i");
const TICKET_MARKER = new RegExp(
  `(?:会话编号[：:]\\s*(${TICKET_ID_PATTERN})|\\[Gemini Bridge · session_token=(${TICKET_ID_PATTERN})\\])`,
  "gi"
);

function formatTicketMarker(token) {
  return `会话编号：${token}`;
}

function extractTicketTokens(text) {
  const out = [];
  const raw = String(text ?? "");
  TICKET_MARKER.lastIndex = 0;
  let m;
  while ((m = TICKET_MARKER.exec(raw)) !== null) {
    const val = m[1] || m[2];
    if (val) out.push(val);
  }
  TICKET_MARKER.lastIndex = 0;
  return out;
}

function appendParagraphBreak(editor, doc, { blank = false } = {}) {
  const beforeBlocks = editor.children?.length ?? 0;
  let broke = false;
  if (typeof doc.execCommand === "function") {
    try {
      broke = Boolean(doc.execCommand("insertParagraph", false));
    } catch {}
  }
  const afterBlocks = editor.children?.length ?? 0;
  if (!broke || afterBlocks <= beforeBlocks) {
    const p = doc.createElement("p");
    if (blank) p.append(doc.createElement("br"));
    editor.append(p);
    moveCaretToEnd(editor, doc);
    return true;
  }
  return false;
}

function appendPlainLine(editor, doc, line) {
  if (!line) return false;
  let lineInserted = false;
  if (typeof doc.execCommand === "function") {
    try {
      const beforeLen = getEditorPlainText(editor).length;
      if (doc.execCommand("insertText", false, line)) {
        lineInserted = getEditorPlainText(editor).length > beforeLen;
      }
    } catch {}
  }
  if (!lineInserted) {
    const lastBlock = findLastEditableBlock(editor) || editor;
    if (lastBlock.firstChild && lastBlock.firstChild.nodeType === 1 && lastBlock.firstChild.tagName?.toLowerCase() === "br") {
      lastBlock.firstChild.remove?.();
    }
    lastBlock.append(doc.createTextNode(line));
    return true;
  }
  return false;
}

export function fillChatTicketDraft(editor, token, doc = document, { headerMode = false } = {}) {
  const cleanToken = String(token ?? "").trim();
  if (!TICKET_VALUE_RE.test(cleanToken)) throw new Error("本机返回的会话凭证无效。");
  const marker = formatTicketMarker(cleanToken);
  const before = getEditorPlainText(editor);
  const existingTokens = extractTicketTokens(before);
  if (existingTokens.some((value) => value.toLowerCase() !== cleanToken.toLowerCase())) {
    throw new Error("草稿中已有其他会话凭证，请核对。");
  }
  if (existingTokens.length) return;
  moveCaretToEnd(editor, doc);
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const addition = headerMode
      ? (before.trim() ? "\n" : "") + marker + "\n\n"
      : (before.trim() ? "\n" : "") + marker;
    editor.setRangeText(addition, before.length, before.length, "end");
    editor.dispatchEvent(makeInputEvent("input", "insertText", addition));
    return;
  }
  // 方案 3 自然多行抬头：
  // - headerMode（紧随 @工具芯片 后）：芯片换行 -> 「会话编号：...」 -> 空一行 -> 正文起始行
  // - 普通模式（单独点「填入凭证」）：若有草稿则另起一行写入「会话编号：...」
  if (headerMode) {
    let anyDomFallback = false;
    if (before.trim().length > 0) {
      anyDomFallback = appendParagraphBreak(editor, doc) || anyDomFallback;
    }
    anyDomFallback = appendPlainLine(editor, doc, marker) || anyDomFallback;
    anyDomFallback = appendParagraphBreak(editor, doc, { blank: true }) || anyDomFallback;
    anyDomFallback = appendParagraphBreak(editor, doc) || anyDomFallback;
    if (anyDomFallback) {
      const inp = makeInputEvent("input", "insertText", `\n${marker}\n\n`);
      if (inp) editor.dispatchEvent(inp);
    }
    moveCaretToEnd(editor, doc);
    return;
  }
  let anyDomFallback = false;
  if (before.trim().length > 0) {
    anyDomFallback = appendParagraphBreak(editor, doc) || anyDomFallback;
  }
  const beforeInsertLen = getEditorPlainText(editor).length;
  anyDomFallback = appendPlainLine(editor, doc, marker) || anyDomFallback;
  if (getEditorPlainText(editor).length <= beforeInsertLen) {
    throw new Error("无法填入当前输入框，请点一下草稿后重试。");
  }
  if (anyDomFallback) {
    const inp = makeInputEvent("input", "insertText", marker);
    if (inp) editor.dispatchEvent(inp);
  }
  moveCaretToEnd(editor, doc);
}

function extractBlockTextWithBreaks(node) {
  if (!node) return "";
  if (node.nodeType === 3) {
    return String(node.nodeValue ?? "").replace(/\u200b/g, "");
  }
  const tag = node.tagName?.toLowerCase();
  if (tag === "br") return "\n";
  const children = node.childNodes;
  if (!children || children.length === 0) {
    return String(node.textContent ?? "").replace(/\u200b/g, "");
  }
  let out = "";
  for (let i = 0; i < children.length; i++) {
    const ch = children[i];
    // Quill 空段落形如 <p><br></p>，或段落末尾用于占位的单个尾随 <br> 不应多产生额外换行
    if (ch.nodeType === 1 && ch.tagName?.toLowerCase() === "br" && i === children.length - 1) {
      continue;
    }
    out += extractBlockTextWithBreaks(ch);
  }
  return out;
}

function extractEditorDraftText(editor) {
  if (!editor) return "";
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    return String(editor.value ?? "").replace(/\r\n?/g, "\n");
  }
  const children = editor.children;
  if (children && children.length > 0) {
    const blocks = [];
    let hasBlockEl = false;
    const collectBlocks = (parent) => {
      for (const child of parent.children || []) {
        const tag = child?.tagName?.toLowerCase();
        if (tag === "ul" || tag === "ol") {
          hasBlockEl = true;
          collectBlocks(child);
        } else if (
          tag === "p" ||
          tag === "div" ||
          tag === "li" ||
          tag === "pre" ||
          tag === "blockquote" ||
          /^h[1-6]$/.test(tag || "")
        ) {
          hasBlockEl = true;
          blocks.push(extractBlockTextWithBreaks(child));
        }
      }
    };
    collectBlocks(editor);
    if (hasBlockEl) {
      return blocks.join("\n").replace(/\r\n?/g, "\n");
    }
  }
  return String(editor.innerText ?? editor.textContent ?? "")
    .replace(/\u200b/g, "")
    .replace(/\r\n?/g, "\n");
}

function clearEditorContent(editor, doc) {
  if (!editor) return;
  editor.focus?.();
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    editor.value = "";
    try {
      editor.setSelectionRange?.(0, 0);
    } catch {}
    const inp = makeInputEvent("input", "deleteContentBackward", null);
    if (inp) editor.dispatchEvent(inp);
    return;
  }

  const sel = globalThis.getSelection?.() || doc.defaultView?.getSelection?.();
  if (sel && typeof doc.createRange === "function" && typeof doc.execCommand === "function") {
    try {
      const range = doc.createRange();
      range.selectNodeContents(editor);
      sel.removeAllRanges();
      sel.addRange(range);
      doc.execCommand("delete", false);
    } catch {}
  }

  if (getEditorPlainText(editor).replace(/[\u200b-\u200d\ufeff]/g, "").length > 0 && typeof doc.execCommand === "function") {
    try {
      doc.execCommand("selectAll", false);
      doc.execCommand("delete", false);
    } catch {}
  }

  if (getEditorPlainText(editor).replace(/[\u200b-\u200d\ufeff]/g, "").length > 0) {
    while (editor.firstChild) {
      editor.firstChild.remove?.();
    }
    const p = doc.createElement("p");
    p.append(doc.createElement("br"));
    editor.append(p);
    const inp = makeInputEvent("input", "deleteContentBackward", null);
    if (inp) editor.dispatchEvent(inp);
  }

  moveCaretToStart(editor, doc, 0);
}

function restoreEditorDraftText(editor, doc, draftText, { afterChip = false } = {}) {
  if (!editor || !draftText) return;
  const normalizedDraft = String(draftText).replace(/\r\n?/g, "\n");
  editor.focus?.();
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const cur = String(editor.value ?? "");
    const needsSpace = afterChip && cur.length > 0 && !/\s$/.test(cur) && !/^\s/.test(normalizedDraft);
    const addition = (needsSpace ? " " : "") + normalizedDraft;
    editor.value = afterChip ? cur + addition : normalizedDraft;
    const end = editor.value.length;
    try {
      editor.setSelectionRange?.(end, end);
    } catch {}
    const inp = makeInputEvent("input", "insertText", addition);
    if (inp) editor.dispatchEvent(inp);
    return;
  }

  moveCaretToEnd(editor, doc);
  const lastBlockText = String((findLastEditableBlock(editor) || editor).textContent ?? "");
  const needsSpace = afterChip && lastBlockText.length > 0 && !/\s$/.test(lastBlockText) && !/^\s/.test(normalizedDraft);
  const textToInsert = (needsSpace ? " " : "") + normalizedDraft;
  const lines = textToInsert.split("\n");

  // 逐行写入：Firefox + Quill 下若一次性 execCommand("insertText", "a\nb")，Quill 会吞掉文本节点里的 '\n'；
  // 改用逐行 insertText + insertParagraph（失败时 DOM 建 <p> 兜底），保证每一段和空行都转成真实 <p> 段落。
  let anyDomFallback = false;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) {
      anyDomFallback = appendParagraphBreak(editor, doc, { blank: lines[i].length === 0 }) || anyDomFallback;
    }
    const line = lines[i];
    if (line.length > 0) {
      anyDomFallback = appendPlainLine(editor, doc, line) || anyDomFallback;
    }
  }
  if (anyDomFallback) {
    const inp = makeInputEvent("input", "insertText", textToInsert);
    if (inp) editor.dispatchEvent(inp);
  }

  moveCaretToEnd(editor, doc);
}

function fireAtMentionPoke(editor, doc) {
  const inp = makeInputEvent("input", "insertText", "@");
  if (inp) editor.dispatchEvent(inp);
  try {
    doc.dispatchEvent?.(new Event("selectionchange"));
  } catch {}
  const ku = makeKeyEvent("keyup", "@", "Digit2", true);
  if (ku) editor.dispatchEvent(ku);
}

function insertAtTrigger(editor, doc) {
  moveCaretToStart(editor, doc, 0);
  const before = getEditorPlainText(editor);
  const beforeClean = stripInvisibleEditorText(before);
  const needsTrailSpace = beforeClean.length > 0 && !/^\s/.test(before);
  const insertedText = needsTrailSpace ? "@ " : "@";

  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    editor.value = beforeClean.length === 0 ? "@" : insertedText + before;
    editor.setSelectionRange?.(1, 1);
    const inp = makeInputEvent("input", "insertText", "@");
    if (inp) editor.dispatchEvent(inp);
    return { method: "textarea", insertedText };
  }

  // Gemini 网页端仅识别输入头部的 @ 工具调用：先在头部补分隔空格（若有正文），再把光标移回 0 插入 '@'，确保 '@' 位于第 0 位且光标紧跟其后
  const execInsert = (text) => {
    if (typeof doc.execCommand !== "function") return false;
    try {
      return Boolean(doc.execCommand("insertText", false, text));
    } catch {
      return false;
    }
  };

  let method = "none";
  if (needsTrailSpace) {
    const preSpace = getEditorPlainText(editor);
    if (execInsert(" ") && getEditorPlainText(editor) !== preSpace) {
      moveCaretToStart(editor, doc, 0);
    }
  }

  // 严禁在 execCommand 之前同时派发 beforeinput，否则 Quill 会响应 beforeinput 插入一次、execCommand 再插一次变成 "@@"
  const preAt = getEditorPlainText(editor);
  if (execInsert("@")) {
    method = "execCommand";
  }

  let current = getEditorPlainText(editor);
  if (current === preAt) {
    // 第 2 顺位：若 execCommand 未生效，再通过 beforeinput 让富文本框架自行插入
    moveCaretToStart(editor, doc, 0);
    const bi = makeInputEvent("beforeinput", "insertText", "@");
    if (bi) editor.dispatchEvent(bi);
    current = getEditorPlainText(editor);
    if (current !== preAt) method = "beforeinput";
  }

  if (current === preAt) {
    // 第 3 顺位：兜底在首段头部插入文本节点并派发 input
    const block = findFirstEditableBlock(editor) || editor;
    const domText = needsTrailSpace && !/^\s/.test(preAt) ? "@ " : "@";
    const node = doc.createTextNode(domText);
    if (block.firstChild) {
      block.insertBefore(node, block.firstChild);
    } else {
      block.append(node);
    }
    moveCaretToStart(editor, doc, 1);
    const inp = makeInputEvent("input", "insertText", "@");
    if (inp) editor.dispatchEvent(inp);
    method = "dom";
  }

  // 防双重 "@@" 保险：若意外多插了一个 "@"，立即删掉多余那个
  current = getEditorPlainText(editor);
  if (!beforeClean.startsWith("@") && stripInvisibleEditorText(current).startsWith("@@") && typeof doc.execCommand === "function") {
    try {
      moveCaretAfterAt(editor, doc, 1);
      doc.execCommand("delete", false);
    } catch {}
  }

  moveCaretAfterAt(editor, doc, 0);
  return { method, insertedText };
}

function collectEditorTextNodes(root) {
  const out = [];
  const walk = (node) => {
    if (!node) return;
    if (node.nodeType === 3) {
      out.push(node);
      return;
    }
    const kids = node.childNodes || node.children || [];
    for (const ch of kids) {
      walk(ch);
    }
  };
  walk(root);
  return out;
}

// 精准定位富文本中第一个真实 '@' 字符（跳过 Quill 零宽字符 \u200b 及嵌套 <span>）以及其后 extraChars 个可见字符的光标点
function findAtTextPosition(editor, extraChars = 0) {
  const scope = findFirstEditableBlock(editor) || editor;
  const textNodes = collectEditorTextNodes(scope);
  let foundAt = false;
  let remaining = Math.max(0, extraChars);
  let lastPos = null;
  let atPos = null;
  for (const tn of textNodes) {
    const val = String(tn.nodeValue ?? "");
    for (let i = 0; i < val.length; i++) {
      const ch = val[i];
      if (/[\u200b-\u200d\ufeff]/.test(ch)) continue;
      if (!foundAt) {
        if (ch === "@") {
          foundAt = true;
          atPos = { node: tn, offset: i, afterOffset: i + 1 };
          lastPos = { node: tn, offset: i + 1 };
          if (remaining === 0) {
            return { atPos, caretPos: lastPos };
          }
        } else {
          return null;
        }
      } else {
        remaining -= 1;
        lastPos = { node: tn, offset: i + 1 };
        if (remaining === 0) {
          return { atPos, caretPos: lastPos };
        }
      }
    }
  }
  return foundAt ? { atPos, caretPos: lastPos } : null;
}

function moveCaretAfterAt(editor, doc, extraChars = 0) {
  if (!editor) return false;
  editor.focus?.();
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const cur = String(editor.value ?? "");
    const atIdx = cur.indexOf("@");
    if (atIdx < 0) return false;
    const pos = Math.min(cur.length, atIdx + 1 + Math.max(0, extraChars));
    try {
      editor.setSelectionRange?.(pos, pos);
    } catch {}
    return true;
  }
  const hit = findAtTextPosition(editor, extraChars);
  const sel = globalThis.getSelection?.() || doc.defaultView?.getSelection?.();
  if (hit && sel && typeof doc.createRange === "function") {
    try {
      const range = doc.createRange();
      range.setStart(hit.caretPos.node, hit.caretPos.offset);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    } catch {}
  }
  moveCaretToStart(editor, doc, 1 + Math.max(0, extraChars));
  return Boolean(hit);
}

function fireMentionQueryPoke(editor, doc, query = "") {
  try {
    doc.dispatchEvent?.(new Event("selectionchange"));
  } catch {}
  const lastCh = query ? query[query.length - 1] : "";
  if (lastCh) {
    const ku = makeKeyEvent("keyup", lastCh, "", false);
    if (ku) editor.dispatchEvent(ku);
  }
}

function revertAtTrigger(editor, doc, insertedText = "@") {
  if (!editor) return;
  const prefix = insertedText || "@";
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const cur = String(editor.value ?? "");
    if (cur.startsWith(prefix)) {
      editor.value = cur.slice(prefix.length);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    } else if (cur.startsWith("@")) {
      editor.value = cur.slice(1);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return;
  }

  const beforeRevert = getEditorPlainText(editor);
  const beforeClean = stripInvisibleEditorText(beforeRevert);
  const cleanPrefix = stripInvisibleEditorText(prefix) || "@";
  const removeLen = beforeClean.toLowerCase().startsWith(cleanPrefix.toLowerCase())
    ? prefix.length
    : beforeClean.startsWith("@")
      ? 1
      : 0;
  if (removeLen === 0) return;

  if (typeof doc.execCommand === "function") {
    try {
      moveCaretAfterAt(editor, doc, Math.max(0, removeLen - 1));
      for (let i = 0; i < removeLen; i++) {
        doc.execCommand("delete", false);
      }
      if (stripInvisibleEditorText(getEditorPlainText(editor)).length <= beforeClean.length - cleanPrefix.length) {
        return;
      }
    } catch {}
  }

  // DOM 兜底精准清理实际 '@' 及其后的临时过滤词（兼容 \u200b@ 与嵌套 <span>）
  const hit = findAtTextPosition(editor, 0);
  if (hit?.atPos?.node) {
    const tn = hit.atPos.node;
    const val = String(tn.nodeValue || "");
    const tail = val.slice(hit.atPos.offset);
    let cutLen = 1;
    if (tail.toLowerCase().startsWith(prefix.toLowerCase())) cutLen = prefix.length;
    else if (tail.toLowerCase().startsWith(cleanPrefix.toLowerCase())) cutLen = cleanPrefix.length;
    const nextVal = val.slice(0, hit.atPos.offset) + val.slice(hit.atPos.offset + cutLen);
    if (nextVal.length > 0) tn.nodeValue = nextVal;
    else tn.remove?.();
    const inp = makeInputEvent("input", "deleteContentBackward", null);
    if (inp) editor.dispatchEvent(inp);
  }
}

function insertFilterQueryAfterAt(editor, doc, query) {
  const clean = normalizeConnectorName(query);
  if (!editor || !clean) return false;
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const cur = String(editor.value ?? "");
    const atIdx = cur.indexOf("@");
    if (atIdx < 0 || stripInvisibleEditorText(cur.slice(0, atIdx)).length > 0) return false;
    editor.value = cur.slice(0, atIdx + 1) + clean + cur.slice(atIdx + 1);
    const pos = atIdx + 1 + clean.length;
    try {
      editor.setSelectionRange?.(pos, pos);
    } catch {}
    const inp = makeInputEvent("input", "insertText", clean);
    if (inp) editor.dispatchEvent(inp);
    fireMentionQueryPoke(editor, doc, clean);
    return true;
  }

  const before = getEditorPlainText(editor);
  const beforeClean = stripInvisibleEditorText(before);
  if (!beforeClean.startsWith("@")) return false;
  moveCaretAfterAt(editor, doc, 0);

  let insertedOk = false;
  if (typeof doc.execCommand === "function") {
    try {
      insertedOk = Boolean(doc.execCommand("insertText", false, clean));
    } catch {
      insertedOk = false;
    }
  }
  if (!insertedOk || stripInvisibleEditorText(getEditorPlainText(editor)) === beforeClean) {
    moveCaretAfterAt(editor, doc, 0);
    const bi = makeInputEvent("beforeinput", "insertText", clean);
    if (bi) editor.dispatchEvent(bi);
  }
  if (stripInvisibleEditorText(getEditorPlainText(editor)) === beforeClean) {
    const hit = findAtTextPosition(editor, 0);
    if (hit?.atPos?.node) {
      const tn = hit.atPos.node;
      const val = String(tn.nodeValue || "");
      tn.nodeValue = val.slice(0, hit.atPos.afterOffset) + clean + val.slice(hit.atPos.afterOffset);
    } else {
      const block = findFirstEditableBlock(editor) || editor;
      block.append(doc.createTextNode(clean));
    }
    const inp = makeInputEvent("input", "insertText", clean);
    if (inp) editor.dispatchEvent(inp);
  }
  // 校验确实插在了 '@' 之后（防止异常光标落在 '@' 之前拼出 'Gemini@'）
  if (!stripInvisibleEditorText(getEditorPlainText(editor)).toLowerCase().startsWith("@" + clean.toLowerCase())) {
    return false;
  }
  moveCaretAfterAt(editor, doc, clean.length);
  // 插入过滤词后不再派发 data:"@" 的伪事件，避免重置过滤态
  fireMentionQueryPoke(editor, doc, clean);
  return true;
}

function removeFilterQueryAfterAt(editor, doc, filterToken) {
  const clean = normalizeConnectorName(filterToken);
  if (!editor || !clean) return false;
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const cur = String(editor.value ?? "");
    const atIdx = cur.indexOf("@");
    if (atIdx < 0 || !cur.slice(atIdx).toLowerCase().startsWith("@" + clean.toLowerCase())) return false;
    editor.value = cur.slice(0, atIdx + 1) + cur.slice(atIdx + 1 + clean.length);
    try {
      editor.setSelectionRange?.(atIdx + 1, atIdx + 1);
    } catch {}
    const inp = makeInputEvent("input", "deleteContentBackward", null);
    if (inp) editor.dispatchEvent(inp);
    fireAtMentionPoke(editor, doc);
    return true;
  }
  const curClean = stripInvisibleEditorText(getEditorPlainText(editor));
  if (!curClean.toLowerCase().startsWith("@" + clean.toLowerCase())) return false;
  if (typeof doc.execCommand === "function") {
    try {
      moveCaretAfterAt(editor, doc, clean.length);
      for (let i = 0; i < clean.length; i++) {
        doc.execCommand("delete", false);
      }
      if (stripInvisibleEditorText(getEditorPlainText(editor)).startsWith("@") &&
          !stripInvisibleEditorText(getEditorPlainText(editor)).toLowerCase().startsWith("@" + clean.toLowerCase())) {
        moveCaretAfterAt(editor, doc, 0);
        fireAtMentionPoke(editor, doc);
        return true;
      }
    } catch {}
  }
  const hit = findAtTextPosition(editor, 0);
  if (hit?.atPos?.node) {
    const tn = hit.atPos.node;
    const val = String(tn.nodeValue || "");
    if (val.slice(hit.atPos.afterOffset).toLowerCase().startsWith(clean.toLowerCase())) {
      tn.nodeValue = val.slice(0, hit.atPos.afterOffset) + val.slice(hit.atPos.afterOffset + clean.length);
      const inp = makeInputEvent("input", "deleteContentBackward", null);
      if (inp) editor.dispatchEvent(inp);
      moveCaretAfterAt(editor, doc, 0);
      fireAtMentionPoke(editor, doc);
      return true;
    }
  }
  return false;
}

function dispatchSafeClick(elNode, { preferInner = false } = {}) {
  if (!elNode) return;
  let target = elNode;
  if (preferInner && elNode.tagName !== "BUTTON" && elNode.tagName !== "A") {
    const inner = elNode.querySelector?.("button, a, [role=\"button\"]");
    if (inner) target = inner;
  }
  const opts = { bubbles: true, cancelable: true, composed: true };
  try {
    if (typeof globalThis.PointerEvent === "function") {
      target.dispatchEvent(new globalThis.PointerEvent("pointerdown", opts));
    }
  } catch {}
  try {
    if (typeof globalThis.MouseEvent === "function") {
      target.dispatchEvent(new globalThis.MouseEvent("mousedown", opts));
      target.dispatchEvent(new globalThis.MouseEvent("mouseup", opts));
    }
  } catch {}
  target.click();
}

function isGeminiGeneratingInDoc(doc) {
  if (!doc?.querySelector) return false;
  for (const sel of [
    'button[aria-label*="Stop" i]',
    'button[aria-label*="停止"]',
    'model-response[aria-busy="true"]',
  ]) {
    const node = doc.querySelector(sel);
    if (!node) continue;
    const rect = typeof node.getBoundingClientRect === "function" ? node.getBoundingClientRect() : null;
    if (!rect || isVisibleRect(rect, 8, 8)) return true;
  }
  return false;
}

function dismissFloatingMenus(doc) {
  // Gemini 正在流式生成回答或等待工具调用时，向宿主页派发 Escape 可能触发原生「停止回答」快捷键，绝不发送
  if (isGeminiGeneratingInDoc(doc)) return;
  const esc = makeKeyEvent("keydown", "Escape", "Escape", false);
  if (esc) {
    const target = doc.activeElement || doc.body;
    target?.dispatchEvent?.(esc);
  }
}

function findMentionChipNode(editor, name) {
  const norm = normalizeConnectorName(name).toLowerCase();
  if (!editor || !norm) return null;
  const candidates = editor.querySelectorAll?.(
    '[contenteditable="false"], [data-mention], [data-extension-name], [class*="mention"], [class*="chip"], span'
  );
  if (!candidates) return null;
  let best = null;
  for (const node of candidates) {
    const tag = node.tagName?.toLowerCase();
    const isNonEditable = node.getAttribute?.("contenteditable") === "false";
    if ((tag === "p" || tag === "div") && !isNonEditable) continue;
    const text = normalizeConnectorName(node.textContent || node.getAttribute?.("data-extension-name") || "").toLowerCase();
    if (text !== norm) continue;
    best = node;
    // 向上取完整的 inline blot 包装（如 Quill 外层 span），避免留下空的不可编辑外壳
    let cur = node;
    while (cur.parentElement && cur.parentElement !== editor) {
      const p = cur.parentElement;
      const pTag = p.tagName?.toLowerCase();
      if ((pTag === "p" || pTag === "div") && p.getAttribute?.("contenteditable") !== "false") break;
      const pText = normalizeConnectorName(p.textContent || "").toLowerCase();
      if (pText !== norm) break;
      cur = p;
    }
    return cur;
  }
  return best;
}

function findFirstTicketTextNode(root) {
  if (!root) return null;
  const children = root.childNodes || root.children || [];
  for (const ch of children) {
    if (ch.nodeType === 3) {
      const val = String(ch.nodeValue ?? "");
      TICKET_MARKER.lastIndex = 0;
      const m = TICKET_MARKER.exec(val);
      TICKET_MARKER.lastIndex = 0;
      if (m) return { node: ch, index: m.index, length: m[0].length };
    } else if (ch.nodeType === 1 || ch.children) {
      const found = findFirstTicketTextNode(ch);
      if (found) return found;
    }
  }
  return null;
}

function stripTicketMarkersFromText(text) {
  return String(text ?? "").replace(new RegExp(`[ \\t]*${TICKET_MARKER.source}[ \\t]*`, "gi"), (m, _g1, _g2, offset, full) => {
    const beforeCh = offset > 0 ? full[offset - 1] : "";
    const afterCh = offset + m.length < full.length ? full[offset + m.length] : "";
    return beforeCh && afterCh && !/\s/.test(beforeCh) && !/\s/.test(afterCh) ? " " : "";
  });
}

function removeTicketMarkersFromEditor(editor, doc) {
  let removedAny = false;
  for (let guard = 0; guard < 6; guard++) {
    const hit = findFirstTicketTextNode(editor);
    if (!hit) break;
    removedAny = true;
    const { node, index, length } = hit;
    const val = String(node.nodeValue ?? "");
    let start = index;
    let end = index + length;
    // 顺手收掉凭证紧邻的一侧多余空格（优先收尾随空格，其次收前导空格）
    if (end < val.length && /[ \t]/.test(val[end])) {
      end += 1;
    } else if (start > 0 && /[ \t]/.test(val[start - 1])) {
      start -= 1;
    }
    let deletedByExec = false;
    const sel = globalThis.getSelection?.() || doc.defaultView?.getSelection?.();
    if (sel && typeof doc.createRange === "function" && typeof doc.execCommand === "function") {
      try {
        const range = doc.createRange();
        range.setStart(node, start);
        range.setEnd(node, end);
        sel.removeAllRanges();
        sel.addRange(range);
        deletedByExec = Boolean(doc.execCommand("delete", false));
      } catch {
        deletedByExec = false;
      }
    }
    if (
      !deletedByExec ||
      (node.isConnected !== false && extractTicketTokens(node.nodeValue).length > 0)
    ) {
      const nextVal = val.slice(0, start) + val.slice(end);
      if (nextVal.length > 0) node.nodeValue = nextVal;
      else node.remove?.();
      const inp = makeInputEvent("input", "deleteContentBackward", null);
      if (inp) editor.dispatchEvent(inp);
    }
  }
  const stillRaw = getEditorPlainText(editor);
  TICKET_MARKER.lastIndex = 0;
  if (TICKET_MARKER.test(stillRaw)) {
    TICKET_MARKER.lastIndex = 0;
    const blocks = editor.children && editor.children.length > 0 ? [...editor.children] : [editor];
    for (const b of blocks) {
      const txt = String(b.textContent ?? "");
      TICKET_MARKER.lastIndex = 0;
      if (!TICKET_MARKER.test(txt)) continue;
      TICKET_MARKER.lastIndex = 0;
      b.textContent = stripTicketMarkersFromText(txt);
      removedAny = true;
    }
    const inp = makeInputEvent("input", "deleteContentBackward", null);
    if (inp) editor.dispatchEvent(inp);
  }
  TICKET_MARKER.lastIndex = 0;
  return removedAny;
}

export function deactivateGeminiConnector({ doc = document, pillEl = null, targetName = "" } = {}) {
  const editor = findComposerEditor(doc, pillEl);
  const wanted = normalizeConnectorName(targetName);
  if (!editor || !wanted) {
    return { status: "deactivated", removedFromEditor: false, name: wanted };
  }
  const hasMention = hasConnectorMentionInEditor(editor, wanted);
  TICKET_MARKER.lastIndex = 0;
  const hasTicket = TICKET_MARKER.test(getEditorPlainText(editor));
  TICKET_MARKER.lastIndex = 0;
  if (!hasMention && !hasTicket) {
    return { status: "deactivated", removedFromEditor: false, name: wanted };
  }

  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const nextVal = stripTicketMarkersFromText(
      String(editor.value ?? "")
        .replace(new RegExp(`\\s*\\ufeff${escaped}\\ufeff\\s*`, "gi"), " ")
        .replace(new RegExp(`^[\\u200b-\\u200d\\ufeff\\s]*@${escaped}(?:[ \\t]+|\\b)`, "i"), "")
    ).replace(/^[ \t]+|[ \t]+$/g, "");
    editor.value = nextVal;
    const inp = makeInputEvent("input", "deleteContentBackward", null);
    if (inp) editor.dispatchEvent(inp);
    return { status: "deactivated", removedFromEditor: true, name: wanted };
  }

  editor.focus?.();
  let removed = false;
  for (let guard = 0; guard < 6; guard++) {
    const chip = findMentionChipNode(editor, wanted);
    if (!chip) break;
    removed = true;
    const sel = globalThis.getSelection?.() || doc.defaultView?.getSelection?.();
    let deletedByExec = false;
    if (sel && typeof doc.createRange === "function" && typeof doc.execCommand === "function") {
      try {
        const range = doc.createRange();
        range.selectNode(chip);
        // 若芯片前后紧邻多余分隔空格（如「文字 <芯片> 」），一并收掉避免留下孤立空格
        const nextSib = chip.nextSibling;
        const prevSib = chip.previousSibling;
        if (nextSib && nextSib.nodeType === 3 && /^\s/.test(String(nextSib.nodeValue || ""))) {
          range.setEnd(nextSib, 1);
        }
        if (prevSib && prevSib.nodeType === 3 && /\s$/.test(String(prevSib.nodeValue || ""))) {
          const prevVal = String(prevSib.nodeValue || "");
          if (prevVal.length > 0 && (!nextSib || !String(nextSib.nodeValue || "").trim())) {
            range.setStart(prevSib, prevVal.length - 1);
          }
        }
        sel.removeAllRanges();
        sel.addRange(range);
        deletedByExec = Boolean(doc.execCommand("delete", false));
      } catch {
        deletedByExec = false;
      }
    }
    if (!deletedByExec || chip.isConnected) {
      const nextSib = chip.nextSibling;
      chip.remove();
      if (nextSib && nextSib.nodeType === 3) {
        const cleaned = String(nextSib.nodeValue || "").replace(/^[\u200b-\u200d\ufeff]*\s?/, "");
        if (cleaned) nextSib.nodeValue = cleaned;
        else nextSib.remove();
      }
      const inp = makeInputEvent("input", "deleteContentBackward", null);
      if (inp) editor.dispatchEvent(inp);
    }
  }

  // 清理残留的纯零宽字符或芯片删除后遗留的孤立空白，方便恢复占位提示
  const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rawAfter = getEditorPlainText(editor);
  if (rawAfter.toLowerCase().includes(`\ufeff${wanted.toLowerCase()}\ufeff`)) {
    const mentionRe = new RegExp(`\\s*\\ufeff${escaped}\\ufeff\\s*`, "gi");
    const blocks = editor.children && editor.children.length > 0 ? [...editor.children] : [editor];
    for (const block of blocks) {
      let cleanedChild = false;
      for (const ch of [...(block.childNodes || [])]) {
        if (ch.nodeType === 3 && String(ch.nodeValue || "").toLowerCase().includes(`\ufeff${wanted.toLowerCase()}\ufeff`)) {
          const cleaned = String(ch.nodeValue).replace(mentionRe, " ").trim();
          if (cleaned) ch.nodeValue = cleaned;
          else ch.remove();
          cleanedChild = true;
          removed = true;
        }
      }
      if (!cleanedChild && String(block.textContent || "").toLowerCase().includes(`\ufeff${wanted.toLowerCase()}\ufeff`)) {
        block.textContent = String(block.textContent).replace(mentionRe, " ").trim();
        removed = true;
      }
    }
    const inp = makeInputEvent("input", "deleteContentBackward", null);
    if (inp) editor.dispatchEvent(inp);
  }

  // 清理头部直接粘贴/输入的纯文本前缀 "@<Name> "（精准框选首段对应区间，绝不误伤后续段落）
  const plainBeforeAtStrip = stripInvisibleEditorText(getEditorPlainText(editor));
  const plainAtPrefixRe = new RegExp(`^@${escaped}(?:[ \\t]+|$)`, "i");
  if (plainAtPrefixRe.test(plainBeforeAtStrip)) {
    const hit = findAtTextPosition(editor, 0);
    let stripped = false;
    if (hit?.atPos?.node) {
      const tn = hit.atPos.node;
      const val = String(tn.nodeValue || "");
      const tail = val.slice(hit.atPos.offset);
      const m = tail.match(new RegExp(`^@${escaped}[ \\t]*`, "i"));
      if (m) {
        const start = hit.atPos.offset;
        const end = start + m[0].length;
        const sel = globalThis.getSelection?.() || doc.defaultView?.getSelection?.();
        if (sel && typeof doc.createRange === "function" && typeof doc.execCommand === "function") {
          try {
            const range = doc.createRange();
            range.setStart(tn, start);
            range.setEnd(tn, end);
            sel.removeAllRanges();
            sel.addRange(range);
            if (doc.execCommand("delete", false) && !plainAtPrefixRe.test(stripInvisibleEditorText(getEditorPlainText(editor)))) {
              stripped = true;
              removed = true;
            }
          } catch {}
        }
        if (!stripped) {
          const nextVal = val.slice(0, start) + val.slice(end);
          if (nextVal.length > 0) tn.nodeValue = nextVal;
          else tn.remove?.();
          const inp = makeInputEvent("input", "deleteContentBackward", null);
          if (inp) editor.dispatchEvent(inp);
          stripped = true;
          removed = true;
        }
      }
    }
    if (!stripped) {
      const firstBlock = findFirstEditableBlock(editor) || editor;
      const txt = String(firstBlock.textContent ?? "");
      const cleaned = txt.replace(new RegExp(`^[\\u200b-\\u200d\\ufeff\\s]*@${escaped}[ \\t]*`, "i"), "");
      if (cleaned !== txt) {
        firstBlock.textContent = cleaned;
        const inp = makeInputEvent("input", "deleteContentBackward", null);
        if (inp) editor.dispatchEvent(inp);
        removed = true;
      }
    }
  }

  // 一并移除草稿中注入的会话编号 / 旧格式凭证标记
  if (removeTicketMarkersFromEditor(editor, doc)) {
    removed = true;
  }

  // 清除因移除头部芯片与「会话编号：...」抬头而留下的顶部空白段落（保留用户正文内部的空行）
  if (removed && editor.children && editor.children.length > 1) {
    let trimmedLeading = false;
    while (editor.children.length > 1) {
      const first = editor.children[0];
      const tag = first?.tagName?.toLowerCase();
      if (tag !== "p" && tag !== "div") break;
      const firstClean = String(first.textContent ?? "").replace(/[\u200b-\u200d\ufeff]/g, "").trim();
      if (firstClean.length > 0) break;
      first.remove?.();
      trimmedLeading = true;
    }
    if (trimmedLeading) {
      const inp = makeInputEvent("input", "deleteContentBackward", null);
      if (inp) editor.dispatchEvent(inp);
    }
  }

  // 若清空后仅剩空白空格且无其他芯片，顺手删空让 Quill 恢复空态 placeholder
  const plainNow = getEditorPlainText(editor).replace(/[\u200b-\u200d\ufeff]/g, "");
  if (plainNow.length > 0 && plainNow.trim().length === 0 && typeof doc.execCommand === "function") {
    try {
      doc.execCommand("selectAll", false);
      doc.execCommand("delete", false);
    } catch {}
  }

  moveCaretToEnd(editor, doc);
  return { status: "deactivated", removedFromEditor: removed, name: wanted };
}

async function insertDirectMentionText(editor, doc, mentionText, targetName = "") {
  if (!editor || !mentionText) return { ok: false, method: "none" };
  if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
    const cur = String(editor.value ?? "");
    const cleanCur = stripInvisibleEditorText(cur);
    editor.value = cleanCur.length === 0 ? mentionText : mentionText + cur.replace(/^[ \t]+/, "");
    const pos = mentionText.length;
    try {
      editor.setSelectionRange?.(pos, pos);
    } catch {}
    const inp = makeInputEvent("input", "insertFromPaste", mentionText);
    if (inp) editor.dispatchEvent(inp);
    return { ok: true, method: "textarea" };
  }

  moveCaretToStart(editor, doc, 0);
  const beforeClean = stripInvisibleEditorText(getEditorPlainText(editor));
  const hasInserted = () => {
    if (targetName && hasConnectorMentionInEditor(editor, targetName)) return true;
    const nowClean = stripInvisibleEditorText(getEditorPlainText(editor));
    return nowClean !== beforeClean && nowClean.toLowerCase().startsWith(stripInvisibleEditorText(mentionText).toLowerCase());
  };

  let method = "none";
  // 第 1 顺位：模拟标准粘贴事件（Gemini Quill 监听 paste 后会 preventDefault 并在异步帧把 "@Gemini Bridge " 转成官方加粗芯片）
  if (typeof globalThis.ClipboardEvent === "function" && typeof globalThis.DataTransfer === "function") {
    try {
      const dt = new globalThis.DataTransfer();
      dt.setData("text/plain", mentionText);
      const pasteEv = new globalThis.ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      editor.dispatchEvent(pasteEv);
      if (hasInserted()) {
        method = "paste";
      } else {
        // Quill 的 paste 处理器通常在微任务 / 下一帧才把芯片写入 DOM：若已被 preventDefault 或正在异步落地，短暂等待绝不抢跑 execCommand 造成双插
        const waitMs = pasteEv.defaultPrevented ? 160 : 32;
        const pasteDeadline = Date.now() + waitMs;
        while (Date.now() <= pasteDeadline) {
          await new Promise((r) => setTimeout(r, 16));
          if (hasInserted()) {
            method = "paste";
            break;
          }
        }
      }
    } catch {}
  }

  // 第 2 顺位：仅当 paste 未被编辑器接管且未写入任何内容时，才降级原生 execCommand("insertText")
  if (method === "none" && typeof doc.execCommand === "function") {
    try {
      moveCaretToStart(editor, doc, 0);
      if (doc.execCommand("insertText", false, mentionText) && hasInserted()) {
        method = "execCommand";
      }
    } catch {}
  }

  // 第 3 顺位：beforeinput 兜底
  if (method === "none") {
    moveCaretToStart(editor, doc, 0);
    const bi = makeInputEvent("beforeinput", "insertFromPaste", mentionText);
    if (bi) editor.dispatchEvent(bi);
    if (hasInserted()) method = "beforeinput";
  }

  // 第 4 顺位：直接向首段写入文本节点并派发 input
  if (method === "none") {
    const block = findFirstEditableBlock(editor) || editor;
    const first = block?.firstChild;
    if (first && first.nodeType === 3) {
      const val = String(first.nodeValue || "");
      const cleanVal = stripInvisibleEditorText(val);
      first.nodeValue = cleanVal.length === 0 ? mentionText : mentionText + val.replace(/^[ \t]+/, "");
    } else if (typeof doc.createTextNode === "function") {
      const tn = doc.createTextNode(mentionText);
      if (typeof tn === "string") {
        block.textContent = beforeClean.length === 0 ? mentionText : mentionText + String(block.textContent || "");
      } else if (block.firstChild) {
        block.insertBefore(tn, block.firstChild);
      } else {
        block.append(tn);
      }
    } else {
      block.textContent = beforeClean.length === 0 ? mentionText : mentionText + String(block.textContent || "");
    }
    const inp = makeInputEvent("input", "insertFromPaste", mentionText);
    if (inp) editor.dispatchEvent(inp);
    method = "dom";
  }

  // 防双插保险：若意外写入了两遍 "@Name @Name"，自动收成单份
  const trimmedMention = stripInvisibleEditorText(mentionText);
  const esc = trimmedMention.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const dupRe = new RegExp(`^(${esc}\\s*){2,}`, "i");
  const afterClean = stripInvisibleEditorText(getEditorPlainText(editor));
  if (dupRe.test(afterClean) && typeof doc.execCommand === "function") {
    try {
      const dupLen = afterClean.match(dupRe)[0].length - trimmedMention.length;
      if (dupLen > 0) {
        moveCaretAfterAt(editor, doc, trimmedMention.length + dupLen - 1);
        for (let i = 0; i < dupLen; i++) doc.execCommand("delete", false);
      }
    } catch {}
  }

  return { ok: hasInserted() || method !== "none", method };
}

export async function activateGeminiConnector({
  doc = document,
  pillEl = null,
  targetName = "",
  beforeRestore = null,
  autoGuard = null,
} = {}) {
  const editor = findComposerEditor(doc, pillEl);
  if (!editor) {
    return { status: "no_editor" };
  }
  const wanted = normalizeConnectorName(targetName) || "Gemini Bridge";
  if (hasConnectorMentionInEditor(editor, wanted)) {
    moveCaretToEnd(editor, doc);
    return { status: "already_active", name: wanted };
  }

  let stashedDraft = "";
  const rootEl = doc.documentElement;
  let suppressedOverlay = false;

  try {
    if (autoGuard && !autoGuard(editor, "")) return { status: "cancelled" };

    // 静默隐身粘贴瞬间可能顺带闪现的原生 @ 菜单（不依赖、不点选菜单项，纯防闪烁）
    if (rootEl?.setAttribute) {
      rootEl.setAttribute("data-gb-activating-mention", "1");
      suppressedOverlay = true;
    }

    if (!autoGuard) editor.click?.();
    editor.focus?.();
    await new Promise((r) => setTimeout(r, 20));
    if (autoGuard && !autoGuard(editor, "")) return { status: "cancelled" };

    // 若输入框已有正文，先暂存多段正文并清空，头部粘贴 "@<连接名> " 后再完整回填
    const rawDraft = autoGuard ? "" : extractEditorDraftText(editor);
    const trimmedDraft = stripInvisibleEditorText(rawDraft);
    if (trimmedDraft.length > 0 && !/^@+$/.test(trimmedDraft)) {
      stashedDraft = rawDraft;
      clearEditorContent(editor, doc);
      await new Promise((r) => setTimeout(r, 12));
    } else if (/^@+$/.test(trimmedDraft)) {
      clearEditorContent(editor, doc);
      await new Promise((r) => setTimeout(r, 12));
    }

    if (autoGuard && !autoGuard(editor, "")) return { status: "cancelled" };

    const mentionText = `@${wanted} `;
    const res = await insertDirectMentionText(editor, doc, mentionText, wanted);
    if (!res.ok) {
      if (stashedDraft) {
        clearEditorContent(editor, doc);
        restoreEditorDraftText(editor, doc, stashedDraft, { afterChip: false });
      }
      return { status: "error", name: wanted };
    }

    // 若自动续挂中途被用户切走路由/失焦打断，安全撤回刚贴入的 "@<名称> "
    if (autoGuard && !autoGuard(editor, `@${wanted}`)) {
      deactivateGeminiConnector({ doc, pillEl, targetName: wanted });
      return { status: "cancelled" };
    }

    // 极短等待让网页端完成文本同步，若顺手弹出了多余的 @ 下拉浮层则温和收起（生成中绝不发 Escape）
    await new Promise((r) => setTimeout(r, 24));
    const strayMenus = [...doc.querySelectorAll('[role="menu"], [role="listbox"]')].filter(isElementVisibleForMention);
    if (strayMenus.length > 0) {
      dismissFloatingMenus(doc);
    }

    if (suppressedOverlay && rootEl?.removeAttribute) {
      rootEl.removeAttribute("data-gb-activating-mention");
      suppressedOverlay = false;
    }

    let beforeRestoreError = null;
    if (typeof beforeRestore === "function") {
      try {
        await beforeRestore({ editor, stashedDraft, name: wanted, autoDetected: false });
      } catch (err) {
        beforeRestoreError = err;
      }
    }

    if (stashedDraft) {
      let textToRestore = stashedDraft;
      const editorNow = getEditorPlainText(editor);
      if (extractTicketTokens(editorNow).length > 0) {
        textToRestore = stripTicketMarkersFromText(textToRestore).replace(/^(?:[ \t]*\n)+/, "").replace(/^[ \t]+/, "");
      }
      if (textToRestore.trim().length > 0) {
        restoreEditorDraftText(editor, doc, textToRestore, { afterChip: true });
      } else {
        moveCaretToEnd(editor, doc);
      }
      stashedDraft = "";
    } else {
      moveCaretToEnd(editor, doc);
    }
    if (beforeRestoreError) throw beforeRestoreError;

    return {
      status: "activated",
      name: wanted,
      autoDetected: false,
    };
  } finally {
    if (suppressedOverlay && rootEl?.removeAttribute) {
      rootEl.removeAttribute("data-gb-activating-mention");
    }
  }
}

export function pickAutoWebConsentButton(buttons) {
  return buttons?.persistentEl || buttons?.unspecifiedEl || buttons?.onceEl || null;
}

function normalizeConsentSource(text) {
  return String(text ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

const GEM_BANNER_CMD_SOURCES = new Set(["运行命令", "run command"]);
const TRANSFER_CMD_TOOL_RE = /\b(?:curl|wget)\b/i;
const TRANSFER_CMD_DANGER_RE =
  /\|\s*(?:sh|bash|zsh|dash|ksh|fish|python3?|perl|ruby|node)\b|\b(?:rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|sudo|mkfs|dd\s+if=|chmod\s+\+x|eval)\b/i;
const TRANSFER_TICKET_PATH_RE = /^\/(?:upload|download)\/[A-Za-z0-9._~-]{8,}$/;

function normalizeBridgeOrigin(rawOrigin) {
  if (typeof rawOrigin !== "string" || !rawOrigin.trim()) return "";
  try {
    const parsed = new URL(rawOrigin.trim());
    if (parsed.protocol === "https:") return parsed.origin;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]")
    ) {
      return parsed.origin;
    }
    return "";
  } catch {
    return "";
  }
}

function isBridgeTransferCommandCard(card, bridgeOrigin) {
  if (!card?.isGemBanner) return false;
  const source = normalizeConsentSource(card.source);
  if (!GEM_BANNER_CMD_SOURCES.has(source)) return false;
  const expectedOrigin = normalizeBridgeOrigin(bridgeOrigin);
  if (!expectedOrigin) return false;
  const cmd = String(card.commandText || card.detailText || "").trim();
  if (!cmd || !TRANSFER_CMD_TOOL_RE.test(cmd) || TRANSFER_CMD_DANGER_RE.test(cmd)) return false;

  // 剥离 User-Agent 字符串与 sed 文本替换参数中的非请求 URL，避免误判合法中转命令
  const stripped = cmd
    .replace(/(?:^|\s)(?:-A|--user-agent)(?:\s+|=)(?:'[^']*'|"[^"]*")/gi, " ")
    .replace(/\bsed\s+(?:-[a-zA-Z]+\s+)*(?:'[^']*'|"[^"]*")/g, " ");
  const urls = stripped.match(/https?:\/\/[^\s"'`<>|;)]+/gi) || [];
  if (urls.length === 0) return false;
  for (const rawUrl of urls) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.origin !== expectedOrigin) return false;
      if (!TRANSFER_TICKET_PATH_RE.test(parsed.pathname)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export function isBridgeConsentCard(card, allowedNames = [], options = {}) {
  if (!card) return false;
  const source = normalizeConsentSource(card.source);
  if (!source) return false;
  if (isBridgeTransferCommandCard(card, options?.bridgeOrigin)) return true;
  const allowed = (Array.isArray(allowedNames) ? allowedNames : [allowedNames])
    .map(normalizeConsentSource)
    .filter(Boolean);
  return allowed.length > 0 && allowed.includes(source);
}

const USER_MESSAGE_SELECTOR =
  'user-query, user-query-content, .user-query-container, .query-text, .msg-user, [data-message-author-role="user"]';
const MODEL_REPLY_SELECTOR =
  'model-response, message-content, .model-response-text, .msg-model, [data-message-author-role="model"], [data-message-author-role="assistant"]';

export function isCodeInModelReply(codeEl) {
  if (!codeEl || typeof codeEl.closest !== "function") return false;
  if (codeEl.closest(USER_MESSAGE_SELECTOR)) return false;
  return Boolean(codeEl.closest(MODEL_REPLY_SELECTOR));
}

const POSIX_ROOT_PREFIX_RE =
  /^\/(home|mnt|Users|tmp|var|opt|srv|media|run|workspace|workspaces|projects|data|etc|usr|root|Volumes)\//;
const WINDOWS_ABS_PATH_RE = /^[a-zA-Z]:[\\/][^<>:"|?*\r\n]+$/;
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:(?:\/\/|mailto:|data:)/i;
const SHELL_META_RE = /[|&;<>`$]/;
const LINE_SUFFIX_RE = /(?::\d+(?:[-:]\d+)?|#L\d+(?:-L?\d+)?)$/;
const REL_FILE_EXT_RE = /\.[a-zA-Z0-9]{1,10}$/;
const KNOWN_ROOT_FILE_RE =
  /^(?:README|LICENSE|CHANGELOG|CONTRIBUTING|Makefile|Dockerfile|docker-compose|Gemfile|Procfile|SKILL|AGENTS|CLAUDE|GEMINI|package|package-lock|pnpm-lock|yarn|tsconfig|jsconfig|pyproject|Cargo|go|requirements|setup|manifest|project)(?:\.[a-zA-Z0-9._-]+)?$/i;
const BARE_FILE_NAME_RE =
  /^[a-zA-Z0-9._-]+\.(?:md|txt|json|jsonc|ya?ml|toml|ini|env|sh|ps1|bat|py|js|mjs|cjs|ts|tsx|jsx|css|scss|html|xml|svg|png|jpe?g|webp|gif|mp4|mov|mp3|wav|pdf|gd|tscn|tres|cfg|lock|sql|rs|go|java|c|cpp|h|hpp)$/i;
const REL_DIR_PREFIX_RE =
  /^(?:\.[\\/]|(?:src|docs|backend|frontend|extension|plugins|scripts|skills|tests?|assets|public|components|pages|lib|app|config|dist|out|build|packages|remotion-promo|voiceover)[\\/])/i;
const DOMAIN_LIKE_RE = /^(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|ai|app|gov|edu|cn|co|me|local|invalid|example)$/i;

function extractRevealParentDir(resolvedPath) {
  if (!resolvedPath || typeof resolvedPath !== "string") return "";
  const trimmed = resolvedPath.replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  if (/[\\/]$/.test(resolvedPath)) return trimmed;
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (lastSlash <= 0) return "";
  const lastSeg = trimmed.slice(lastSlash + 1);
  if (!REL_FILE_EXT_RE.test(lastSeg) && !KNOWN_ROOT_FILE_RE.test(lastSeg)) return "";
  return trimmed.slice(0, lastSlash);
}

export function extractRevealableLocalPath(
  rawText,
  { projects = [], hasWorkspace = false, parentDir = "" } = {}
) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (/[\r\n\t\0]/.test(trimmed)) return null;
  if (URL_SCHEME_RE.test(trimmed)) return null;
  if (SHELL_META_RE.test(trimmed)) return null;
  if (trimmed.startsWith("-") || trimmed.startsWith("//") || trimmed.startsWith("\\\\")) return null;

  const candidate = trimmed.replace(LINE_SUFFIX_RE, "");
  if (!candidate || candidate === "/" || candidate === "." || candidate === "..") return null;

  if (WINDOWS_ABS_PATH_RE.test(candidate)) {
    return candidate;
  }

  if (candidate.startsWith("/")) {
    const projectRoots = (Array.isArray(projects) ? projects : [])
      .map((p) => String(p?.path ?? "").replace(/\/+$/, ""))
      .filter((p) => p.startsWith("/") && p.length > 1);
    if (projectRoots.some((root) => candidate === root || candidate.startsWith(`${root}/`))) {
      return candidate;
    }
    if (POSIX_ROOT_PREFIX_RE.test(candidate)) {
      return candidate;
    }
    if (/^\/[^/\s]+\/[^/\s]+\.[a-zA-Z0-9]{1,10}$/.test(candidate)) {
      return candidate;
    }
    return null;
  }

  if (candidate.startsWith("../") || candidate.startsWith("..\\") || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(candidate)) {
    return null;
  }
  if (candidate.includes("://") || candidate.includes("()")) return null;

  const hasSep = candidate.includes("/") || candidate.includes("\\");
  if (hasSep) {
    if (!hasWorkspace) return null;
    if (/\s{2,}/.test(candidate)) return null;
    const segments = candidate.split(/[\\/]/).filter(Boolean);
    if (segments.length === 0) return null;
    const first = segments[0];
    const last = segments[segments.length - 1];
    if (/\s/.test(first) && !REL_FILE_EXT_RE.test(last)) return null;
    if (REL_FILE_EXT_RE.test(last) || candidate.endsWith("/") || candidate.endsWith("\\") || REL_DIR_PREFIX_RE.test(candidate)) {
      return candidate;
    }
    return null;
  }

  if (!/\s/.test(candidate) && !DOMAIN_LIKE_RE.test(candidate)) {
    const cleanParent = String(parentDir ?? "").trim().replace(/[\\/]+$/, "");
    if (cleanParent && (BARE_FILE_NAME_RE.test(candidate) || KNOWN_ROOT_FILE_RE.test(candidate))) {
      const sep = WINDOWS_ABS_PATH_RE.test(cleanParent) ? "\\" : "/";
      return `${cleanParent}${sep}${candidate}`;
    }
    if (hasWorkspace && KNOWN_ROOT_FILE_RE.test(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function mountGeminiBridgeOverlay({ transport, theme = "dark", shadowMode = "closed" }) {
  const state = {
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

    // 风险勾选确认框状态：{ kind: "auto_all" | "skip_web", checked: boolean } | null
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

    // 是否自动跳过网页权限确认
    skipWebConsent: false,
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
    handledFingerprints: new Map(), // fingerprint -> timestamp（短冷却防框架重绘连点，不永久拉黑后续新卡片）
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

  let unsubSkipStorage = null;
  if (typeof transport.getSkipWebConsent === "function") {
    Promise.resolve(transport.getSkipWebConsent())
      .then((enabled) => {
        if (destroyed) return;
        const nextVal = Boolean(enabled);
        if (nextVal !== state.skipWebConsent) {
          state.skipWebConsent = nextVal;
          if (nextVal) state.handledFingerprints.clear();
          renderTop();
          scanWebConsent();
        }
      })
      .catch(() => {});
  } else if (transport.mode !== "extension") {
    try {
      state.skipWebConsent = localStorage.getItem("gemini_bridge_skip_web_consent_v2") === "1";
    } catch {}
  }
  if (typeof transport.onSkipWebConsentChange === "function") {
    unsubSkipStorage = transport.onSkipWebConsentChange((nextVal) => {
      if (destroyed) return;
      const enabled = Boolean(nextVal);
      if (enabled === state.skipWebConsent) return;
      state.skipWebConsent = enabled;
      if (enabled) state.handledFingerprints.clear();
      renderTop();
      renderBottom();
      scanWebConsent();
    });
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

  function refreshCookieSyncStatus() {
    if (typeof transport.getBrowserCookiesStatus !== "function") return;
    Promise.resolve(transport.getBrowserCookiesStatus())
      .then((res) => {
        if (destroyed || !res) return;
        state.cookieSync = {
          loaded: true,
          busy: false,
          hasSynced: Boolean(res.hasSynced),
          count: Number(res.count || 0),
          syncedAt: Number(res.syncedAt || 0),
        };
        renderTop();
      })
      .catch(() => {});
  }

  function refreshBrowserCursorStatus() {
    if (typeof transport.getBrowserCursorStatus !== "function") return;
    Promise.resolve(transport.getBrowserCursorStatus())
      .then((res) => {
        if (destroyed || !res || typeof res !== "object") return;
        state.browserCursor = {
          loaded: true,
          busy: false,
          enabled: res.cursorEnabled !== false,
        };
        renderTop();
      })
      .catch(() => {});
  }

  function refreshSubagentQueue() {
    if (typeof transport.listSubagentTasks !== "function") return;
    state.subagentQueue = { ...state.subagentQueue, loading: true };
    Promise.resolve(transport.listSubagentTasks("", 20))
      .then((res) => {
        if (destroyed || !res) return;
        state.subagentQueue = {
          ...state.subagentQueue,
          loaded: true,
          loading: false,
          tasks: Array.isArray(res.tasks) ? res.tasks : [],
          counts: res.counts && typeof res.counts === "object" ? res.counts : {},
          settings: res.settings && typeof res.settings === "object"
            ? {
                orchestratorEnabled: Boolean(res.settings.orchestratorEnabled),
                delegateBrowser: res.settings.delegateBrowser !== false,
                delegateHeavy: res.settings.delegateHeavy !== false,
              }
            : state.subagentQueue.settings,
        };
        renderTop();
      })
      .catch(() => {
        if (!destroyed) state.subagentQueue = { ...state.subagentQueue, loading: false };
      });
  }

  async function updateSubagentOrchestrator(patch) {
    if (typeof transport.setSubagentSettings !== "function") return;
    try {
      const res = await transport.setSubagentSettings(patch);
      if (destroyed) return;
      const next = res?.settings && typeof res.settings === "object" ? res.settings : { ...state.subagentQueue.settings, ...patch };
      state.subagentQueue = { ...state.subagentQueue, settings: next };
      showToast(
        next.orchestratorEnabled ? "已开启主代理编排模式：Neon 会自觉把执行活派给 Helium（双端互通）" : "已关闭主代理编排模式：恢复单窗直接执行",
        "ok"
      );
      renderTop();
    } catch (err) {
      if (!destroyed) showToast(`保存编排设置失败：${err?.message || err}`, "error");
    }
  }

  function buildSubagentWorkerPrompt(task) {
    const tid = String(task?.id || "");
    const title = String(task?.title || "");
    const ws = String(task?.workspace || "");
    const wsPath = String(task?.workspacePath || "");
    const fromM = String(task?.fromModel || "neon").toUpperCase();
    const lines = [`你现在作为执行子代理，接手来自 ${fromM} 的子任务 \`${tid}\`：${title}`];
    if (ws || wsPath) {
      lines.push(`优先工作区：${ws && wsPath ? `\`${ws}\` (${wsPath})` : `\`${ws || wsPath}\``}（优先处理该目录，必要时仍可查看外部路径）`);
    }
    lines.push("", "执行要求：", String(task?.instructions || "").trim(), "", `完成后请务必调用 \`subagent_report(task_id="${tid}", status="done"|"failed", summary="精简结果", artifacts_csv="产出文件路径")\` 回报队列，并用简短中文说明结果。`);
    return lines.join("\n");
  }

  function buildSubagentReviewPrompt(task) {
    const tid = String(task?.id || "");
    const title = String(task?.title || "");
    const tm = String(task?.targetModel || "helium").toUpperCase();
    const st = task?.status === "done" ? "已完成" : task?.status === "failed" ? "执行失败/受阻" : String(task?.status || "");
    const lines = [`子代理 ${tm} 的任务 \`${tid}\`（${title}）${st}。`, `执行摘要：${String(task?.summary || "").trim() || "（无摘要）"}`];
    if (Array.isArray(task?.artifacts) && task.artifacts.length) {
      lines.push("相关产出文件：" + task.artifacts.slice(0, 10).map((a) => `\`${a}\``).join("、"));
    }
    lines.push(`请先核对结果（必要时调 \`subagent_status(task_id="${tid}")\`），决定验收通过还是继续用 \`subagent_dispatch\` 派发下一步子任务。`);
    return lines.join("\n");
  }

  async function toggleBrowserCursorTrace() {
    if (state.browserCursor.busy || typeof transport.setBrowserCursorEnabled !== "function") return;
    const target = !state.browserCursor.enabled;
    state.browserCursor = { ...state.browserCursor, busy: true };
    renderTop();
    try {
      const res = await transport.setBrowserCursorEnabled(target);
      if (destroyed) return;
      const enabled = res && typeof res.cursorEnabled === "boolean" ? res.cursorEnabled : target;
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
    state.cookieSync = { ...state.cookieSync, busy: true };
    renderTop();
    try {
      await transport.clearBrowserCookies();
      if (destroyed) return;
      state.cookieSync = {
        loaded: true,
        busy: false,
        hasSynced: false,
        count: 0,
        syncedAt: 0,
      };
      showToast("已清空内置浏览器继承的 Cookies", "ok");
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
  let glowFadeTimer = null;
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
  const MV_KIND_META = {
    pin: { label: "📌 置顶", kind: "pin" },
    pitfall: { label: "⚠ 避坑", kind: "pitfall" },
    asset: { label: "🎨 资产", kind: "asset" },
    fact: { label: "📝 事实", kind: "fact" },
  };

  function buildWebMemoriesInjectPrompt(records, maxTotalChars = 5500) {
    if (!Array.isArray(records) || records.length === 0) {
      return "请先调用 machine_memory_recall 检索当前项目的长期记忆后继续。";
    }
    const header =
      `以下是我从本机记忆库主动注入的上下文记忆（共 ${records.length} 条）。` +
      "请直接吸收并严格遵守其中的规则、路径与经验，完成后简短确认「已加载记忆」即可等待我下一步指令：\n";
    const parts = [header];
    let used = header.length;
    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      const meta = MV_KIND_META[rec.kind] || MV_KIND_META.fact;
      const lines = [`\n### ${i + 1}. ${rec.title} [${meta.label} | 项目: ${rec.project || "global"}]`];
      if (Array.isArray(rec.tags) && rec.tags.length > 0) lines.push(`标签：${rec.tags.join(", ")}`);
      if (Array.isArray(rec.refs) && rec.refs.length > 0) lines.push(`关联文件：${rec.refs.slice(0, 5).join(" ; ")}`);
      const remaining = maxTotalChars - used - 220;
      if (remaining <= 120) {
        lines.push(`（内容精简，详情可调 machine_memory_recall 搜索「${rec.title}」）`);
        parts.push(lines.join("\n"));
        break;
      }
      let body = String(rec.content || "").trim();
      if (body.length > remaining) {
        body = body.slice(0, remaining) + `\n...(已截断，完整内容可调 machine_memory_recall 搜索「${rec.title}」)`;
      }
      lines.push(body);
      const chunk = lines.join("\n");
      parts.push(chunk);
      used += chunk.length;
    }
    return parts.join("\n");
  }

  function buildWebCheckpointInjectPrompt(ckpt, bodyText = "") {
    const wsNote = ckpt.workspace ? `（工作区：${ckpt.workspace}）` : "";
    const title = ckpt.title || ckpt.id;
    const cleanBody = String(bodyText || ckpt.preview || "").trim();
    if (Number(ckpt.chars || cleanBody.length) > 3200 || !cleanBody) {
      return (
        `请调用 machine_load_checkpoint(checkpoint_id="${ckpt.id}") 读取交接检查点「${title}」${wsNote}，` +
        `然后简明总结当前进度与下一步计划，等待我指示继续。\n快照摘要：${String(ckpt.preview || "").slice(0, 300)}`
      );
    }
    return (
      `以下是我从本机检查点「${title}」（ID: ${ckpt.id}）${wsNote}注入的交接上下文，` +
      `请直接恢复状态、简明复述下一步计划并等待我继续指令：\n\n${cleanBody}`
    );
  }

  let pendingMemInjectBusy = false;
  function buildWorkspaceKickoffPrompt(project) {
    const conn = effectiveConnectorName();
    const rawPath = String(project?.path || "").trim();
    const parts = rawPath.split(/[\\/]/).filter(Boolean);
    const displayName = (parts.length > 0 ? parts[parts.length - 1] : "") || String(project?.id || "workspace");
    return (
      `当前优先工作区：${displayName}（\`${rawPath || project?.id || ""}\`）。` +
      `请优先在这个工作区内查找、读写与执行操作；` +
      `同时保留全机访问能力，必要时或我明确指定路径时也可以查看和处理工作区以外的内容。` +
      `\n\n请先确认已进入该工作区，再等待我的任务指令（或结合上方/下方说明开始）。`
    );
  }

  function workspaceDisplayLabel(project) {
    const rawPath = String(project?.path || "").trim();
    const parts = rawPath.split(/[\\/]/).filter(Boolean);
    const base = parts.length > 0 ? parts[parts.length - 1] : "";
    return base || String(project?.id || "workspace");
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
    if (parsed.fromPath && parsed.fromPath !== "/app" && (location.pathname || "/") === parsed.fromPath) {
      return false;
    }
    pendingMemInjectBusy = true;
  function isBlankNewChatPath(pathname) {
    const p = String(pathname || location.pathname || "/").split("?")[0].split("#")[0].replace(/\/+$/, "") || "/";
    if (p === "/" || p === "/app") return true;
    return /^\/u\/\d+\/app$/.test(p);
  }

  function isModeBtnActive(btn) {
    if (!btn) return false;
    if (btn.getAttribute("aria-pressed") === "true") return true;
    if (btn.getAttribute("aria-selected") === "true") return true;
    if (btn.getAttribute("aria-checked") === "true") return true;
    const cls = String(btn.className || "").toLowerCase();
    if (/\b(active|selected|checked|mat-button-toggle-checked|mdc-tab--active)\b/.test(cls)) return true;
    const host = btn.closest?.('mat-button-toggle, [role="tab"], [role="radio"]');
    if (host && host !== btn) {
      if (host.getAttribute("aria-selected") === "true" || host.getAttribute("aria-checked") === "true") return true;
      const hcls = String(host.className || "").toLowerCase();
      if (/\b(active|selected|checked|mat-button-toggle-checked|mdc-tab--active)\b/.test(hcls)) return true;
    }
    return false;
  }

  async function ensureGeminiTaskModeOnNewChat() {
    if (!isBlankNewChatPath(location.pathname)) return { switched: false, reason: "not_new_chat" };
    const candidates = Array.from(document.querySelectorAll('button, [role="tab"], [role="radio"]')).filter((node) => {
      if (!node || typeof node.getBoundingClientRect !== "function") return false;
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const labelOf = (node) => String(node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
    const taskBtn = candidates.find((node) => /^(Task|任务)$/i.test(labelOf(node)));
    const chatBtn = candidates.find((node) => /^(Chat|对话)$/i.test(labelOf(node)));
    // 双重防误点：必须同时存在可见的 Chat/对话 切换按钮
    if (!taskBtn || !chatBtn) return { switched: false, reason: "not_found" };
    if (isModeBtnActive(taskBtn)) return { switched: false, reason: "already_task" };
    try {
      taskBtn.click();
      await new Promise((r) => setTimeout(r, 120));
      return { switched: true, reason: "clicked" };
    } catch {
      return { switched: false, reason: "click_failed" };
    }
  }

  try {
    globalThis.sessionStorage?.removeItem(PENDING_MEM_INJECT_KEY);
  } catch {}
  try {
    if (parsed.switchTaskMode) {
      await ensureGeminiTaskModeOnNewChat();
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
  if (curPath === "/app" || curPath === "/") {
    const editor = findComposerEditor(document, cachedFound?.pill || findComposerPill(document)?.pill || null);
    if (editor && !stripInvisibleEditorText(getEditorPlainText(editor))) {
      if (switchTaskMode) {
        await ensureGeminiTaskModeOnNewChat();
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

  let wikiCategory = "all";
  const WIKI_CATEGORIES = [
    { id: "all", label: "全部" },
    { id: "docs", label: "文档与文件" },
    { id: "code", label: "代码与前端" },
    { id: "memory", label: "记忆与续接" },
    { id: "settings", label: "面板与设置" },
  ];
  const WIKI_ITEMS = [
    {
      cat: "docs",
      title: "剪贴板读写（文本 / 截图）",
      desc: "先 Ctrl+C 复制报错或 Win+Shift+S 截屏，直接让 Gemini 读取处理，再把结果写回剪贴板。",
      prompt: "读一下我剪贴板里的内容（如果是截图就看图），帮我定位问题并把可直接使用的结果写回剪贴板",
    },
    {
      cat: "docs",
      title: "读取本地 PDF / Word / Excel / PPT",
      desc: "直接解析电脑任意位置的办公文档，不需要手动上传，整理完可直接写回本地。",
      prompt: "用 machine_parse_doc 读取桌面上的《文档名.docx》，核对并整理后用 machine_write 把修改版存回桌面",
    },
    {
      cat: "docs",
      title: "全机看图与离线 OCR",
      desc: "读取桌面或任意磁盘里的图片，自动压缩体积并附带 Windows 离线 OCR 文本识别。",
      prompt: "用 machine_read_image 查看【填图片路径】，结合画面和 OCR 帮我排查里面的报错或配置",
    },
    {
      cat: "docs",
      title: "磁盘空间分析与安全清理",
      desc: "统计指定磁盘的大目录和大文件；批量删除默认移入回收站，并保护系统目录和凭据目录。",
      prompt: "用 machine_disk_usage 分析一下 D 盘空间占用，列出前 15 个最大的文件夹和大文件，先给清理建议不要直接删除",
    },
    {
      cat: "code",
      title: "批量看代码与原子修改",
      desc: "先用 machine_inspect 一次性摸清项目结构，再用 machine_pipeline 原子改文件并跑语法检查或测试。",
      prompt: "先用 machine_inspect 查看【填项目目录】的结构和相关代码，再用 machine_pipeline 修改功能并跑一遍检查",
    },
    {
      cat: "code",
      title: "内置浏览器可视化操控网页",
      desc: "弹出独立隔离的内置浏览器窗口（保留独立登录态，不碰主 Chrome），按 @e1/@e2 编号批量点击、填表、切标签页并高亮反馈；遇验证码或登录自动暂停交由你手动操作。",
      prompt: "用 browser_open 打开 https://github.com/trending，查看页面上的热门项目并整理前 5 个的简介和链接；需要点进详情页时用 browser_act 操作",
    },
    {
      cat: "code",
      title: "前端页面自动检查（web_audit）",
      desc: "复用本机 Chrome / Edge 检查页面白屏、Console 报错、请求失败、横向溢出和裂图。",
      prompt: "启动当前前端项目并用 web_audit 检查有没有 Console 报错、横向溢出或裂图，有问题修完后复测",
    },
    {
      cat: "code",
      title: "加载本机 Skills（SKILL.md）",
      desc: "读取 ~/.agents/skills 或 ~/.gemini/skills 中的规范文件，按已有工作流执行任务。",
      prompt: "先用 machine_list_skills 看看我本机有哪些可用技能，再按需要加载对应技能执行任务",
    },
    {
      cat: "memory",
      title: "上下文水位与 /compact 检查点",
      desc: "底栏按工具实际返回体积估算当前对话占用（按对话隔离，刷新不丢失）。占用偏高时可保存检查点，新开对话后一键续接。",
      prompt: "请执行 /compact：将当前对话的目标、进展、涉及文件路径和下一步保存为本地检查点",
    },
    {
      cat: "memory",
      title: "存入本地项目记忆库",
      desc: "把项目约定（pin）、关键文件或参考图路径（asset）和避坑记录（pitfall）存进本地 SQLite 记忆库，跨对话可查。",
      prompt: "请整理当前项目的核心约定（kind=pin）、关键文件或参考图路径（kind=asset，填入 refs）和避坑记录（kind=pitfall），调用 machine_memory_save 存入本地记忆库",
    },
    {
      cat: "memory",
      title: "召回或清理本地记忆",
      desc: "新开对话或模型忘记旧约定时召回记忆；有过期条目时可用 machine_memory_manage 查看、删除或按项目清理。",
      prompt: "请调用 machine_memory_recall 检索本项目的置顶约定、参考文件路径和避坑记录；如果有参考图路径请顺手用 machine_read_image 确认",
    },
    {
      cat: "settings",
      title: "自动续挂 @ 与免会话编号",
      desc: "权限设置里可开启「已激活会话每轮自动续挂 @」，避免聊久后忘记挂载工具；也可直接开关「免会话编号（关闭 GB-... 凭证）」，重启后自动保留。",
      prompt: "",
    },
    {
      cat: "settings",
      title: "提示音、桌面弹窗与检查更新",
      desc: "可开启「需要授权时发出提示音」（本机原生发声）和「需要授权时弹出桌面提醒」（浏览器外右下角置顶小窗，不抢焦点）；休眠后隧道超时页内会提示一键刷新；设置底部可点「检查更新」升级增强版。",
      prompt: "",
    },
    {
      cat: "settings",
      title: "权限模式与配对修复",
      desc: "日常改代码可用「审批」或「自动放行（完全放开）」，批量删文件建议切回「审批」；网页端保持关闭自动跳过确认更稳妥。首次配对或重绑扩展 ID 时，双击安装目录里的「配对与修复.bat」即可。",
      prompt: "",
    },
  ];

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

  function setSkipWebConsent(enabled) {
    state.skipWebConsent = Boolean(enabled);
    if (state.skipWebConsent) state.handledFingerprints.clear();
    if (typeof transport.setSkipWebConsent === "function") {
      Promise.resolve(transport.setSkipWebConsent(state.skipWebConsent)).catch(() => {});
    } else if (transport.mode !== "extension") {
      try {
        localStorage.setItem("gemini_bridge_skip_web_consent_v2", state.skipWebConsent ? "1" : "0");
      } catch {}
    }
    scanWebConsent();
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
      clearTimeout(glowFadeTimer);
      glowFadeTimer = null;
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
    if (dash.connections.length === 0) {
      state.selectedConnectionId = dash.enforcement === "active" ? "" : "preview";
    } else if (!dash.connections.some((c) => c.id === state.selectedConnectionId)) {
      state.selectedConnectionId = dash.connections[0].id;
    }
    if (dash.projects.length === 0) {
      state.selectedProjectId = "";
      state.policyDraft = null;
      state.policyBaseline = null;
      state.policyRevision = 0;
      state.policyDirty = false;
      return;
    }
    if (!dash.projects.some((p) => p.id === state.selectedProjectId)) {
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
      setSkipWebConsent(false);
      renderAll();
      return;
    }
    const ok = await savePolicyObject(nextPolicy, "已切回「审批」模式");
    if (ok) {
      setSkipWebConsent(false);
      renderAll();
    }
  }

  async function executeRiskConfirm() {
    const req = state.riskConfirm;
    if (!req || !req.checked) return;
    state.riskConfirm = null;

    if (req.kind === "skip_web") {
      setSkipWebConsent(true);
      renderAll();
      return;
    }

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
        // 预览态同步开启自动跳过网页自带小卡片
        setSkipWebConsent(true);
        renderAll();
        return;
      }
      const ok = await savePolicyObject(nextPolicy);
      if (ok) {
        // 完全放开保存成功后同步开启自动跳过网页自带小卡片
        setSkipWebConsent(true);
        renderAll();
      }
    }
  }

  function renderDiffBlock(diffText) {
    const pre = el("pre", { class: "gb-diff-pre", tabindex: "0" });
    for (const line of diffText.split("\n")) {
      let kind = "ctx";
      if (line.startsWith("@@")) kind = "hunk";
      else if (line.startsWith("+") && !line.startsWith("+++")) kind = "add";
      else if (line.startsWith("-") && !line.startsWith("---")) kind = "del";
      pre.append(el("span", { class: "gb-diff-line", "data-kind": kind, text: line }));
    }
    return el("div", { class: "gb-diff-box" }, [pre]);
  }

  function renderApprovalCard() {
    const queue = activeApprovals();
    if (queue.length === 0 || state.cardMinimized) {
      state.lastAnimatedApprovalId = null;
      return null;
    }
    if (state.approvalIndex >= queue.length) state.approvalIndex = 0;
    const item = queue[state.approvalIndex];
    const busy = state.decidingIds.has(item.id);
    const highRisk = isHighRiskItem(item);
    const actionTitle = formatAction(item.action, item.actionLabel);
    const shouldAnimateEnter = state.lastAnimatedApprovalId !== item.id;
    state.lastAnimatedApprovalId = item.id;

    // 墙钟同步负 animation-delay，确保定时刷新重绘时钴蓝旋转光晕丝滑连续不跳帧
    const durMs = item.status === "running" ? 3400 : 5600;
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
        "data-status": item.status,
        "data-animate": String(shouldAnimateEnter),
        role: "region",
        "aria-label": `待审批：${actionTitle}`,
      },
      [
        el("div", { class: "gb-approval-halo", "aria-hidden": "true" }, [haloOrbit]),
        el("div", { class: "gb-approval-ring", "aria-hidden": "true" }, [ringOrbit]),
        inner,
      ]
    );

    const headRight = el("div", { class: "gb-apr-right" });
    const remainSec = Math.ceil((Date.parse(item.expiresAt) - Date.now()) / 1000);
    if (item.status === "pending" && Number.isFinite(remainSec) && remainSec <= 60) {
      headRight.append(
        el("span", {
          class: "gb-chip",
          "data-tone": "warn",
          "data-countdown-for": item.id,
          "data-expires-at": item.expiresAt,
          text: formatRemaining(item.expiresAt),
        })
      );
    }

    if (queue.length > 1) {
      const prevBtn = el("button", { type: "button", class: "gb-mini-btn", title: "上一条", "aria-label": "上一条" }, [
        svgIcon("chevLeft", 13),
      ]);
      prevBtn.addEventListener("click", () => {
        state.approvalIndex = (state.approvalIndex - 1 + queue.length) % queue.length;
        renderTop();
      });
      const nextBtn = el("button", { type: "button", class: "gb-mini-btn", title: "下一条", "aria-label": "下一条" }, [
        svgIcon("chevRight", 13),
      ]);
      nextBtn.addEventListener("click", () => {
        state.approvalIndex = (state.approvalIndex + 1) % queue.length;
        renderTop();
      });
      headRight.append(
        el("div", { class: "gb-pager" }, [
          prevBtn,
          el("span", { class: "gb-pager-num", text: `${state.approvalIndex + 1}/${queue.length}` }),
          nextBtn,
        ])
      );
    }

    const collapseBtn = el("button", { type: "button", class: "gb-mini-btn", title: "收起", "aria-label": "收起" }, [
      svgIcon("minus", 14),
    ]);
    collapseBtn.addEventListener("click", () => {
      state.cardMinimized = true;
      renderAll();
    });
    headRight.append(collapseBtn);

    const isRunning = item.status === "running";
    inner.append(
      el("div", { class: "gb-apr-head" }, [
        el("div", { class: "gb-apr-title-wrap" }, [
          el("span", { class: "gb-icon-badge", "data-tone": highRisk ? "danger" : "cobalt" }, [
            svgIcon(actionIconName(item.action), 13),
          ]),
          el("h3", {
            class: "gb-apr-title",
            text: isRunning ? `正在执行 ${actionTitle}` : `是否允许 ${actionTitle}？`,
          }),
        ]),
        headRight,
      ])
    );

    const cmdBox = el("div", { class: "gb-cmd-box" });
    if (typeof item.command === "string" && item.command.trim()) {
      cmdBox.append(
        el("div", { class: "gb-cmd-code" }, [
          el("span", { class: "gb-cmd-prompt", text: "$", "aria-hidden": "true" }),
          el("span", { text: item.command }),
        ])
      );
      if (item.cwd) {
        cmdBox.append(el("div", { class: "gb-cmd-cwd", text: `目录：${item.cwd}` }));
      }
    } else {
      const targetLine = Array.isArray(item.targets) && item.targets.length > 0 ? item.targets.join("  ·  ") : item.action;
      cmdBox.append(el("div", { class: "gb-cmd-path", text: targetLine }));
    }
    if (item.impact) cmdBox.append(el("p", { class: "gb-cmd-impact", text: item.impact }));
    inner.append(cmdBox);

    const diffOpen = Boolean(item.diff) && state.diffExpandedIds.has(item.id);
    if (diffOpen) inner.append(renderDiffBlock(item.diff));

    const leftFoot = el("div", { class: "gb-apr-left" });
    if (item.diff) {
      const stat = summarizeDiff(item.diff);
      const chev = svgIcon("chevRight", 12, "gb-chev");
      chev.setAttribute("data-open", String(diffOpen));
      const diffBtn = el(
        "button",
        {
          type: "button",
          class: "gb-link-btn",
          "aria-expanded": String(diffOpen),
        },
        [
          el("span", { text: diffOpen ? "收起改动" : `查看改动 (+${stat.add}/-${stat.del})` }),
          chev,
        ]
      );
      diffBtn.addEventListener("click", () => {
        if (diffOpen) state.diffExpandedIds.delete(item.id);
        else state.diffExpandedIds.add(item.id);
        renderTop();
      });
      leftFoot.append(diffBtn);
    }

    if (isRunning) {
      const stoppableActive = (state.dashboard?.activeCalls ?? []).find((c) => c?.stoppable && c.approvalId === item.id);
      const runningControls = [
        el("div", { class: "gb-running-inline", role: "status", "aria-live": "polite" }, [
          el("span", { class: "gb-spinner", "aria-hidden": "true" }),
          el("span", { text: "执行中" }),
        ]),
      ];
      if (stoppableActive && typeof transport.stopCall === "function") {
        const stopping = state.stoppingCallIds.has(stoppableActive.id);
        const stopBtn = el(
          "button",
          {
            type: "button",
            class: "gb-btn-danger",
            disabled: stopping,
            title: "直接在本机终止当前正在执行的命令",
            text: stopping ? "停止中…" : "停止",
          }
        );
        stopBtn.addEventListener("click", () => submitStopCall(stoppableActive.id));
        runningControls.push(stopBtn);
      }
      inner.append(
        el("div", { class: "gb-apr-foot" }, [
          leftFoot,
          el("div", { class: "gb-apr-actions" }, runningControls),
        ])
      );
      return card;
    }

    const allowOnceBtn = el("button", {
      type: "button",
      class: "gb-btn-primary",
      disabled: busy,
      text: busy ? "处理中…" : "允许一次",
    });
    allowOnceBtn.addEventListener("click", () => submitDecision(item, "allow_once"));

    const rawAllowOpts = Array.isArray(item.allowOptions)
      ? item.allowOptions.filter((o) => o && typeof o.decision === "string" && typeof o.label === "string")
      : [];

    let allowMultiControl;
    if (rawAllowOpts.length >= 2) {
      const savedChoice = state.allowChoiceById.get(item.id);
      const selectedOpt = rawAllowOpts.find((o) => o.decision === savedChoice) || rawAllowOpts[0];
      const menuOpen = state.allowMenuItemId === item.id;

      const splitMain = el("button", {
        type: "button",
        class: "gb-split-main",
        disabled: busy,
        title: selectedOpt.hint || selectedOpt.label,
        "data-decision": selectedOpt.decision,
        text: selectedOpt.label,
      });
      splitMain.addEventListener("click", () => submitDecision(item, selectedOpt.decision));

      const splitCaret = el(
        "button",
        {
          type: "button",
          class: "gb-split-caret",
          disabled: busy,
          title: "切换放行范围（同类命令 / 所有命令）",
          "aria-label": "切换放行范围",
          "aria-haspopup": "menu",
          "aria-expanded": String(menuOpen),
        },
        [svgIcon("chevRight", 11)]
      );
      splitCaret.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.allowMenuItemId = menuOpen ? null : item.id;
        renderTop();
      });

      const splitWrap = el("div", { class: "gb-split-wrap" }, [
        el("div", { class: "gb-split-btn" }, [splitMain, splitCaret]),
      ]);

      if (menuOpen) {
        const menu = el("div", { class: "gb-split-menu", role: "menu", "aria-label": "放行范围" });
        for (const opt of rawAllowOpts) {
          const picked = opt.decision === selectedOpt.decision;
          const optBtn = el(
            "button",
            {
              type: "button",
              class: "gb-split-opt",
              role: "menuitemradio",
              "aria-checked": String(picked),
              "data-decision": opt.decision,
            },
            [
              el("span", { class: "gb-split-opt-body" }, [
                el("span", { class: "gb-split-opt-title", text: opt.label }),
                opt.hint ? el("span", { class: "gb-split-opt-hint", text: opt.hint }) : null,
              ]),
              picked ? el("span", { class: "gb-split-check", text: "✓", "aria-hidden": "true" }) : null,
            ]
          );
          optBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            state.allowChoiceById.set(item.id, opt.decision);
            state.allowMenuItemId = null;
            renderTop();
          });
          menu.append(optBtn);
        }
        splitWrap.append(menu);
      }
      allowMultiControl = splitWrap;
    } else if (rawAllowOpts.length === 1) {
      const onlyOpt = rawAllowOpts[0];
      allowMultiControl = el("button", {
        type: "button",
        class: "gb-btn-tonal",
        disabled: busy,
        title: onlyOpt.hint || onlyOpt.label,
        text: onlyOpt.label,
      });
      allowMultiControl.addEventListener("click", () => submitDecision(item, onlyOpt.decision));
    }

    const denyBtn = el("button", {
      type: "button",
      class: "gb-btn-danger",
      disabled: busy,
      text: "拒绝",
    });
    denyBtn.addEventListener("click", () => submitDecision(item, "deny"));

    inner.append(
      el("div", { class: "gb-apr-foot" }, [
        leftFoot,
        el("div", { class: "gb-apr-actions" }, [allowOnceBtn, allowMultiControl, denyBtn]),
      ])
    );

    return card;
  }

  function renderTri(value, disabled, onPick) {
    const grp = el("div", { class: "gb-tri", role: "radiogroup" });
    for (const o of TRI_OPTIONS) {
      const b = el("button", {
        type: "button",
        class: "gb-tri-btn",
        role: "radio",
        "aria-checked": String(value === o.value),
        "data-v": o.value,
        disabled,
        text: o.label,
      });
      b.addEventListener("click", () => {
        if (!disabled && value !== o.value) onPick(o.value);
      });
      grp.append(b);
    }
    return grp;
  }

  function buildSkipWebPolicyBlocks() {
    const tipBlock = el("div", { class: "gb-risk-tip" }, [
      el("strong", { text: "ⓘ 官方授权方式" }),
      el("p", {
        text: "建议优先在 Gemini「更多 → 自定义」中，将自己注册的工具设为「始终允许（Always allow）」，可显著降低确认卡片的弹出概率。",
      }),
    ]);

    const policyLink = (item) =>
      el("a", {
        href: item.href,
        target: "_blank",
        rel: "noopener noreferrer",
        text: item.label,
      });

    const warnBlock = el("div", { class: "gb-risk-warning" }, [
      el("strong", { text: "平台政策风险" }),
      el("p", {}, [
        "自动跳过平台确认（含网页端运行命令/脚本确认卡）可能违反 Google 的 ",
        policyLink(POLICY_LINKS[0]),
        " 或 ",
        policyLink(POLICY_LINKS[1]),
        "，并可能导致服务使用受限，相关风险需自行承担。",
      ]),
    ]);

    return [tipBlock, warnBlock];
  }

  function renderRiskConfirmBox() {
    const req = state.riskConfirm;
    const isLocalAll = req.kind === "auto_all";
    const box = el("div", { class: "gb-risk-confirm", role: "alertdialog", "aria-label": "高风险确认" });
    box.append(
      el("div", { class: "gb-risk-head" }, [
        el("span", { class: "gb-icon-badge", "data-tone": "danger" }, [svgIcon("alert", 14)]),
        el("h4", {
          class: "gb-risk-title",
          text: isLocalAll ? "确认开启「完全放开」？" : "确认开启「自动跳过网页权限确认」？",
        }),
      ]),
      el("p", {
        class: "gb-risk-msg",
        text: isLocalAll ? RISK_PROMPT_LOCAL : RISK_PROMPT_CLOUD,
      }),
      ...buildSkipWebPolicyBlocks()
    );

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(req.checked);

    const checkLabel = el(
      "label",
      { class: "gb-risk-check", "data-checked": String(Boolean(req.checked)) },
      [checkbox, el("span", { text: RISK_CHECK_TEXT })]
    );

    const cancelBtn = el("button", { type: "button", class: "gb-btn-ghost", text: "取消" });
    cancelBtn.addEventListener("click", () => {
      state.riskConfirm = null;
      renderTop();
    });

    const confirmBtn = el("button", {
      type: "button",
      class: "gb-btn-danger-solid",
      disabled: !req.checked,
      text: "确认",
    });
    confirmBtn.addEventListener("click", () => executeRiskConfirm());

    checkbox.addEventListener("change", () => {
      req.checked = checkbox.checked;
      checkLabel.setAttribute("data-checked", String(req.checked));
      confirmBtn.disabled = !req.checked;
    });

    box.append(checkLabel, el("div", { class: "gb-risk-foot" }, [cancelBtn, confirmBtn]));
    return box;
  }

  function renderWorkspaceAddBox() {
    const formState = state.workspaceAddForm;
    const win = isWindowsPlatform();
    const form = el("form", {
      class: "gb-ws-box",
      role: "dialog",
      "aria-label": "添加工作区",
      novalidate: "novalidate",
    });

    form.append(
      el("div", { class: "gb-ws-head" }, [
        el("div", { class: "gb-ws-head-main" }, [
          el("span", { class: "gb-icon-badge", "data-tone": "cobalt" }, [svgIcon("folder", 14)]),
          el("h4", { class: "gb-ws-title", text: "添加工作区" }),
        ]),
      ]),
      el("p", {
        class: "gb-ws-hint",
        text: "登记本机已有目录后即可在灵动岛切换和配置权限；新工作区默认不自动授予新权限。",
      })
    );

    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.className = "gb-ws-input";
    pathInput.name = "workspace-path";
    pathInput.setAttribute("data-field", "workspace-path");
    pathInput.setAttribute("autocomplete", "off");
    pathInput.setAttribute("spellcheck", "false");
    pathInput.placeholder = sampleProjectPath(win);
    pathInput.value = formState.path || "";
    pathInput.disabled = Boolean(formState.submitting);

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "gb-ws-input";
    nameInput.name = "workspace-name";
    nameInput.setAttribute("data-field", "workspace-name");
    nameInput.setAttribute("autocomplete", "off");
    nameInput.setAttribute("spellcheck", "false");
    nameInput.placeholder = "留空按目录名自动命名";
    nameInput.value = formState.name || "";
    nameInput.disabled = Boolean(formState.submitting);

    const defCheckbox = document.createElement("input");
    defCheckbox.type = "checkbox";
    defCheckbox.setAttribute("data-field", "workspace-default");
    defCheckbox.checked = Boolean(formState.makeDefault);
    defCheckbox.disabled = Boolean(formState.submitting);

    const defLabel = el(
      "label",
      { class: "gb-ws-check", "data-checked": String(Boolean(formState.makeDefault)) },
      [defCheckbox, el("span", { text: "设为默认工作区（若同目录已存在则切换为默认）" })]
    );

    const cancelBtn = el("button", {
      type: "button",
      class: "gb-btn-ghost",
      disabled: Boolean(formState.submitting),
      text: "取消",
    });
    cancelBtn.addEventListener("click", () => {
      if (state.workspaceAddForm?.submitting) return;
      state.workspaceAddForm = null;
      renderAll();
    });

    const submitBtn = el("button", {
      type: "submit",
      class: "gb-btn-primary",
      "data-action": "submit-workspace-add",
      disabled: Boolean(formState.submitting) || !String(formState.path || "").trim(),
      text: formState.submitting ? "添加中…" : "添加工作区",
    });

    const handleFieldKeyDown = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        if (!state.workspaceAddForm?.submitting) {
          state.workspaceAddForm = null;
          renderAll();
        }
      } else if (ev.key === "Enter" && !ev.isComposing) {
        ev.stopPropagation();
      }
    };

    pathInput.addEventListener("input", () => {
      formState.path = pathInput.value;
      submitBtn.disabled = Boolean(formState.submitting) || !String(formState.path || "").trim();
    });
    pathInput.addEventListener("keydown", handleFieldKeyDown);

    nameInput.addEventListener("input", () => {
      formState.name = nameInput.value;
    });
    nameInput.addEventListener("keydown", handleFieldKeyDown);

    defCheckbox.addEventListener("change", () => {
      formState.makeDefault = defCheckbox.checked;
      defLabel.setAttribute("data-checked", String(formState.makeDefault));
    });

    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      submitWorkspaceAdd();
    });

    form.append(
      el("label", { class: "gb-ws-field" }, [
        el("span", { class: "gb-ws-label", text: "本机目录绝对路径 *" }),
        pathInput,
      ]),
      el("label", { class: "gb-ws-field" }, [
        el("span", { class: "gb-ws-label", text: "工作区名称（可选）" }),
        nameInput,
      ]),
      defLabel
    );

    if (formState.error) {
      form.append(el("div", { class: "gb-ws-error", role: "alert", text: formState.error }));
    }

    form.append(el("div", { class: "gb-ws-foot" }, [cancelBtn, submitBtn]));
    return form;
  }

  function renderSetupGuideContent() {
    const dash = state.dashboard;
    const svcReady = !state.transportError && dash?.service?.state === "ready";
    const needsPair = svcReady && dash?.enforcement === "active" && (dash?.connections?.length ?? 0) === 0;
    const isOfflineOnly = !state.transportError && !svcReady;
    const isChromium = transport.browserKind === "chromium";
    const extId = transport.extensionId || "";
    const win = isWindowsPlatform();
    const step1Cmd = formatInstallCommand({ isWindows: win, extId: isChromium ? extId : "" });
    const sampleProj = sampleProjectPath(win);

    let steps;
    let introText;
    let statusHint;

    if (needsPair) {
      const origin = dash?.service?.origin || "";
      const hasPublicOrigin = /^https:\/\//i.test(origin);
      introText = hasPublicOrigin
        ? "本机服务已在线，还差最后一步：将 MCP 地址填入 Gemini 网页并确认配对即可生效。"
        : "本机服务当前以纯本地模式运行（未配置公网 HTTPS 地址，OAuth 授权元数据仍指向本机）。请先停掉当前 serve 进程，再二选一用公网地址重启后再到 Gemini 网页贴入 /mcp 链接。";
      statusHint = hasPublicOrigin
        ? "状态：本机服务在线，等待首次连接配对"
        : "状态：纯本地服务在线（需配置公网 HTTPS 地址才能配对）";
      steps = hasPublicOrigin
        ? [
            {
              num: "1",
              title: "复制本机 MCP 地址并粘贴到 Gemini 网页的 MCP 连接设置",
              cmd: `${origin.replace(/\/$/, "")}/mcp`,
            },
            {
              num: "2",
              title: "按浏览器提示确认配对码，完成后点下方重新检测",
              cmd: "gemini-bridge approve <浏览器显示的配对码>",
            },
          ]
        : [
            {
              num: "1",
              title: "方式 A（推荐免费隧道）：先停掉当前 serve，再启动隧道获取公网 /mcp",
              cmd: "gemini-bridge tunnel",
            },
            {
              num: "2",
              title: "方式 B（自带 HTTPS 反代）：先停掉当前 serve，指定公网域名重启后再填 /mcp",
              cmd: "gemini-bridge serve --origin https://<你的公网域名>",
            },
            {
              num: "3",
              title: "按浏览器提示确认配对码，完成后点下方重新检测",
              cmd: "gemini-bridge approve <浏览器显示的配对码>",
            },
          ];
    } else if (isOfflineOnly) {
      introText =
        "浏览器已识别本机通信助手，但本机服务尚未运行。在终端启动后点击下方「重新检测」即可开始使用。";
      statusHint = "状态：本机服务未响应";
      steps = [
        { num: "1", title: "一键启动本机服务与免费 HTTPS 隧道（推荐）", cmd: "gemini-bridge tunnel" },
        { num: "2", title: "或仅启动纯本机服务（自带 HTTPS 反代时使用）", cmd: "gemini-bridge serve" },
      ];
    } else {
      introText =
        "浏览器插件已就绪！按下面 3 步在电脑终端装好本机服务，即可在 Gemini 网页内实时审批与管控项目权限。";
      statusHint = state.transportError || "状态：未检测到本机助手";
      steps = [
        { num: "1", title: "安装本机服务并注册当前浏览器通信助手", cmd: step1Cmd },
        { num: "2", title: "登记允许 Gemini 访问的项目目录", cmd: `gemini-bridge add ${sampleProj}` },
        { num: "3", title: "同时启动本机服务与免费 HTTPS 隧道，贴入 Gemini", cmd: "gemini-bridge tunnel" },
      ];
    }

    if (win && !needsPair) {
      introText = isOfflineOnly
        ? "扩展已连接到本机助手，请启动服务并保持窗口开启。"
        : "若尚未安装，请先完整解压并运行一键安装。请从安装目录加载扩展，勿加载压缩包内副本。";
      steps = isOfflineOnly
        ? [{ num: "1", title: "双击桌面或安装目录中的启动入口，等待服务启动", cmd: "启动 Gemini Bridge.bat", hint: true }]
        : [{ num: "1", title: "复制当前扩展 ID，粘贴到安装器或「配对与修复.bat」选项 2", cmd: step1Cmd },
           { num: "2", title: "完成绑定后启动服务，再刷新 Gemini 页面", cmd: "启动 Gemini Bridge.bat", hint: true }];
    }
    if (win && needsPair) {
      for (const step of steps) {
        if (step.cmd.startsWith("gemini-bridge approve")) {
          step.title = "双击「配对与修复.bat」，选择 1，粘贴自己的配对码并确认";
          step.cmd = "回到浏览器点击 Continue to application";
          step.hint = true;
        }
      }
    }

    const wrap = el("div", { class: "gb-setup" }, [
      el("p", {
        class: "gb-setup-intro",
        text: introText,
      }),
    ]);

    const list = el("div", { class: "gb-setup-list" });
    for (const s of steps) {
      const copyBtn = el("button", { type: "button", class: "gb-copy-btn", text: "复制" });
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(s.cmd);
          copyBtn.textContent = "已复制";
          setTimeout(() => {
            copyBtn.textContent = "复制";
          }, 1600);
        } catch {
          showToast("请手动选中复制命令", "error");
        }
      });
      list.append(
        el("div", { class: "gb-setup-step" }, [
          el("div", { class: "gb-setup-head" }, [
            el("span", { class: "gb-setup-num", text: s.num }),
            el("span", { class: "gb-setup-title", text: s.title }),
          ]),
          el("div", { class: "gb-setup-cmd-row" }, [
            el("code", { class: "gb-setup-cmd", text: s.cmd }),
            ...(s.hint ? [] : [copyBtn]),
          ]),
        ])
      );
    }
    wrap.append(list);

    const retryBtn = el("button", {
      type: "button",
      class: "gb-btn-primary",
      disabled: state.loading,
      text: state.loading ? "检测中…" : "重新检测连接",
    });
    retryBtn.addEventListener("click", () => refreshAll(true, false));

    wrap.append(
      el("div", { class: "gb-setup-foot" }, [
        el("span", {
          style: "font-size:11.5px;color:var(--ink-muted);",
          text: statusHint,
        }),
        retryBtn,
      ])
    );
    return wrap;
  }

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
      const notInstalled = dash.enforcement !== "active";
      if (dash.service?.state !== "ready") {
        body.append(renderSetupGuideContent());
        const offlineTicketRow = renderSessionTicketsToggleRow();
        if (offlineTicketRow) body.append(offlineTicketRow);
      } else if (state.workspaceAddForm) {
        body.append(renderWorkspaceAddBox());
      } else if (dash.projects.length === 0) {
        const updateBanner0 = renderRepoUpdateBannerNode();
        if (updateBanner0) body.append(updateBanner0);
        if (allowWorkspaceAdd) {
          const addBtn = el(
            "button",
            {
              type: "button",
              class: "gb-btn-primary",
              "data-action": "open-workspace-add",
            },
            [el("span", { text: "＋ 添加工作区" })]
          );
          addBtn.addEventListener("click", () => openWorkspaceAddForm());
          body.append(
            el("div", { class: "gb-empty-box" }, [
              el("div", { class: "gb-empty-title", text: "还没有配置工作区" }),
              el("p", {
                class: "gb-empty-sub",
                text: "添加一个本机已有目录即可开始切换与配置权限；新工作区默认不会自动授予新权限。",
              }),
              addBtn,
            ])
          );
        } else {
          body.append(el("div", { class: "gb-empty", text: `还没有登记项目，请先运行 gemini-bridge add ${sampleProjectPath()}。` }));
        }
      } else if (!notInstalled && dash.connections.length === 0) {
        body.append(renderSetupGuideContent());
      } else if (state.riskConfirm) {
        // 统一的风险勾选确认页（打钩后才可点确认）
        body.append(renderRiskConfirmBox());
      } else {
        const updateBanner = renderRepoUpdateBannerNode();
        if (updateBanner) body.append(updateBanner);
        const project = dash.projects.find((p) => p.id === state.selectedProjectId) ?? dash.projects[0];
        const installedPlugins = Array.isArray(dash.plugins) ? dash.plugins : [];
        const draft = state.policyDraft;
        const saving = state.policySaveState === "saving";
        const effectivePolicy = state.policyBaseline || draft;
        const summary = describePolicySummary(effectivePolicy, project, installedPlugins);
        const simpleMode = summary.mode;

        if (dash?.capabilities?.sessionModes && typeof transport.setSessionMode === "function") {
          const curSess = currentChatSession(dash);
          const curMode = curSess?.mode || "inherit";
          const canSwitch = Boolean(curSess) && !state.sessionModeSaving;
          const seg = el("div", { class: "gb-session-seg", role: "group", "aria-label": "当前会话权限" });
          for (const opt of SESSION_MODE_OPTIONS) {
            const btn = el("button", {
              type: "button",
              class: "gb-session-seg-btn",
              "data-action": "session-mode",
              "data-mode": opt.value,
              "aria-pressed": String(curMode === opt.value),
              disabled: !canSwitch,
              text: opt.label,
            });
            btn.addEventListener("click", () => {
              if (opt.value !== curMode) submitSessionMode(opt.value);
            });
            seg.append(btn);
          }
          body.append(
            el("div", { class: "gb-session-box", "data-section": "session-mode" }, [
              el("div", { class: "gb-session-head" }, [
                el("h4", { class: "gb-session-title", text: "当前会话权限" }),
                curSess && curMode !== "inherit"
                  ? el("span", {
                      class: "gb-chip",
                      "data-tone": curMode === "disabled" ? "danger" : "cobalt",
                      text: SESSION_MODE_BADGE[curMode] || curMode,
                    })
                  : null,
              ]),
              seg,
              el("p", {
                class: "gb-session-hint",
                text: curSess
                  ? "仅对当前会话生效，收紧权限且不突破项目禁止；不影响其他并发会话。"
                  : "当前会话尚未登记凭证，请先点底栏「填入凭证」并发送。",
              }),
            ])
          );
        }

        // 1. 默认摘要：审批 / 自动放行（完全放开）二选一
        const approveCard = el(
          "button",
          {
            type: "button",
            class: "gb-mode-card",
            role: "radio",
            "aria-checked": String(simpleMode === "approve"),
            disabled: saving,
          },
          [
            el("span", { class: "gb-mode-head" }, [
              el("span", { class: "gb-mode-title" }, [
                el("span", { class: "gb-icon-badge", "data-tone": simpleMode === "approve" ? "cobalt" : "neutral" }, [
                  svgIcon("shield", 13),
                ]),
                "审批",
              ]),
              simpleMode === "approve"
                ? el("span", { class: "gb-chip", "data-tone": "cobalt", text: "已启用" })
                : null,
            ]),
            el("span", {
              class: "gb-mode-desc",
              text: "读取自动放行；修改、任务与高危操作先弹卡片由你确认。",
            }),
          ]
        );
        approveCard.addEventListener("click", () => applyApproveMode());

        const autoCard = el(
          "button",
          {
            type: "button",
            class: "gb-mode-card",
            role: "radio",
            "aria-checked": String(simpleMode === "auto"),
            "data-auto": "true",
            disabled: saving,
          },
          [
            el("span", { class: "gb-mode-head" }, [
              el("span", { class: "gb-mode-title" }, [
                el("span", { class: "gb-icon-badge", "data-tone": simpleMode === "auto" ? "auto" : "neutral" }, [
                  svgIcon("bolt", 13),
                ]),
                "自动放行（完全放开）",
              ]),
              simpleMode === "auto"
                ? el("span", { class: "gb-chip", "data-tone": "auto", text: "已启用" })
                : null,
            ]),
            el("span", {
              class: "gb-mode-desc",
              text: "全部本机权限与网页权限确认均自动放行，不再询问。",
            }),
          ]
        );
        autoCard.addEventListener("click", () => {
          if (simpleMode === "auto" && state.skipWebConsent) return;
          state.riskConfirm = { kind: "auto_all", checked: false };
          renderTop();
        });

        body.append(
          el("div", { class: "gb-mode-grid", role: "radiogroup", "aria-label": "权限模式" }, [
            approveCard,
            autoCard,
          ])
        );

        if (simpleMode === "custom") {
          const summaryText = summary.detail
            ? `当前已生效：${summary.label}（${summary.detail}）`
            : `当前已生效：${summary.label}`;
          body.append(
            el("div", {
              class: "gb-custom-summary",
              "data-elevated": String(Boolean(summary.elevated)),
              text: state.policyDirty ? `${summaryText} · 下方有未保存改动` : summaryText,
            })
          );
        }

        // 2. 摘要区开关：允许单独开启/关闭「自动跳过网页权限确认」（开启时弹出完整风险确认框）
        const skipToggle = el("button", {
          type: "button",
          class: "gb-toggle-pill",
          role: "switch",
          "aria-checked": String(state.skipWebConsent),
          "aria-label": "自动跳过网页权限确认",
        });
        skipToggle.addEventListener("click", () => {
          if (state.skipWebConsent) {
            setSkipWebConsent(false);
            renderAll();
          } else {
            state.riskConfirm = { kind: "skip_web", checked: false };
            renderTop();
          }
        });

        body.append(
          el("div", { class: "gb-switch-row", "data-on": String(state.skipWebConsent) }, [
            el("div", { class: "gb-switch-left" }, [
              el("span", { class: "gb-icon-badge", "data-tone": state.skipWebConsent ? "cobalt" : "neutral" }, [
                svgIcon("cloud", 13),
              ]),
              el("div", { class: "gb-switch-info" }, [
                el("div", { class: "gb-switch-title", text: "自动跳过网页权限确认" }),
              ]),
            ]),
            skipToggle,
          ])
        );

        const rementionToggle = el("button", {
          type: "button",
          class: "gb-toggle-pill",
          role: "switch",
          "data-action": "toggle-auto-remention",
          "aria-checked": String(state.autoRemention),
          "aria-label": "已激活会话每轮自动续挂 @",
        });
        rementionToggle.addEventListener("click", () => {
          setAutoRemention(!state.autoRemention);
          showToast(
            state.autoRemention ? "已开启已激活会话每轮自动续挂 @" : "已关闭每轮自动续挂 @",
            "info"
          );
          renderTop();
        });
        body.append(
          el("div", { class: "gb-switch-row", "data-on": String(state.autoRemention) }, [
            el("div", { class: "gb-switch-left" }, [
              el("span", { class: "gb-icon-badge", "data-tone": state.autoRemention ? "cobalt" : "neutral" }, [
                svgIcon("plug", 13),
              ]),
              el("div", { class: "gb-switch-info" }, [
                el("div", { class: "gb-switch-title", text: "已激活会话每轮自动续挂 @" }),
                el("div", {
                  style: "font-size:11px;color:var(--ink-muted);margin-top:2px;",
                  text: "仅在你本人点击已激活会话的空输入框时顺手补挂连接器（绝不后台静默点按、绝不自动发送，本轮手动删掉不重复塞回）",
                }),
              ]),
            ]),
            rementionToggle,
          ])
        );

        const soundToggle = el("button", {
          type: "button",
          class: "gb-toggle-pill",
          role: "switch",
          "data-action": "toggle-approval-sound",
          "aria-checked": String(state.approvalSound),
          "aria-label": "需要授权时发出提示音",
        });
        soundToggle.addEventListener("click", () => {
          const next = !state.approvalSound;
          setApprovalSound(next);
          if (next) playApprovalChime("normal", { force: true });
          showToast(next ? "已开启授权提示音" : "已关闭授权提示音", "info");
          renderTop();
        });
        const soundTestBtn = el("button", {
          type: "button",
          class: "gb-btn-ghost",
          "data-action": "test-approval-sound",
          title: "试听授权提示音",
          text: "试听",
        });
        soundTestBtn.addEventListener("click", () => {
          const ok = playApprovalChime("normal", { force: true });
          showToast(ok ? "已播放授权提示音" : "当前环境暂不支持播放提示音", ok ? "info" : "error");
        });
        const soundVolLabel = el("span", {
          "data-role": "approval-sound-volume-value",
          style: "min-width:34px;text-align:right;font-size:11px;font-variant-numeric:tabular-nums;color:var(--ink-muted);",
          text: `${state.approvalSoundVolume}%`,
        });
        const soundVolSlider = el("input", {
          type: "range",
          min: "0",
          max: "100",
          step: "5",
          value: String(state.approvalSoundVolume),
          "data-action": "approval-sound-volume",
          "aria-label": "提示音音量",
          disabled: !state.approvalSound,
          style: "flex:1 1 auto;height:4px;accent-color:#3367e8;cursor:pointer;",
        });
        soundVolSlider.addEventListener("input", () => {
          const nextVol = clampSoundVolume(soundVolSlider.value);
          state.approvalSoundVolume = nextVol;
          soundVolLabel.textContent = `${nextVol}%`;
        });
        soundVolSlider.addEventListener("change", () => {
          const nextVol = clampSoundVolume(soundVolSlider.value);
          setApprovalSoundVolume(nextVol);
          soundVolLabel.textContent = `${nextVol}%`;
          if (state.approvalSound && nextVol > 0) {
            playApprovalChime("normal", { force: true, volume: nextVol });
          }
        });
        body.append(
          el("div", { class: "gb-switch-row", "data-on": String(state.approvalSound) }, [
            el("div", { class: "gb-switch-left" }, [
              el("span", { class: "gb-icon-badge", "data-tone": state.approvalSound ? "cobalt" : "neutral" }, [
                svgIcon("bell", 13),
              ]),
              el("div", { class: "gb-switch-info" }, [
                el("div", { class: "gb-switch-title", text: "需要授权时发出提示音" }),
                el("div", {
                  style: "font-size:11px;color:var(--ink-muted);margin-top:2px;",
                  text: "走 Windows 本机音频发声，切去别的软件也能听到（若后台不响请看下方「后台设置」）",
                }),
                el(
                  "div",
                  {
                    style: `display:flex;align-items:center;gap:8px;margin-top:7px;max-width:260px;opacity:${state.approvalSound ? "1" : "0.45"};`,
                  },
                  [
                    el("span", { style: "font-size:11px;color:var(--ink-muted);white-space:nowrap;", text: "音量" }),
                    soundVolSlider,
                    soundVolLabel,
                  ]
                ),
              ]),
            ]),
            el("div", { class: "gb-switch-actions" }, [soundTestBtn, soundToggle]),
          ])
        );

        const popupToggle = el("button", {
          type: "button",
          class: "gb-toggle-pill",
          role: "switch",
          "data-action": "toggle-approval-popup",
          "aria-checked": String(state.approvalPopup),
          "aria-label": "需要授权时弹出提醒",
        });
        popupToggle.addEventListener("click", () => {
          const next = !state.approvalPopup;
          setApprovalPopup(next);
          if (next) {
            showApprovalPopup({
              title: "桌面提醒弹窗已开启",
              detail: "需要确认权限时会在屏幕右下角弹出此置顶小窗（浏览器外可见、不抢焦点）。",
              sound: false,
              force: true,
            });
          }
          showToast(next ? "已开启桌面弹窗提醒" : "已关闭桌面弹窗提醒", "info");
          renderTop();
        });
        const popupTestBtn = el("button", {
          type: "button",
          class: "gb-btn-ghost",
          "data-action": "test-approval-popup",
          title: "测试浏览器外桌面置顶弹窗",
          text: "测试",
        });
        popupTestBtn.addEventListener("click", () => {
          showApprovalPopup({
            title: "Gemini Bridge 等待授权（测试）",
            detail: "需要授权时会在桌面右下角弹出此置顶小窗，切去别的软件也能看到。",
            sound: state.approvalSound,
            force: true,
          });
        });
        const bgHelpBtn = el("button", {
          type: "button",
          class: "gb-btn-ghost",
          "data-action": "toggle-bg-alert-help",
          "aria-expanded": String(Boolean(state.bgAlertHelpOpen)),
          title: "查看如何避免 Chrome 切到后台时冻结 Gemini 提醒",
          text: state.bgAlertHelpOpen ? "收起教程" : "后台设置",
        });
        bgHelpBtn.addEventListener("click", () => {
          state.bgAlertHelpOpen = !state.bgAlertHelpOpen;
          renderTop();
        });
        body.append(
          el("div", { class: "gb-switch-row", "data-on": String(state.approvalPopup) }, [
            el("div", { class: "gb-switch-left" }, [
              el("span", { class: "gb-icon-badge", "data-tone": state.approvalPopup ? "cobalt" : "neutral" }, [
                svgIcon("popup", 13),
              ]),
              el("div", { class: "gb-switch-info" }, [
                el("div", { class: "gb-switch-title", text: "需要授权时弹出桌面提醒" }),
                el("div", {
                  style: "font-size:11px;color:var(--ink-muted);margin-top:2px;",
                  text: "在屏幕右下角弹出浏览器外原生置顶小窗（不抢焦点），点「切回 Gemini」直接跳回对话",
                }),
              ]),
            ]),
            el("div", { class: "gb-switch-actions" }, [bgHelpBtn, popupTestBtn, popupToggle]),
          ])
        );

        if (state.bgAlertHelpOpen) {
          const CHROME_PERF_URL = "chrome://settings/performance";
          const CHROME_OCCLUSION_FLAGS =
            "--disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows";
          const makeCopyBtn = (textToCopy, label) => {
            const btn = el("button", {
              type: "button",
              class: "gb-btn-ghost",
              style: "padding:2px 8px;font-size:11px;flex:0 0 auto;",
              text: label,
            });
            btn.addEventListener("click", async () => {
              try {
                await navigator.clipboard.writeText(textToCopy);
                showToast("已复制到剪贴板", "ok");
              } catch {
                showToast("复制失败，请手动选中复制", "error");
              }
            });
            return btn;
          };
          body.append(
            el(
              "div",
              {
                "data-section": "bg-alert-help",
                style:
                  "margin:-2px 0 8px;padding:10px 12px;border-radius:12px;border:1px solid var(--hairline);background:var(--surface-soft, rgba(127,127,127,0.06));font-size:11.5px;line-height:1.55;color:var(--ink-soft, var(--ink));",
              },
              [
                el("div", {
                  style: "font-weight:600;margin-bottom:6px;color:var(--ink);",
                  text: "切到别的软件不响 / 不弹窗？2 步关闭 Chrome 后台遮挡冻结：",
                }),
                el("div", { style: "margin-bottom:6px;" }, [
                  el("div", {
                    text: "1. 地址栏打开下面设置，在「始终让这些网站保持活跃状态」里添加 gemini.google.com：",
                  }),
                  el(
                    "div",
                    {
                      style:
                        "display:flex;align-items:center;gap:6px;margin-top:4px;padding:4px 8px;border-radius:8px;background:var(--surface, rgba(127,127,127,0.08));border:1px solid var(--hairline);",
                    },
                    [
                      el("code", {
                        style: "flex:1 1 auto;font-size:11px;word-break:break-all;user-select:all;",
                        text: CHROME_PERF_URL,
                      }),
                      makeCopyBtn(CHROME_PERF_URL, "复制地址"),
                    ]
                  ),
                ]),
                el("div", { style: "margin-bottom:6px;" }, [
                  el("div", {
                    text: "2. 右键桌面 Chrome 快捷方式 → 属性 →「目标」末尾空一格后追加参数，彻底退出 Chrome 后用该快捷方式重开：",
                  }),
                  el(
                    "div",
                    {
                      style:
                        "display:flex;align-items:center;gap:6px;margin-top:4px;padding:4px 8px;border-radius:8px;background:var(--surface, rgba(127,127,127,0.08));border:1px solid var(--hairline);",
                    },
                    [
                      el("code", {
                        style: "flex:1 1 auto;font-size:11px;word-break:break-all;user-select:all;",
                        text: CHROME_OCCLUSION_FLAGS,
                      }),
                      makeCopyBtn(CHROME_OCCLUSION_FLAGS, "复制参数"),
                    ]
                  ),
                ]),
                el("div", {
                  style: "font-size:11px;color:var(--ink-muted);",
                  text: "提示：切去别的软件时直接 Alt+Tab 或全屏盖住即可，不要点 Chrome 最小化；若要在浏览器里切其他标签页，把 Gemini 拖成独立窗口放背后即可。",
                }),
              ]
            )
          );
        }

        const mainTicketRow = renderSessionTicketsToggleRow();
        if (mainTicketRow) body.append(mainTicketRow);

        if (canRefreshTunnel()) {
          const refreshTsBtn = el("button", {
            type: "button",
            class: "gb-btn-ghost",
            "data-action": "settings-tunnel-refresh",
            disabled: state.tunnelRefreshing,
            text: state.tunnelRefreshing ? "重连中…" : "一键重连",
          });
          refreshTsBtn.addEventListener("click", () => runRefreshTunnel());
          body.append(
            el("div", { class: "gb-switch-row", "data-on": "false" }, [
              el("div", { class: "gb-switch-left" }, [
                el("span", { class: "gb-icon-badge", "data-tone": "neutral" }, [svgIcon("cloud", 13)]),
                el("div", { class: "gb-switch-info" }, [
                  el("div", { class: "gb-switch-title", text: "刷新 Tailscale 公网隧道" }),
                  el("div", {
                    style: "font-size:11px;color:var(--ink-muted);margin-top:2px;",
                    text: "电脑休眠醒来或报 DEADLINE_EXCEEDED / URL_UNREACHABLE 时点此秒刷 Funnel 路由",
                  }),
                ]),
              ]),
              refreshTsBtn,
            ])
          );
        }

        if (state.policySaveState === "error") {
          const errRow = el(
            "div",
            { style: "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;" },
            [el("span", { style: "font-size:12px;color:var(--danger);", text: state.policySaveMessage })]
          );
          if (state.policySaveCode === "revision_conflict") {
            const reloadBtn = el("button", { type: "button", class: "gb-btn-ghost", text: "刷新最新配置" });
            reloadBtn.addEventListener("click", () => refreshAll(true, false));
            errRow.append(reloadBtn);
          }
          body.append(errRow);
        }

        // 3. 全部细粒度控制默认收起在「更多设置」
        const moreChev = svgIcon("chevRight", 12, "gb-chev");
        moreChev.setAttribute("data-open", String(state.moreSettingsOpen));
        const moreBtn = el(
          "button",
          {
            type: "button",
            class: "gb-more-toggle",
            "aria-expanded": String(state.moreSettingsOpen),
          },
          [
            moreChev,
            el("span", { text: state.moreSettingsOpen ? "收起更多设置" : "更多设置" }),
          ]
        );
        moreBtn.addEventListener("click", () => {
          state.moreSettingsOpen = !state.moreSettingsOpen;
          renderTop();
        });
        body.append(moreBtn);

        if (state.moreSettingsOpen) {
          const adv = el("div", { class: "gb-advanced-wrap" });

          if (dash.connections.length > 1) {
            const connSel = el("select", { class: "gb-select", "aria-label": "连接身份" });
            for (const c of dash.connections) {
              const opt = el("option", { value: c.id, text: c.label || c.id });
              if (c.id === state.selectedConnectionId) opt.selected = true;
              connSel.append(opt);
            }
            connSel.addEventListener("change", () => {
              state.selectedConnectionId = connSel.value;
              syncPolicySelection(true);
              renderAll();
            });
            adv.append(el("div", {}, [el("span", { class: "gb-select-wrap" }, [connSel])]));
          }

          const setField = (k, v) => {
            draft[k] = v;
            state.policyDirty = JSON.stringify(draft) !== state.policyBaseline;
            state.policySaveState = "idle";
            renderTop();
          };
          const setTask = (taskName, v) => {
            draft.tasks = { ...(draft.tasks ?? {}), [taskName]: v };
            state.policyDirty = JSON.stringify(draft) !== state.policyBaseline;
            state.policySaveState = "idle";
            renderTop();
          };
          const setPlugin = (permKey, v) => {
            draft.plugins = { ...(draft.plugins ?? {}), [permKey]: v };
            state.policyDirty = JSON.stringify(draft) !== state.policyBaseline;
            state.policySaveState = "idle";
            renderTop();
          };
          const makeRow = (name, sub, value, onPick, warn = false) =>
            el("div", { class: "gb-prow" }, [
              el("div", { class: "gb-prow-info" }, [
                el("div", { class: "gb-prow-name", text: name }),
                sub ? el("div", { class: warn ? "gb-prow-sub warn" : "gb-prow-sub", text: sub }) : null,
              ]),
              renderTri(value, saving, onPick),
            ]);

          const hasCommandCap = supportsCommandPolicy(dash, draft);
          const removeCmdPrefix = (prefix) => {
            draft.commandAllowPrefixes = sanitizeCommandPrefixes(
              (draft.commandAllowPrefixes ?? []).filter((p) => p !== prefix)
            );
            state.policyDirty = JSON.stringify(draft) !== state.policyBaseline;
            state.policySaveState = "idle";
            renderTop();
          };
          const leftRows = [
            el("h4", { class: "gb-box-title", text: `细分权限与预设任务 · ${project.path}` }),
            makeRow("读取文件", "查看代码与搜索", draft.read, (v) => setField("read", v)),
            makeRow("修改文件", "补丁与写入（不含删除）", draft.write, (v) => setField("write", v)),
          ];
          if (hasCommandCap) {
            leftRows.push(
              makeRow(
                "运行命令行",
                "以当前系统账号权限执行终端命令（可触及项目外路径）",
                draft.command ?? "deny",
                (v) => setField("command", v),
                draft.command === "allow"
              )
            );
            const prefixes = sanitizeCommandPrefixes(draft.commandAllowPrefixes);
            if (prefixes.length > 0 && draft.command === "ask") {
              leftRows.push(
                el("div", { class: "gb-prefix-bar", "aria-label": "已放行的同类命令" }, [
                  el("span", { class: "gb-prefix-label", text: "已放行同类：" }),
                  ...prefixes.map((prefix) => {
                    const delBtn = el("button", {
                      type: "button",
                      class: "gb-prefix-del",
                      disabled: saving,
                      title: `撤销始终允许 ${prefix}`,
                      "aria-label": `撤销始终允许 ${prefix}`,
                      text: "×",
                    });
                    delBtn.addEventListener("click", () => removeCmdPrefix(prefix));
                    return el("span", { class: "gb-prefix-chip" }, [el("span", { text: prefix }), delBtn]);
                  }),
                ])
              );
            }
          }
          for (const t of project.tasks) {
            leftRows.push(makeRow(`任务 · ${t}`, "", draft.tasks?.[t] ?? "deny", (v) => setTask(t, v)));
          }
          const leftBox = el("div", { class: "gb-box" }, leftRows);

          const rightBox = el("div", { class: "gb-box gb-box-danger" }, [
            el("h4", { class: "gb-box-title", text: "高危操作 · 独立管控" }),
            makeRow("删除文件", "移入回收站仍独立授权", draft.delete, (v) => setField("delete", v)),
            makeRow("Git 推送", "向远端推送提交", draft.push, (v) => setField("push", v)),
            makeRow("电源控制", "影响整台电脑", draft.power, (v) => setField("power", v), true),
          ]);

          adv.append(el("div", { class: "gb-perm-cols" }, [leftBox, rightBox]));

          // 仅当后端加载了可选插件（如 Godot / Web 扩展包）时才动态渲染插件权限分组
          if (installedPlugins.length > 0) {
            if (!state.cookieSync.loaded && installedPlugins.some((pl) => pl?.permissionKey === "web")) {
              refreshCookieSyncStatus();
            }
            if (!state.browserCursor.loaded && installedPlugins.some((pl) => pl?.permissionKey === "web")) {
              refreshBrowserCursorStatus();
            }
            const pluginNodes = [];
            for (const pl of installedPlugins) {
              pluginNodes.push(
                makeRow(
                  pl.name || pl.id,
                  pl.description || `插件权限组：${pl.permissionKey}`,
                  draft.plugins?.[pl.permissionKey] ?? "deny",
                  (v) => setPlugin(pl.permissionKey, v),
                  pl.risk === "high"
                )
              );
              if (
                pl?.permissionKey === "web" &&
                (typeof transport.syncBrowserCookies === "function" || typeof transport.clearBrowserCookies === "function")
              ) {
                const cs = state.cookieSync;
                const timeStr =
                  cs.syncedAt > 0
                    ? new Date(cs.syncedAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                    : "";
                const statusText = cs.hasSynced
                  ? `已同步 ${cs.count} 条 Cookies${timeStr ? `（${timeStr}）` : ""}（已自动排除 Google 域名防风控）`
                  : "默认独立隔离；点击可将其他网站 Cookies 同步给内置浏览器（自动排除 Google 域名防风控）";
                const syncCookiesBtn = el("button", {
                  type: "button",
                  class: "gb-btn-ghost",
                  "data-action": "sync-browser-cookies",
                  disabled: cs.busy,
                  text: cs.busy ? "同步中…" : cs.hasSynced ? "重新同步 Cookies" : "继承当前 Cookies",
                });
                syncCookiesBtn.addEventListener("click", () => runSyncBrowserCookies());
                const clearCookiesBtn = el("button", {
                  type: "button",
                  class: "gb-btn-ghost",
                  "data-action": "clear-browser-cookies",
                  disabled: cs.busy || !cs.hasSynced,
                  text: "清空",
                });
                clearCookiesBtn.addEventListener("click", () => runClearBrowserCookies());
                pluginNodes.push(
                  el(
                    "div",
                    {
                      "data-section": "web-cookie-sync",
                      style:
                        "display:flex;align-items:center;justify-content:space-between;gap:10px;margin:4px 0 8px;padding:7px 10px;border-radius:10px;background:var(--surface-soft, rgba(127,127,127,0.06));border:1px solid var(--hairline);",
                    },
                    [
                      el("div", { style: "min-width:0;flex:1 1 auto;" }, [
                        el("div", {
                          style: "font-size:11.5px;font-weight:600;color:var(--ink);",
                          text: "内置浏览器 · 继承当前浏览器 Cookies",
                        }),
                        el("div", {
                          style: "font-size:11px;color:var(--ink-muted);margin-top:2px;line-height:1.4;",
                          text: statusText,
                        }),
                      ]),
                      el("div", { style: "display:flex;align-items:center;gap:6px;flex:0 0 auto;" }, [
                        syncCookiesBtn,
                        clearCookiesBtn,
                      ]),
                    ]
                  )
                );
              }
              if (pl?.permissionKey === "web" && typeof transport.setBrowserCursorEnabled === "function") {
                const bc = state.browserCursor;
                const toggleCursorBtn = el("button", {
                  type: "button",
                  class: bc.enabled ? "gb-btn-primary" : "gb-btn-ghost",
                  "data-action": "toggle-browser-cursor",
                  disabled: bc.busy,
                  text: bc.busy ? "切换中…" : bc.enabled ? "鼠标轨迹：开" : "鼠标轨迹：关",
                });
                toggleCursorBtn.addEventListener("click", () => toggleBrowserCursorTrace());
                pluginNodes.push(
                  el(
                    "div",
                    {
                      "data-section": "web-cursor-trace",
                      style:
                        "display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 8px;padding:7px 10px;border-radius:10px;background:var(--surface-soft, rgba(127,127,127,0.06));border:1px solid var(--hairline);",
                    },
                    [
                      el("div", { style: "min-width:0;flex:1 1 auto;" }, [
                        el("div", {
                          style: "font-size:11.5px;font-weight:600;color:var(--ink);",
                          text: "内置浏览器 · AI 鼠标轨迹",
                        }),
                        el("div", {
                          style: "font-size:11px;color:var(--ink-muted);margin-top:2px;line-height:1.4;",
                          text: "可见内置浏览器操作时显示平滑箭头、蓝色拖尾、点击波纹与滚动指示（截图自动隐藏，双端实时互通）",
                        }),
                      ]),
                      el("div", { style: "display:flex;align-items:center;gap:6px;flex:0 0 auto;" }, [
                        toggleCursorBtn,
                      ]),
                    ]
                  )
                );
              }
            }
            const pluginBox = el("div", { class: "gb-box" }, [
              el("h4", { class: "gb-box-title", text: `已安装可选插件 · ${installedPlugins.length}` }),
              ...pluginNodes,
            ]);
            adv.append(pluginBox);
          }

          const footActions = el("div", { class: "gb-apr-actions" });
          if (state.policyDirty && !saving) {
            const resetBtn = el("button", { type: "button", class: "gb-btn-ghost", text: "还原" });
            resetBtn.addEventListener("click", () => {
              state.policyDraft = JSON.parse(state.policyBaseline);
              state.policyDirty = false;
              renderTop();
            });
            footActions.append(resetBtn);
          }
          const saveBtn = el("button", {
            type: "button",
            class: "gb-btn-primary",
            disabled: notInstalled || saving || !state.policyDirty,
            text: notInstalled ? "后端未接入" : saving ? "保存中…" : "保存细分设置",
          });
          saveBtn.addEventListener("click", () => savePolicyObject(state.policyDraft));
          footActions.append(saveBtn);

          adv.append(
            el("div", { class: "gb-perm-foot" }, [
              el("span", {
                style: "font-size:11.5px;color:var(--ink-muted);",
                text: notInstalled
                  ? "后端未接入权限拦截（仅预览）"
                  : state.policyDirty
                    ? "有未保存改动"
                    : `版本 v${state.policyRevision}`,
              }),
              footActions,
            ])
          );

          // Gemini 网页 @ 菜单挂载的目标连接名称（供「激活工具」按钮精准选中）
          const connInput = el("input", {
            type: "text",
            class: "gb-ws-input",
            value: state.connectorNameDraft,
            placeholder: `默认：${defaultConnectorName}`,
            "aria-label": "Gemini 网页连接名称",
            "data-field": "connector-name",
          });
          connInput.addEventListener("input", () => {
            state.connectorNameDraft = connInput.value;
          });
          const saveConnectorName = () => {
            const next = normalizeConnectorName(connInput.value);
            setConnectorName(next);
            showToast(`已保存连接名「${effectiveConnectorName()}」`, "ok");
            renderAll();
          };
          connInput.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter") {
              ev.preventDefault();
              saveConnectorName();
            }
          });
          const connSaveBtn = el("button", {
            type: "button",
            class: "gb-btn-ghost",
            "data-action": "save-connector-name",
            text: "保存",
          });
          connSaveBtn.addEventListener("click", saveConnectorName);

          const connectorBox = el("div", { class: "gb-box", "data-section": "connector-name" }, [
            el("h4", { class: "gb-box-title", text: "网页一键激活 · Gemini 连接名称" }),
            el("div", { class: "gb-connector-inline-form" }, [connInput, connSaveBtn]),
            el("div", {
              style: "font-size:11.5px;color:var(--ink-muted);margin-top:6px;line-height:1.45;",
              text: `点击灵动岛「激活」或自动续挂时，直接向输入框头部粘贴「@${defaultConnectorName} 」（留空则默认「${defaultConnectorName}」，不依赖 @ 下拉菜单、不会误点 Skill）。`,
            }),
          ]);
          adv.append(connectorBox);

          body.append(adv);
        }
      }
      body.append(renderVersionFooterNode());
    } else if (isContext) {
      const m = estimateGeminiContextMetrics();
      const wrap = el("div", { class: "gb-ctx-wrap" });

      const limitSeg = el("div", { class: "gb-notes-seg", role: "group", "aria-label": "上下文警戒上限" });
      for (const opt of [
        { val: 128000, label: "128K 极速" },
        { val: 256000, label: "256K 均衡" },
        { val: 1000000, label: "1M 满血" },
      ]) {
        const b = el("button", {
          type: "button",
          class: "gb-notes-seg-btn",
          "data-mode": "note",
          "aria-pressed": String(m.limitTokens === opt.val),
          text: opt.label,
        });
        b.addEventListener("click", () => {
          setCtxLimitTokens(opt.val);
          renderAll();
        });
        limitSeg.append(b);
      }

      const pctText = `${m.pct.toFixed(1)}%`;
      const levelBadge =
        m.level === "danger" ? "建议压缩" : m.level === "warn" ? "已过半" : "充裕";
      const advice =
        m.level === "danger"
          ? "水位偏高，建议立刻点下方「一键压缩」落盘检查点，再换新对话无损续聊。"
          : m.level === "warn"
            ? "上下文已过半，做完当前阶段后可压缩换新窗保持高智商。"
            : "上下文充裕（按可见正文 + 本次工具返回估算，未含折叠思考）。";

      const card = el("div", { class: "gb-ctx-card" }, [
        el("div", { class: "gb-ctx-head" }, [
          el("span", { class: "gb-ctx-big", text: `~${formatTokensShort(m.totalTokens)} / ${formatTokensShort(m.limitTokens)}` }),
          el("span", { class: "gb-ctx-pct", "data-level": m.level, text: `${levelBadge} · ${pctText}` }),
        ]),
        el("div", { class: "gb-ctx-track" }, [
          el("div", {
            class: "gb-ctx-fill",
            "data-level": m.level,
            style: `width:${Math.max(2, Math.min(100, m.pct)).toFixed(1)}%`,
          }),
        ]),
        el("div", { class: "gb-ctx-grid" }, [
          el("div", { class: "gb-ctx-stat" }, [
            el("span", { class: "gb-ctx-stat-k", text: "对话轮次" }),
            el("span", { class: "gb-ctx-stat-v", text: `${m.turns} 轮` }),
          ]),
          el("div", { class: "gb-ctx-stat" }, [
            el("span", { class: "gb-ctx-stat-k", text: "正文估算" }),
            el("span", { class: "gb-ctx-stat-v", text: formatTokensShort(m.textTokens + m.imageTokens) }),
          ]),
          el("div", { class: "gb-ctx-stat" }, [
            el("span", { class: "gb-ctx-stat-k", text: m.toolCallsCount > 0 ? `工具(${m.toolCallsCount}次)+底噪` : "工具与底噪" }),
            el("span", { class: "gb-ctx-stat-v", text: formatTokensShort(m.baseTokens + m.toolTokens) }),
          ]),
        ]),
        el("div", { class: "gb-notes-bar" }, [
          el("span", { class: "gb-ctx-tip", text: "警戒线：" }),
          limitSeg,
        ]),
        el("p", { class: "gb-ctx-tip", text: advice }),
      ]);

      const compactBtn = el(
        "button",
        { type: "button", class: "gb-btn-primary", "data-action": "ctx-compact" },
        [el("span", { text: "📦 一键压缩并保存检查点 (/compact)" })]
      );
      compactBtn.addEventListener("click", () => {
        fillComposerWithBridgePrompt(
          "请执行 /compact：将当前对话的目标、已完成进度、改过的本机文件路径、关键约束与下一步待办提炼后，调用 machine_save_checkpoint 保存为本地无损检查点，并告诉我新对话续接编号。",
          "已填入 /compact 压缩指令，按回车发送即可保存检查点"
        );
      });

      const makeCtxCardBtn = (action, title, desc, active, onClick) => {
        const b = el(
          "button",
          { type: "button", class: "gb-ctx-card-btn", "data-action": action, "data-active": String(Boolean(active)) },
          [
            el("span", { class: "gb-ctx-card-btn-t", text: title }),
            el("span", { class: "gb-ctx-card-btn-d", text: desc }),
          ]
        );
        b.addEventListener("click", onClick);
        return b;
      };

      const cp = state.ctxPicker;
      const mv = state.memoryVault;
      const toggleCtxPicker = (mode) => {
        if (cp.mode === mode) {
          cp.mode = null;
        } else {
          cp.mode = mode;
          cp.query = "";
          if (mode === "save" && !cp.saveProject) {
            cp.saveProject = mv.projects[0]?.name || state.selectedProjectId || "global";
          }
          if (typeof transport.listMemoryVault === "function") {
            loadMemoryVault(true);
          }
        }
        renderTop();
      };

      const resumeBtn = makeCtxCardBtn(
        "ctx-resume",
        "🚀 选择续接记忆库 / 快照",
        "挑选指定检查点或项目记忆接入新对话",
        cp.mode === "resume",
        () => toggleCtxPicker("resume")
      );

      const openVaultBtn = makeCtxCardBtn(
        "ctx-open-vault",
        "🧠 打开可视化记忆库",
        "完整浏览 / 多选 / 新建 / 编辑删除",
        false,
        () => openOrToggleDrawer("memory")
      );

      const memSaveBtn = makeCtxCardBtn(
        "ctx-mem-save",
        "📌 存入指定项目记忆库",
        "选定目标项目或追加到某条已有记忆",
        cp.mode === "save",
        () => toggleCtxPicker("save")
      );

      const memRecallBtn = makeCtxCardBtn(
        "ctx-mem-recall",
        "🔍 选择拉取项目记忆",
        "按项目或单条记忆精准注入 / 拉取",
        cp.mode === "recall",
        () => toggleCtxPicker("recall")
      );

      const reawakeBtn = el(
        "button",
        {
          type: "button",
          class: "gb-ctx-subbtn",
          "data-action": "ctx-reawake",
          style: "flex:0 0 auto;padding:8px 12px;",
          title: "重新挂载 @Gemini Bridge 连接器",
        },
        [el("span", { text: "⚡ 唤醒 @" })]
      );
      reawakeBtn.addEventListener("click", async () => {
        closeDrawerWithSmoothIsland();
        await triggerActivateConnector();
      });

      const memInfo = dash?.memoryInfo || null;
      const autoMemOn =
        typeof memInfo?.enabled === "boolean"
          ? memInfo.enabled
          : dash?.preferences?.autoMemoryAnchor !== false;
      const memDirDisplay = memInfo?.memoryDir || "~/.gemini/bridge_memory";
      const ckptDirDisplay = memInfo?.checkpointDir || "~/.gemini/bridge_checkpoints";
      const memCount = Number(memInfo?.memoryCount || 0);
      const pinCount = Number(memInfo?.pinnedCount || 0);
      const ckptCount = Number(memInfo?.checkpointCount || 0);
      const trackedCount = Number(memInfo?.trackedFilesCount || 0);
      const isCustomMemDir = Boolean(memInfo?.isCustomDir || dash?.preferences?.customMemoryDir);

      const handleOpenMemoryDir = async (kind = "memory") => {
        if (typeof transport.openMemoryDir !== "function") {
          showToast(`当前位置：${kind === "checkpoints" ? ckptDirDisplay : memDirDisplay}`, "info");
          return;
        }
        try {
          await transport.openMemoryDir(kind);
          showToast(kind === "checkpoints" ? "已打开检查点文件夹" : "已打开本地记忆文件夹", "ok");
        } catch (err) {
          showToast(err?.message || "打开文件夹失败，请确认本机服务在线", "error");
        }
      };

      const autoMemToggle = el("button", {
        type: "button",
        class: "gb-toggle-pill",
        role: "switch",
        "data-action": "toggle-auto-memory",
        "aria-checked": String(autoMemOn),
        "aria-label": "自动防失忆锚点与静默快照",
        disabled: state.autoMemorySaving || typeof transport.setAutoMemoryAnchor !== "function",
      });
      autoMemToggle.addEventListener("click", async () => {
        if (state.autoMemorySaving || typeof transport.setAutoMemoryAnchor !== "function") return;
        const nextVal = !autoMemOn;
        state.autoMemorySaving = true;
        renderTop();
        try {
          await transport.setAutoMemoryAnchor(nextVal);
          showToast(
            nextVal
              ? "已开启自动防失忆：改文件自动记账快照，长对话与新窗口自动回灌规则"
              : "已关闭自动防失忆回灌",
            nextVal ? "ok" : "info"
          );
          await refreshAll(false, true);
        } catch (err) {
          showToast(err?.message || "保存自动防失忆开关失败", "error");
        } finally {
          state.autoMemorySaving = false;
          if (!destroyed) renderTop();
        }
      });

      const openMemFolderBtn = el(
        "button",
        {
          type: "button",
          class: "gb-ctx-subbtn",
          "data-action": "ctx-open-memory-dir",
          title: `在文件管理器中打开：${memDirDisplay}`,
        },
        [svgIcon("folder", 12), el("span", { text: "记忆文件夹" })]
      );
      openMemFolderBtn.addEventListener("click", () => handleOpenMemoryDir("memory"));

      const openCkptFolderBtn = el(
        "button",
        {
          type: "button",
          class: "gb-ctx-subbtn",
          "data-action": "ctx-open-checkpoint-dir",
          title: `在文件管理器中打开：${ckptDirDisplay}`,
        },
        [svgIcon("folder", 12), el("span", { text: "检查点目录" })]
      );
      openCkptFolderBtn.addEventListener("click", () => handleOpenMemoryDir("checkpoints"));

      const editMemDirBtn = el(
        "button",
        {
          type: "button",
          class: "gb-ctx-subbtn",
          "data-action": "ctx-edit-memory-dir",
          "aria-expanded": String(state.memoryDirEditing),
        },
        [el("span", { text: state.memoryDirEditing ? "收起设置" : "更改位置" })]
      );
      editMemDirBtn.addEventListener("click", () => {
        state.memoryDirEditing = !state.memoryDirEditing;
        state.memoryDirError = "";
        if (state.memoryDirEditing) {
          state.memoryDirDraft = memInfo?.customMemoryDir || memInfo?.memoryDir || "";
        }
        renderTop();
      });

      const memCardChildren = [
        el("div", { class: "gb-mem-head" }, [
          el("div", { class: "gb-mem-title" }, [
            svgIcon("folder", 13),
            el("span", { text: "自动防失忆与记忆位置" }),
            isCustomMemDir ? el("span", { class: "gb-mem-badge", text: "自定义" }) : null,
          ].filter(Boolean)),
          autoMemToggle,
        ]),
        el("p", {
          class: "gb-ctx-tip",
          text: autoMemOn
            ? `已开启 · 记忆 ${memCount} 条（置顶 ${pinCount}）· 快照 ${ckptCount} 份 · 追踪 ${trackedCount} 文件`
            : `已关闭回灌 · 记忆 ${memCount} 条（置顶 ${pinCount}）· 快照 ${ckptCount} 份`,
        }),
        el("div", { class: "gb-mem-path-box", title: `记忆库目录：${memDirDisplay}` }, [
          el("span", { text: memDirDisplay }),
        ]),
        el("div", { class: "gb-ctx-btn-row" }, [openMemFolderBtn, openCkptFolderBtn, editMemDirBtn]),
      ];

      if (state.memoryDirEditing) {
        const dirInput = el("input", {
          type: "text",
          class: "gb-mem-input",
          "data-action": "memory-dir-input",
          placeholder: "输入或选择本机文件夹路径，例如 D:\\GeminiMemory",
          value: state.memoryDirDraft,
          disabled: state.memoryDirBusy,
        });
        dirInput.value = state.memoryDirDraft;
        dirInput.addEventListener("input", (ev) => {
          state.memoryDirDraft = ev.target?.value ?? "";
          state.memoryDirError = "";
        });

        const pickBtn = el(
          "button",
          {
            type: "button",
            class: "gb-btn-ghost",
            "data-action": "ctx-pick-memory-dir",
            disabled: state.memoryDirBusy || typeof transport.pickMemoryDir !== "function",
          },
          [el("span", { text: "浏览…" })]
        );
        pickBtn.addEventListener("click", async () => {
          if (state.memoryDirBusy || typeof transport.pickMemoryDir !== "function") return;
          state.memoryDirBusy = true;
          state.memoryDirError = "";
          renderTop();
          try {
            const res = await transport.pickMemoryDir(state.memoryDirDraft || memDirDisplay);
            if (res?.picked && res?.path) {
              state.memoryDirDraft = res.path;
            } else if (res?.unsupported) {
              state.memoryDirError = "当前环境不支持系统弹窗选目录，请直接粘贴文件夹路径。";
            }
          } catch (err) {
            state.memoryDirError = err?.message || "打开文件夹选择器失败，请直接粘贴路径。";
          } finally {
            state.memoryDirBusy = false;
            if (!destroyed) renderTop();
          }
        });

        const saveDirBtn = el(
          "button",
          {
            type: "button",
            class: "gb-btn-primary",
            "data-action": "ctx-save-memory-dir",
            disabled: state.memoryDirBusy || typeof transport.setCustomMemoryDir !== "function",
          },
          [el("span", { text: state.memoryDirBusy ? "保存中…" : "保存位置" })]
        );
        saveDirBtn.addEventListener("click", async () => {
          if (state.memoryDirBusy || typeof transport.setCustomMemoryDir !== "function") return;
          const nextPath = String(state.memoryDirDraft || "").trim();
          if (!nextPath) {
            state.memoryDirError = "请先填写或选择一个文件夹路径（或点「恢复默认」）。";
            renderTop();
            return;
          }
          state.memoryDirBusy = true;
          state.memoryDirError = "";
          renderTop();
          try {
            const res = await transport.setCustomMemoryDir(nextPath);
            state.memoryDirEditing = false;
            const migrated = Number(res?.migratedFiles || 0);
            showToast(
              migrated > 0
                ? `记忆库位置已更新，并已安全复制 ${migrated} 个原有记忆/检查点文件`
                : "记忆库位置已更新并立即生效",
              "ok"
            );
            await refreshAll(false, true);
          } catch (err) {
            state.memoryDirError = err?.message || "保存记忆库位置失败";
          } finally {
            state.memoryDirBusy = false;
            if (!destroyed) renderTop();
          }
        });

        const resetDirBtn = el(
          "button",
          {
            type: "button",
            class: "gb-btn-ghost",
            "data-action": "ctx-reset-memory-dir",
            disabled: state.memoryDirBusy || !isCustomMemDir || typeof transport.setCustomMemoryDir !== "function",
          },
          [el("span", { text: "恢复默认" })]
        );
        resetDirBtn.addEventListener("click", async () => {
          if (state.memoryDirBusy || !isCustomMemDir || typeof transport.setCustomMemoryDir !== "function") return;
          state.memoryDirBusy = true;
          state.memoryDirError = "";
          renderTop();
          try {
            await transport.setCustomMemoryDir("");
            state.memoryDirEditing = false;
            state.memoryDirDraft = "";
            showToast("已恢复默认记忆库位置", "ok");
            await refreshAll(false, true);
          } catch (err) {
            state.memoryDirError = err?.message || "恢复默认位置失败";
          } finally {
            state.memoryDirBusy = false;
            if (!destroyed) renderTop();
          }
        });

        memCardChildren.push(
          el("div", { class: "gb-mem-editor", "data-section": "memory-dir-editor" }, [
            el("div", { class: "gb-mem-input-row" }, [dirInput, pickBtn]),
            el("div", { class: "gb-ctx-btn-row" }, [saveDirBtn, resetDirBtn]),
            state.memoryDirError
              ? el("p", { class: "gb-ctx-tip", style: "color:var(--danger);", text: state.memoryDirError })
              : el("p", {
                  class: "gb-ctx-tip",
                  text: "切换路径会自动把原有记忆与检查点安全复制到新文件夹（保留旧副本防丢失），并同步生成可直接双击查看的 .md 镜像。",
                }),
          ])
        );
      }

      const memCard = el("div", { class: "gb-mem-card", "data-section": "auto-memory" }, memCardChildren);

      const actionsChildren = [
        el("div", { class: "gb-ctx-btn-row" }, [compactBtn, reawakeBtn]),
        el("div", { class: "gb-ctx-action-grid" }, [resumeBtn, openVaultBtn, memSaveBtn, memRecallBtn]),
      ];

      if (cp.mode) {
        const picker = el("div", { class: "gb-ctx-picker", "data-section": `ctx-picker-${cp.mode}` });
        const closeP = el("button", { type: "button", class: "gb-mv-mini-btn", text: "收起" });
        closeP.addEventListener("click", () => {
          cp.mode = null;
          renderTop();
        });

        if (cp.mode === "resume") {
          picker.append(
            el("div", { class: "gb-ctx-picker-head" }, [
              el("span", { class: "gb-ctx-picker-title", text: "🚀 选择要接取的检查点或项目记忆库" }),
              closeP,
            ])
          );
          const subTabs = el("div", { class: "gb-mv-tabs" });
          for (const [sid, slbl] of [
            ["checkpoints", `📦 检查点快照 (${mv.checkpoints.length})`],
            ["projects", `📂 项目记忆库 (${mv.projects.length})`],
          ]) {
            const tb = el("button", {
              type: "button",
              class: "gb-mv-tab",
              "data-active": String(cp.resumeSub === sid),
              text: slbl,
            });
            tb.addEventListener("click", () => {
              cp.resumeSub = sid;
              renderTop();
            });
            subTabs.append(tb);
          }
          picker.append(subTabs);

          const pSearch = el("input", {
            type: "text",
            class: "gb-mv-search",
            "data-action": "ctx-picker-search",
            placeholder: cp.resumeSub === "projects" ? "筛选项目记忆库…" : "搜索检查点标题 / 工作区…",
            value: cp.query || "",
          });
          pSearch.value = cp.query || "";
          const pList = el("div", { class: "gb-ctx-picker-list" });
          const renderResumeList = () => {
            pList.replaceChildren();
            const q = String(cp.query || "").trim().toLowerCase();
            if (cp.resumeSub === "projects") {
              const projs = mv.projects.filter((pr) => !q || String(pr.name).toLowerCase().includes(q));
              if (!projs.length) {
                pList.append(el("p", { class: "gb-ctx-tip", text: "暂无可选项目记忆库" }));
                return;
              }
              for (const pr of projs) {
                const runProjResume = (newChat) => {
                  const inProj = mv.memories.filter((x) => x.project === pr.name);
                  const pins = inProj.filter((x) => x.kind === "pin");
                  const extras = inProj.filter((x) => x.kind !== "pin").slice(0, 3);
                  const chosen = pins.length ? [...pins.slice(0, 8), ...extras].slice(0, 10) : inProj.slice(0, 8);
                  const prompt = buildWebMemoriesInjectPrompt(chosen);
                  const msg = `已接取「${pr.name}」记忆库（${chosen.length} 条），按回车发送即可`;
                  if (newChat) injectMemoryInNewChat(prompt, msg);
                  else fillComposerWithBridgePrompt(prompt, msg);
                };
                const bNew = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "primary", "data-action": "ctx-resume-project-new", text: "🚀 新对话接取" });
                bNew.addEventListener("click", () => runProjResume(true));
                const bCur = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "ok", text: "⚡ 当前接取" });
                bCur.addEventListener("click", () => runProjResume(false));
                pList.append(
                  el("div", { class: "gb-mv-card" }, [
                    el("div", { class: "gb-mv-card-head" }, [
                      el("span", { class: "gb-mv-title", text: `📂 ${pr.name}` }),
                      el("span", { class: "gb-mv-proj", text: `${pr.count} 条` }),
                      el("div", { class: "gb-mv-actions" }, [bCur, bNew]),
                    ]),
                  ])
                );
              }
            } else {
              const ckpts = mv.checkpoints.filter((ck) => !q || `${ck.id} ${ck.title} ${ck.workspace} ${ck.preview}`.toLowerCase().includes(q));
              if (!ckpts.length) {
                pList.append(el("p", { class: "gb-ctx-tip", text: mv.loading ? "读取检查点中…" : "暂无匹配的检查点快照" }));
                return;
              }
              for (const ck of ckpts.slice(0, 25)) {
                const runCk = async (newChat) => {
                  let bodyText = ck.preview || "";
                  if (typeof transport.readCheckpointVaultItem === "function") {
                    try {
                      const res = await transport.readCheckpointVaultItem(ck.id, 6000);
                      if (res?.body) bodyText = res.body;
                    } catch {}
                  }
                  const prompt = buildWebCheckpointInjectPrompt(ck, bodyText);
                  const msg = `已接取检查点「${ck.title || ck.id}」，按回车发送即可`;
                  if (newChat) await injectMemoryInNewChat(prompt, msg);
                  else await fillComposerWithBridgePrompt(prompt, msg);
                };
                const bNew = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "primary", "data-action": "ctx-resume-ckpt-new", text: "🚀 新对话接取" });
                bNew.addEventListener("click", () => runCk(true));
                const bCur = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "ok", text: "⚡ 当前接取" });
                bCur.addEventListener("click", () => runCk(false));
                pList.append(
                  el("div", { class: "gb-mv-card" }, [
                    el("div", { class: "gb-mv-card-head" }, [
                      el("span", { class: "gb-mv-kind", "data-kind": "asset", text: ck.auto ? "🤖 自动" : "📦 手动" }),
                      el("span", { class: "gb-mv-proj", text: String(ck.createdAt || "").slice(0, 16) }),
                      el("div", { class: "gb-mv-actions" }, [bCur, bNew]),
                    ]),
                    el("div", { class: "gb-mv-title", text: ck.title || ck.id }),
                    ck.preview ? el("p", { class: "gb-mv-snippet", text: ck.preview }) : null,
                  ])
                );
              }
            }
          };
          pSearch.addEventListener("input", (ev) => {
            cp.query = ev.target?.value ?? "";
            renderResumeList();
          });
          renderResumeList();
          picker.append(pSearch, pList);
        } else if (cp.mode === "save") {
          picker.append(
            el("div", { class: "gb-ctx-picker-head" }, [
              el("span", { class: "gb-ctx-picker-title", text: "📌 选择要存入的项目记忆库 / 追加目标" }),
              closeP,
            ])
          );
          // 1. 现有项目记忆库快捷选择 + 自定义输入
          const projPills = el("div", { class: "gb-mv-tabs" });
          const projNames = [...new Set([...mv.projects.map((x) => x.name), "global"])];
          for (const pn of projNames.slice(0, 12)) {
            const cnt = mv.projects.find((x) => x.name === pn)?.count;
            const pb = el("button", {
              type: "button",
              class: "gb-mv-tab",
              "data-save-project": pn,
              "data-active": String(cp.saveProject === pn),
              text: cnt ? `${pn} (${cnt})` : pn,
            });
            pb.addEventListener("click", () => {
              cp.saveProject = pn;
              cp.saveTargetId = "";
              renderTop();
            });
            projPills.append(pb);
          }
          picker.append(projPills);

          const customProjRow = el("div", { class: "gb-mv-toolbar" });
          const customProjInput = el("input", {
            type: "text",
            class: "gb-mv-search",
            "data-action": "ctx-save-project-input",
            placeholder: "目标项目库名（可点上方已有库或输入新名称）",
            value: cp.saveProject || "global",
          });
          customProjInput.value = cp.saveProject || "global";
          customProjInput.addEventListener("input", (ev) => {
            cp.saveProject = ev.target?.value ?? "";
            cp.saveTargetId = "";
          });
          customProjRow.append(customProjInput);
          picker.append(customProjRow);

          // 2. 选择类型
          const kindRow = el("div", { class: "gb-mv-tabs" });
          for (const [kv, kl] of [
            ["auto", "✨ 智能分类"],
            ["pin", "📌 置顶规则"],
            ["pitfall", "⚠ 避坑"],
            ["asset", "🎨 资产路径"],
            ["fact", "📝 阶段事实"],
          ]) {
            const kb = el("button", {
              type: "button",
              class: "gb-mv-tab",
              "data-active": String(cp.saveKind === kv),
              text: kl,
            });
            kb.addEventListener("click", () => {
              cp.saveKind = kv;
              renderTop();
            });
            kindRow.append(kb);
          }
          picker.append(kindRow);

          // 3. 选择新建或追加到该项目已有记忆
          const targetProj = String(cp.saveProject || "global").trim() || "global";
          const projMems = mv.memories.filter((x) => x.project === targetProj);
          const targetList = el("div", { class: "gb-ctx-picker-list" });
          const newEntryBtn = el("button", {
            type: "button",
            class: "gb-mv-card",
            "data-selected": String(!cp.saveTargetId),
            style: "cursor:pointer;text-align:left;",
          }, [
            el("div", { class: "gb-mv-title", text: `➕ 在「${targetProj}」库中新建一条记忆` }),
            el("p", { class: "gb-mv-snippet", text: "不覆盖原有条目，提炼本次对话的规则/路径/经验存入该项目库" }),
          ]);
          newEntryBtn.addEventListener("click", () => {
            cp.saveTargetId = "";
            renderTop();
          });
          targetList.append(newEntryBtn);

          for (const rec of projMems.slice(0, 15)) {
            const picked = cp.saveTargetId === rec.id;
            const rCard = el("button", {
              type: "button",
              class: "gb-mv-card",
              "data-selected": String(picked),
              "data-save-target-id": rec.id,
              style: "cursor:pointer;text-align:left;",
            }, [
              el("div", { class: "gb-mv-card-head" }, [
                el("span", { class: "gb-mv-kind", "data-kind": rec.kind, text: (MV_KIND_META[rec.kind] || MV_KIND_META.fact).label }),
                el("span", { class: "gb-mv-proj", text: `更新/追加 · ${rec.id}` }),
              ]),
              el("div", { class: "gb-mv-title", text: rec.title }),
            ]);
            rCard.addEventListener("click", () => {
              cp.saveTargetId = rec.id;
              renderTop();
            });
            targetList.append(rCard);
          }
          picker.append(targetList);

          const targetRec = cp.saveTargetId ? mv.memories.find((x) => x.id === cp.saveTargetId) : null;
          const confirmSaveBtn = el("button", {
            type: "button",
            class: "gb-btn-primary",
            "data-action": "ctx-save-confirm",
            text: targetRec
              ? `⚡ 填入指令：更新「${targetRec.title.slice(0, 18)}」`
              : `⚡ 填入指令：存入「${targetProj}」记忆库`,
          });
          confirmSaveBtn.addEventListener("click", () => {
            const pScope = String(cp.saveProject || "global").trim() || "global";
            const kindHint =
              cp.saveKind === "auto"
                ? "按内容自动选择合适的 kind（置顶规则 pin / 参考图与路径 asset / 踩坑 pitfall / 阶段事实 fact）"
                : `kind="${cp.saveKind}"`;
            const prompt = targetRec
              ? `请提炼当前对话的新结论并融合原记忆，调用 machine_memory_save(memory_id="${targetRec.id}", project_scope="${pScope}", ${kindHint}) 更新已有记忆「${targetRec.title}」（保留原有有效信息，补充最新规则/路径/避坑）。`
              : `请提炼当前对话的核心结论、关键文件路径（填入 refs）或避坑经验，调用 machine_memory_save(project_scope="${pScope}", ${kindHint}) 永久存入「${pScope}」项目记忆库。`;
            cp.mode = null;
            fillComposerWithBridgePrompt(prompt, `已填入存入「${pScope}」的指令，按回车发送即可`);
          });
          picker.append(confirmSaveBtn);
        } else if (cp.mode === "recall") {
          picker.append(
            el("div", { class: "gb-ctx-picker-head" }, [
              el("span", { class: "gb-ctx-picker-title", text: "🔍 选择要拉取的项目记忆库或具体记忆" }),
              closeP,
            ])
          );
          const projTabs = el("div", { class: "gb-mv-tabs" });
          const allB = el("button", {
            type: "button",
            class: "gb-mv-tab",
            "data-active": String(cp.recallProject === "all"),
            text: `全部 (${mv.memories.length})`,
          });
          allB.addEventListener("click", () => {
            cp.recallProject = "all";
            renderTop();
          });
          projTabs.append(allB);
          for (const pr of mv.projects.slice(0, 10)) {
            const pb = el("button", {
              type: "button",
              class: "gb-mv-tab",
              "data-recall-project": pr.name,
              "data-active": String(cp.recallProject === pr.name),
              text: `${pr.name} (${pr.count})`,
            });
            pb.addEventListener("click", () => {
              cp.recallProject = pr.name;
              renderTop();
            });
            projTabs.append(pb);
          }
          picker.append(projTabs);

          if (cp.recallProject && cp.recallProject !== "all") {
            const chosenP = cp.recallProject;
            const pActionRow = el("div", { class: "gb-ctx-btn-row" });
            const bAiRecall = el("button", {
              type: "button",
              class: "gb-mv-mini-btn",
              "data-tone": "primary",
              "data-action": "ctx-recall-project-tool",
              text: `🔍 让 AI 拉取「${chosenP}」整库`,
            });
            bAiRecall.addEventListener("click", () => {
              cp.mode = null;
              fillComposerWithBridgePrompt(
                `请调用 machine_memory_recall(project_scope="${chosenP}", include_pins=True) 检索「${chosenP}」记忆库的全部置顶规则、参考图与避坑记忆；如有返回参考图路径请顺手用 machine_read_image 复看确认。`,
                `已填入拉取「${chosenP}」记忆库指令，按回车发送即可`
              );
            });
            const bDirectPack = el("button", {
              type: "button",
              class: "gb-mv-mini-btn",
              "data-tone": "ok",
              "data-action": "ctx-recall-project-inject",
              text: `⚡ 直接注入「${chosenP}」置顶包`,
            });
            bDirectPack.addEventListener("click", () => {
              const inP = mv.memories.filter((x) => x.project === chosenP);
              const pins = inP.filter((x) => x.kind === "pin");
              const chosen = pins.length ? pins.slice(0, 10) : inP.slice(0, 8);
              cp.mode = null;
              fillComposerWithBridgePrompt(
                buildWebMemoriesInjectPrompt(chosen),
                `已直接注入「${chosenP}」核心记忆（${chosen.length} 条），按回车发送即可`
              );
            });
            pActionRow.append(bDirectPack, bAiRecall);
            picker.append(pActionRow);
          }

          const rSearch = el("input", {
            type: "text",
            class: "gb-mv-search",
            placeholder: "搜索要拉取的记忆标题 / 内容…",
            value: cp.query || "",
          });
          rSearch.value = cp.query || "";
          const rList = el("div", { class: "gb-ctx-picker-list" });
          const renderRecallList = () => {
            rList.replaceChildren();
            const q = String(cp.query || "").trim().toLowerCase();
            const items = mv.memories.filter((rec) => {
              if (cp.recallProject !== "all" && rec.project !== cp.recallProject) return false;
              if (!q) return true;
              return `${rec.title} ${rec.content} ${rec.project}`.toLowerCase().includes(q);
            });
            if (!items.length) {
              rList.append(el("p", { class: "gb-ctx-tip", text: "暂无匹配的记忆条目" }));
              return;
            }
            for (const rec of items.slice(0, 30)) {
              const bInj = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "ok", "data-action": "ctx-recall-item-inject", text: "⚡ 注入" });
              bInj.addEventListener("click", () => {
                cp.mode = null;
                fillComposerWithBridgePrompt(buildWebMemoriesInjectPrompt([rec]), `已注入记忆「${rec.title}」，按回车发送即可`);
              });
              const bNew = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "primary", text: "🚀 新对话" });
              bNew.addEventListener("click", () => {
                cp.mode = null;
                injectMemoryInNewChat(buildWebMemoriesInjectPrompt([rec]), `已在新对话注入记忆「${rec.title}」，按回车发送即可`);
              });
              const bTool = el("button", { type: "button", class: "gb-mv-mini-btn", text: "🔍 AI读", title: "让 AI 调用 machine_memory_recall 并自动看关联参考图" });
              bTool.addEventListener("click", () => {
                cp.mode = null;
                fillComposerWithBridgePrompt(
                  `请调用 machine_memory_recall(project_scope="${rec.project || "global"}", query="${rec.title}") 读取记忆「${rec.title}」；若包含关联参考图请顺手用 machine_read_image 复看。`,
                  `已填入拉取「${rec.title}」指令，按回车发送即可`
                );
              });
              rList.append(
                el("div", { class: "gb-mv-card" }, [
                  el("div", { class: "gb-mv-card-head" }, [
                    el("span", { class: "gb-mv-kind", "data-kind": rec.kind, text: (MV_KIND_META[rec.kind] || MV_KIND_META.fact).label }),
                    el("span", { class: "gb-mv-proj", text: rec.project || "global" }),
                    el("div", { class: "gb-mv-actions" }, [bInj, bNew, bTool]),
                  ]),
                  el("div", { class: "gb-mv-title", text: rec.title }),
                ])
              );
            }
          };
          rSearch.addEventListener("input", (ev) => {
            cp.query = ev.target?.value ?? "";
            renderRecallList();
          });
          renderRecallList();
          picker.append(rSearch, rList);
        }

        actionsChildren.push(picker);
      }

      const actions = el("div", { class: "gb-ctx-actions" }, actionsChildren);

      wrap.append(card, memCard, actions);
      body.append(wrap);
    } else if (isGuide) {
      const wrap = el("div", { class: "gb-wiki-wrap" });
      const tabs = el("div", { class: "gb-wiki-tabs", role: "tablist", "aria-label": "百科分类" });
      for (const c of WIKI_CATEGORIES) {
        const tb = el("button", {
          type: "button",
          class: "gb-wiki-tab",
          "aria-pressed": String(wikiCategory === c.id),
          text: c.label,
        });
        tb.addEventListener("click", () => {
          wikiCategory = c.id;
          renderTop();
        });
        tabs.append(tb);
      }

      const list = el("div", { class: "gb-wiki-list" });
      const items = wikiCategory === "all" ? WIKI_ITEMS : WIKI_ITEMS.filter((it) => it.cat === wikiCategory);
      for (const item of items) {
        const headChildren = [el("span", { class: "gb-wiki-title", text: item.title })];
        if (item.prompt) {
          const fillBtn = el("button", {
            type: "button",
            class: "gb-wiki-fill-btn",
            text: "一键填入",
            title: "自动挂载连接器并将示例口令填入输入框",
          });
          fillBtn.addEventListener("click", () => {
            fillComposerWithBridgePrompt(item.prompt, `已填入「${item.title}」模板，按需修改后回车即可`);
          });
          headChildren.push(fillBtn);
        }
        const cardChildren = [
          el("div", { class: "gb-wiki-item-head" }, headChildren),
          el("p", { class: "gb-wiki-desc", text: item.desc }),
        ];
        if (item.prompt) {
          cardChildren.push(el("p", { class: "gb-wiki-prompt", text: item.prompt }));
        }
        list.append(el("div", { class: "gb-wiki-item" }, cardChildren));
      }

      wrap.append(
        tabs,
        list,
        el("p", {
          class: "gb-ctx-tip",
          text: "提示：点右上角「一键填入」会自动挂载连接器并填进输入框；单轮调用步数有限，长任务中途停下时直接回复「继续」即可。",
        })
      );
      body.append(wrap);
    } else if (isWorkspace) {
      const wrap = el("div", { class: "gb-mv-wrap", "data-section": "workspace-picker" });
      const projects = Array.isArray(dash?.projects) ? dash.projects : [];
      const curDefault = projects.find((p) => p.isDefault) || projects[0] || null;
      const tipCard = el("div", { class: "gb-mv-item", style: "margin-bottom:6px;padding:7px 9px;" }, [
        el("div", {
          class: "gb-ctx-tip",
          text: curDefault
            ? `当前优先工作区：${workspaceDisplayLabel(curDefault)}（${curDefault.path || curDefault.id}）· 仍保留全机访问，可随时查看工作区以外的文件。`
            : "尚未登记工作区。点下方「＋ 添加工作区」添加你常用的项目目录。",
        }),
      ]);
      wrap.append(tipCard);

      const listBox = el("div", { class: "gb-mv-list" });
      if (projects.length === 0) {
        listBox.append(
          el("div", { class: "gb-mv-empty", text: "还没有工作区，点击下方「＋ 添加工作区」开始吧。" })
        );
      } else {
        for (const proj of projects) {
          const disp = workspaceDisplayLabel(proj);
          const isCur = Boolean(proj.isDefault);
          const card = el("div", {
            class: "gb-mv-item",
            "data-workspace-id": proj.id,
            "data-default": String(isCur),
          });
          const head = el("div", { class: "gb-mv-item-head" }, [
            el("span", { class: "gb-mv-title", text: `📁 ${disp}` }),
            proj.id !== disp ? el("span", { class: "gb-mv-proj", text: proj.id }) : null,
            isCur ? el("span", { class: "gb-proj-default", text: "当前优先" }) : null,
          ].filter(Boolean));
          const pathLine = el("div", {
            class: "gb-mv-snippet",
            title: proj.path || proj.id,
            text: proj.path || proj.id,
          });
          const acts = el("div", { class: "gb-mv-acts" });

          const useBtn = el("button", {
            type: "button",
            class: "gb-mv-mini-btn",
            "data-action": "ws-pick-set-current",
            "data-project-id": proj.id,
            "data-tone": isCur ? null : "primary",
            disabled: Boolean(state.settingDefaultProjectId),
            text: isCur ? "✓ 已优先" : "切换优先",
          });
          useBtn.addEventListener("click", async () => {
            if (!isCur) {
              await applyDefaultWorkspace(proj, { closeMenu: true });
            } else {
              state.selectedProjectId = proj.id;
              syncPolicySelection(true);
              showToast(`当前已是优先工作区「${disp}」`, "info");
            }
          });

          const fillBtn = el("button", {
            type: "button",
            class: "gb-mv-mini-btn",
            "data-action": "ws-pick-fill",
            "data-project-id": proj.id,
            title: "切换为优先工作区，并向当前输入框写入工作区开场提示（不自动发送）",
            text: "⚡ 填入",
          });
          fillBtn.addEventListener("click", async () => {
            if (!isCur && canSetDefaultWorkspace(dash)) {
              await applyDefaultWorkspace(proj, { closeMenu: true });
            }
            closeDrawerWithSmoothIsland();
            await fillComposerWithBridgePrompt(
              buildWorkspaceKickoffPrompt(proj),
              `已切换到工作区「${disp}」并填入开场提示，按回车发送即可`
            );
          });

          const newBtn = el("button", {
            type: "button",
            class: "gb-mv-mini-btn",
            "data-tone": "primary",
            "data-action": "ws-pick-new-chat",
            "data-project-id": proj.id,
            title: "类似 Antigravity 在该工作区新建对话（自动填入工作区优先说明，保留全机可见）",
            text: "🚀 新对话",
          });
          newBtn.addEventListener("click", async () => {
            if (!isCur && canSetDefaultWorkspace(dash)) {
              await applyDefaultWorkspace(proj, { closeMenu: true });
            }
            await injectMemoryInNewChat(
              buildWorkspaceKickoffPrompt(proj),
              `已在工作区「${disp}」新建对话（全机仍可见），按回车发送即可`
            );
          });

          acts.append(useBtn, fillBtn, newBtn);
          if (typeof transport.revealPath === "function" && dash?.capabilities?.pathReveal && proj.path) {
            const openBtn = el("button", {
              type: "button",
              class: "gb-mv-mini-btn",
              "data-action": "ws-pick-open-dir",
              title: `在资源管理器中打开 ${proj.path}`,
              text: "📂",
            });
            openBtn.addEventListener("click", async () => {
              try {
                await transport.revealPath(proj.path, proj.id);
              } catch (err) {
                showToast(err?.message || "打开目录失败", "error");
              }
            });
            acts.append(openBtn);
          }

          card.append(head, pathLine, acts);
          listBox.append(card);
        }
      }
      wrap.append(listBox);

      const foot = el("div", { class: "gb-mv-toolbar", style: "margin-top:6px;justify-content:space-between;" });
      foot.append(el("span", { class: "gb-ctx-tip", text: "选中后优先该工作区，全机依然可见" }));
      if (canAddWorkspace(dash)) {
        const addWsBtn = el("button", {
          type: "button",
          class: "gb-mv-mini-btn",
          "data-tone": "primary",
          "data-action": "ws-pick-add",
          text: "＋ 添加工作区",
        });
        addWsBtn.addEventListener("click", () => openWorkspaceAddForm());
        foot.append(addWsBtn);
      }
      wrap.append(foot);
      body.append(wrap);
    } else if (isSubagent) {
      const sq = state.subagentQueue;
      const counts = sq.counts || {};
      const tasks = Array.isArray(sq.tasks) ? sq.tasks : [];
      const cfg = sq.settings || { orchestratorEnabled: false, delegateBrowser: true, delegateHeavy: true };
      const wrap = el("div", { class: "gb-mv-wrap", "data-section": "subagent-queue" });

      if (typeof transport.setSubagentSettings === "function") {
        const modeBtn = el("button", {
          type: "button",
          class: "gb-mv-mini-btn",
          "data-tone": cfg.orchestratorEnabled ? "primary" : null,
          "data-action": "sa-toggle-orchestrator",
          text: cfg.orchestratorEnabled ? "🧭 主代理模式：开" : "🧭 主代理模式：关",
        });
        modeBtn.addEventListener("click", () =>
          updateSubagentOrchestrator({ orchestratorEnabled: !cfg.orchestratorEnabled })
        );
        const brBtn = el("button", {
          type: "button",
          class: "gb-mv-mini-btn",
          "data-tone": cfg.orchestratorEnabled && cfg.delegateBrowser ? "primary" : null,
          "data-action": "sa-toggle-browser",
          disabled: !cfg.orchestratorEnabled,
          text: cfg.delegateBrowser ? "🌐 浏览器派 Helium" : "🌐 浏览器自己做",
        });
        brBtn.addEventListener("click", () =>
          updateSubagentOrchestrator({ delegateBrowser: !cfg.delegateBrowser })
        );
        const hvBtn = el("button", {
          type: "button",
          class: "gb-mv-mini-btn",
          "data-tone": cfg.orchestratorEnabled && cfg.delegateHeavy ? "primary" : null,
          "data-action": "sa-toggle-heavy",
          disabled: !cfg.orchestratorEnabled,
          text: cfg.delegateHeavy ? "⚙ 重活派 Helium" : "⚙ 重活自己做",
        });
        hvBtn.addEventListener("click", () =>
          updateSubagentOrchestrator({ delegateHeavy: !cfg.delegateHeavy })
        );
        wrap.append(
          el("div", { class: "gb-mv-item", style: "margin-bottom:6px;padding:7px 9px;" }, [
            el("div", { class: "gb-mv-acts", style: "margin-top:0;flex-wrap:wrap;gap:5px;" }, [modeBtn, brBtn, hvBtn]),
            el("div", {
              class: "gb-ctx-tip",
              style: "margin-top:5px;",
              text: cfg.orchestratorEnabled
                ? "开启后 Neon 会在工具调用时收到路由指令，遇到对应任务自觉调 subagent_dispatch 派给 Helium；执行子代理自带防套娃保护。"
                : "平时单窗建议关闭；双开 Neon + Helium 时打开，让主代理自觉把执行任务派给 Helium。",
            }),
          ])
        );
      }

      wrap.append(
        el("div", { class: "gb-mv-item", style: "margin-bottom:6px;padding:7px 9px;" }, [
          el("div", {
            class: "gb-ctx-tip",
            text: `Neon 规划 ↔ Helium 执行 · 待接单 ${counts.pending || 0} · 执行中 ${counts.running || 0} · 待验收 ${(counts.done || 0) + (counts.failed || 0)} · 由你手动按 Enter 发送`,
          }),
        ])
      );

      if (sq.adding) {
        const titleInput = el("input", { type: "text", class: "gb-mv-search", placeholder: "子任务标题（例：修复登录页按钮）" });
        const instInput = el("textarea", { class: "gb-mv-search", rows: "3", style: "margin-top:5px;resize:vertical;", placeholder: "具体执行要求、目标文件与验收标准…" });
        const submitBtn = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "primary", text: "加入队列" });
        submitBtn.addEventListener("click", async () => {
          const title = titleInput.value.trim();
          const instructions = instInput.value.trim();
          if (!title || !instructions) {
            showToast("请填写任务标题和执行说明", "error");
            return;
          }
          const curWs = (dash?.projects || []).find((p) => p.isDefault) || (dash?.projects || [])[0] || null;
          try {
            await transport.enqueueSubagentTask({
              title,
              instructions,
              targetModel: "helium",
              fromModel: "neon",
              workspace: curWs?.id || "",
              workspacePath: curWs?.path || "",
            });
            state.subagentQueue = { ...state.subagentQueue, adding: false };
            showToast("已加入子代理队列，切到 Helium 窗口点「⚡ 填入」即可", "ok");
            refreshSubagentQueue();
          } catch (err) {
            showToast(`派单失败：${err?.message || err}`, "error");
          }
        });
        const cancelBtn = el("button", { type: "button", class: "gb-mv-mini-btn", text: "取消" });
        cancelBtn.addEventListener("click", () => {
          state.subagentQueue = { ...state.subagentQueue, adding: false };
          renderTop();
        });
        wrap.append(
          el("div", { class: "gb-mv-item", style: "margin-bottom:6px;padding:8px;" }, [
            titleInput,
            instInput,
            el("div", { class: "gb-mv-acts", style: "margin-top:6px;" }, [submitBtn, cancelBtn]),
          ])
        );
      }

      const listBox = el("div", { class: "gb-mv-list" });
      if (tasks.length === 0) {
        listBox.append(el("div", { class: "gb-mv-empty", text: "队列为空。在 Neon 对话里说「派给 Helium 执行」，或点下方「＋ 手动派单」。" }));
      } else {
        for (const task of tasks.slice(0, 8)) {
          const st = String(task.status || "pending");
          const tm = String(task.targetModel || "helium").toUpperCase();
          const fm = String(task.fromModel || "neon").toUpperCase();
          const stLabel = st === "pending" ? `待 ${tm} 接单` : st === "running" ? `${tm} 执行中` : st === "done" ? "已完成·待验收" : st === "failed" ? "失败/受阻" : st;
          const card = el("div", { class: "gb-mv-item", "data-subagent-id": task.id });
          card.append(
            el("div", { class: "gb-mv-item-head" }, [
              el("span", { class: "gb-mv-title", text: `${task.id} · ${task.title}` }),
              el("span", { class: "gb-mv-proj", text: stLabel }),
            ]),
            el("div", { class: "gb-mv-snippet", text: String(task.summary || task.instructions || "").slice(0, 120) })
          );
          const acts = el("div", { class: "gb-mv-acts" });
          if (st === "pending" || st === "running") {
            const fillBtn = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "primary", "data-action": "sa-fill-worker", text: `⚡ 填入 ${tm}` });
            fillBtn.addEventListener("click", async () => {
              if (typeof transport.claimSubagentTask === "function") {
                await transport.claimSubagentTask(task.id).catch(() => {});
              }
              closeDrawerWithSmoothIsland();
              const sw = await ensureGeminiTaskModeOnNewChat();
              const tip = sw.switched
                ? `已切到 Task 模式并填入 ${tm} 子任务草稿，按 Enter 启动`
                : `已填入 ${tm} 子任务草稿，按 Enter 启动`;
              await fillComposerWithBridgePrompt(buildSubagentWorkerPrompt(task), tip);
              refreshSubagentQueue();
            });
            const newBtn = el("button", { type: "button", class: "gb-mv-mini-btn", "data-action": "sa-new-chat", text: "🚀 新对话派发" });
            newBtn.addEventListener("click", async () => {
              if (typeof transport.claimSubagentTask === "function") {
                await transport.claimSubagentTask(task.id).catch(() => {});
              }
              await injectMemoryInNewChat(
                buildSubagentWorkerPrompt(task),
                `已在新对话切至 Task 模式并填入 ${tm} 子任务，按 Enter 启动`,
                { switchTaskMode: true }
              );
              refreshSubagentQueue();
            });
            acts.append(fillBtn, newBtn);
          } else {
            const revBtn = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "primary", "data-action": "sa-review", text: `✅ 交回 ${fm} 验收` });
            revBtn.addEventListener("click", async () => {
              closeDrawerWithSmoothIsland();
              await fillComposerWithBridgePrompt(buildSubagentReviewPrompt(task), `已填入 ${fm} 验收草稿，按 Enter 验收`);
            });
            acts.append(revBtn);
          }
          if (typeof transport.deleteSubagentTask === "function") {
            const delBtn = el("button", { type: "button", class: "gb-mv-mini-btn", text: "删除" });
            delBtn.addEventListener("click", async () => {
              await transport.deleteSubagentTask(task.id).catch(() => {});
              refreshSubagentQueue();
            });
            acts.append(delBtn);
          }
          card.append(acts);
          listBox.append(card);
        }
      }
      wrap.append(listBox);

      const foot = el("div", { class: "gb-mv-toolbar", style: "margin-top:6px;justify-content:space-between;" });
      if (typeof transport.enqueueSubagentTask === "function") {
        const addBtn = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "primary", "data-action": "sa-add", text: "＋ 手动派单" });
        addBtn.addEventListener("click", () => {
          state.subagentQueue = { ...state.subagentQueue, adding: !state.subagentQueue.adding };
          renderTop();
        });
        foot.append(addBtn);
      }
      const finN = (counts.done || 0) + (counts.failed || 0) + (counts.cancelled || 0);
      if (finN > 0 && typeof transport.clearDoneSubagentTasks === "function") {
        const clrBtn = el("button", { type: "button", class: "gb-mv-mini-btn", text: "🧹 清理已完成" });
        clrBtn.addEventListener("click", async () => {
          await transport.clearDoneSubagentTasks().catch(() => {});
          refreshSubagentQueue();
        });
        foot.append(clrBtn);
      }
      wrap.append(foot);
      body.append(wrap);
    } else if (isMemory) {
      const mv = state.memoryVault;
      const wrap = el("div", { class: "gb-mv-wrap" });

      if (mv.editing) {
        const ed = mv.editing;
        const form = el("div", { class: "gb-mv-form" });
        form.append(
          el("div", { class: "gb-mem-head" }, [
            el("span", { class: "gb-mem-title", text: ed.isNew ? "✨ 新建长期记忆" : "✏ 编辑记忆" }),
            el("span", { class: "gb-mv-proj", text: ed.id || "" }),
          ])
        );

        const titleInput = el("input", {
          type: "text",
          class: "gb-mv-search",
          "data-action": "mv-edit-title",
          placeholder: "记忆标题（必填，如：项目构建与测试规范）",
          value: ed.title || "",
        });
        titleInput.value = ed.title || "";
        titleInput.addEventListener("input", (ev) => {
          ed.title = ev.target?.value ?? "";
        });

        const metaRow = el("div", { class: "gb-mv-toolbar" });
        const projInput = el("input", {
          type: "text",
          class: "gb-mv-search",
          "data-action": "mv-edit-project",
          placeholder: "所属项目（留空为 global）",
          value: ed.project || "global",
        });
        projInput.value = ed.project || "global";
        projInput.addEventListener("input", (ev) => {
          ed.project = ev.target?.value ?? "";
        });

        const kindSel = el("select", { class: "gb-mv-select", "data-action": "mv-edit-kind" });
        for (const [k, meta] of Object.entries(MV_KIND_META)) {
          const opt = el("option", { value: k, text: meta.label });
          if (k === (ed.kind || "pin")) opt.selected = true;
          kindSel.append(opt);
        }
        kindSel.value = ed.kind || "pin";
        kindSel.addEventListener("change", (ev) => {
          ed.kind = ev.target?.value || "pin";
        });
        metaRow.append(projInput, kindSel);

        const tagsInput = el("input", {
          type: "text",
          class: "gb-mv-search",
          "data-action": "mv-edit-tags",
          placeholder: "标签（逗号分隔，可选）",
          value: ed.tags || "",
        });
        tagsInput.value = ed.tags || "";
        tagsInput.addEventListener("input", (ev) => {
          ed.tags = ev.target?.value ?? "";
        });

        const contentArea = el("textarea", {
          class: "gb-mv-textarea",
          "data-action": "mv-edit-content",
          placeholder: "输入记忆正文（规则、路径、踩坑经验、参考图说明等）…",
        });
        contentArea.value = ed.content || "";
        contentArea.addEventListener("input", (ev) => {
          ed.content = ev.target?.value ?? "";
        });

        const btnRow = el("div", { class: "gb-mv-toolbar" });
        const saveBtn = el("button", {
          type: "button",
          class: "gb-mv-mini-btn",
          "data-tone": "primary",
          "data-action": "mv-save-submit",
          disabled: mv.saving,
          text: mv.saving ? "保存中…" : "💾 保存记忆",
        });
        saveBtn.addEventListener("click", async () => {
          if (mv.saving || typeof transport.saveMemoryVaultItem !== "function") return;
          if (!String(ed.title || "").trim() || !String(ed.content || "").trim()) {
            showToast("请填写记忆标题和正文", "error");
            return;
          }
          mv.saving = true;
          renderTop();
          try {
            await transport.saveMemoryVaultItem({
              id: ed.isNew ? "" : ed.id || "",
              title: ed.title,
              content: ed.content,
              kind: ed.kind || "pin",
              project: ed.project || "global",
              tags: ed.tags || "",
              refs: Array.isArray(ed.refs) ? ed.refs : [],
            });
            mv.editing = null;
            showToast("记忆已保存到本机记忆库", "ok");
            await loadMemoryVault(true);
            refreshAll(false, true);
          } catch (err) {
            showToast(err?.message || "保存记忆失败", "error");
          } finally {
            mv.saving = false;
            if (!destroyed) renderTop();
          }
        });

        const cancelBtn = el("button", {
          type: "button",
          class: "gb-mv-mini-btn",
          text: "取消",
        });
        cancelBtn.addEventListener("click", () => {
          mv.editing = null;
          renderTop();
        });
        btnRow.append(saveBtn, cancelBtn);
        form.append(titleInput, metaRow, tagsInput, contentArea, btnRow);
        wrap.append(form);
      } else {
        // 顶栏：实时搜索 + 新建 + 刷新
        const toolbar = el("div", { class: "gb-mv-toolbar" });
        const searchInput = el("input", {
          type: "text",
          class: "gb-mv-search",
          "data-action": "mv-search-input",
          placeholder: "搜索标题 / 项目 / 关键词…",
          value: mv.query || "",
        });
        searchInput.value = mv.query || "";

        const newBtn = el("button", {
          type: "button",
          class: "gb-mv-mini-btn",
          "data-tone": "primary",
          "data-action": "mv-new-btn",
          text: "+ 新建",
        });
        newBtn.addEventListener("click", () => {
          mv.editing = {
            isNew: true,
            id: "",
            title: "",
            content: "",
            kind: "pin",
            project: mv.project !== "all" ? mv.project : state.selectedProjectId || "global",
            tags: "",
            refs: [],
          };
          renderTop();
        });

        const reloadBtn = el("button", {
          type: "button",
          class: "gb-mv-mini-btn",
          "data-action": "mv-refresh-btn",
          title: "重新读取本机记忆库",
          text: mv.loading ? "…" : "↻",
        });
        reloadBtn.addEventListener("click", () => loadMemoryVault(true));
        toolbar.append(searchInput, newBtn, reloadBtn);
        wrap.append(toolbar);

        // 3 个主视图标签
        const tabsRow = el("div", { class: "gb-mv-tabs" });
        const mainTabs = [
          { id: "memories", label: `📌 记忆 (${mv.memories.length})` },
          { id: "checkpoints", label: `📦 快照 (${mv.checkpoints.length})` },
          { id: "projects", label: `📂 项目包 (${mv.projects.length})` },
        ];
        for (const t of mainTabs) {
          const tb = el("button", {
            type: "button",
            class: "gb-mv-tab",
            "data-mv-tab": t.id,
            "data-active": String(mv.tab === t.id),
            text: t.label,
          });
          tb.addEventListener("click", () => {
            mv.tab = t.id;
            renderTop();
          });
          tabsRow.append(tb);
        }
        wrap.append(tabsRow);

        // 记忆页签下的类型筛选 + 项目下拉
        if (mv.tab === "memories") {
          const filtersRow = el("div", { class: "gb-mv-filters" });
          const kindChoices = [
            { id: "all", label: "全部" },
            { id: "pin", label: "置顶" },
            { id: "pitfall", label: "避坑" },
            { id: "asset", label: "资产" },
            { id: "fact", label: "事实" },
          ];
          for (const kc of kindChoices) {
            const kb = el("button", {
              type: "button",
              class: "gb-mv-tab",
              "data-active": String(mv.kind === kc.id),
              text: kc.label,
            });
            kb.addEventListener("click", () => {
              mv.kind = kc.id;
              renderTop();
            });
            filtersRow.append(kb);
          }

          if (mv.projects.length > 0) {
            const projSel = el("select", { class: "gb-mv-select", "data-action": "mv-project-select" });
            const allOpt = el("option", { value: "all", text: "全部项目" });
            if (mv.project === "all") allOpt.selected = true;
            projSel.append(allOpt);
            for (const pr of mv.projects) {
              const o = el("option", { value: pr.name, text: `${pr.name} (${pr.count})` });
              if (mv.project === pr.name) o.selected = true;
              projSel.append(o);
            }
            projSel.value = mv.project || "all";
            projSel.addEventListener("change", (ev) => {
              mv.project = ev.target?.value || "all";
              renderTop();
            });
            filtersRow.append(projSel);
          }
          wrap.append(filtersRow);
        }

        // 多选批量注入栏
        if (mv.tab === "memories" && mv.selectedIds.size > 0) {
          const batchBar = el("div", { class: "gb-mv-batch" });
          batchBar.append(el("span", { text: `已勾选 ${mv.selectedIds.size} 条记忆` }));
          const getSelectedRecs = () => mv.memories.filter((m) => mv.selectedIds.has(m.id));
          const bInjectCur = el("button", {
            type: "button",
            class: "gb-mv-mini-btn",
            "data-tone": "ok",
            "data-action": "mv-batch-inject",
            text: "⚡ 合并注入",
          });
          bInjectCur.addEventListener("click", () => {
            const picked = getSelectedRecs();
            if (!picked.length) return;
            fillComposerWithBridgePrompt(
              buildWebMemoriesInjectPrompt(picked),
              `已合并注入 ${picked.length} 条记忆，按回车发送即可`
            );
          });
          const bInjectNew = el("button", {
            type: "button",
            class: "gb-mv-mini-btn",
            "data-tone": "primary",
            "data-action": "mv-batch-inject-new",
            text: "🚀 新对话注入",
          });
          bInjectNew.addEventListener("click", () => {
            const picked = getSelectedRecs();
            if (!picked.length) return;
            injectMemoryInNewChat(
              buildWebMemoriesInjectPrompt(picked),
              `已在新对话注入 ${picked.length} 条记忆，按回车发送即可`
            );
          });
          const bClear = el("button", {
            type: "button",
            class: "gb-mv-mini-btn",
            text: "清空",
          });
          bClear.addEventListener("click", () => {
            mv.selectedIds.clear();
            renderTop();
          });
          batchBar.append(el("div", { class: "gb-mv-actions" }, [bInjectCur, bInjectNew, bClear]));
          wrap.append(batchBar);
        }

        const listBox = el("div", { class: "gb-mv-list" });
        const populateList = () => {
          listBox.replaceChildren();
          const q = String(mv.query || "").trim().toLowerCase();

          if (mv.loading && !mv.loaded) {
            listBox.append(el("p", { class: "gb-ctx-tip", text: "正在读取本机记忆库…" }));
            return;
          }
          if (mv.error) {
            listBox.append(el("p", { class: "gb-ctx-tip", text: mv.error }));
            return;
          }

          if (mv.tab === "checkpoints") {
            const ckpts = mv.checkpoints.filter((ck) => {
              if (!q) return true;
              return `${ck.id} ${ck.title} ${ck.workspace} ${ck.preview}`.toLowerCase().includes(q);
            });
            if (!ckpts.length) {
              listBox.append(el("p", { class: "gb-ctx-tip", text: "暂无匹配的检查点快照" }));
              return;
            }
            for (const ck of ckpts.slice(0, 40)) {
              const card = el("div", { class: "gb-mv-card" });
              const runCkptInject = async (newChat) => {
                let bodyText = ck.preview || "";
                if (typeof transport.readCheckpointVaultItem === "function") {
                  try {
                    const res = await transport.readCheckpointVaultItem(ck.id, 6000);
                    if (res?.body) bodyText = res.body;
                  } catch {}
                }
                const prompt = buildWebCheckpointInjectPrompt(ck, bodyText);
                const msg = `已注入快照「${ck.title || ck.id}」，按回车发送即可`;
                if (newChat) await injectMemoryInNewChat(prompt, msg);
                else await fillComposerWithBridgePrompt(prompt, msg);
              };

              const injectBtn = el("button", {
                type: "button",
                class: "gb-mv-mini-btn",
                "data-tone": "ok",
                "data-action": "mv-ckpt-inject",
                text: "⚡ 注入",
              });
              injectBtn.addEventListener("click", () => runCkptInject(false));

              const newBtn2 = el("button", {
                type: "button",
                class: "gb-mv-mini-btn",
                "data-tone": "primary",
                "data-action": "mv-ckpt-inject-new",
                text: "🚀 新对话",
              });
              newBtn2.addEventListener("click", () => runCkptInject(true));

              const delBtn = el("button", {
                type: "button",
                class: "gb-mv-mini-btn",
                "data-tone": "danger",
                text: "删",
                title: "删除此检查点快照",
              });
              delBtn.addEventListener("click", async () => {
                if (typeof transport.deleteCheckpointVaultItem !== "function") return;
                try {
                  await transport.deleteCheckpointVaultItem(ck.id);
                  showToast("已删除检查点快照", "ok");
                  await loadMemoryVault(true);
                } catch (err) {
                  showToast(err?.message || "删除失败", "error");
                }
              });

              card.append(
                el("div", { class: "gb-mv-card-head" }, [
                  el("span", { class: "gb-mv-kind", "data-kind": "asset", text: ck.auto ? "🤖 自动" : "📦 手动" }),
                  el("span", { class: "gb-mv-proj", text: String(ck.createdAt || "").slice(0, 16) }),
                  el("div", { class: "gb-mv-actions" }, [injectBtn, newBtn2, delBtn]),
                ]),
                el("div", { class: "gb-mv-title", text: ck.title || ck.id }),
                ck.preview ? el("p", { class: "gb-mv-snippet", text: ck.preview }) : null
              );
              listBox.append(card);
            }
            return;
          }

          if (mv.tab === "projects") {
            const projs = mv.projects.filter((pr) => !q || String(pr.name || "").toLowerCase().includes(q));
            if (!projs.length) {
              listBox.append(el("p", { class: "gb-ctx-tip", text: "暂无项目记忆分组" }));
              return;
            }
            for (const pr of projs) {
              const card = el("div", { class: "gb-mv-card" });
              const runPack = (newChat) => {
                const allInProj = mv.memories.filter((m) => m.project === pr.name);
                const pins = allInProj.filter((m) => m.kind === "pin");
                const extras = allInProj.filter((m) => m.kind !== "pin").slice(0, 3);
                const picked = pins.length ? [...pins.slice(0, 8), ...extras].slice(0, 10) : allInProj.slice(0, 8);
                const prompt = buildWebMemoriesInjectPrompt(picked);
                const msg = `已注入「${pr.name}」核心记忆包（${picked.length} 条），按回车发送即可`;
                if (newChat) injectMemoryInNewChat(prompt, msg);
                else fillComposerWithBridgePrompt(prompt, msg);
              };
              const curBtn = el("button", {
                type: "button",
                class: "gb-mv-mini-btn",
                "data-tone": "ok",
                text: "⚡ 注入置顶包",
              });
              curBtn.addEventListener("click", () => runPack(false));
              const newBtn3 = el("button", {
                type: "button",
                class: "gb-mv-mini-btn",
                "data-tone": "primary",
                text: "🚀 新对话注入",
              });
              newBtn3.addEventListener("click", () => runPack(true));

              card.append(
                el("div", { class: "gb-mv-card-head" }, [
                  el("span", { class: "gb-mv-title", text: `📂 ${pr.name}` }),
                  el("span", { class: "gb-mv-proj", text: `${pr.count} 条记忆` }),
                  el("div", { class: "gb-mv-actions" }, [curBtn, newBtn3]),
                ])
              );
              listBox.append(card);
            }
            return;
          }

          // 默认：记忆卡片列表
          const items = mv.memories.filter((rec) => {
            if (mv.kind !== "all" && rec.kind !== mv.kind) return false;
            if (mv.project !== "all" && rec.project !== mv.project) return false;
            if (!q) return true;
            const hay = `${rec.title} ${rec.content} ${rec.project} ${(rec.tags || []).join(" ")}`.toLowerCase();
            return hay.includes(q);
          });
          if (!items.length) {
            listBox.append(el("p", { class: "gb-ctx-tip", text: "没有匹配的记忆条目，点右上角「+ 新建」可手动添加" }));
            return;
          }
          for (const rec of items.slice(0, 60)) {
            const isSel = mv.selectedIds.has(rec.id);
            const meta = MV_KIND_META[rec.kind] || MV_KIND_META.fact;
            const card = el("div", { class: "gb-mv-card", "data-selected": String(isSel) });

            const chk = el("input", { type: "checkbox", class: "gb-mv-chk", "data-action": "mv-select-item" });
            chk.checked = isSel;
            chk.addEventListener("change", () => {
              if (chk.checked) mv.selectedIds.add(rec.id);
              else mv.selectedIds.delete(rec.id);
              renderTop();
            });

            const injBtn = el("button", {
              type: "button",
              class: "gb-mv-mini-btn",
              "data-tone": "ok",
              "data-action": "mv-inject-item",
              text: "⚡ 注入",
            });
            injBtn.addEventListener("click", () => {
              fillComposerWithBridgePrompt(
                buildWebMemoriesInjectPrompt([rec]),
                `已注入记忆「${rec.title}」，按回车发送即可`
              );
            });

            const newBtn4 = el("button", {
              type: "button",
              class: "gb-mv-mini-btn",
              "data-tone": "primary",
              "data-action": "mv-inject-new",
              text: "🚀 新对话",
            });
            newBtn4.addEventListener("click", () => {
              injectMemoryInNewChat(
                buildWebMemoriesInjectPrompt([rec]),
                `已在新对话注入记忆「${rec.title}」，按回车发送即可`
              );
            });

            const editBtn = el("button", {
              type: "button",
              class: "gb-mv-mini-btn",
              "data-action": "mv-edit-item",
              text: "编",
              title: "编辑这条记忆",
            });
            editBtn.addEventListener("click", () => {
              mv.editing = {
                isNew: false,
                id: rec.id,
                title: rec.title,
                content: rec.content,
                kind: rec.kind || "fact",
                project: rec.project || "global",
                tags: Array.isArray(rec.tags) ? rec.tags.join(", ") : "",
                refs: Array.isArray(rec.refs) ? [...rec.refs] : [],
              };
              renderTop();
            });

            const delBtn2 = el("button", {
              type: "button",
              class: "gb-mv-mini-btn",
              "data-tone": "danger",
              "data-action": "mv-delete-item",
              text: "删",
              title: "删除这条记忆",
            });
            delBtn2.addEventListener("click", async () => {
              if (typeof transport.deleteMemoryVaultItem !== "function") return;
              try {
                await transport.deleteMemoryVaultItem(rec.id);
                mv.selectedIds.delete(rec.id);
                showToast(`已删除记忆「${rec.title}」`, "ok");
                await loadMemoryVault(true);
                refreshAll(false, true);
              } catch (err) {
                showToast(err?.message || "删除记忆失败", "error");
              }
            });

            card.append(
              el("div", { class: "gb-mv-card-head" }, [
                chk,
                el("span", { class: "gb-mv-kind", "data-kind": meta.kind, text: meta.label }),
                el("span", { class: "gb-mv-proj", text: rec.project || "global", title: rec.project || "global" }),
                el("div", { class: "gb-mv-actions" }, [injBtn, newBtn4, editBtn, delBtn2]),
              ]),
              el("div", { class: "gb-mv-title", text: rec.title }),
              el("p", { class: "gb-mv-snippet", text: String(rec.content || "").replace(/\s+/g, " ").trim() })
            );
            listBox.append(card);
          }
        };

        // 输入搜索词时只原地刷新列表节点，绝不销毁输入框导致失焦或打断中文输入法
        searchInput.addEventListener("input", (ev) => {
          mv.query = ev.target?.value ?? "";
          populateList();
        });

        populateList();
        wrap.append(listBox);

        const tipRow = el("div", { class: "gb-mv-toolbar" }, [
          el("span", { class: "gb-ctx-tip", text: "勾选可合并多条；点「🚀 新对话」自动开新窗并贴入" }),
        ]);
        wrap.append(tipRow);
      }

      body.append(wrap);
    } else if (isNotes) {
      const notes = Array.isArray(dash.ownerNotes) ? dash.ownerNotes : [];
      const connections = Array.isArray(dash.connections) ? dash.connections : [];
      const mode = state.noteMode === "steer" ? "steer" : "note";
      const submitting = state.noteSubmitting;

      const wrap = el("div", { class: "gb-notes-wrap" });

      const modeNoteBtn = el("button", {
        type: "button",
        class: "gb-notes-seg-btn",
        "data-mode": "note",
        "aria-pressed": String(mode === "note"),
        disabled: submitting,
        text: "普通补充",
      });
      const modeSteerBtn = el("button", {
        type: "button",
        class: "gb-notes-seg-btn",
        "data-mode": "steer",
        "aria-pressed": String(mode === "steer"),
        disabled: submitting,
        text: "转向打断",
      });
      modeNoteBtn.addEventListener("click", () => {
        state.noteMode = "note";
        renderTop();
      });
      modeSteerBtn.addEventListener("click", () => {
        state.noteMode = "steer";
        renderTop();
      });

      const curPath = location.pathname || "/";
      const curSess = currentChatSession(dash);
      const canScopeSession = Boolean(!isHomeUrlPath(curPath) && curSess);
      const effectiveScope = canScopeSession && state.noteScope !== "global" ? "session" : "global";

      const scopeSeg = canScopeSession
        ? (() => {
            const sessBtn = el("button", {
              type: "button",
              class: "gb-notes-seg-btn",
              "data-scope": "session",
              "aria-pressed": String(effectiveScope === "session"),
              disabled: submitting,
              text: "本会话",
            });
            const globalBtn = el("button", {
              type: "button",
              class: "gb-notes-seg-btn",
              "data-scope": "global",
              "aria-pressed": String(effectiveScope === "global"),
              disabled: submitting,
              text: "全部会话",
            });
            sessBtn.addEventListener("click", () => {
              state.noteScope = "session";
              renderTop();
            });
            globalBtn.addEventListener("click", () => {
              state.noteScope = "global";
              renderTop();
            });
            return el("div", { class: "gb-notes-seg", role: "group", "aria-label": "投递范围" }, [sessBtn, globalBtn]);
          })()
        : null;

      const visibleNotes = notes.filter((n) => {
        if (n.scope === "session" && n.sessionPath && !isHomeUrlPath(curPath)) {
          return n.sessionPath === curPath;
        }
        return true;
      });
      const queuedCount = visibleNotes.filter((n) => n.status === "queued").length;
      wrap.append(
        el("div", { class: "gb-notes-bar" }, [
          el("div", { class: "gb-notes-seg", role: "group", "aria-label": "插话类型" }, [modeNoteBtn, modeSteerBtn]),
          scopeSeg,
          queuedCount > 0 ? el("span", { class: "gb-chip", "data-tone": "cobalt", text: `排队中 ${queuedCount}` }) : null,
        ]),
        el("p", {
          class: "gb-notes-hint",
          "data-mode": mode,
          text:
            mode === "steer"
              ? "会在写入或命令启动前拦下操作，直接返回你的原话让 Gemini 转向。"
              : "随下一次工具结果送达一次，不中断当前执行；排队超 30 分钟自动过期。",
        })
      );

      if (connections.length > 1) {
        const sel = el("select", {
          class: "gb-notes-select",
          "aria-label": "目标连接",
          disabled: submitting,
        });
        sel.append(el("option", { value: "*", text: "全部连接" }));
        for (const c of connections) {
          sel.append(el("option", { value: c.id, text: c.label || c.id }));
        }
        sel.value = connections.some((c) => c.id === state.noteCid) ? state.noteCid : "*";
        sel.addEventListener("change", () => {
          state.noteCid = sel.value || "*";
        });
        wrap.append(sel);
      }

      const sendBtn = el("button", {
        type: "button",
        class: mode === "steer" ? "gb-btn-danger" : "gb-btn-primary",
        "data-action": "gb-note-send",
        disabled: submitting || !state.noteDraft.trim(),
        text: submitting ? "发送中…" : mode === "steer" ? "发送转向" : "发送补充",
      });
      const textarea = el("textarea", {
        class: "gb-notes-textarea",
        rows: "2",
        "data-gb-note-input": "1",
        disabled: submitting,
        placeholder:
          mode === "steer"
            ? "输入转向指令（Enter 发送，Shift+Enter 换行）"
            : "输入补充说明（Enter 发送，Shift+Enter 换行）",
        "aria-label": "中途插话内容",
      });
      textarea.value = state.noteDraft;
      textarea.addEventListener("input", () => {
        state.noteDraft = textarea.value;
        sendBtn.disabled = submitting || !textarea.value.trim();
      });
      textarea.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
          ev.preventDefault();
          if (!submitting && textarea.value.trim()) submitEnqueueNote();
        }
      });
      sendBtn.addEventListener("click", () => submitEnqueueNote());

      wrap.append(
        el("div", { class: "gb-notes-composer" }, [
          textarea,
          el("div", { class: "gb-notes-actions" }, [sendBtn]),
        ])
      );

      if (visibleNotes.length === 0) {
        wrap.append(el("div", { class: "gb-empty", text: "暂无插话记录。" }));
      } else {
        const list = el("div", { class: "gb-notes-list", "aria-label": "最近插话记录" });
        const connMap = new Map(connections.map((c) => [c.id, c.label || c.id]));
        for (const note of visibleNotes.slice(0, 10)) {
          const stMeta = OWNER_NOTE_STATUS_META[note.status] ?? { label: note.status, tone: "neutral" };
          const isSteer = note.mode === "steer";
          const sender = String(note.from ?? "").trim();
          const isAgentSender = Boolean(sender && sender.toLowerCase() !== "owner");
          const cancelling = state.cancellingNoteIds.has(note.id);
          const tagChildren = [
            el("span", {
              class: "gb-chip",
              "data-tone": isSteer ? "danger" : "neutral",
              text: isSteer ? "转向" : "补充",
            }),
            el("span", { class: "gb-chip", "data-tone": stMeta.tone, text: stMeta.label }),
          ];
          if (note.scope === "global") {
            tagChildren.push(el("span", { class: "gb-chip", "data-tone": "neutral", text: "广播" }));
          } else if (note.scope === "session") {
            tagChildren.push(el("span", { class: "gb-chip", "data-tone": "neutral", text: "本会话" }));
          }
          if (isAgentSender) {
            tagChildren.push(
              el("span", {
                class: "gb-chip",
                "data-tone": "cobalt",
                "data-sender": sender,
                text: `来自 ${sender}`,
              })
            );
          }
          const row = el(
            "div",
            {
              class: "gb-note-row",
              "data-note-id": note.id,
              "data-status": note.status,
              "data-mode": note.mode,
              "data-from": sender || "owner",
            },
            [
              el("div", { class: "gb-note-head" }, [
                el("div", { class: "gb-note-tags" }, tagChildren),
                el("span", { class: "gb-note-time", text: formatTime(note.createdAt) }),
              ]),
              el("p", { class: "gb-note-text", text: note.text }),
            ]
          );

          const metaParts = [];
          if (note.deliveredTool) metaParts.push(`送达：${formatAction(note.deliveredTool)}`);
          if (note.cid && note.cid !== "*") metaParts.push(`连接：${connMap.get(note.cid) || note.cid}`);
          if (metaParts.length > 0 || note.status === "queued") {
            const foot = el("div", { class: "gb-note-foot" }, [
              el("span", { class: "gb-note-meta", text: metaParts.join(" · ") }),
            ]);
            if (note.status === "queued" && typeof transport.cancelNote === "function") {
              const cancelBtn = el("button", {
                type: "button",
                class: "gb-btn-ghost",
                "data-action": "gb-note-cancel",
                "data-note-id": note.id,
                disabled: cancelling,
                text: cancelling ? "撤回中…" : "撤回",
              });
              cancelBtn.addEventListener("click", () => submitCancelNote(note.id));
              foot.append(cancelBtn);
            }
            row.append(foot);
          }
          list.append(row);
        }
        wrap.append(list);
      }
      body.append(wrap);
    } else {
      if (state.activities.length === 0) {
        body.append(el("div", { class: "gb-empty", text: "暂无操作记录。" }));
      } else {
        for (const a of state.activities) {
          const meta = STATUS_META[a.status] ?? { label: a.status, tone: "neutral" };
          const row = el("div", { class: "gb-list-row" }, [
            el("div", { class: "gb-list-head" }, [
              el("strong", { text: formatAction(a.action, a.actionLabel) }),
              el("span", { class: "gb-chip", "data-tone": meta.tone, text: meta.label }),
            ]),
            el("div", {
              style: "font-size:11.5px;color:var(--ink-muted);margin-bottom:3px;",
              text: `${a.projectId || ""} · ${formatTime(a.createdAt)}`.replace(/^ · /, ""),
            }),
            el("div", { style: "font-size:12.5px;color:var(--ink-sec);", text: a.summary || "" }),
          ]);
          if (a.log) {
            const det = el("details", { class: "gb-log-details", open: state.expandedLogIds.has(a.id) }, [
              el("summary", { text: "查看日志" }),
              el("pre", { class: "gb-log-pre", text: a.log }),
            ]);
            det.addEventListener("toggle", () => {
              if (det.open) state.expandedLogIds.add(a.id);
              else state.expandedLogIds.delete(a.id);
            });
            row.append(det);
          }
          body.append(row);
        }
        if (state.activityNextCursor) {
          const moreBtn = el("button", {
            type: "button",
            class: "gb-btn-ghost",
            disabled: state.loadingMoreActivity,
            text: state.loadingMoreActivity ? "加载中…" : "加载更早记录",
          });
          moreBtn.addEventListener("click", async () => {
            state.loadingMoreActivity = true;
            renderTop();
            try {
              const res = await transport.listActivity(state.activityNextCursor);
              const seen = new Set(state.activities.map((x) => x.id));
              for (const x of res.items ?? []) {
                if (!seen.has(x.id)) state.activities.push(x);
              }
              state.activityNextCursor = res.nextCursor ?? null;
            } catch (err) {
              showToast(err?.message || "加载失败", "error");
            } finally {
              state.loadingMoreActivity = false;
              renderTop();
            }
          });
          body.append(el("div", { style: "text-align:center;margin-top:4px;" }, [moreBtn]));
        }
      }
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

  function actOnWebConsentCard(card, kind) {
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
    state.handledFingerprints.set(card.fingerprint, Date.now());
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
      onceBtn.addEventListener("click", () => actOnWebConsentCard(cardData, "once"));
      actions.append(onceBtn);
    }
    if (cardData.buttons.persistentEl) {
      const persistBtn = el("button", {
        type: "button",
        class: "gb-btn-tonal",
        text: "始终允许",
      });
      persistBtn.addEventListener("click", () => actOnWebConsentCard(cardData, "persistent"));
      actions.append(persistBtn);
    }
    if (cardData.buttons.denyEl) {
      const denyBtn = el("button", {
        type: "button",
        class: "gb-btn-danger",
        text: "拒绝",
      });
      denyBtn.addEventListener("click", () => actOnWebConsentCard(cardData, "deny"));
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

  function renderBottom(skipSync = false) {
    const dash = state.dashboard;
    const svcState = state.transportError
      ? "error"
      : !dash
        ? "loading"
        : dash.service?.state === "ready"
          ? "ready"
          : "offline";

    const active = activeApprovals();
    const mcpSignal = getActiveMcpSignal();
    const hasPoppedCard = Boolean(
      state.drawerTab ||
        state.connectorPicker ||
        (active.length > 0 && !state.cardMinimized) ||
        (state.detectedConsentCards.length > 0 && !state.webCardMinimized)
    );
    const dotState =
      svcState === "ready" && mcpSignal.active
        ? mcpSignal.risk === "high"
          ? "calling-high"
          : hasPoppedCard
            ? "calling-paused"
            : "calling"
        : svcState;

    const islandMode = !cachedFound?.explicit && lastIsHomeMode;
    const visualIsland = shuttleState.active && shuttleState.holdFrames > 0 ? !shuttleState.targetIsHome : islandMode;
    const hasUrgentIslandActivity = Boolean(
      (mcpSignal.active && !mcpSignal.passiveGlow) ||
        active.length > 0 ||
        state.detectedConsentCards.length > 0 ||
        state.drawerTab ||
        state.connectorPicker
    );
    const isShuttleReturning = Boolean(
      shuttleState.active &&
        shuttleState.targetIsHome &&
        shuttleState.holdFrames === 0 &&
        !shuttleState.compactSwitched &&
        !state.islandExpanded &&
        !hasUrgentIslandActivity
    );
    const islandCompact = Boolean(
      visualIsland && !isShuttleReturning && !state.islandExpanded && !hasUrgentIslandActivity
    );
    const dotAbsorbing = Boolean(state.dotAbsorbUntil && performance.now() < state.dotAbsorbUntil);
    const statusDotEl = el("span", {
      class: "gb-dot",
      "data-s": dotState,
      "data-absorb": dotAbsorbing ? "true" : null,
    });
    const statusTextEl =
      svcState === "offline"
        ? el("span", { style: "color:var(--warn);font-weight:450;", text: "离线" })
        : svcState === "error"
          ? el("span", { style: "color:var(--danger);font-weight:450;", text: "未连接" })
          : null;

    const midExtras = [];
    if (mcpSignal.active && mcpSignal.label) {
      const livePill = el(
        "span",
        {
          class: "gb-bar-live",
          "data-action": "open-records-live",
          "data-risk": mcpSignal.risk,
          "data-fading": mcpSignal.fading ? "true" : null,
          title: mcpSignal.fading
            ? `已完成：${mcpSignal.label}（点击查看最近记录）`
            : `调用中：${mcpSignal.label}（点击查看最近记录）`,
        },
        [el("span", { class: "gb-bar-live-text", text: mcpSignal.label })]
      );
      if (mcpSignal.fading && Number.isFinite(mcpSignal.fadeElapsedMs)) {
        livePill.style.animationDelay = `-${(mcpSignal.fadeElapsedMs / 1000).toFixed(3)}s`;
      }
      if (mcpSignal.stopCallId && typeof transport.stopCall === "function") {
        const stopping = state.stoppingCallIds.has(mcpSignal.stopCallId);
        const stopBtn = el(
          "button",
          {
            type: "button",
            class: "gb-stop-pill",
            disabled: stopping,
            "data-call-id": mcpSignal.stopCallId,
            title: stopping ? "正在停止本机命令…" : "停止当前正在执行的本机命令",
            "aria-label": stopping ? "停止中" : "停止当前本机命令",
          },
          stopping
            ? [el("span", { text: "…" })]
            : [el("span", { class: "gb-stop-sq", "aria-hidden": "true" })]
        );
        stopBtn.addEventListener("click", () => submitStopCall(mcpSignal.stopCallId));
        midExtras.push(
          el("span", { class: "gb-bar-live-group", "data-risk": mcpSignal.risk }, [livePill, stopBtn])
        );
      } else {
        midExtras.push(livePill);
      }
    }

    const needsPair =
      svcState === "ready" &&
      dash?.enforcement === "active" &&
      (dash?.connections?.length ?? 0) === 0;

    if (svcState === "error" || svcState === "offline" || needsPair) {
      const guideBtn = el(
        "button",
        {
          type: "button",
          class: "gb-bar-btn",
          "data-tone": "cobalt",
          "data-active": String(state.drawerTab === "setup"),
        },
        [svgIcon("terminal", 12), el("span", { text: needsPair ? "配对 Gemini" : "连接本机" })]
      );
      guideBtn.addEventListener("click", () => openOrToggleDrawer("setup"));
      midExtras.push(el("span", { class: "gb-bar-sep", "aria-hidden": "true" }), guideBtn);
    }

    if (active.length > 0) {
      const pendingBtn = el("button", {
        type: "button",
        class: "gb-bar-btn",
        "data-tone": "cobalt",
        text: `${active.length} 待确认`,
      });
      pendingBtn.addEventListener("click", () => {
        state.cardMinimized = !state.cardMinimized;
        renderAll();
      });
      midExtras.push(pendingBtn);
    }

    if (state.detectedConsentCards.length > 0) {
      const count = state.detectedConsentCards.length;
      const consentChip = el("button", {
        type: "button",
        class: "gb-bar-btn",
        "data-tone": "warn",
        text: count > 1 ? `网页确认 ${count}` : "网页确认",
      });
      consentChip.addEventListener("click", () => {
        if (state.drawerTab) {
          state.drawerTab = null;
          state.webCardMinimized = false;
        } else {
          state.webCardMinimized = !state.webCardMinimized;
        }
        renderTop();
        renderBottom();
      });
      midExtras.push(consentChip);
    }

    const right = el("div", { class: "gb-bar-right" });
    if (svcState === "ready" && !needsPair) {
      const isActivated = isConnectorActiveNow();
      const targetConnName = effectiveConnectorName();
      const compactActivated = isActivated && !state.activatingConnector;
      const morphElapsed = state.activateMorph
        ? Math.max(0, performance.now() - state.activateMorph.startedAt)
        : Infinity;
      const isMorphing = Boolean(compactActivated && state.activateMorph && morphElapsed < state.activateMorph.durationMs);
      let activateContent;
      if (isMorphing) {
        const delayStr = `-${(morphElapsed / 1000).toFixed(3)}s`;
        const plugWrap = el("span", { class: "gb-act-plug", "aria-hidden": "true" }, [svgIcon("plug", 13)]);
        plugWrap.style.animationDelay = delayStr;
        const dotEl = el("span", { class: "gb-act-dot", "aria-hidden": "true" });
        dotEl.style.animationDelay = delayStr;
        const checkSvg = svgIcon("check", 13);
        const checkPath = checkSvg.querySelector?.("path");
        if (checkPath) checkPath.style.animationDelay = delayStr;
        const checkWrap = el("span", { class: "gb-act-check", "aria-hidden": "true" }, [checkSvg]);
        checkWrap.style.animationDelay = delayStr;
        activateContent = [el("span", { class: "gb-act-morph" }, [plugWrap, dotEl, checkWrap])];
      } else if (compactActivated) {
        activateContent = [svgIcon("check", 13)];
      } else {
        activateContent = [
          svgIcon(isActivated ? "check" : "plug", 13),
          el("span", { text: state.activatingConnector ? "激活中…" : "激活" }),
        ];
      }
      const activateBtn = el(
        "button",
        {
          type: "button",
          class: compactActivated ? "gb-bar-btn gb-bar-icon-btn" : "gb-bar-btn",
          "data-action": "activate-connector",
          "data-tone": isActivated ? "ok" : "cobalt",
          "data-activated": String(isActivated),
          "data-morphing": isMorphing ? "true" : null,
          disabled: state.activatingConnector,
          title: isActivated
            ? `「${targetConnName}」已激活（点击取消激活并移除输入框工具芯片）`
            : dash?.capabilities?.sessionTickets
              ? "激活并填入会话凭证，由你发送；启用后其他会话也需携带凭证。"
              : `把「${targetConnName}」挂载到当前 Gemini 输入框`,
          "aria-label": isActivated ? `取消激活：${targetConnName}` : `激活工具：${targetConnName}`,
        },
        activateContent
      );
      if (isMorphing) {
        activateBtn.style.animationDelay = `-${(morphElapsed / 1000).toFixed(3)}s`;
      }
      activateBtn.addEventListener("click", (event) => {
        if (transport.mode === "extension" && dash?.capabilities?.sessionTickets && !event.isTrusted) return;
        if (isConnectorActiveNow()) triggerDeactivateConnector();
        else triggerActivateConnector();
      });
      right.append(activateBtn);
      if (dash?.capabilities?.sessionTickets && transport.chatTicket) {
        const fill = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn gb-bar-icon-btn",
            "data-action": "fill-chat-ticket",
            "aria-label": "填入凭证",
            title: "填入凭证：将本会话凭证追加到草稿，由你发送；启用后每次调用均需携带。",
          },
          [svgIcon("key", 13)]
        );
        fill.addEventListener("click", event => {
          if (transport.mode === "extension" && !event.isTrusted) return;
          fillCurrentChatTicket(location.pathname, state.selectedConnectionId)
            .catch(err => showToast(err.message, "error"));
        });
        right.append(fill);
      }

      if (typeof transport.enqueueNote === "function") {
        const curBarPath = location.pathname || "/";
        const queuedNotes = (Array.isArray(dash?.ownerNotes) ? dash.ownerNotes : []).filter((n) => {
          if (n.status !== "queued") return false;
          if (n.scope === "session" && n.sessionPath && !isHomeUrlPath(curBarPath)) {
            return n.sessionPath === curBarPath;
          }
          return true;
        });
        const hasQueuedSteer = queuedNotes.some((n) => n.mode === "steer");
        const shownNoteCount = syncNoteCountDisplay(queuedNotes.length, hasQueuedSteer);
        const countTicking = Boolean(
          shownNoteCount > 0 && state.noteCountTickAt && performance.now() - state.noteCountTickAt < 300
        );
        const noteTone =
          hasQueuedSteer || (shownNoteCount > 0 && state.noteCountTone === "warn")
            ? "warn"
            : shownNoteCount > 0
              ? "cobalt"
              : null;
        const notesBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn gb-bar-icon-btn",
            "data-action": "open-notes",
            "data-active": String(state.drawerTab === "notes"),
            "data-tone": noteTone,
            "aria-label": shownNoteCount > 0 ? `插话（${shownNoteCount} 条排队中）` : "中途插话",
            title:
              shownNoteCount > 0
                ? `中途插话：当前有 ${shownNoteCount} 条排队等待送达`
                : "中途插话：向正在执行的 Gemini 发送补充或转向指令",
          },
          shownNoteCount > 0
            ? [
                svgIcon("message", 13),
                el("span", {
                  class: "gb-bar-count",
                  "data-tick": countTicking ? "true" : null,
                  text: String(shownNoteCount),
                }),
              ]
            : [svgIcon("message", 13)]
        );
        notesBtn.addEventListener("click", () => openOrToggleDrawer("notes"));
        right.append(notesBtn);
      }

      // 用法说明图标入口
      if (svcState === "ready" && !needsPair) {
        const guideWikiBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn",
            "data-action": "open-guide",
            "data-active": String(state.drawerTab === "guide"),
            title: "用法说明与常用模板",
            "aria-label": "打开用法说明",
          },
          [svgIcon("book", 13)]
        );
        guideWikiBtn.addEventListener("click", () => openOrToggleDrawer("guide"));
        right.append(guideWikiBtn);
      }

      // 上下文窗口水位估算 + 一键压缩入口
      if (svcState === "ready" && !needsPair) {
        const ctxM = estimateGeminiContextMetrics();
        const ctxLabel = `${formatTokensShort(ctxM.totalTokens)} · ${Math.round(ctxM.pct)}%`;
        const ctxTitle = `当前上下文估算：约 ${formatTokensShort(ctxM.totalTokens)} / ${formatTokensShort(ctxM.limitTokens)} tokens（${ctxM.turns} 轮对话）· 点击查看明细与一键 /compact 压缩`;
        const ctxBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn",
            "data-action": "open-context",
            "data-active": String(state.drawerTab === "context"),
            "data-tone": ctxM.level === "danger" ? "warn" : null,
            title: ctxTitle,
            "aria-label": ctxTitle,
          },
          [
            el("span", { class: "gb-ctx-dot", "data-level": ctxM.level, "aria-hidden": "true" }),
            el("span", { text: ctxLabel }),
          ]
        );
        ctxBtn.addEventListener("click", () => openOrToggleDrawer("context"));
        right.append(ctxBtn);

        // 可视化记忆库快捷入口：点击展开记忆卡片选择器，支持按条/多选/项目包一键注入当前或新对话
        const memInfoBar = dash?.memoryInfo || null;
        const memBarDir = memInfoBar?.memoryDir || "~/.gemini/bridge_memory";
        const memBarCount = Number(memInfoBar?.memoryCount || 0);
        const memBarPins = Number(memInfoBar?.pinnedCount || 0);
        const memVaultBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn",
            "data-action": "open-memory-vault",
            "data-active": String(state.drawerTab === "memory"),
            title: `打开可视化记忆库（${memBarCount} 条记忆 · ${memBarPins} 条置顶）\n可按条/多选/项目包一键注入当前或新对话`,
          },
          [el("span", { text: memBarCount > 0 ? `记忆 ${memBarCount}` : "记忆" })]
        );
        memVaultBtn.addEventListener("click", () => openOrToggleDrawer("memory"));
        right.append(memVaultBtn);

        // 紧邻其旁的「记忆文件夹」快捷入口：悬停看位置与条数，点击直接打开本机记忆目录
        const memBarTitle =
          `打开本地记忆文件夹（${memBarCount} 条记忆 · ${memBarPins} 条置顶）\n位置：${memBarDir}\n（如需修改存放位置，点左侧水位按钮 → 更改位置）`;
        const memDirBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn gb-bar-icon-btn",
            "data-action": "open-memory-dir",
            title: memBarTitle,
            "aria-label": `打开本地记忆文件夹：${memBarDir}`,
          },
          [svgIcon("folder", 13)]
        );
        memDirBtn.addEventListener("click", async () => {
          if (typeof transport.openMemoryDir === "function") {
            try {
              await transport.openMemoryDir("memory");
              showToast(`已打开记忆文件夹：${memBarDir}`, "ok");
              return;
            } catch (err) {
              showToast(err?.message || "打开记忆文件夹失败，已展开记忆面板", "error");
            }
          }
          openOrToggleDrawer("context");
        });
        right.append(memDirBtn);

        // 类似 Antigravity 的「工作区」选择器入口：开局选定优先工作区（仍保留全机可见）
        const curWs = (dash?.projects || []).find((p) => p.isDefault) || (dash?.projects || [])[0] || null;
        const wsBtnTitle = curWs
          ? `工作区选择器（当前优先：${workspaceDisplayLabel(curWs)} · ${curWs.path || curWs.id}）\n点击切换优先工作区或在该工作区新开对话（仍保留全机访问）`
          : "工作区选择器：点击添加或选择优先工作区";
        const wsPickerBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn",
            "data-action": "open-workspace-picker",
            "data-active": String(state.drawerTab === "workspace"),
            title: wsBtnTitle,
            "aria-label": wsBtnTitle,
          },
          [el("span", { text: "工作区" })]
        );
        wsPickerBtn.addEventListener("click", () => openOrToggleDrawer("workspace"));
        right.append(wsPickerBtn);

        if (typeof transport.listSubagentTasks === "function") {
          if (!state.subagentQueue.loaded && !state.subagentQueue.loading) {
            refreshSubagentQueue();
          }
          const saC = state.subagentQueue?.counts || {};
          const saN = (saC.pending || 0) + (saC.done || 0) + (saC.failed || 0);
          const saOrchOn = Boolean(state.subagentQueue?.settings?.orchestratorEnabled);
          const saBtnText = saN > 0 ? `子代理 ${saN}` : saOrchOn ? "子代理·主" : "子代理";
          const saBtn = el(
            "button",
            {
              type: "button",
              class: "gb-bar-btn",
              "data-action": "open-subagent-queue",
              "data-active": String(state.drawerTab === "subagent" || saOrchOn),
              title: "半自动子代理队列（Neon 规划 ↔ Helium 执行，点击开关主代理编排模式或一键填入草稿）",
              "aria-label": "子代理队列",
            },
            [el("span", { text: saBtnText })]
          );
          saBtn.addEventListener("click", () => openOrToggleDrawer("subagent"));
          right.append(saBtn);
        }
      }

      // 唯一的权限与项目设置入口：用语义图标 + 色彩表达权限状态，文字仅保留项目名（仅会话覆盖时附短标）
      let settingsLabel = "设置";
      let settingsIcon = "sliders";
      let settingsTone = null;
      let settingsTitle = "打开权限设置";
      if (state.selectedProjectId && dash) {
        const proj = dash.projects.find((p) => p.id === state.selectedProjectId);
        const summary = describePolicySummary(state.policyBaseline || state.policyDraft, proj, dash.plugins ?? []);
        const curSess = currentChatSession(dash);
        const sessBadge = curSess?.mode && curSess.mode !== "inherit" ? SESSION_MODE_BADGE[curSess.mode] : "";
        settingsLabel = sessBadge ? `${state.selectedProjectId} · ${sessBadge}` : state.selectedProjectId;
        if (curSess?.mode === "disabled") {
          settingsTone = "warn";
          settingsIcon = "shield";
        } else if (curSess?.mode && curSess.mode !== "inherit") {
          settingsTone = "cobalt";
          settingsIcon = "shield";
        } else if (summary.mode === "auto") {
          settingsTone = "auto";
          settingsIcon = "bolt";
        } else if (summary.elevated) {
          settingsTone = "auto";
          settingsIcon = "sliders";
        } else if (summary.mode === "approve") {
          settingsIcon = "shield";
        }
        const modeDesc = summary.detail || summary.barLabel;
        settingsTitle = modeDesc ? `${state.selectedProjectId} · ${modeDesc}` : state.selectedProjectId;
        if (sessBadge) settingsTitle = `当前会话：${sessBadge} · ${settingsTitle}`;
      } else if (dash && dash.projects.length === 0 && canAddWorkspace(dash)) {
        settingsLabel = "＋ 添加工作区";
        settingsTitle = "打开设置添加第一个工作区";
      }
      const settingsBtn = el(
        "button",
        {
          type: "button",
          class: "gb-bar-btn",
          "data-action": "open-settings",
          "data-active": String(state.drawerTab === "settings"),
          "data-tone": settingsTone,
          "data-has-update": state.repoUpdate.hasUpdate ? "true" : null,
          title: state.repoUpdate.hasUpdate
            ? `${settingsTitle} · 发现 SDAS123F 增强版新版本`
            : settingsTitle,
          "aria-label": settingsTitle,
        },
        [
          svgIcon(settingsIcon, 13),
          el("span", { class: "gb-bar-btn-text-cap", text: settingsLabel }),
          state.repoUpdate.hasUpdate ? el("span", { class: "gb-update-dot", "aria-hidden": "true" }) : null,
        ].filter(Boolean)
      );
      settingsBtn.addEventListener("click", () => openOrToggleDrawer("settings"));
      right.append(settingsBtn);
    }

    let barNode;
    if (visualIsland) {
      const brandTitle =
        svcState === "offline"
          ? "Gemini Bridge（本机离线，悬停或点击展开）"
          : svcState === "error"
            ? "Gemini Bridge（未连接，悬停或点击展开）"
            : "Gemini Bridge（悬停或点击展开）";
      const brandPill = el("span", { class: "gb-brand-pill", title: brandTitle }, [
        el("span", { text: "Gemini Bridge" }),
      ]);
      const extraChildren = [statusDotEl, statusTextEl, ...midExtras];
      if (right.children.length > 0) {
        extraChildren.push(el("span", { class: "gb-island-sep", "aria-hidden": "true" }), right);
      }
      const islandExtra = el(
        "div",
        {
          class: "gb-island-extra",
          "aria-hidden": String(islandCompact),
        },
        extraChildren
      );
      barNode = el(
        "div",
        {
          class: "gb-bar",
          role: islandCompact ? "button" : null,
          tabindex: islandCompact ? "0" : null,
          "aria-label": islandCompact ? "展开 Gemini Bridge 控制台" : "Gemini Bridge 控制台",
          "aria-expanded": String(!islandCompact),
          "data-island": "true",
          "data-island-compact": String(islandCompact),
          "data-shuttle-returning": isShuttleReturning ? "true" : null,
        },
        [brandPill, islandExtra]
      );
      barNode.addEventListener("click", (ev) => {
        if (barNode.getAttribute("data-island-compact") !== "true") return;
        ev.stopPropagation();
        clearTimeout(islandHoverTimer);
        setIslandExpanded(true);
      });
      barNode.addEventListener("keydown", (ev) => {
        if (barNode.getAttribute("data-island-compact") !== "true") return;
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          ev.stopPropagation();
          clearTimeout(islandHoverTimer);
          setIslandExpanded(true);
        }
      });
    } else {
      const canOpenRecordsFromBar = svcState === "ready" && !needsPair;
      const idleHint =
        canOpenRecordsFromBar && midExtras.length === 0
          ? el("span", { class: "gb-bar-records-hint", "aria-hidden": "true", text: "最近记录" })
          : null;
      const left = el(
        "div",
        {
          class: "gb-bar-left",
          "data-records-trigger": canOpenRecordsFromBar ? "true" : null,
          "data-active": canOpenRecordsFromBar ? String(state.drawerTab === "records") : null,
          role: canOpenRecordsFromBar ? "button" : null,
          tabindex: canOpenRecordsFromBar ? "0" : null,
          title: canOpenRecordsFromBar ? "点击查看最近记录" : null,
          "aria-label": canOpenRecordsFromBar ? "查看最近记录" : null,
        },
        [
          el("span", { class: "gb-brand-pill" }, [statusDotEl, statusTextEl]),
          ...midExtras,
          idleHint,
        ]
      );
      if (canOpenRecordsFromBar) {
        left.addEventListener("click", (ev) => {
          if (ev.target?.closest?.("button")) return;
          openOrToggleDrawer("records");
        });
        left.addEventListener("keydown", (ev) => {
          if (ev.target !== left) return;
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            openOrToggleDrawer("records");
          }
        });
      }
      const barChildren =
        right.children.length > 0
          ? [left, el("span", { class: "gb-island-sep", "aria-hidden": "true" }), right]
          : [left];
      barNode = el(
        "div",
        {
          class: "gb-bar",
          "data-island": "false",
          "data-island-compact": "false",
        },
        barChildren
      );
    }

    // 光晕三态生命周期：on（柔和点亮） -> fading（1.1s 边旋转边柔和黯淡） -> off（卸载图层零开销）
    let glowPhase = "off";
    let glowMode = "idle";
    let glowRisk = "normal";
    let glowFadeDelay = "0s";
    const nowPerf = performance.now();

    if (mcpSignal.active) {
      if (!state.glowActiveSince) state.glowActiveSince = nowPerf;
      if (state.glowFade) {
        state.glowFade = null;
        clearTimeout(glowFadeTimer);
        glowFadeTimer = null;
      }
      state.lastGlowMeta = { mode: mcpSignal.mode, risk: mcpSignal.risk };
      glowPhase = "on";
      glowMode = mcpSignal.mode;
      glowRisk = mcpSignal.risk;
      const inElapsed = Math.min(340, Math.max(0, nowPerf - state.glowActiveSince));
      glowFadeDelay = `-${(inElapsed / 1000).toFixed(3)}s`;
    } else {
      if (state.glowActiveSince && state.lastGlowMeta) {
        state.glowActiveSince = 0;
        state.glowFade = {
          mode: state.lastGlowMeta.mode,
          risk: state.lastGlowMeta.risk,
          startedAt: nowPerf,
        };
        clearTimeout(glowFadeTimer);
        glowFadeTimer = setTimeout(() => {
          state.glowFade = null;
          state.lastGlowMeta = null;
          glowFadeTimer = null;
          renderBottom();
        }, 1140);
      }
      if (state.glowFade) {
        const fadeElapsed = Math.max(0, nowPerf - state.glowFade.startedAt);
        if (fadeElapsed < 1120) {
          glowPhase = "fading";
          glowMode = state.glowFade.mode;
          glowRisk = state.glowFade.risk;
          glowFadeDelay = `-${(fadeElapsed / 1000).toFixed(3)}s`;
        } else {
          state.glowFade = null;
          state.lastGlowMeta = null;
        }
      }
    }

    const shellChildren = [];
    if (glowPhase !== "off") {
      // 与权限确认卡片共用完全一致的相位同步公式，点亮与黯淡淡出全程不断档
      const durMs = glowMode === "pending" ? 5600 : 3400;
      const orbitDelay = `-${((nowPerf % durMs) / 1000).toFixed(3)}s`;
      const haloOrbit = el("div", { class: "gb-bar-orbit" });
      haloOrbit.style.animationDelay = orbitDelay;
      const ringOrbit = el("div", { class: "gb-bar-orbit" });
      ringOrbit.style.animationDelay = orbitDelay;
      const haloWrap = el("div", { class: "gb-bar-halo", "aria-hidden": "true" }, [haloOrbit]);
      haloWrap.style.animationDelay = glowFadeDelay;
      const ringWrap = el("div", { class: "gb-bar-ring", "aria-hidden": "true" }, [ringOrbit]);
      ringWrap.style.animationDelay = glowFadeDelay;
      if (glowPhase === "fading") {
        barNode.style.animationDelay = glowFadeDelay;
      }
      shellChildren.push(haloWrap, ringWrap);
    }
    shellChildren.push(barNode);

    const shell = el(
      "div",
      {
        class: "gb-bar-shell",
        "data-calling": String(mcpSignal.active),
        "data-glow": glowPhase,
        "data-glow-paused": String(hasPoppedCard),
        "data-call-mode": glowMode,
        "data-risk": glowRisk,
      },
      shellChildren
    );

    bottomRoot.replaceChildren(shell, particleLayer);
    if (!skipSync && islandMode && !shuttleState.active) {
      syncAnchors(false);
    }
  }

  function renderAll() {
    syncAnchors();
    renderTop();
    renderBottom();
  }

  function scanWebConsent() {
    const cards = scanGeminiConsentCards(document, topHost).filter((c) => !bottomHost.contains(c.cardEl));

    // 仅处理属于当前已配置 Bridge 连接的网页确认卡，以及严格指向本机 Bridge origin 的中转命令卡；其他云端应用与陌生命令保留原生确认
    const allowedConsentSources = [effectiveConnectorName()];
    const bridgeOrigin = state.dashboard?.service?.origin || "";
    const now = Date.now();
    const COOLDOWN_MS = 500;
    const remaining = [];
    const prevSig = state.detectedConsentCards.map((c) => c.fingerprint).join("|");
    const prevCount = state.detectedConsentCards.length;
    for (const card of cards) {
      if (!isBridgeConsentCard(card, allowedConsentSources, { bridgeOrigin })) continue;
      const hostEl = card.hideEl || card.cardEl;
      if (state.handledCardEls.has(card.cardEl) || (hostEl && state.handledCardEls.has(hostEl))) continue;
      const lastHandledAt = state.handledFingerprints.get(card.fingerprint) ?? 0;
      const recentlyHandled = now - lastHandledAt < COOLDOWN_MS;
      if (state.skipWebConsent && !recentlyHandled) {
        const targetBtn = pickAutoWebConsentButton(card.buttons);
        if (targetBtn) {
          state.handledCardEls.add(card.cardEl);
          if (hostEl) state.handledCardEls.add(hostEl);
          state.handledFingerprints.set(card.fingerprint, now);
          safeClickHiddenCardButton(card, targetBtn);
          continue;
        }
      }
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
      state.dashboard = dash;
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
          state.activities = [...freshActs, ...state.activities.filter((x) => !seen.has(x.id))];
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
        conns: state.dashboard?.connections?.length ?? 0,
        activeCalls: (state.dashboard?.activeCalls ?? []).map((c) => [c?.id || c?.action || c?.tool, c?.sessionPath]),
        lastTool: state.dashboard?.lastToolCall
          ? [state.dashboard.lastToolCall.id, state.dashboard.lastToolCall.status, state.dashboard.lastToolCall.sessionPath]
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
            instantConsent = true;
            break;
          }
          // 仅对浅层/小型新增子树做即时探测，切会话挂载大段历史 DOM 时交给防抖后的统一扫描，避免阻塞主线程
          if (added.childElementCount > 0 && added.childElementCount <= 12) {
            if (added.querySelector?.(CONSENT_CARD_SELECTOR)) {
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
      scanWebConsent();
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
    unsubSkipStorage?.();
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
    clearTimeout(glowFadeTimer);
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
