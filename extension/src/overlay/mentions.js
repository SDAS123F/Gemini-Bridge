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

export { isElementVisibleForMention, isNonConnectorMenuText, normalizeConnectorName };
