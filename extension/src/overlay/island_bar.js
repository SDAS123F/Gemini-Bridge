import { describePolicySummary, el } from "../renderers.js";
import { svgIcon } from "./icons.js";
import { isHomeUrlPath } from "./geometry.js";
import { SESSION_MODE_BADGE } from "./labels.js";
import { workspaceDisplayLabel } from "./memory_prompts.js";

export function createIslandBar({
  state, transport, bottomRoot, particleLayer, shuttleState, isIsland, cancelHover, setTimeout, clearTimeout,
  activeApprovals, getActiveMcpSignal, canAddWorkspace, currentChatSession, effectiveConnectorName,
  estimateGeminiContextMetrics, fillCurrentChatTicket, formatTokensShort, isConnectorActiveNow,
  openOrToggleDrawer, refreshSubagentQueue, renderAll, renderTop, setIslandExpanded, showToast,
  submitStopCall, syncAnchors, syncNoteCountDisplay, triggerActivateConnector, triggerDeactivateConnector,
}) {
  let glowFadeTimer = null;
  function cancelGlow() {
    clearTimeout(glowFadeTimer);
    glowFadeTimer = null;
  }

  function renderBottom(skipSync = false) {
    const dash = state.dashboard;
    const svcState = state.transportError
      ? "error"
      : !dash
        ? "loading"
        : dash.service?.state === "ready"
          ? "ready"
          : "offline";

    const active = activeApprovals();
    const mcpSignal = getActiveMcpSignal();
    const hasPoppedCard = Boolean(
      state.drawerTab ||
        state.connectorPicker ||
        (active.length > 0 && !state.cardMinimized) ||
        (state.detectedConsentCards.length > 0 && !state.webCardMinimized)
    );
    const dotState =
      svcState === "ready" && mcpSignal.active
        ? mcpSignal.risk === "high"
          ? "calling-high"
          : hasPoppedCard
            ? "calling-paused"
            : "calling"
        : svcState;

    const islandMode = isIsland();
    const visualIsland = shuttleState.active && shuttleState.holdFrames > 0 ? !shuttleState.targetIsHome : islandMode;
    const hasUrgentIslandActivity = Boolean(
      (mcpSignal.active && !mcpSignal.passiveGlow) ||
        active.length > 0 ||
        state.detectedConsentCards.length > 0 ||
        state.drawerTab ||
        state.connectorPicker
    );
    const isShuttleReturning = Boolean(
      shuttleState.active &&
        shuttleState.targetIsHome &&
        shuttleState.holdFrames === 0 &&
        !shuttleState.compactSwitched &&
        !state.islandExpanded &&
        !hasUrgentIslandActivity
    );
    const islandCompact = Boolean(
      visualIsland && !isShuttleReturning && !state.islandExpanded && !hasUrgentIslandActivity
    );
    const dotAbsorbing = Boolean(state.dotAbsorbUntil && performance.now() < state.dotAbsorbUntil);
    const statusDotEl = el("span", {
      class: "gb-dot",
      "data-s": dotState,
      "data-absorb": dotAbsorbing ? "true" : null,
    });
    const statusTextEl =
      svcState === "offline"
        ? el("span", { style: "color:var(--warn);font-weight:450;", text: "离线" })
        : svcState === "error"
          ? el("span", { style: "color:var(--danger);font-weight:450;", text: "未连接" })
          : null;

    const midExtras = [];
    if (mcpSignal.active && mcpSignal.label) {
      const livePill = el(
        "span",
        {
          class: "gb-bar-live",
          "data-action": "open-records-live",
          "data-risk": mcpSignal.risk,
          "data-fading": mcpSignal.fading ? "true" : null,
          title: mcpSignal.fading
            ? `已完成：${mcpSignal.label}（点击查看最近记录）`
            : `调用中：${mcpSignal.label}（点击查看最近记录）`,
        },
        [el("span", { class: "gb-bar-live-text", text: mcpSignal.label })]
      );
      if (mcpSignal.fading && Number.isFinite(mcpSignal.fadeElapsedMs)) {
        livePill.style.animationDelay = `-${(mcpSignal.fadeElapsedMs / 1000).toFixed(3)}s`;
      }
      if (mcpSignal.stopCallId && typeof transport.stopCall === "function") {
        const stopping = state.stoppingCallIds.has(mcpSignal.stopCallId);
        const stopBtn = el(
          "button",
          {
            type: "button",
            class: "gb-stop-pill",
            disabled: stopping,
            "data-call-id": mcpSignal.stopCallId,
            title: stopping ? "正在停止本机命令…" : "停止当前正在执行的本机命令",
            "aria-label": stopping ? "停止中" : "停止当前本机命令",
          },
          stopping
            ? [el("span", { text: "…" })]
            : [el("span", { class: "gb-stop-sq", "aria-hidden": "true" })]
        );
        stopBtn.addEventListener("click", () => submitStopCall(mcpSignal.stopCallId));
        midExtras.push(
          el("span", { class: "gb-bar-live-group", "data-risk": mcpSignal.risk }, [livePill, stopBtn])
        );
      } else {
        midExtras.push(livePill);
      }
    }

    const needsPair =
      svcState === "ready" &&
      dash?.enforcement === "active" &&
      (dash?.connections?.length ?? 0) === 0;

    if (svcState === "error" || svcState === "offline" || needsPair) {
      const guideBtn = el(
        "button",
        {
          type: "button",
          class: "gb-bar-btn",
          "data-tone": "cobalt",
          "data-active": String(state.drawerTab === "setup"),
        },
        [svgIcon("terminal", 12), el("span", { text: needsPair ? "配对 Gemini" : "连接本机" })]
      );
      guideBtn.addEventListener("click", () => openOrToggleDrawer("setup"));
      midExtras.push(el("span", { class: "gb-bar-sep", "aria-hidden": "true" }), guideBtn);
    }

    if (active.length > 0) {
      const pendingBtn = el("button", {
        type: "button",
        class: "gb-bar-btn",
        "data-tone": "cobalt",
        text: `${active.length} 待确认`,
      });
      pendingBtn.addEventListener("click", () => {
        state.cardMinimized = !state.cardMinimized;
        renderAll();
      });
      midExtras.push(pendingBtn);
    }

    if (state.detectedConsentCards.length > 0) {
      const count = state.detectedConsentCards.length;
      const consentChip = el("button", {
        type: "button",
        class: "gb-bar-btn",
        "data-tone": "warn",
        text: count > 1 ? `网页确认 ${count}` : "网页确认",
      });
      consentChip.addEventListener("click", () => {
        if (state.drawerTab) {
          state.drawerTab = null;
          state.webCardMinimized = false;
        } else {
          state.webCardMinimized = !state.webCardMinimized;
        }
        renderTop();
        renderBottom();
      });
      midExtras.push(consentChip);
    }

    const right = el("div", { class: "gb-bar-right" });
    if (svcState === "ready" && !needsPair) {
      const isActivated = isConnectorActiveNow();
      const targetConnName = effectiveConnectorName();
      const compactActivated = isActivated && !state.activatingConnector;
      const morphElapsed = state.activateMorph
        ? Math.max(0, performance.now() - state.activateMorph.startedAt)
        : Infinity;
      const isMorphing = Boolean(compactActivated && state.activateMorph && morphElapsed < state.activateMorph.durationMs);
      let activateContent;
      if (isMorphing) {
        const delayStr = `-${(morphElapsed / 1000).toFixed(3)}s`;
        const plugWrap = el("span", { class: "gb-act-plug", "aria-hidden": "true" }, [svgIcon("plug", 13)]);
        plugWrap.style.animationDelay = delayStr;
        const dotEl = el("span", { class: "gb-act-dot", "aria-hidden": "true" });
        dotEl.style.animationDelay = delayStr;
        const checkSvg = svgIcon("check", 13);
        const checkPath = checkSvg.querySelector?.("path");
        if (checkPath) checkPath.style.animationDelay = delayStr;
        const checkWrap = el("span", { class: "gb-act-check", "aria-hidden": "true" }, [checkSvg]);
        checkWrap.style.animationDelay = delayStr;
        activateContent = [el("span", { class: "gb-act-morph" }, [plugWrap, dotEl, checkWrap])];
      } else if (compactActivated) {
        activateContent = [svgIcon("check", 13)];
      } else {
        activateContent = [
          svgIcon(isActivated ? "check" : "plug", 13),
          el("span", { text: state.activatingConnector ? "激活中…" : "激活" }),
        ];
      }
      const activateBtn = el(
        "button",
        {
          type: "button",
          class: compactActivated ? "gb-bar-btn gb-bar-icon-btn" : "gb-bar-btn",
          "data-action": "activate-connector",
          "data-tone": isActivated ? "ok" : "cobalt",
          "data-activated": String(isActivated),
          "data-morphing": isMorphing ? "true" : null,
          disabled: state.activatingConnector,
          title: isActivated
            ? `「${targetConnName}」已激活（点击取消激活并移除输入框工具芯片）`
            : dash?.capabilities?.sessionTickets
              ? "激活并填入会话凭证，由你发送；启用后其他会话也需携带凭证。"
              : `把「${targetConnName}」挂载到当前 Gemini 输入框`,
          "aria-label": isActivated ? `取消激活：${targetConnName}` : `激活工具：${targetConnName}`,
        },
        activateContent
      );
      if (isMorphing) {
        activateBtn.style.animationDelay = `-${(morphElapsed / 1000).toFixed(3)}s`;
      }
      activateBtn.addEventListener("click", (event) => {
        if (transport.mode === "extension" && dash?.capabilities?.sessionTickets && !event.isTrusted) return;
        if (isConnectorActiveNow()) triggerDeactivateConnector();
        else triggerActivateConnector();
      });
      right.append(activateBtn);
      if (dash?.capabilities?.sessionTickets && transport.chatTicket) {
        const fill = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn gb-bar-icon-btn",
            "data-action": "fill-chat-ticket",
            "aria-label": "填入凭证",
            title: "填入凭证：将本会话凭证追加到草稿，由你发送；启用后每次调用均需携带。",
          },
          [svgIcon("key", 13)]
        );
        fill.addEventListener("click", event => {
          if (transport.mode === "extension" && !event.isTrusted) return;
          fillCurrentChatTicket(location.pathname, state.selectedConnectionId)
            .catch(err => showToast(err.message, "error"));
        });
        right.append(fill);
      }

      if (typeof transport.enqueueNote === "function") {
        const curBarPath = location.pathname || "/";
        const queuedNotes = (Array.isArray(dash?.ownerNotes) ? dash.ownerNotes : []).filter((n) => {
          if (n.status !== "queued") return false;
          if (n.scope === "session" && n.sessionPath && !isHomeUrlPath(curBarPath)) {
            return n.sessionPath === curBarPath;
          }
          return true;
        });
        const hasQueuedSteer = queuedNotes.some((n) => n.mode === "steer");
        const shownNoteCount = syncNoteCountDisplay(queuedNotes.length, hasQueuedSteer);
        const countTicking = Boolean(
          shownNoteCount > 0 && state.noteCountTickAt && performance.now() - state.noteCountTickAt < 300
        );
        const noteTone =
          hasQueuedSteer || (shownNoteCount > 0 && state.noteCountTone === "warn")
            ? "warn"
            : shownNoteCount > 0
              ? "cobalt"
              : null;
        const notesBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn gb-bar-icon-btn",
            "data-action": "open-notes",
            "data-active": String(state.drawerTab === "notes"),
            "data-tone": noteTone,
            "aria-label": shownNoteCount > 0 ? `插话（${shownNoteCount} 条排队中）` : "中途插话",
            title:
              shownNoteCount > 0
                ? `中途插话：当前有 ${shownNoteCount} 条排队等待送达`
                : "中途插话：向正在执行的 Gemini 发送补充或转向指令",
          },
          shownNoteCount > 0
            ? [
                svgIcon("message", 13),
                el("span", {
                  class: "gb-bar-count",
                  "data-tick": countTicking ? "true" : null,
                  text: String(shownNoteCount),
                }),
              ]
            : [svgIcon("message", 13)]
        );
        notesBtn.addEventListener("click", () => openOrToggleDrawer("notes"));
        right.append(notesBtn);
      }

      // 用法说明图标入口
      if (svcState === "ready" && !needsPair) {
        const guideWikiBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn",
            "data-action": "open-guide",
            "data-active": String(state.drawerTab === "guide"),
            title: "用法说明与常用模板",
            "aria-label": "打开用法说明",
          },
          [svgIcon("book", 13)]
        );
        guideWikiBtn.addEventListener("click", () => openOrToggleDrawer("guide"));
        right.append(guideWikiBtn);
      }

      // 上下文窗口水位估算 + 一键压缩入口
      if (svcState === "ready" && !needsPair) {
        const ctxM = estimateGeminiContextMetrics();
        const ctxLabel = `${formatTokensShort(ctxM.totalTokens)} · ${Math.round(ctxM.pct)}%`;
        const ctxTitle = `当前上下文估算：约 ${formatTokensShort(ctxM.totalTokens)} / ${formatTokensShort(ctxM.limitTokens)} tokens（${ctxM.turns} 轮对话）· 点击查看明细与一键 /compact 压缩`;
        const ctxBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn",
            "data-action": "open-context",
            "data-active": String(state.drawerTab === "context"),
            "data-tone": ctxM.level === "danger" ? "warn" : null,
            title: ctxTitle,
            "aria-label": ctxTitle,
          },
          [
            el("span", { class: "gb-ctx-dot", "data-level": ctxM.level, "aria-hidden": "true" }),
            el("span", { text: ctxLabel }),
          ]
        );
        ctxBtn.addEventListener("click", () => openOrToggleDrawer("context"));
        right.append(ctxBtn);

        // 可视化记忆库快捷入口：点击展开记忆卡片选择器，支持按条/多选/项目包一键注入当前或新对话
        const memInfoBar = dash?.memoryInfo || null;
        const memBarDir = memInfoBar?.memoryDir || "~/.gemini/bridge_memory";
        const memBarCount = Number(memInfoBar?.memoryCount || 0);
        const memBarPins = Number(memInfoBar?.pinnedCount || 0);
        const memVaultBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn",
            "data-action": "open-memory-vault",
            "data-active": String(state.drawerTab === "memory"),
            title: `打开可视化记忆库（${memBarCount} 条记忆 · ${memBarPins} 条置顶）\n可按条/多选/项目包一键注入当前或新对话`,
          },
          [el("span", { text: memBarCount > 0 ? `记忆 ${memBarCount}` : "记忆" })]
        );
        memVaultBtn.addEventListener("click", () => openOrToggleDrawer("memory"));
        right.append(memVaultBtn);

        // 紧邻其旁的「记忆文件夹」快捷入口：悬停看位置与条数，点击直接打开本机记忆目录
        const memBarTitle =
          `打开本地记忆文件夹（${memBarCount} 条记忆 · ${memBarPins} 条置顶）\n位置：${memBarDir}\n（如需修改存放位置，点左侧水位按钮 → 更改位置）`;
        const memDirBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn gb-bar-icon-btn",
            "data-action": "open-memory-dir",
            title: memBarTitle,
            "aria-label": `打开本地记忆文件夹：${memBarDir}`,
          },
          [svgIcon("folder", 13)]
        );
        memDirBtn.addEventListener("click", async () => {
          if (typeof transport.openMemoryDir === "function") {
            try {
              await transport.openMemoryDir("memory");
              showToast(`已打开记忆文件夹：${memBarDir}`, "ok");
              return;
            } catch (err) {
              showToast(err?.message || "打开记忆文件夹失败，已展开记忆面板", "error");
            }
          }
          openOrToggleDrawer("context");
        });
        right.append(memDirBtn);

        // 类似 Antigravity 的「工作区」选择器入口：开局选定优先工作区（仍保留全机可见）
        const curWs = (dash?.projects || []).find((p) => p.isDefault) || (dash?.projects || [])[0] || null;
        const wsBtnTitle = curWs
          ? `工作区选择器（当前优先：${workspaceDisplayLabel(curWs)} · ${curWs.path || curWs.id}）\n点击切换优先工作区或在该工作区新开对话（仍保留全机访问）`
          : "工作区选择器：点击添加或选择优先工作区";
        const wsPickerBtn = el(
          "button",
          {
            type: "button",
            class: "gb-bar-btn",
            "data-action": "open-workspace-picker",
            "data-active": String(state.drawerTab === "workspace"),
            title: wsBtnTitle,
            "aria-label": wsBtnTitle,
          },
          [el("span", { text: "工作区" })]
        );
        wsPickerBtn.addEventListener("click", () => openOrToggleDrawer("workspace"));
        right.append(wsPickerBtn);

        if (typeof transport.listSubagentTasks === "function") {
          if (!state.subagentQueue.loaded && !state.subagentQueue.loading) {
            refreshSubagentQueue();
          }
          const saC = state.subagentQueue?.counts || {};
          const saN = (saC.pending || 0) + (saC.done || 0) + (saC.failed || 0);
          const saOrchOn = Boolean(state.subagentQueue?.settings?.orchestratorEnabled);
          const saBtnText = saN > 0 ? `子代理 ${saN}` : saOrchOn ? "子代理·主" : "子代理";
          const saBtn = el(
            "button",
            {
              type: "button",
              class: "gb-bar-btn",
              "data-action": "open-subagent-queue",
              "data-active": String(state.drawerTab === "subagent" || saOrchOn),
              title: "半自动子代理队列（Neon 规划 ↔ Helium 执行，点击开关主代理编排模式或一键填入草稿）",
              "aria-label": "子代理队列",
            },
            [el("span", { text: saBtnText })]
          );
          saBtn.addEventListener("click", () => openOrToggleDrawer("subagent"));
          right.append(saBtn);
        }
      }

      // 唯一的权限与项目设置入口：用语义图标 + 色彩表达权限状态，文字仅保留项目名（仅会话覆盖时附短标）
      let settingsLabel = "设置";
      let settingsIcon = "sliders";
      let settingsTone = null;
      let settingsTitle = "打开权限设置";
      if (state.selectedProjectId && dash) {
        const proj = dash.projects.find((p) => p.id === state.selectedProjectId);
        const summary = describePolicySummary(state.policyBaseline || state.policyDraft, proj, dash.plugins ?? []);
        const curSess = currentChatSession(dash);
        const sessBadge = curSess?.mode && curSess.mode !== "inherit" ? SESSION_MODE_BADGE[curSess.mode] : "";
        settingsLabel = sessBadge ? `${state.selectedProjectId} · ${sessBadge}` : state.selectedProjectId;
        if (curSess?.mode === "disabled") {
          settingsTone = "warn";
          settingsIcon = "shield";
        } else if (curSess?.mode && curSess.mode !== "inherit") {
          settingsTone = "cobalt";
          settingsIcon = "shield";
        } else if (summary.mode === "auto") {
          settingsTone = "auto";
          settingsIcon = "bolt";
        } else if (summary.elevated) {
          settingsTone = "auto";
          settingsIcon = "sliders";
        } else if (summary.mode === "approve") {
          settingsIcon = "shield";
        }
        const modeDesc = summary.detail || summary.barLabel;
        settingsTitle = modeDesc ? `${state.selectedProjectId} · ${modeDesc}` : state.selectedProjectId;
        if (sessBadge) settingsTitle = `当前会话：${sessBadge} · ${settingsTitle}`;
      } else if (dash && dash.projects.length === 0 && canAddWorkspace(dash)) {
        settingsLabel = "＋ 添加工作区";
        settingsTitle = "打开设置添加第一个工作区";
      }
      const settingsBtn = el(
        "button",
        {
          type: "button",
          class: "gb-bar-btn",
          "data-action": "open-settings",
          "data-active": String(state.drawerTab === "settings"),
          "data-tone": settingsTone,
          "data-has-update": state.repoUpdate.hasUpdate ? "true" : null,
          title: state.repoUpdate.hasUpdate
            ? `${settingsTitle} · 发现 SDAS123F 增强版新版本`
            : settingsTitle,
          "aria-label": settingsTitle,
        },
        [
          svgIcon(settingsIcon, 13),
          el("span", { class: "gb-bar-btn-text-cap", text: settingsLabel }),
          state.repoUpdate.hasUpdate ? el("span", { class: "gb-update-dot", "aria-hidden": "true" }) : null,
        ].filter(Boolean)
      );
      settingsBtn.addEventListener("click", () => openOrToggleDrawer("settings"));
      right.append(settingsBtn);
    }

    let barNode;
    if (visualIsland) {
      const brandTitle =
        svcState === "offline"
          ? "Gemini Bridge（本机离线，悬停或点击展开）"
          : svcState === "error"
            ? "Gemini Bridge（未连接，悬停或点击展开）"
            : "Gemini Bridge（悬停或点击展开）";
      const brandPill = el("span", { class: "gb-brand-pill", title: brandTitle }, [
        el("span", { text: "Gemini Bridge" }),
      ]);
      const extraChildren = [statusDotEl, statusTextEl, ...midExtras];
      if (right.children.length > 0) {
        extraChildren.push(el("span", { class: "gb-island-sep", "aria-hidden": "true" }), right);
      }
      const islandExtra = el(
        "div",
        {
          class: "gb-island-extra",
          "aria-hidden": String(islandCompact),
        },
        extraChildren
      );
      barNode = el(
        "div",
        {
          class: "gb-bar",
          role: islandCompact ? "button" : null,
          tabindex: islandCompact ? "0" : null,
          "aria-label": islandCompact ? "展开 Gemini Bridge 控制台" : "Gemini Bridge 控制台",
          "aria-expanded": String(!islandCompact),
          "data-island": "true",
          "data-island-compact": String(islandCompact),
          "data-shuttle-returning": isShuttleReturning ? "true" : null,
        },
        [brandPill, islandExtra]
      );
      barNode.addEventListener("click", (ev) => {
        if (barNode.getAttribute("data-island-compact") !== "true") return;
        ev.stopPropagation();
        cancelHover();
        setIslandExpanded(true);
      });
      barNode.addEventListener("keydown", (ev) => {
        if (barNode.getAttribute("data-island-compact") !== "true") return;
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          ev.stopPropagation();
          cancelHover();
          setIslandExpanded(true);
        }
      });
    } else {
      const canOpenRecordsFromBar = svcState === "ready" && !needsPair;
      const idleHint =
        canOpenRecordsFromBar && midExtras.length === 0
          ? el("span", { class: "gb-bar-records-hint", "aria-hidden": "true", text: "最近记录" })
          : null;
      const left = el(
        "div",
        {
          class: "gb-bar-left",
          "data-records-trigger": canOpenRecordsFromBar ? "true" : null,
          "data-active": canOpenRecordsFromBar ? String(state.drawerTab === "records") : null,
          role: canOpenRecordsFromBar ? "button" : null,
          tabindex: canOpenRecordsFromBar ? "0" : null,
          title: canOpenRecordsFromBar ? "点击查看最近记录" : null,
          "aria-label": canOpenRecordsFromBar ? "查看最近记录" : null,
        },
        [
          el("span", { class: "gb-brand-pill" }, [statusDotEl, statusTextEl]),
          ...midExtras,
          idleHint,
        ]
      );
      if (canOpenRecordsFromBar) {
        left.addEventListener("click", (ev) => {
          if (ev.target?.closest?.("button")) return;
          openOrToggleDrawer("records");
        });
        left.addEventListener("keydown", (ev) => {
          if (ev.target !== left) return;
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            openOrToggleDrawer("records");
          }
        });
      }
      const barChildren =
        right.children.length > 0
          ? [left, el("span", { class: "gb-island-sep", "aria-hidden": "true" }), right]
          : [left];
      barNode = el(
        "div",
        {
          class: "gb-bar",
          "data-island": "false",
          "data-island-compact": "false",
        },
        barChildren
      );
    }

    // 光晕三态生命周期：on（柔和点亮） -> fading（1.1s 边旋转边柔和黯淡） -> off（卸载图层零开销）
    let glowPhase = "off";
    let glowMode = "idle";
    let glowRisk = "normal";
    let glowFadeDelay = "0s";
    const nowPerf = performance.now();

    if (mcpSignal.active) {
      if (!state.glowActiveSince) state.glowActiveSince = nowPerf;
      if (state.glowFade) {
        state.glowFade = null;
        cancelGlow();
      }
      state.lastGlowMeta = { mode: mcpSignal.mode, risk: mcpSignal.risk };
      glowPhase = "on";
      glowMode = mcpSignal.mode;
      glowRisk = mcpSignal.risk;
      const inElapsed = Math.min(340, Math.max(0, nowPerf - state.glowActiveSince));
      glowFadeDelay = `-${(inElapsed / 1000).toFixed(3)}s`;
    } else {
      if (state.glowActiveSince && state.lastGlowMeta) {
        state.glowActiveSince = 0;
        state.glowFade = {
          mode: state.lastGlowMeta.mode,
          risk: state.lastGlowMeta.risk,
          startedAt: nowPerf,
        };
        clearTimeout(glowFadeTimer);
        glowFadeTimer = setTimeout(() => {
          state.glowFade = null;
          state.lastGlowMeta = null;
          glowFadeTimer = null;
          renderBottom();
        }, 1140);
      }
      if (state.glowFade) {
        const fadeElapsed = Math.max(0, nowPerf - state.glowFade.startedAt);
        if (fadeElapsed < 1120) {
          glowPhase = "fading";
          glowMode = state.glowFade.mode;
          glowRisk = state.glowFade.risk;
          glowFadeDelay = `-${(fadeElapsed / 1000).toFixed(3)}s`;
        } else {
          state.glowFade = null;
          state.lastGlowMeta = null;
        }
      }
    }

    const shellChildren = [];
    if (glowPhase !== "off") {
      // 与权限确认卡片共用完全一致的相位同步公式，点亮与黯淡淡出全程不断档
      const durMs = glowMode === "pending" ? 5600 : 3400;
      const orbitDelay = `-${((nowPerf % durMs) / 1000).toFixed(3)}s`;
      const haloOrbit = el("div", { class: "gb-bar-orbit" });
      haloOrbit.style.animationDelay = orbitDelay;
      const ringOrbit = el("div", { class: "gb-bar-orbit" });
      ringOrbit.style.animationDelay = orbitDelay;
      const haloWrap = el("div", { class: "gb-bar-halo", "aria-hidden": "true" }, [haloOrbit]);
      haloWrap.style.animationDelay = glowFadeDelay;
      const ringWrap = el("div", { class: "gb-bar-ring", "aria-hidden": "true" }, [ringOrbit]);
      ringWrap.style.animationDelay = glowFadeDelay;
      if (glowPhase === "fading") {
        barNode.style.animationDelay = glowFadeDelay;
      }
      shellChildren.push(haloWrap, ringWrap);
    }
    shellChildren.push(barNode);

    const shell = el(
      "div",
      {
        class: "gb-bar-shell",
        "data-calling": String(mcpSignal.active),
        "data-glow": glowPhase,
        "data-glow-paused": String(hasPoppedCard),
        "data-call-mode": glowMode,
        "data-risk": glowRisk,
      },
      shellChildren
    );

    bottomRoot.replaceChildren(shell, particleLayer);
    if (!skipSync && islandMode && !shuttleState.active) {
      syncAnchors(false);
    }
  }

  return { renderBottom, cancelGlow };
}
