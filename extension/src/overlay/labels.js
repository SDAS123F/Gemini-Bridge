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
  "开启后 Gemini 可在本机执行已授权操作。网页确认仍需你在前台手动处理。";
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

export { OWNER_NOTE_STATUS_META, RISK_CHECK_TEXT, RISK_PROMPT_LOCAL, SESSION_MODE_BADGE, SESSION_MODE_OPTIONS, STATUS_META, TRI_OPTIONS };
