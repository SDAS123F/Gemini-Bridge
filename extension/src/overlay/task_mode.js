import { getEditorPlainText, stripInvisibleEditorText } from "./composer.js";

function isBlankNewChatPath(pathname) {
  const p = String(pathname || "unknown").split("?")[0].split("#")[0].replace(/\/+$/, "") || "/";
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

export async function ensureGeminiTaskModeOnNewChat(doc, location, editor) {
  const skip = (reason) => ({switched: false, reason});
  const path = location.pathname;
  const ready = () => doc.hasFocus?.() && !doc.hidden && location.pathname === path &&
    isBlankNewChatPath(path) && editor?.isConnected && !stripInvisibleEditorText(getEditorPlainText(editor)) &&
    !doc.querySelector('[role="dialog"],dialog[open]');
  try {
    if (!ready()) return skip("manual");
    const pairs = [];
    for (const group of doc.querySelectorAll('[role="tablist"],[role="radiogroup"],mat-button-toggle-group')) {
      const buttons = [...group.querySelectorAll('button,[role="tab"],[role="radio"]')].filter(node =>
        node.isConnected && !node.disabled && node.getAttribute("aria-disabled") !== "true" &&
        !node.closest('[hidden],[inert],[aria-hidden="true"]') && node.getClientRects().length &&
        (doc.defaultView?.getComputedStyle(node).visibility ?? "visible") === "visible");
      const match = re => buttons.filter(btn => re.test((btn.innerText || btn.textContent || "").trim()));
      const task = match(/^(Task|任务)$/i), chat = match(/^(Chat|对话)$/i);
      if (task.length === 1 && chat.length === 1) pairs.push([task[0], chat[0]]);
    }
    if (pairs.length !== 1) return skip("ambiguous");
    const [task, chat] = pairs[0];
    if (isModeBtnActive(task)) return skip("already_task");
    if (!isModeBtnActive(chat) || !ready()) return skip("manual");
    task.click();
    for (let n = 0; n < 6; n++) {
      await new Promise(resolve => setTimeout(resolve, 60));
      if (doc.hidden || !doc.hasFocus() || location.pathname !== path) break;
      if (task.isConnected && isModeBtnActive(task)) return {switched: true, reason: "verified"};
    }
    return skip("unverified");
  } catch { return skip("manual"); }
}

export { isBlankNewChatPath };
