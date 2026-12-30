import { isVisibleRect } from "./geometry.js";
import { isElementVisibleForMention, normalizeConnectorName } from "./mentions.js";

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

export { TICKET_MARKER, appendPlainLine, extractTicketTokens, formatTicketMarker, getEditorPlainText, hasAnyMentionChipInEditor, isGeminiGeneratingInDoc, moveCaretToEnd, stripInvisibleEditorText };
