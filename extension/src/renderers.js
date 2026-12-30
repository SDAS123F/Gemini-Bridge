// 纯 DOM 安全渲染函数（全部使用 textContent / createElement，杜绝 diff 与日志注入风险）
// 通用核心版本：零硬编码插件条目，按后端 dashboard.plugins 动态渲染可选插件权限分组。

export function describePolicySummary(rawPolicy, project, installedPlugins = []) {
  let policy = rawPolicy;
  if (typeof policy === "string" && policy) {
    try {
      policy = JSON.parse(policy);
    } catch {
      policy = null;
    }
  }
  if (!policy || typeof policy !== "object") {
    return { mode: "custom", label: "自定义", barLabel: "自定义", detail: "", elevated: false, autoAllows: [] };
  }

  const taskNames = project?.tasks ?? [];
  const pluginsList = Array.isArray(installedPlugins) ? installedPlugins : [];
  const pluginKeys = pluginsList.map((pl) => pl?.permissionKey).filter(Boolean);
  const pluginLabels = new Map(
    pluginsList.filter((pl) => pl?.permissionKey).map((pl) => [pl.permissionKey, pl.name || pl.label || pl.permissionKey])
  );

  const taskVal = (t) => policy.tasks?.[t] ?? "deny";
  const pluginVal = (k) => policy.plugins?.[k] ?? "deny";
  const hasCommand = Object.prototype.hasOwnProperty.call(policy, "command");
  const cmdVal = hasCommand ? policy.command : null;
  const cmdPrefixes =
    hasCommand && Array.isArray(policy.commandAllowPrefixes)
      ? policy.commandAllowPrefixes.filter((p) => typeof p === "string" && p.trim())
      : [];

  const allTasksAllow = taskNames.every((t) => taskVal(t) === "allow");
  const allPluginsAllow = pluginKeys.every((k) => pluginVal(k) === "allow");

  if (
    policy.read === "allow" &&
    policy.write === "allow" &&
    policy.delete === "allow" &&
    policy.push === "allow" &&
    policy.power === "allow" &&
    (!hasCommand || cmdVal === "allow") &&
    allTasksAllow &&
    allPluginsAllow
  ) {
    return {
      mode: "auto",
      label: "完全放开",
      barLabel: "完全放开",
      detail: "全部本机权限均自动放行，不再询问。",
      elevated: true,
      autoAllows: ["全部操作"],
    };
  }

  // 严格审批预设：读取允许、写入询问，且所有高危项、命令行、任务与已装插件均未设为自动放行
  const noExtraAllows =
    policy.delete !== "allow" &&
    policy.push !== "allow" &&
    policy.power !== "allow" &&
    (!hasCommand || (cmdVal !== "allow" && cmdPrefixes.length === 0)) &&
    taskNames.every((t) => taskVal(t) !== "allow") &&
    pluginKeys.every((k) => pluginVal(k) !== "allow");

  if (policy.read === "allow" && policy.write === "ask" && noExtraAllows) {
    return {
      mode: "approve",
      label: "审批",
      barLabel: "审批",
      detail: "读取自动放行；修改、命令、任务与高危操作先弹卡片由你确认。",
      elevated: false,
      autoAllows: [],
    };
  }

  const autoAllows = [];
  let hasHighRiskAllow = false;
  if (policy.write === "allow") autoAllows.push("修改");
  if (hasCommand && cmdVal === "allow") {
    autoAllows.push("命令行");
    hasHighRiskAllow = true;
  } else if (hasCommand && cmdVal === "ask" && cmdPrefixes.length > 0) {
    autoAllows.push(
      cmdPrefixes.length === 1 ? `${cmdPrefixes[0]} 命令` : `${cmdPrefixes[0]} 等 ${cmdPrefixes.length} 类命令`
    );
  }
  if (policy.delete === "allow") {
    autoAllows.push("删除");
    hasHighRiskAllow = true;
  }
  if (policy.push === "allow") {
    autoAllows.push("推送");
    hasHighRiskAllow = true;
  }
  if (policy.power === "allow") {
    autoAllows.push("电源");
    hasHighRiskAllow = true;
  }
  for (const t of taskNames) {
    if (taskVal(t) === "allow") autoAllows.push(`任务 ${t}`);
  }
  for (const k of pluginKeys) {
    if (pluginVal(k) === "allow") autoAllows.push(pluginLabels.get(k) || k);
  }

  let shortHint = "";
  let detail = "";
  if (autoAllows.length > 0) {
    const head = autoAllows.slice(0, 2).join("、");
    const suffix = autoAllows.length > 2 ? ` 等 ${autoAllows.length} 项` : "";
    shortHint = `${head}${suffix}自动放行`;
    detail = `已自动放行：${autoAllows.join("、")}`;
  } else if (policy.read === "ask") {
    shortHint = "读取需确认";
    detail = "读取项目文件前也会弹出确认卡片";
  } else if (policy.read === "deny" && policy.write === "deny") {
    shortHint = "全部禁止";
    detail = "当前连接对此项目的全部操作均已禁止";
  } else if (policy.read === "deny") {
    shortHint = "禁止读取";
    detail = "当前连接已禁止读取项目文件";
  } else if (policy.write === "deny") {
    shortHint = "仅限只读";
    detail = "仅允许读取，修改文件已禁止";
  }

  const fullLabel = shortHint ? `自定义 · ${shortHint}` : "自定义";
  return {
    mode: "custom",
    label: fullLabel,
    barLabel: fullLabel,
    detail,
    elevated: hasHighRiskAllow,
    autoAllows,
  };
}

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = String(v);
    else if (k.startsWith("data-")) node.setAttribute(k, String(v));
    else if (k === "disabled" || k === "hidden" || k === "open") node[k] = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === undefined || child === null || child === false) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

// 通用核心动作中文映射（可选插件的动作可通过后端 actionLabel 字段直接提供可读标题）
const CORE_ACTION_LABELS = {
  read: "读取文件",
  write: "修改文件",
  delete: "删除文件",
  push: "Git 推送",
  power: "电源控制",
  command: "运行命令行",
  "policy.save": "保存权限配置",

  file_access_scope: "查看项目工作区概览",
  list_directory: "浏览目录",
  read_file: "读取文件",
  read_image: "查看项目图片",
  read_lines: "按行读取代码",
  read_project_files: "批量读取项目文件",
  search_files: "搜索文件与代码",
  write_file: "写入文件",
  write_project_files: "批量写入项目文件",
  apply_patch: "局部修改文件（补丁）",
  patch_project_files: "批量修改项目文件（补丁）",
  create_directory: "新建目录",
  move_file: "移动 / 重命名文件",
  delete_file: "删除文件（移入回收站）",
  create_upload_url: "创建上传链接",
  create_download_url: "创建下载链接",
  create_download_urls: "批量创建下载链接",
  git_read: "查询 Git 状态 / 历史",
  git_exec: "执行 Git 变更 / 推送",
  run_task: "运行项目预设任务",
  task_status: "查看任务日志与状态",
  cancel_task: "取消运行中的任务",
  run_command: "运行命令行",
  command_status: "查看命令日志与状态",
  stop_command: "停止运行中的命令",
  shutdown_pc: "关机（影响整台电脑）",
  suspend_pc: "待机 / 睡眠（影响整台电脑）",
  power_status: "查询电源倒计时状态",
  cancel_power_request: "取消电源操作请求",
  window_screenshot: "截取 Windows 窗口",
  approval_status: "查询审批进度",
  cancel_approval: "取消待审批请求",
};

// 常见官方可选插件工具的中文显示兜底（仅用于展示已有事件/审批，绝不主动暴露未安装插件开关）
const KNOWN_PLUGIN_ACTION_LABELS = {
  web_screenshot: "本机网页截图检查",
  web_open: "打开本机网页预览会话",
  web_interact: "本机网页交互与截图",
  web_close: "关闭本机网页预览会话",
  run_godot: "启动 Godot 游戏窗口",
  get_godot_logs: "查看 Godot 运行日志",
  stop_godot: "关闭 Godot 游戏窗口",
  capture_screenshot: "截取游戏画面",
  godot_input: "发送游戏按键操作",
  run_godot_sequence: "执行游戏按键并截图",
  godot_runtime: "读取 Godot 运行时诊断",
  capture_clip: "录制游戏短动图与连拍",
};

const HIGH_RISK_CORE = new Set([
  "delete",
  "delete_file",
  "push",
  "git_exec",
  "power",
  "shutdown_pc",
  "suspend_pc",
]);

export function formatAction(action, actionLabel = "") {
  if (actionLabel) return String(actionLabel);
  if (!action) return "未知操作";
  if (CORE_ACTION_LABELS[action]) return CORE_ACTION_LABELS[action];
  if (KNOWN_PLUGIN_ACTION_LABELS[action]) return KNOWN_PLUGIN_ACTION_LABELS[action];
  if (action.startsWith("task:")) return `预设任务 · ${action.slice(5)}`;
  if (action.startsWith("plugin:")) return `插件操作 · ${action.slice(7)}`;
  return action;
}

export function isHighRiskItem(item) {
  if (!item) return false;
  if (item.risk === "high") return true;
  return HIGH_RISK_CORE.has(item.action);
}

const APPROVAL_STATUS_META = {
  pending: { label: "等待确认", tone: "ask" },
  approved: { label: "已批准", tone: "allow" },
  running: { label: "正在执行…", tone: "running" },
  succeeded: { label: "已执行", tone: "allow" },
  failed: { label: "执行失败", tone: "deny" },
  denied: { label: "已拒绝（未执行）", tone: "deny" },
  cancelled: { label: "已取消（未执行）", tone: "neutral" },
  expired: { label: "已过期（未执行）", tone: "neutral" },
  stale: { label: "已失效（目标已变）", tone: "neutral" },
};

const ACTIVITY_STATUS_META = {
  pending: { label: "等待中", tone: "ask" },
  approved: { label: "已批准", tone: "allow" },
  running: { label: "执行中", tone: "running" },
  succeeded: { label: "已完成", tone: "allow" },
  failed: { label: "失败", tone: "deny" },
  denied: { label: "已拦截 / 拒绝", tone: "deny" },
  cancelled: { label: "已取消", tone: "neutral" },
  interrupted: { label: "已中断", tone: "neutral" },
  expired: { label: "已过期", tone: "neutral" },
  stale: { label: "已失效", tone: "neutral" },
};

const TRI_OPTIONS = [
  { value: "allow", label: "允许" },
  { value: "ask", label: "每次询问" },
  { value: "deny", label: "禁止" },
];

const TRI_SHORT = { allow: "允许", ask: "询问", deny: "禁止" };

const RISK_PROMPT_LOCAL = "开启后 Gemini 将可自由读写本机文件并执行命令，不再询问（网页权限确认仍由页面内灵动岛单独控制）。";
const RISK_CHECK_TEXT = "我已了解上述风险并自行承担后果";

export function isWindowsPlatform(nav = globalThis.navigator) {
  const plat = String(nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || "");
  return /\bwin(?:dows|32|64)?\b/i.test(plat);
}

export function formatInstallCommand({ isWindows = isWindowsPlatform(), extId = "" } = {}) {
  if (isWindows) {
    return extId || "请到扩展管理页复制本扩展的 ID";
  }
  return extId ? `bash scripts/install.sh --chrome-id ${extId}` : "bash scripts/install.sh";
}

export function sampleProjectPath(isWindows = isWindowsPlatform()) {
  return isWindows ? "D:\\path\\to\\project" : "/path/to/project";
}

export function formatTime(iso) {
  if (!iso) return "时间未知";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return String(iso);
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(ts));
}

export function formatRemaining(expiresAt) {
  const ts = Date.parse(expiresAt);
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.ceil((ts - Date.now()) / 1000);
  if (diffSec <= 0) return "已到期，等待后端更新状态";
  if (diffSec < 60) return `剩余 ${diffSec} 秒`;
  const m = Math.floor(diffSec / 60);
  const s = diffSec % 60;
  return `剩余 ${m} 分 ${String(s).padStart(2, "0")} 秒`;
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

function renderDiff(diffText) {
  const pre = el("pre", { class: "diff-body", tabindex: "0", "aria-label": "文件改动差异预览" });
  const lines = diffText.split("\n");
  for (const line of lines) {
    let kind = "ctx";
    if (line.startsWith("@@")) kind = "hunk";
    else if (line.startsWith("+") && !line.startsWith("+++")) kind = "add";
    else if (line.startsWith("-") && !line.startsWith("---")) kind = "del";
    pre.append(el("span", { class: "diff-line", "data-kind": kind, text: line }));
  }
  const stat = summarizeDiff(diffText);
  return el("details", { class: "diff-wrap" }, [
    el("summary", {
      class: "diff-header",
      text: `查看改动对比（+${stat.add} / -${stat.del} · ${stat.total} 行）`,
    }),
    pre,
  ]);
}

function renderEmpty(title, hint) {
  return el("div", { class: "empty-box" }, [
    el("p", { text: title }),
    hint ? el("p", { text: hint }) : null,
  ]);
}

export function renderSetupGuide(state, handlers) {
  const dash = state.dashboard;
  const svcReady = !state.transportError && dash?.service?.state === "ready";
  const needsPair = svcReady && dash?.enforcement === "active" && (dash?.connections?.length ?? 0) === 0;
  const isOfflineOnly = !state.transportError && !svcReady;
  const extId =
    globalThis.chrome?.runtime?.id && !globalThis.browser?.runtime?.id
      ? globalThis.chrome.runtime.id
      : "";
  const win = isWindowsPlatform();
  const hostCmd = formatInstallCommand({ isWindows: win, extId });
  const sampleProj = sampleProjectPath(win);

  let title;
  let desc;
  let steps;
  if (needsPair) {
    const origin = dash?.service?.origin || "";
    const hasPublicOrigin = /^https:\/\//i.test(origin);
    title = "配对 Gemini 网页连接";
    desc = hasPublicOrigin
      ? "本机服务已在线，将 MCP 地址贴入 Gemini 网页并确认配对码后点击重新检测即可。"
      : "本机服务当前以纯本地模式运行（未配置公网 HTTPS 地址，OAuth 元数据仍指向本机）。请先停掉当前 serve，再改用免费隧道或带 --origin 的反代方式重启后再配对。";
    steps = hasPublicOrigin
      ? [
          {
            num: "1",
            title: "复制 MCP 地址贴入 Gemini 网页",
            cmd: `${origin.replace(/\/$/, "")}/mcp`,
          },
          {
            num: "2",
            title: "在终端输入浏览器显示的配对码",
            cmd: "gemini-bridge approve <浏览器显示的配对码>",
          },
        ]
      : [
          {
            num: "1",
            title: "方式 A（推荐免费隧道）：先停掉当前 serve 再启动隧道获取 /mcp",
            cmd: "gemini-bridge tunnel",
          },
          {
            num: "2",
            title: "方式 B（自带 HTTPS 反代）：先停掉当前 serve 并指定公网域名重启",
            cmd: "gemini-bridge serve --origin https://<你的公网域名>",
          },
          {
            num: "3",
            title: "在终端输入浏览器显示的配对码",
            cmd: "gemini-bridge approve <浏览器显示的配对码>",
          },
        ];
  } else if (isOfflineOnly) {
    title = "本机 Gemini Bridge 服务未启动";
    desc = "浏览器已识别本机通信助手，启动服务后点下方重新检测即可使用。";
    steps = [
      { num: "1", title: "一键启动本机服务与免费 HTTPS 隧道（推荐）", cmd: "gemini-bridge tunnel" },
      { num: "2", title: "或仅启动纯本机服务（自带 HTTPS 反代时使用）", cmd: "gemini-bridge serve" },
    ];
  } else {
    title = "3 步连接本机 Gemini Bridge";
    desc = "扩展仅负责页内权限管控与审批；请先在终端完成一次本机助手安装。";
    steps = [
      { num: "1", title: "安装本机服务并注册当前浏览器", cmd: hostCmd },
      { num: "2", title: "登记允许 Gemini 访问的项目目录", cmd: `gemini-bridge add ${sampleProj}` },
      { num: "3", title: "同时启动本机服务与免费 HTTPS 隧道", cmd: "gemini-bridge tunnel" },
    ];
  }

  if (win && !needsPair) {
    title = "Windows 首次配置"; desc = isOfflineOnly
      ? "扩展已连接到本机助手，请启动服务并保持窗口开启。"
      : "若尚未安装，请先完整解压并运行一键安装。请从安装目录加载扩展，勿加载压缩包内副本。";
    steps = isOfflineOnly
      ? [{ num: "1", title: "双击桌面或安装目录中的启动入口，等待服务启动", cmd: "启动 Gemini Bridge.bat", hint: true }]
      : [{ num: "1", title: "复制当前扩展 ID，粘贴到安装器或「配对与修复.bat」选项 2", cmd: hostCmd },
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

  const card = el("section", { class: "setup-card", "aria-label": "连接本机服务引导" }, [
    el("h3", { class: "setup-title", text: title }),
    el("p", { class: "setup-desc", text: desc }),
  ]);

  const list = el("div", { class: "setup-steps" });
  for (const s of steps) {
    const copyBtn = el("button", { type: "button", class: "copy-btn", text: "复制" });
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(s.cmd);
        copyBtn.textContent = "已复制";
        setTimeout(() => {
          copyBtn.textContent = "复制";
        }, 1600);
      } catch {
        copyBtn.textContent = "请手动复制";
      }
    });
    list.append(
      el("div", { class: "setup-step" }, [
        el("div", { class: "setup-step-head" }, [
          el("span", { class: "setup-num", text: s.num }),
          el("span", { class: "setup-step-title", text: s.title }),
        ]),
        el("div", { class: "setup-cmd-row" }, [
          el("code", { class: "setup-cmd", text: s.cmd }),
          ...(s.hint ? [] : [copyBtn]),
        ]),
      ])
    );
  }
  card.append(list);

  const retryBtn = el("button", { type: "button", class: "btn btn-primary", text: "重新检测连接" });
  retryBtn.addEventListener("click", () => handlers.onRefreshAll());
  card.append(el("div", { class: "setup-foot" }, [retryBtn]));
  return card;
}

// ============================================================
// 1. 待审批面板
// ============================================================
export function renderApprovalsPanel(container, state, handlers) {
  container.replaceChildren();

  if (
    state.transportError ||
    state.dashboard?.service?.state !== "ready" ||
    (state.dashboard?.enforcement === "active" && (state.dashboard?.connections?.length ?? 0) === 0)
  ) {
    container.append(renderSetupGuide(state, handlers));
    return;
  }

  if (state.approvalsUnsupported) {
    container.append(
      renderEmpty(
        "审批队列接口尚未接入",
        "当前本机通信模块仅提供只读总览，待后端接入审批接口后这里会自动显示待确认操作。"
      )
    );
    return;
  }

  if (state.approvalsError) {
    container.append(renderEmpty("读取审批队列失败", state.approvalsError));
    return;
  }

  if (state.dashboard?.enforcement === "not_installed") {
    container.append(
      el("div", {
        class: "policy-notice",
        "data-tone": "preview",
        text: "后端尚未接入权限拦截。当前版本不会拦截请求，也不会产生待审批任务。",
      })
    );
  }

  const allItems = state.approvals;
  const pendingItems = allItems.filter((item) => item.status === "pending" || item.status === "running");
  const filter = state.approvalFilter;
  const visibleItems = filter === "pending" ? pendingItems : allItems;

  const filterRow = el("div", { class: "filter-row", role: "group", "aria-label": "筛选审批记录" }, [
    el("button", {
      type: "button",
      class: "filter-pill",
      "aria-pressed": String(filter === "pending"),
      text: `待处理 (${pendingItems.length})`,
    }),
    el("button", {
      type: "button",
      class: "filter-pill",
      "aria-pressed": String(filter === "all"),
      text: `全部 (${allItems.length})`,
    }),
  ]);
  filterRow.children[0].addEventListener("click", () => handlers.onFilterApprovals("pending"));
  filterRow.children[1].addEventListener("click", () => handlers.onFilterApprovals("all"));
  container.append(filterRow);

  if (visibleItems.length === 0) {
    const title = filter === "pending" ? "当前没有待审批的操作" : "暂无审批记录";
    const hint =
      filter === "pending" && allItems.length > 0
        ? "可以切到「全部」查看已拒绝、已过期或已执行的历史审批。"
        : "当策略设为「每次询问」且 Gemini 发起对应操作时，审批卡片会出现在这里。";
    container.append(renderEmpty(title, hint));
  } else {
    for (const item of visibleItems) {
    const meta = APPROVAL_STATUS_META[item.status] ?? { label: item.status, tone: "neutral" };
    const busy = state.decidingIds.has(item.id);
    const activeOrbit = item.status === "pending" || item.status === "running";
    const highRisk = isHighRiskItem(item);
    const titleText = formatAction(item.action, item.actionLabel);

    const card = el("article", {
      class: activeOrbit ? "approval-card approval-card-orbit" : "approval-card",
      "data-status": item.status,
      "data-risk": highRisk ? "high" : "normal",
      "aria-label": `${titleText}，状态：${meta.label}`,
    });

    let bodyTarget = card;
    if (activeOrbit) {
      const durMs = item.status === "running" ? 3400 : 5600;
      const delayStr = `-${((performance.now() % durMs) / 1000).toFixed(3)}s`;
      const haloOrbit = el("div", { class: "approval-orbit-disc" });
      haloOrbit.style.animationDelay = delayStr;
      const ringOrbit = el("div", { class: "approval-orbit-disc" });
      ringOrbit.style.animationDelay = delayStr;
      bodyTarget = el("div", { class: "approval-card-body" });
      card.append(
        el("div", { class: "approval-orbit-halo", "aria-hidden": "true" }, [haloOrbit]),
        el("div", { class: "approval-orbit-ring", "aria-hidden": "true" }, [ringOrbit]),
        bodyTarget
      );
    }

    bodyTarget.append(
      el("div", { class: "approval-head" }, [
        el("h3", { class: "approval-title", text: titleText }),
        el("span", { class: "tag", "data-tone": meta.tone, text: meta.label }),
      ])
    );

    bodyTarget.append(
      el("div", { class: "approval-meta" }, [
        el("span", { text: `项目：${item.projectId || "未指定"}` }),
        el("span", { text: `来源：${item.source || item.connectionId || "未知连接"}` }),
      ])
    );

    if (item.impact) {
      bodyTarget.append(el("p", { class: "approval-impact", text: item.impact }));
    }

    if (typeof item.command === "string" && item.command.trim()) {
      const cmdBox = el("div", { class: "cmd-code-box" }, [
        el("div", { class: "cmd-code-line" }, [
          el("span", { class: "cmd-code-prompt", text: "$", "aria-hidden": "true" }),
          el("span", { text: item.command }),
        ]),
        item.cwd ? el("div", { class: "cmd-code-cwd", text: `目录：${item.cwd}` }) : null,
      ]);
      bodyTarget.append(cmdBox);
    } else if (Array.isArray(item.targets) && item.targets.length > 0) {
      const ul = el("ul", { class: "target-list", "aria-label": "目标路径或对象" });
      for (const t of item.targets) {
        ul.append(el("li", { text: t }));
      }
      bodyTarget.append(ul);
    }

    if (item.diff) {
      bodyTarget.append(renderDiff(item.diff));
    }

    const timeNode = el("span", { class: "approval-time" });
    if (item.status === "pending") {
      timeNode.setAttribute("data-countdown-for", item.id);
      timeNode.setAttribute("data-expires-at", item.expiresAt);
      timeNode.textContent = formatRemaining(item.expiresAt);
    } else if (item.status === "running") {
      timeNode.textContent = "";
    } else {
      timeNode.textContent = `发起于 ${formatTime(item.createdAt)}`;
    }

    const foot = el("div", { class: "approval-foot" }, [timeNode]);

    if (item.status === "pending") {
      const allowOnceBtn = el("button", {
        type: "button",
        class: "btn btn-primary",
        disabled: busy,
        text: busy ? "提交中…" : "允许一次",
      });
      allowOnceBtn.addEventListener("click", () => handlers.onDecideApproval(item.id, "allow_once"));

      const rawAllowOpts = Array.isArray(item.allowOptions)
        ? item.allowOptions.filter((o) => o && typeof o.decision === "string" && typeof o.label === "string")
        : [];
      let allowMultiNode;
      if (rawAllowOpts.length >= 2) {
        const chosen = state.allowChoiceById?.get(item.id);
        const selectedOpt = rawAllowOpts.find((o) => o.decision === chosen) || rawAllowOpts[0];
        const menuOpen = state.allowMenuItemId === item.id;
        const mainBtn = el("button", {
          type: "button",
          class: "split-btn-main",
          disabled: busy,
          title: selectedOpt.hint || selectedOpt.label,
          text: selectedOpt.label,
        });
        mainBtn.addEventListener("click", () => handlers.onDecideApproval(item.id, selectedOpt.decision));
        const caretBtn = el("button", {
          type: "button",
          class: "split-btn-caret",
          disabled: busy,
          title: "切换放行范围（同类命令 / 所有命令）",
          "aria-label": "切换放行范围",
          "aria-haspopup": "menu",
          "aria-expanded": String(menuOpen),
          text: menuOpen ? "▴" : "▾",
        });
        caretBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          handlers.onToggleAllowMenu?.(item.id);
        });
        const splitWrap = el("div", { class: "split-btn-wrap" }, [
          el("div", { class: "split-btn" }, [mainBtn, caretBtn]),
        ]);
        if (menuOpen) {
          const menu = el("div", { class: "split-menu", role: "menu", "aria-label": "放行范围" });
          for (const opt of rawAllowOpts) {
            const picked = opt.decision === selectedOpt.decision;
            const optBtn = el(
              "button",
              {
                type: "button",
                class: "split-opt",
                role: "menuitemradio",
                "aria-checked": String(picked),
              },
              [
                el("span", { class: "split-opt-body" }, [
                  el("span", { class: "split-opt-title", text: opt.label }),
                  opt.hint ? el("span", { class: "split-opt-hint", text: opt.hint }) : null,
                ]),
                picked ? el("span", { class: "split-opt-check", text: "✓" }) : null,
              ]
            );
            optBtn.addEventListener("click", (ev) => {
              ev.stopPropagation();
              handlers.onPickAllowOption?.(item.id, opt.decision);
            });
            menu.append(optBtn);
          }
          splitWrap.append(menu);
        }
        allowMultiNode = splitWrap;
      } else if (rawAllowOpts.length === 1) {
        const onlyOpt = rawAllowOpts[0];
        allowMultiNode = el("button", {
          type: "button",
          class: "btn btn-tonal",
          disabled: busy,
          title: onlyOpt.hint || onlyOpt.label,
          text: onlyOpt.label,
        });
        allowMultiNode.addEventListener("click", () => handlers.onDecideApproval(item.id, onlyOpt.decision));
      }

      const denyBtn = el("button", {
        type: "button",
        class: "btn btn-danger",
        disabled: busy,
        text: "拒绝",
      });
      denyBtn.addEventListener("click", () => handlers.onDecideApproval(item.id, "deny"));

      foot.append(el("div", { class: "btn-group" }, [allowOnceBtn, allowMultiNode, denyBtn]));
    } else if (item.status === "running") {
      foot.append(
        el("div", { class: "running-inline", role: "status", "aria-live": "polite" }, [
          el("span", { class: "spinner", "aria-hidden": "true" }),
          el("span", { text: "执行中" }),
        ])
      );
    }

    bodyTarget.append(foot);
    container.append(card);
    }
  }

  if (handlers?.onEnqueueNote) {
    container.append(renderOwnerNotesSection(state, handlers));
  }
}

const OWNER_NOTE_STATUS_META = {
  queued: { label: "排队中", tone: "ask" },
  delivered: { label: "已送达", tone: "allow" },
  cancelled: { label: "已撤回", tone: "neutral" },
  expired: { label: "已过期", tone: "neutral" },
};

export function renderOwnerNotesSection(state, handlers) {
  const notes = Array.isArray(state.dashboard?.ownerNotes) ? state.dashboard.ownerNotes : [];
  const queuedCount = notes.filter((n) => n.status === "queued").length;
  const mode = state.noteMode === "steer" ? "steer" : "note";
  const connections = Array.isArray(state.dashboard?.connections) ? state.dashboard.connections : [];
  const selectedCid = state.noteCid || "*";
  const draft = state.noteDraft ?? "";
  const submitting = Boolean(state.noteSubmitting);

  const section = el("section", { class: "notes-card", "aria-label": "中途插话" });

  const head = el("div", { class: "notes-head" }, [
    el("div", { class: "notes-title-wrap" }, [
      el("h3", { class: "notes-title", text: "中途插话" }),
      queuedCount > 0
        ? el("span", { class: "tag", "data-tone": "ask", text: `排队中 ${queuedCount}` })
        : null,
    ]),
    el("div", { class: "notes-mode-group", role: "group", "aria-label": "插话类型" }, [
      el("button", {
        type: "button",
        class: "notes-mode-btn",
        "data-mode": "note",
        "aria-pressed": String(mode === "note"),
        disabled: submitting,
        text: "普通补充",
      }),
      el("button", {
        type: "button",
        class: "notes-mode-btn",
        "data-mode": "steer",
        "aria-pressed": String(mode === "steer"),
        disabled: submitting,
        text: "转向打断",
      }),
    ]),
  ]);
  const [noteBtn, steerBtn] = head.querySelectorAll(".notes-mode-btn");
  noteBtn.addEventListener("click", () => handlers.onNoteModeChange?.("note"));
  steerBtn.addEventListener("click", () => handlers.onNoteModeChange?.("steer"));
  section.append(head);

  section.append(
    el("p", {
      class: mode === "steer" ? "notes-hint warn" : "notes-hint",
      text:
        mode === "steer"
          ? "会在写入或命令启动前拦下操作，直接返回你的原话让 Gemini 转向。"
          : "随下一次工具结果送达一次，不中断当前执行；排队超 30 分钟自动过期。",
    })
  );

  if (connections.length > 1) {
    const cidSel = el("select", {
      class: "select-input notes-cid-select",
      "aria-label": "目标连接",
      disabled: submitting,
    });
    cidSel.append(el("option", { value: "*", text: "全部连接" }));
    for (const c of connections) {
      cidSel.append(el("option", { value: c.id, text: c.label || c.id }));
    }
    cidSel.value = connections.some((c) => c.id === selectedCid) ? selectedCid : "*";
    cidSel.addEventListener("change", () => handlers.onNoteCidChange?.(cidSel.value));
    section.append(cidSel);
  }

  const sendBtn = el("button", {
    type: "button",
    class: mode === "steer" ? "btn btn-danger notes-send-btn" : "btn btn-primary notes-send-btn",
    "data-action": "note-send",
    disabled: submitting || !draft.trim(),
    text: submitting ? "发送中…" : mode === "steer" ? "发送转向" : "发送补充",
  });

  const textarea = el("textarea", {
    class: "notes-textarea",
    rows: "2",
    "data-note-input": "1",
    disabled: submitting,
    placeholder:
      mode === "steer"
        ? "输入转向指令（Enter 发送，Shift+Enter 换行）"
        : "输入补充说明（Enter 发送，Shift+Enter 换行）",
    "aria-label": "中途插话内容",
  });
  textarea.value = draft;
  textarea.addEventListener("input", () => {
    handlers.onNoteDraftChange?.(textarea.value);
    sendBtn.disabled = submitting || !textarea.value.trim();
  });
  textarea.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      if (!submitting && textarea.value.trim()) handlers.onEnqueueNote?.();
    }
  });
  sendBtn.addEventListener("click", () => handlers.onEnqueueNote?.());

  section.append(el("div", { class: "notes-composer" }, [textarea, sendBtn]));

  if (notes.length > 0) {
    const list = el("ul", { class: "notes-list", "aria-label": "最近插话记录" });
    const connMap = new Map(connections.map((c) => [c.id, c.label || c.id]));
    for (const note of notes.slice(0, 10)) {
      const stMeta = OWNER_NOTE_STATUS_META[note.status] ?? { label: note.status, tone: "neutral" };
      const isSteer = note.mode === "steer";
      const cancelling = Boolean(state.cancellingNoteIds?.has(note.id));

      const rowHead = el("div", { class: "note-item-head" }, [
        el("div", { class: "note-item-tags" }, [
          el("span", {
            class: "tag",
            "data-tone": isSteer ? "deny" : "neutral",
            text: isSteer ? "转向" : "补充",
          }),
          el("span", { class: "tag", "data-tone": stMeta.tone, text: stMeta.label }),
        ]),
        el("span", { class: "note-item-time", text: formatTime(note.createdAt) }),
      ]);

      const li = el(
        "li",
        {
          class: "note-item",
          "data-note-id": note.id,
          "data-status": note.status,
          "data-mode": note.mode,
        },
        [rowHead, el("p", { class: "note-item-text", text: note.text })]
      );

      const metaParts = [];
      if (note.deliveredTool) metaParts.push(`送达：${formatAction(note.deliveredTool)}`);
      if (note.cid && note.cid !== "*") metaParts.push(`连接：${connMap.get(note.cid) || note.cid}`);

      if (metaParts.length > 0 || note.status === "queued") {
        const foot = el("div", { class: "note-item-foot" }, [
          el("span", { class: "note-item-meta", text: metaParts.join(" · ") }),
        ]);
        if (note.status === "queued" && handlers?.onCancelNote) {
          const cancelBtn = el("button", {
            type: "button",
            class: "btn btn-ghost notes-cancel-btn",
            "data-action": "note-cancel",
            "data-note-id": note.id,
            disabled: cancelling,
            text: cancelling ? "撤回中…" : "撤回",
          });
          cancelBtn.addEventListener("click", () => handlers.onCancelNote(note.id));
          foot.append(cancelBtn);
        }
        li.append(foot);
      }

      list.append(li);
    }
    section.append(list);
  }

  return section;
}

// ============================================================
// 2. 权限面板（动态渲染已安装插件权限，无插件时保持通用极简）
// ============================================================
function renderTriSwitch(label, value, disabled, onChange) {
  const group = el("div", {
    class: "tri-switch",
    role: "radiogroup",
    "aria-label": `${label} 权限`,
  });

  const buttons = TRI_OPTIONS.map((opt) => {
    const checked = value === opt.value;
    const btn = el("button", {
      type: "button",
      class: "tri-opt",
      role: "radio",
      "aria-checked": String(checked),
      "data-val": opt.value,
      tabindex: checked ? "0" : "-1",
      disabled,
      text: opt.label,
    });
    btn.addEventListener("click", () => {
      if (!disabled && value !== opt.value) onChange(opt.value);
    });
    btn.addEventListener("keydown", (event) => {
      if (disabled) return;
      const idx = TRI_OPTIONS.findIndex((o) => o.value === opt.value);
      let nextIdx = -1;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") {
        nextIdx = (idx + 1) % TRI_OPTIONS.length;
      } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
        nextIdx = (idx - 1 + TRI_OPTIONS.length) % TRI_OPTIONS.length;
      }
      if (nextIdx >= 0) {
        event.preventDefault();
        onChange(TRI_OPTIONS[nextIdx].value, true);
      }
    });
    return btn;
  });

  group.append(...buttons);
  return group;
}

function renderPolicyRow({ name, desc, warn, value, disabled, onChange }) {
  return el("div", { class: "policy-row" }, [
    el("div", { class: "policy-row-meta" }, [
      el("span", { class: "policy-row-name", text: name }),
      desc ? el("span", { class: warn ? "policy-row-desc warn" : "policy-row-desc", text: desc }) : null,
    ]),
    renderTriSwitch(name, value, disabled, onChange),
  ]);
}

function renderSessionTicketsPrefCard(state, handlers) {
  const dash = state.dashboard;
  if (
    !dash ||
    !handlers?.onToggleDisableSessionTickets ||
    !(
      dash?.capabilities?.preferencesToggle ||
      dash?.capabilities?.sessionTicketsToggle ||
      typeof dash?.preferences?.disableSessionTickets === "boolean"
    )
  ) {
    return null;
  }
  const ticketsDisabled =
    typeof dash?.preferences?.disableSessionTickets === "boolean"
      ? dash.preferences.disableSessionTickets
      : dash?.capabilities?.sessionTickets === false;
  const saving = Boolean(state.sessionTicketsSaving);
  const toggleBtn = el("button", {
    type: "button",
    class: ticketsDisabled ? "btn btn-primary" : "btn",
    role: "switch",
    "data-action": "panel-toggle-disable-session-tickets",
    "aria-checked": String(ticketsDisabled),
    disabled: saving,
    text: saving ? "保存中…" : ticketsDisabled ? "已开启（免凭证）" : "未开启（需填凭证）",
  });
  toggleBtn.addEventListener("click", (event) => {
    if (event?.isTrusted === false || saving) return;
    handlers.onToggleDisableSessionTickets(!ticketsDisabled);
  });
  return el("section", { class: "policy-group", "aria-label": "全局会话设置" }, [
    el("div", {
      class: "policy-group-head",
      text: "全局会话设置 · 网页 / 桌面快捷方式（cli app）共用",
    }),
    el("div", { class: "policy-row" }, [
      el("div", { class: "policy-row-meta" }, [
        el("span", { class: "policy-row-name", text: "免会话编号（关闭 GB-... 凭证）" }),
        el("span", {
          class: "policy-row-desc",
          text: "开启后不再要求在对话首句填入「会话编号：GB-...」，持久保存至本机",
        }),
      ]),
      el("div", { class: "btn-group" }, [toggleBtn]),
    ]),
  ]);
}

// Both permission surfaces consume the server's activity order. Never silently
// retarget an existing draft or a risk confirmation when a link disappears.
export function syncConnectionSelection(state) {
  const dash = state.dashboard;
  const prior = state.selectedConnectionId;
  if (dash.connections.some((c) => c.id === prior)) return false;
  const next = dash.connections[0]?.id ?? (dash.enforcement === "active" ? "" : "preview");
  if (next === prior) return false;
  state.selectedConnectionId = next;
  state.riskConfirm = null;
  state.policySaveState = "idle";
  return true;
}

export function renderConnectionControls(container, state, handlers, overlay = false) {
  const { connections, lastToolCall, policies } = state.dashboard;
  const selected = connections.find((c) => c.id === state.selectedConnectionId);
  if (!selected || (connections.length === 1 && !selected.revocable)) return;
  const busy = state.policySaveState === "saving" || Boolean(state.revokingConnection);
  const wrap = el("section", { class: "gb-connection-box", "aria-label": "管理连接身份" });
  const row = el("div", { class: "gb-connection-row" });
  const button = (action, text) => el("button", {
    type: "button", class: overlay ? "gb-btn-ghost" : "btn", "data-action": action, text, disabled: busy,
  });
  const label = (c) => c.label || ("Gemini · " + c.id.slice(-8));
  const select = el("select", {
    id: "perm-conn-select", class: overlay ? "gb-select" : "connection-select",
    "aria-label": "连接身份", disabled: busy,
  });
  const choose = (id) => {
    if (busy || state.revokingConnection || id === selected.id) return;
    if (state.policyDirty && !globalThis.confirm?.("切换连接将放弃当前未保存的权限修改，继续吗？")) {
      select.value = selected.id;
      return;
    }
    handlers.onSelectConnection(id);
  };
  if (connections.length > 1) {
    row.append(el("label", { for: "perm-conn-select", text: "连接身份" }), select);
    for (const c of connections) {
      const tags = [];
      if (c === connections[0]) tags.push(c.lastSeenAt ? "最近活跃" : "最新配对");
      if (!(policies ?? []).some(p => p.projectId === state.selectedProjectId && p.policy?.connectionId === c.id)) {
        tags.push("当前项目无策略");
      }
      const opt = el("option", { value: c.id, text: label(c) + (tags.length ? "（" + tags.join(" · ") + "）" : "") });
      opt.selected = c.id === selected.id;
      select.append(opt);
    }
    select.value = selected.id;
    select.addEventListener("change", () => choose(select.value));
  } else {
    row.append(el("span", { text: "连接身份 · " + label(selected) }));
  }
  if (selected.revocable === true && handlers.onRevokeConnection) {
    const revoke = button("revoke-connection", "吊销此连接");
    revoke.addEventListener("click", async (event) => {
      if (event.isTrusted !== true || document.hidden || state.revokingConnection ||
          state.selectedConnectionId !== selected.id || state.policySaveState === "saving") return;
      const warning = selected === connections[0] ? "这是最近活跃或最新配对的连接。" : "";
      if (!globalThis.confirm?.("确定吊销 " + label(selected) + "？" + warning +
          "该连接将立即失效，未保存的修改将丢失。保留本机策略及历史记录，恢复使用需重新配对。")) return;
      state.revokingConnection = selected.id;
      revoke.disabled = select.disabled = true;
      try {
        await handlers.onRevokeConnection(selected.id, true);
      } catch (error) {
        const message = error?.message || "吊销失败，请刷新后重试。";
        if (handlers.onConnectionError) handlers.onConnectionError(message);
        else wrap.append(el("div", { role: "alert", text: message }));
      } finally {
        state.revokingConnection = null;
        revoke.disabled = select.disabled = false;
      }
    });
    row.append(revoke);
  }
  wrap.append(row);
  const denied = lastToolCall?.status === "denied" &&
    connections.find((c) => c.id === lastToolCall.connectionId && c.id !== selected.id);
  if (denied) {
    const jump = button("switch-denied-connection", "切换到该连接");
    jump.addEventListener("click", () => choose(denied.id));
    wrap.append(el("div", { class: "gb-connection-alert", role: "status" }, [
      el("span", { text: "最近一次被拒请求来自 " + label(denied) + "，当前正在编辑 " + label(selected) + "。" }), jump,
    ]));
  }
  container.append(wrap);
}

export function renderPermissionsPanel(container, state, handlers) {
  container.replaceChildren();

  if (
    state.transportError ||
    state.dashboard?.service?.state !== "ready" ||
    (state.dashboard?.enforcement === "active" && (state.dashboard?.connections?.length ?? 0) === 0)
  ) {
    container.append(renderSetupGuide(state, handlers));
    const prefCard = renderSessionTicketsPrefCard(state, handlers);
    if (prefCard) container.append(prefCard);
    return;
  }

  const dash = state.dashboard;
  if (!state.riskConfirm) renderConnectionControls(container, state, handlers);
  const notInstalled = dash.enforcement !== "active";
  if (notInstalled) {
    container.append(
      el("div", {
        class: "policy-notice",
        "data-tone": "preview",
        text: "后端尚未接入权限拦截。以下开关仅作界面预览，修改不会改变本机当前权限。",
      })
    );
  }

  if (dash.projects.length === 0) {
    container.append(
      renderEmpty(
        dash.registry === "ready" ? "还没有可配置的项目" : "本机项目清单暂不可用",
        `运行 \`gemini-bridge add ${sampleProjectPath()}\` 添加至少一个项目后，这里会按项目分别配置权限。`
      )
    );
    return;
  }

  const noRealConnection = !notInstalled && dash.connections.length === 0;
  if (noRealConnection) {
    container.append(renderSetupGuide(state, handlers));
    return;
  }

  const project = dash.projects.find((p) => p.id === state.selectedProjectId) ?? dash.projects[0];
  const draft = state.policyDraft;
  if (!draft) return;

  const plugins = Array.isArray(dash.plugins) ? dash.plugins : [];
  const isSaving = state.policySaveState === "saving";
  const controlsDisabled = isSaving;

  if (dash.projects.length > 1) {
    const projSelect = el("select", { id: "perm-proj-select" });
    for (const p of dash.projects) {
      const opt = el("option", { value: p.id, text: p.isDefault ? `${p.id}（默认）` : p.id });
      if (p.id === state.selectedProjectId) opt.selected = true;
      projSelect.append(opt);
    }
    projSelect.addEventListener("change", () => handlers.onSelectProject(projSelect.value));
    container.append(
      el("div", { class: "field-grid" }, [
        el("div", { class: "field" }, [
          el("label", { for: "perm-proj-select", text: "项目" }),
          projSelect,
        ]),
      ])
    );
  }

  if (state.riskConfirm) {
    const req = state.riskConfirm;
    const box = el("section", { class: "risk-confirm", role: "alertdialog", "aria-label": "高风险确认" }, [
      el("h3", { class: "risk-title", text: "确认开启「完全放开」？" }),
      el("p", { class: "risk-msg", text: RISK_PROMPT_LOCAL }),
    ]);

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(req.checked);

    const confirmBtn = el("button", {
      type: "button",
      class: "btn btn-danger-solid",
      disabled: !req.checked,
      text: "确认",
    });

    const checkLabel = el(
      "label",
      { class: "risk-check", "data-checked": String(Boolean(req.checked)) },
      [checkbox, el("span", { text: RISK_CHECK_TEXT })]
    );

    checkbox.addEventListener("change", () => {
      handlers.onToggleRiskChecked(checkbox.checked);
      checkLabel.setAttribute("data-checked", String(checkbox.checked));
      confirmBtn.disabled = !checkbox.checked;
    });

    const cancelBtn = el("button", { type: "button", class: "btn btn-ghost", text: "取消" });
    cancelBtn.addEventListener("click", () => handlers.onCancelRiskConfirm());
    confirmBtn.addEventListener("click", () => handlers.onConfirmAutoAll());

    box.append(checkLabel, el("div", { class: "risk-foot" }, [cancelBtn, confirmBtn]));
    container.append(box);
    return;
  }

  const effectivePolicy = state.policyBaseline || draft;
  const summary = describePolicySummary(effectivePolicy, project, plugins);
  const simpleMode = summary.mode;

  const approveCard = el(
    "button",
    {
      type: "button",
      class: "mode-card",
      role: "radio",
      "aria-checked": String(simpleMode === "approve"),
      disabled: controlsDisabled,
    },
    [
      el("span", { class: "mode-card-title" }, [
        "审批",
        simpleMode === "approve" ? el("span", { class: "tag", "data-tone": "ask", text: "已启用" }) : null,
      ]),
      el("span", { class: "mode-card-desc", text: "读取自动放行；修改、任务与高危操作先弹卡片由你确认。" }),
    ]
  );
  approveCard.addEventListener("click", () => handlers.onApplyApproveMode());

  const autoCard = el(
    "button",
    {
      type: "button",
      class: "mode-card",
      role: "radio",
      "aria-checked": String(simpleMode === "auto"),
      "data-danger": "true",
      disabled: controlsDisabled,
    },
    [
      el("span", { class: "mode-card-title" }, [
        "自动放行（完全放开）",
        simpleMode === "auto" ? el("span", { class: "tag", "data-tone": "deny", text: "已启用" }) : null,
      ]),
      el("span", {
        class: "mode-card-desc",
        text: "全部本机权限均自动放行，不再询问（网页确认仍由你在前台手动处理）。",
      }),
    ]
  );
  autoCard.addEventListener("click", () => {
    if (simpleMode === "auto") return;
    handlers.onRequestAutoAll();
  });

  container.append(
    el("div", { class: "mode-grid", role: "radiogroup", "aria-label": "权限模式" }, [
      approveCard,
      autoCard,
    ])
  );

  if (simpleMode === "custom") {
    const customNote = summary.detail
      ? `当前已生效：${summary.label}（${summary.detail}）`
      : `当前已生效：${summary.label}`;
    container.append(
      el("div", {
        class: "policy-notice",
        "data-tone": summary.elevated ? "warn" : "info",
        text: state.policyDirty ? `${customNote} · 下方有未保存改动` : customNote,
      })
    );
  }

  if (state.policySaveState === "error") {
    const errBox = el("div", { class: "policy-notice", "data-tone": "error" }, [
      el("div", { text: state.policySaveMessage || "保存失败，请重试。" }),
    ]);
    if (state.policySaveCode === "revision_conflict") {
      const reloadBtn = el("button", { type: "button", class: "btn", text: "重新加载最新配置", style: "margin-top:6px;" });
      reloadBtn.addEventListener("click", () => handlers.onRefreshAll());
      errBox.append(reloadBtn);
    }
    container.append(errBox);
  }

  const moreBtn = el("button", {
    type: "button",
    class: "more-toggle",
    "aria-expanded": String(Boolean(state.moreSettingsOpen)),
    text: state.moreSettingsOpen ? "收起更多设置 ▾" : "更多设置（细分权限与高危项） ▸",
  });
  moreBtn.addEventListener("click", () => handlers.onToggleMoreSettings());
  container.append(moreBtn);

  if (!state.moreSettingsOpen) return;

  const hasCommandCap = Boolean(dash.capabilities?.command || Object.prototype.hasOwnProperty.call(draft, "command"));
  const baseRows = [
    el("div", { class: "policy-group-head", text: `项目基础权限 · ${project.id}（v${state.policyRevision}）` }),
    renderPolicyRow({
      name: "读取文件与代码搜索",
      desc: "查看文件内容、目录结构、Git 状态与差异",
      value: draft.read,
      disabled: controlsDisabled,
      onChange: (v, focus) => handlers.onChangePolicyField("read", v, focus),
    }),
    renderPolicyRow({
      name: "修改文件（补丁 / 写入）",
      desc: "仅影响普通代码与文件修改，不包含删除、推送或电源操作",
      value: draft.write,
      disabled: controlsDisabled,
      onChange: (v, focus) => handlers.onChangePolicyField("write", v, focus),
    }),
  ];
  if (hasCommandCap) {
    baseRows.push(
      renderPolicyRow({
        name: "运行命令行",
        desc: "以当前系统账号权限执行终端命令（支持按同类或全部放行，可触及项目外路径）",
        warn: draft.command === "allow",
        value: draft.command ?? "deny",
        disabled: controlsDisabled,
        onChange: (v, focus) => handlers.onChangePolicyField("command", v, focus),
      })
    );
    const prefixes = Array.isArray(draft.commandAllowPrefixes)
      ? draft.commandAllowPrefixes.filter((p) => typeof p === "string" && p.trim())
      : [];
    if (prefixes.length > 0 && draft.command === "ask") {
      baseRows.push(
        el("div", { class: "prefix-bar", "aria-label": "已放行的同类命令" }, [
          el("span", { class: "prefix-label", text: "已放行同类：" }),
          ...prefixes.map((prefix) => {
            const delBtn = el("button", {
              type: "button",
              class: "prefix-del",
              disabled: controlsDisabled,
              title: `撤销始终允许 ${prefix}`,
              "aria-label": `撤销始终允许 ${prefix}`,
              text: "×",
            });
            delBtn.addEventListener("click", () => handlers.onRemoveCommandPrefix?.(prefix));
            return el("span", { class: "prefix-chip" }, [el("span", { text: prefix }), delBtn]);
          }),
        ])
      );
    }
  }
  const baseGroup = el("section", { class: "policy-group", "aria-label": "基础读写权限" }, baseRows);
  container.append(baseGroup);

  const taskGroup = el("section", { class: "policy-group", "aria-label": "项目预设任务权限" }, [
    el("div", { class: "policy-group-head", text: "允许执行的预设任务" }),
  ]);
  if (project.tasks.length === 0) {
    taskGroup.append(
      el("div", { class: "policy-row" }, [
        el("span", { class: "policy-row-desc", text: "该项目未登记预设任务。" }),
      ])
    );
  } else {
    for (const taskName of project.tasks) {
      taskGroup.append(
        renderPolicyRow({
          name: taskName,
          desc: `项目预设任务：${taskName}`,
          value: draft.tasks?.[taskName] ?? "deny",
          disabled: controlsDisabled,
          onChange: (v, focus) => handlers.onChangeTaskPolicy(taskName, v, focus),
        })
      );
    }
  }
  container.append(taskGroup);

  // 动态渲染已安装插件的权限分组（未安装任何插件时完全不显示）
  if (plugins.length > 0) {
    const pluginGroup = el("section", { class: "policy-group", "aria-label": "已安装插件权限" }, [
      el("div", { class: "policy-group-head", text: `已安装扩展插件 · ${plugins.length}` }),
    ]);
    for (const pl of plugins) {
      pluginGroup.append(
        renderPolicyRow({
          name: pl.name || pl.id,
          desc: pl.description || `插件权限组：${pl.permissionKey}`,
          warn: pl.risk === "high",
          value: draft.plugins?.[pl.permissionKey] ?? "deny",
          disabled: controlsDisabled,
          onChange: (v, focus) => handlers.onChangePluginPolicy(pl.permissionKey, v, focus),
        })
      );
    }
    container.append(pluginGroup);
  }

  const dangerGroup = el(
    "section",
    { class: "policy-group policy-group-danger", "aria-label": "高危操作独立权限" },
    [
      el("div", { class: "policy-group-head", text: "高危操作 · 独立管控（不跟随写入放开）" }),
      renderPolicyRow({
        name: "删除文件",
        desc: "移入系统回收站仍需单独授权，不会随「修改文件」自动允许",
        value: draft.delete,
        disabled: controlsDisabled,
        onChange: (v, focus) => handlers.onChangePolicyField("delete", v, focus),
      }),
      renderPolicyRow({
        name: "Git 推送",
        desc: "向远端仓库推送提交，独立控制",
        value: draft.push,
        disabled: controlsDisabled,
        onChange: (v, focus) => handlers.onChangePolicyField("push", v, focus),
      }),
      renderPolicyRow({
        name: "电源控制（关机 / 待机）",
        desc: "关联当前连接与所选项目，但操作影响整台电脑，请谨慎放开",
        warn: true,
        value: draft.power,
        disabled: controlsDisabled,
        onChange: (v, focus) => handlers.onChangePolicyField("power", v, focus),
      }),
    ]
  );
  container.append(dangerGroup);

  const prefCard = renderSessionTicketsPrefCard(state, handlers);
  if (prefCard) container.append(prefCard);

  const saveBar = el("div", { class: "save-bar" });
  const statusEl = el("div", { class: "save-bar-status" });

  if (notInstalled) {
    statusEl.textContent = "后端尚未接入权限保存（当前仅预览效果，未修改本机规则）";
  } else if (state.policySaveState === "saving") {
    statusEl.textContent = "正在保存权限到本机服务…";
  } else if (state.policySaveState === "error") {
    statusEl.setAttribute("data-tone", "error");
    statusEl.textContent = state.policySaveMessage || "保存失败，请重试。";
  } else if (state.policyDirty) {
    statusEl.textContent = "有尚未保存的权限改动";
  } else if (state.policySaveState === "saved") {
    statusEl.setAttribute("data-tone", "allow");
    statusEl.textContent = `已保存（版本 v${state.policyRevision}）`;
  } else {
    statusEl.textContent =
      state.policyRevision === 0
        ? "当前连接尚未为此项目保存过规则，默认全部禁止"
        : `当前生效版本 v${state.policyRevision}`;
  }

  const actions = el("div", { class: "save-bar-actions" });
  const saveBtn = el("button", {
    type: "button",
    class: "btn btn-primary",
    disabled: notInstalled || isSaving || !state.policyDirty,
    text: notInstalled ? "后端未接入（仅预览）" : isSaving ? "保存中…" : "保存权限",
  });
  saveBtn.addEventListener("click", () => handlers.onSavePolicy());
  actions.append(saveBtn);

  if (state.policyDirty && !isSaving) {
    const resetBtn = el("button", { type: "button", class: "btn", text: "还原" });
    resetBtn.addEventListener("click", () => handlers.onResetPolicyDraft());
    actions.append(resetBtn);
  }

  if (state.policySaveCode === "revision_conflict") {
    const reloadBtn = el("button", { type: "button", class: "btn", text: "重新加载最新配置" });
    reloadBtn.addEventListener("click", () => handlers.onRefreshAll());
    actions.append(reloadBtn);
  }

  saveBar.append(statusEl, actions);
  container.append(saveBar);
}

// ============================================================
// 3. 总览面板
// ============================================================
export function renderOverviewPanel(container, state, handlers) {
  container.replaceChildren();

  if (state.transportError) {
    container.append(renderSetupGuide(state, handlers));
    return;
  }

  const dash = state.dashboard;
  if (!dash) {
    container.append(renderEmpty("正在读取本机状态…"));
    return;
  }

  const svcReady = dash.service?.state === "ready";
  const enforced = dash.enforcement === "active";

  const statGrid = el("section", { class: "stat-grid", "aria-label": "本机运行概况" }, [
    el("div", { class: "stat-tile" }, [
      el("span", { class: "stat-label", text: "本机服务" }),
      el("span", { class: "stat-value" }, [
        el("span", { class: "stat-dot", "data-tone": svcReady ? "allow" : "deny", "aria-hidden": "true" }),
        svcReady ? "在线" : "离线",
      ]),
    ]),
    el("div", { class: "stat-tile" }, [
      el("span", { class: "stat-label", text: "权限拦截" }),
      el("span", { class: "stat-value" }, [
        el("span", { class: "stat-dot", "data-tone": enforced ? "allow" : "ask", "aria-hidden": "true" }),
        enforced ? "已启用" : "未接入",
      ]),
    ]),
    el("div", { class: "stat-tile" }, [
      el("span", { class: "stat-label", text: "外部连接" }),
      el("span", { class: "stat-value", text: `${dash.connections.length} 个` }),
    ]),
    el("div", { class: "stat-tile" }, [
      el("span", { class: "stat-label", text: "待确认操作" }),
      el("span", { class: "stat-value", text: `${dash.pendingCount} 项` }),
    ]),
  ]);
  container.append(statGrid);

  if (!svcReady) {
    container.append(renderSetupGuide(state, handlers));
    return;
  }

  if (Array.isArray(dash.plugins) && dash.plugins.length > 0) {
    container.append(
      el("div", { class: "section-head" }, [
        el("h2", { class: "section-title", text: `已加载可选插件 · ${dash.plugins.length}` }),
      ])
    );
    const chips = el("div", { class: "task-chips", style: "margin-bottom:8px;" });
    for (const pl of dash.plugins) {
      chips.append(el("span", { class: "task-chip", text: pl.name || pl.id }));
    }
    container.append(chips);
  }

  container.append(
    el("p", {
      class: "section-sub",
      text:
        dash.mode === "preview"
          ? "当前为本地预览模式，仅展示演示数据，不会读写本机真实项目。"
          : "状态仅反映本机 Gemini Bridge 服务在线情况，不代表浏览器中的 Gemini 网页已关联或已登录。",
    })
  );

  container.append(
    el("div", { class: "section-head" }, [
      el("h2", { class: "section-title", text: `已登记项目 · ${dash.projects.length}` }),
    ])
  );

  if (dash.projects.length === 0) {
    container.append(
      renderEmpty(
        dash.registry === "ready" ? "还没有登记项目" : "本机项目清单暂不可用",
        `运行 \`gemini-bridge add ${sampleProjectPath()}\` 后，这里会列出项目目录与预设任务。`
      )
    );
    return;
  }

  const activeConnId = dash.connections.find(c => c.id === state.selectedConnectionId)?.id ?? dash.connections[0]?.id ?? "";

  const canRemove =
    Boolean(dash?.capabilities?.workspaceRemove || state.desktopInfo) &&
    typeof handlers?.onConfirmRemoveProject === "function";

  for (const project of dash.projects) {
    const polEntry = dash.policies.find(
      (p) => p.projectId === project.id && p.policy?.connectionId === activeConnId
    );
    const pol = polEntry?.policy;
    const summaryText = !enforced
      ? "权限拦截未接入"
      : pol
        ? `读:${TRI_SHORT[pol.read] ?? "禁"} / 写:${TRI_SHORT[pol.write] ?? "禁"} / 删:${TRI_SHORT[pol.delete] ?? "禁"}`
        : "未授权（默认全部禁止）";

    const card = el("article", { class: "project-item" }, [
      el("div", { class: "project-head" }, [
        el("span", { class: "project-name", text: project.id }),
        project.isDefault ? el("span", { class: "tag", "data-tone": "neutral", text: "默认登记" }) : null,
      ]),
      el("p", { class: "project-path mono", text: project.path }),
    ]);

    if (project.tasks.length > 0) {
      const chips = el("div", { class: "task-chips", "aria-label": "预设任务入口" });
      for (const taskName of project.tasks) {
        chips.append(el("span", { class: "task-chip", text: taskName }));
      }
      card.append(chips);
    } else {
      card.append(el("p", { class: "section-sub", text: "无预设任务" }));
    }

    const actions = el("div", { class: "project-actions" });
    const confirmingRemove = canRemove && state.removingProjectConfirmId === project.id;
    const removingThis = state.removingProjectId === project.id;

    if (confirmingRemove) {
      const confirmBtn = el("button", {
        type: "button",
        class: "btn btn-danger-solid",
        "data-action": "confirm-remove-workspace",
        "data-project-id": project.id,
        disabled: removingThis,
        title: "仅从已登记列表移除，不会删除本地目录",
        text: removingThis ? "移除中…" : "确认移除",
      });
      confirmBtn.addEventListener("click", () => handlers.onConfirmRemoveProject(project.id));
      const cancelBtn = el("button", {
        type: "button",
        class: "btn",
        "data-action": "cancel-remove-workspace",
        disabled: removingThis,
        text: "取消",
      });
      cancelBtn.addEventListener("click", () => handlers.onCancelRemoveProject());
      actions.append(confirmBtn, cancelBtn);
    } else {
      if (canRemove) {
        const removeBtn = el("button", {
          type: "button",
          class: "btn btn-danger",
          "data-action": "remove-workspace",
          "data-project-id": project.id,
          disabled: Boolean(state.removingProjectId),
          title: `仅从列表移除「${project.id}」，不删除本地目录`,
          text: "移除",
        });
        removeBtn.addEventListener("click", () => handlers.onRequestRemoveProject(project.id));
        actions.append(removeBtn);
      }
      const configBtn = el("button", {
        type: "button",
        class: "btn btn-tonal",
        text: "配置权限",
      });
      configBtn.addEventListener("click", () => handlers.onOpenProjectPermissions(project.id));
      actions.append(configBtn);
    }

    card.append(
      el("div", { class: "project-foot" }, [
        el("span", { text: confirmingRemove ? "仅从列表移除（不删本地目录）" : summaryText }),
        actions,
      ])
    );
    container.append(card);
  }
}

// ============================================================
// 4. 活动记录面板
// ============================================================
export function renderActivityPanel(container, state, handlers) {
  container.replaceChildren();

  if (state.transportError) {
    container.append(renderSetupGuide(state, handlers));
    return;
  }

  if (state.activityUnsupported) {
    container.append(
      renderEmpty(
        "活动记录接口尚未接入",
        "待后端接入 activity.list 后，这里会按时间倒序显示调用结果与可展开日志。"
      )
    );
    return;
  }

  if (state.activityError) {
    container.append(renderEmpty("读取活动记录失败", state.activityError));
    return;
  }

  if (state.activities.length === 0) {
    container.append(
      renderEmpty("暂无活动记录", "工具调用、审批决议与权限变更都会在这里留下记录。")
    );
    return;
  }

  for (const item of state.activities) {
    const meta = ACTIVITY_STATUS_META[item.status] ?? { label: item.status || "未知", tone: "neutral" };
    const card = el("article", { class: "activity-item" }, [
      el("div", { class: "activity-head" }, [
        el("span", { class: "activity-action", text: formatAction(item.action, item.actionLabel) }),
        el("span", { class: "tag", "data-tone": meta.tone, text: meta.label }),
      ]),
      el("div", { class: "activity-meta" }, [
        el("span", { text: item.projectId || "未指定项目" }),
        el("span", { text: item.source || item.connectionId || "未知来源" }),
        el("span", { text: formatTime(item.createdAt) }),
      ]),
      el("p", { class: "activity-summary", text: item.summary || "无摘要信息" }),
    ]);

    if (item.log !== null && item.log !== undefined && item.log !== "") {
      const details = el("details", {
        class: "log-details",
        open: state.expandedActivityIds.has(item.id),
      });
      details.append(
        el("summary", { text: "展开详细日志" }),
        el("pre", { class: "log-pre", text: item.log })
      );
      details.addEventListener("toggle", () => {
        handlers.onToggleActivityLog(item.id, details.open);
      });
      card.append(details);
    }

    container.append(card);
  }

  if (state.activityNextCursor) {
    const loadBtn = el("button", {
      type: "button",
      class: "btn",
      disabled: state.loadingMoreActivity,
      text: state.loadingMoreActivity ? "加载中…" : "加载更早记录",
    });
    loadBtn.addEventListener("click", () => handlers.onLoadMoreActivity());
    container.append(el("div", { style: "text-align:center;margin-top:10px;" }, [loadBtn]));
  }
}
