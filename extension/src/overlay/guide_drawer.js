import { WIKI_CATEGORIES, WIKI_ITEMS } from "./wiki.js";
import { el } from "../renderers.js";

export function renderGuideDrawer({
  body, fillComposerWithBridgePrompt, renderTop, state
}) {
  const wrap = el("div", { class: "gb-wiki-wrap" });
  const tabs = el("div", { class: "gb-wiki-tabs", role: "tablist", "aria-label": "百科分类" });
  for (const c of WIKI_CATEGORIES) {
    const tb = el("button", {
      type: "button",
      class: "gb-wiki-tab",
      "aria-pressed": String(state.wikiCategory === c.id),
      text: c.label,
    });
    tb.addEventListener("click", () => {
      state.wikiCategory = c.id;
      renderTop();
    });
    tabs.append(tb);
  }

  const list = el("div", { class: "gb-wiki-list" });
  const items = state.wikiCategory === "all" ? WIKI_ITEMS : WIKI_ITEMS.filter((it) => it.cat === state.wikiCategory);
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
}
