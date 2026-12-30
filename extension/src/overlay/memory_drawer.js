import {
  MV_KIND_META, buildWebCheckpointInjectPrompt, buildWebMemoriesInjectPrompt
} from "./memory_prompts.js";
import { el } from "../renderers.js";

export function renderMemoryDrawer({
  body, fillComposerWithBridgePrompt, injectMemoryInNewChat, loadMemoryVault, refreshAll, renderTop,
  showToast, state, transport, isDestroyed
}) {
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
        if (!isDestroyed()) renderTop();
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
}
