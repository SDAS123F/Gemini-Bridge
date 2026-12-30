import { svgIcon } from "./icons.js";
import {
  MV_KIND_META, buildWebCheckpointInjectPrompt, buildWebMemoriesInjectPrompt
} from "./memory_prompts.js";
import { el } from "../renderers.js";

export function renderContextDrawer({
  body, closeDrawerWithSmoothIsland, dash, estimateGeminiContextMetrics, fillComposerWithBridgePrompt,
  formatTokensShort, injectMemoryInNewChat, loadMemoryVault, openOrToggleDrawer, refreshAll,
  renderAll, renderTop, setCtxLimitTokens, showToast, state, transport, triggerActivateConnector,
  isDestroyed
}) {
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
      if (!isDestroyed()) renderTop();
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
      placeholder: "输入或选择本机文件夹路径",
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
        if (!isDestroyed()) renderTop();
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
        if (!isDestroyed()) renderTop();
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
        if (!isDestroyed()) renderTop();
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
}
