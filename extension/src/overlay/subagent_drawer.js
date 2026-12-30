import { buildSubagentReviewPrompt, buildSubagentWorkerPrompt } from "./subagent_prompts.js";
import { el } from "../renderers.js";

export function renderSubagentDrawer({
  body, closeDrawerWithSmoothIsland, dash, fillComposerWithBridgePrompt, injectMemoryInNewChat,
  refreshSubagentQueue, renderTop, requestTaskMode, showToast, state, transport,
  updateSubagentOrchestrator
}) {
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
    titleInput.value = sq.draftTitle || "";
    instInput.value = sq.draftInstructions || "";
    titleInput.addEventListener("input", () => { state.subagentQueue.draftTitle = titleInput.value; });
    instInput.addEventListener("input", () => { state.subagentQueue.draftInstructions = instInput.value; });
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
        state.subagentQueue = { ...state.subagentQueue, adding: false, draftTitle: "", draftInstructions: "" };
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
      if (st === "pending") {
        const claim = async () => {
          try {
            const res = await transport.claimSubagentTask(task.id);
            if (res?.claimed && res.task?.id === task.id) return res.task;
          } catch { /* Refresh the authoritative state below. */ }
          showToast("任务已被认领或不可用", "error");
          refreshSubagentQueue();
          return null;
        };
        const fillBtn = el("button", { type: "button", class: "gb-mv-mini-btn", "data-tone": "primary", "data-action": "sa-fill-worker", text: `⚡ 填入 ${tm}` });
        fillBtn.addEventListener("click", async () => {
          const claimed = await claim();
          if (!claimed) return;
          closeDrawerWithSmoothIsland();
          const sw = await requestTaskMode();
          const tip = sw.switched
            ? `已切到 Task 模式并填入 ${tm} 子任务草稿，按 Enter 启动`
            : `已填入 ${tm} 子任务草稿，按 Enter 启动`;
          await fillComposerWithBridgePrompt(buildSubagentWorkerPrompt(claimed), tip);
          refreshSubagentQueue();
        });
        const newBtn = el("button", { type: "button", class: "gb-mv-mini-btn", "data-action": "sa-new-chat", text: "🚀 新对话派发" });
        newBtn.addEventListener("click", async () => {
          const claimed = await claim();
          if (!claimed) return;
          await injectMemoryInNewChat(
            buildSubagentWorkerPrompt(claimed),
            `请确认 Task 模式，已填入 ${tm} 子任务，按 Enter 启动`,
            { switchTaskMode: true }
          );
          refreshSubagentQueue();
        });
        acts.append(fillBtn, newBtn);
      } else if (st !== "running") {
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
          await transport.deleteSubagentTask(task.id).catch(() => showToast("删除任务失败", "error"));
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
      await transport.clearDoneSubagentTasks().catch(() => showToast("清理队列失败", "error"));
      refreshSubagentQueue();
    });
    foot.append(clrBtn);
  }
  wrap.append(foot);
  body.append(wrap);
}
