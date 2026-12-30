import { buildWorkspaceKickoffPrompt, workspaceDisplayLabel } from "./memory_prompts.js";
import { el } from "../renderers.js";

export function renderWorkspaceDrawer({
  applyDefaultWorkspace, body, canAddWorkspace, canSetDefaultWorkspace, closeDrawerWithSmoothIsland,
  dash, fillComposerWithBridgePrompt, injectMemoryInNewChat, openWorkspaceAddForm, showToast, state,
  syncPolicySelection, transport
}) {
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
}
