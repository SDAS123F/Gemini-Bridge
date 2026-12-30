import { svgIcon } from "./icons.js";
import { sanitizeCommandPrefixes, supportsCommandPolicy } from "./policy.js";
import { normalizeConnectorName } from "./mentions.js";
import { SESSION_MODE_BADGE, SESSION_MODE_OPTIONS } from "./labels.js";
import { describePolicySummary, el, sampleProjectPath, renderConnectionControls } from "../renderers.js";

export function renderSettingsDrawer({
  allowWorkspaceAdd, applyApproveMode, body, canRefreshTunnel, clampSoundVolume, currentChatSession,
  dash, defaultConnectorName, effectiveConnectorName, openWorkspaceAddForm, playApprovalChime,
  refreshAll, refreshBrowserCursorStatus, refreshCookieSyncStatus, renderAll,
  renderRepoUpdateBannerNode, renderRiskConfirmBox, renderSessionTicketsToggleRow,
  renderSetupGuideContent, renderTop, renderTri, renderVersionFooterNode, renderWorkspaceAddBox,
  runClearBrowserCookies, runRefreshTunnel, runSyncBrowserCookies, savePolicyObject, setApprovalPopup,
  setApprovalSound, setApprovalSoundVolume, setAutoRemention, setConnectorName, showApprovalPopup,
  showToast, state, submitSessionMode, syncPolicySelection, toggleBrowserCursorTrace, transport
}) {
  const notInstalled = dash.enforcement !== "active";
  if (dash.service?.state === "ready" && !state.workspaceAddForm && !state.riskConfirm) {
    renderConnectionControls(body, state, {
      onSelectConnection(id) {
        state.selectedConnectionId = id;
        state.policySaveState = "idle";
        syncPolicySelection(true);
        renderAll();
      },
      onConnectionError(message) {
        state.revokingConnection = null;
        renderAll();
        showToast(message, "error");
      },
      async onRevokeConnection(id, confirmed) {
        await transport.revokeConnection(id, confirmed);
        state.revokingConnection = null;
        await refreshAll(true);
      },
    }, true);
  }
  if (dash.service?.state !== "ready") {
    body.append(renderSetupGuideContent());
    const offlineTicketRow = renderSessionTicketsToggleRow();
    if (offlineTicketRow) body.append(offlineTicketRow);
  } else if (state.workspaceAddForm) {
    body.append(renderWorkspaceAddBox());
  } else if (dash.projects.length === 0) {
    const updateBanner0 = renderRepoUpdateBannerNode();
    if (updateBanner0) body.append(updateBanner0);
    if (allowWorkspaceAdd) {
      const addBtn = el(
        "button",
        {
          type: "button",
          class: "gb-btn-primary",
          "data-action": "open-workspace-add",
        },
        [el("span", { text: "＋ 添加工作区" })]
      );
      addBtn.addEventListener("click", () => openWorkspaceAddForm());
      body.append(
        el("div", { class: "gb-empty-box" }, [
          el("div", { class: "gb-empty-title", text: "还没有配置工作区" }),
          el("p", {
            class: "gb-empty-sub",
            text: "添加一个本机已有目录即可开始切换与配置权限；新工作区默认不会自动授予新权限。",
          }),
          addBtn,
        ])
      );
    } else {
      body.append(el("div", { class: "gb-empty", text: `还没有登记项目，请先运行 gemini-bridge add ${sampleProjectPath()}。` }));
    }
  } else if (!notInstalled && dash.connections.length === 0) {
    body.append(renderSetupGuideContent());
  } else if (state.riskConfirm) {
    // 统一的风险勾选确认页（打钩后才可点确认）
    body.append(renderRiskConfirmBox());
  } else {
    const updateBanner = renderRepoUpdateBannerNode();
    if (updateBanner) body.append(updateBanner);
    const project = dash.projects.find((p) => p.id === state.selectedProjectId) ?? dash.projects[0];
    const installedPlugins = Array.isArray(dash.plugins) ? dash.plugins : [];
    const draft = state.policyDraft;
    const saving = state.policySaveState === "saving";
    const effectivePolicy = state.policyBaseline || draft;
    const summary = describePolicySummary(effectivePolicy, project, installedPlugins);
    const simpleMode = summary.mode;

    if (dash?.capabilities?.sessionModes && typeof transport.setSessionMode === "function") {
      const curSess = currentChatSession(dash);
      const curMode = curSess?.mode || "inherit";
      const canSwitch = Boolean(curSess) && !state.sessionModeSaving;
      const seg = el("div", { class: "gb-session-seg", role: "group", "aria-label": "当前会话权限" });
      for (const opt of SESSION_MODE_OPTIONS) {
        const btn = el("button", {
          type: "button",
          class: "gb-session-seg-btn",
          "data-action": "session-mode",
          "data-mode": opt.value,
          "aria-pressed": String(curMode === opt.value),
          disabled: !canSwitch,
          text: opt.label,
        });
        btn.addEventListener("click", () => {
          if (opt.value !== curMode) submitSessionMode(opt.value);
        });
        seg.append(btn);
      }
      body.append(
        el("div", { class: "gb-session-box", "data-section": "session-mode" }, [
          el("div", { class: "gb-session-head" }, [
            el("h4", { class: "gb-session-title", text: "当前会话权限" }),
            curSess && curMode !== "inherit"
              ? el("span", {
                  class: "gb-chip",
                  "data-tone": curMode === "disabled" ? "danger" : "cobalt",
                  text: SESSION_MODE_BADGE[curMode] || curMode,
                })
              : null,
          ]),
          seg,
          el("p", {
            class: "gb-session-hint",
            text: curSess
              ? "仅对当前会话生效，收紧权限且不突破项目禁止；不影响其他并发会话。"
              : "当前会话尚未登记凭证，请先点底栏「填入凭证」并发送。",
          }),
        ])
      );
    }

    // 1. 默认摘要：审批 / 自动放行（完全放开）二选一
    const approveCard = el(
      "button",
      {
        type: "button",
        class: "gb-mode-card",
        role: "radio",
        "aria-checked": String(simpleMode === "approve"),
        disabled: saving,
      },
      [
        el("span", { class: "gb-mode-head" }, [
          el("span", { class: "gb-mode-title" }, [
            el("span", { class: "gb-icon-badge", "data-tone": simpleMode === "approve" ? "cobalt" : "neutral" }, [
              svgIcon("shield", 13),
            ]),
            "审批",
          ]),
          simpleMode === "approve"
            ? el("span", { class: "gb-chip", "data-tone": "cobalt", text: "已启用" })
            : null,
        ]),
        el("span", {
          class: "gb-mode-desc",
          text: "读取自动放行；修改、任务与高危操作先弹卡片由你确认。",
        }),
      ]
    );
    approveCard.addEventListener("click", () => applyApproveMode());

    const autoCard = el(
      "button",
      {
        type: "button",
        class: "gb-mode-card",
        role: "radio",
        "aria-checked": String(simpleMode === "auto"),
        "data-auto": "true",
        disabled: saving,
      },
      [
        el("span", { class: "gb-mode-head" }, [
          el("span", { class: "gb-mode-title" }, [
            el("span", { class: "gb-icon-badge", "data-tone": simpleMode === "auto" ? "auto" : "neutral" }, [
              svgIcon("bolt", 13),
            ]),
            "自动放行（完全放开）",
          ]),
          simpleMode === "auto"
            ? el("span", { class: "gb-chip", "data-tone": "auto", text: "已启用" })
            : null,
        ]),
        el("span", {
          class: "gb-mode-desc",
          text: "全部本机权限与网页权限确认均自动放行，不再询问。",
        }),
      ]
    );
    autoCard.addEventListener("click", () => {
      if (simpleMode === "auto") return;
      state.riskConfirm = { kind: "auto_all", checked: false };
      renderTop();
    });

    body.append(
      el("div", { class: "gb-mode-grid", role: "radiogroup", "aria-label": "权限模式" }, [
        approveCard,
        autoCard,
      ])
    );

    if (simpleMode === "custom") {
      const summaryText = summary.detail
        ? `当前已生效：${summary.label}（${summary.detail}）`
        : `当前已生效：${summary.label}`;
      body.append(
        el("div", {
          class: "gb-custom-summary",
          "data-elevated": String(Boolean(summary.elevated)),
          text: state.policyDirty ? `${summaryText} · 下方有未保存改动` : summaryText,
        })
      );
    }

    const rementionToggle = el("button", {
      type: "button",
      class: "gb-toggle-pill",
      role: "switch",
      "data-action": "toggle-auto-remention",
      "aria-checked": String(state.autoRemention),
      "aria-label": "已激活会话每轮自动续挂 @",
    });
    rementionToggle.addEventListener("click", () => {
      setAutoRemention(!state.autoRemention);
      showToast(
        state.autoRemention ? "已开启已激活会话每轮自动续挂 @" : "已关闭每轮自动续挂 @",
        "info"
      );
      renderTop();
    });
    body.append(
      el("div", { class: "gb-switch-row", "data-on": String(state.autoRemention) }, [
        el("div", { class: "gb-switch-left" }, [
          el("span", { class: "gb-icon-badge", "data-tone": state.autoRemention ? "cobalt" : "neutral" }, [
            svgIcon("plug", 13),
          ]),
          el("div", { class: "gb-switch-info" }, [
            el("div", { class: "gb-switch-title", text: "已激活会话每轮自动续挂 @" }),
            el("div", {
              style: "font-size:11px;color:var(--ink-muted);margin-top:2px;",
              text: "仅在你本人点击已激活会话的空输入框时顺手补挂连接器（绝不后台静默点按、绝不自动发送，本轮手动删掉不重复塞回）",
            }),
          ]),
        ]),
        rementionToggle,
      ])
    );

    const soundToggle = el("button", {
      type: "button",
      class: "gb-toggle-pill",
      role: "switch",
      "data-action": "toggle-approval-sound",
      "aria-checked": String(state.approvalSound),
      "aria-label": "需要授权时发出提示音",
    });
    soundToggle.addEventListener("click", () => {
      const next = !state.approvalSound;
      setApprovalSound(next);
      if (next) playApprovalChime("normal", { force: true });
      showToast(next ? "已开启授权提示音" : "已关闭授权提示音", "info");
      renderTop();
    });
    const soundTestBtn = el("button", {
      type: "button",
      class: "gb-btn-ghost",
      "data-action": "test-approval-sound",
      title: "试听授权提示音",
      text: "试听",
    });
    soundTestBtn.addEventListener("click", () => {
      const ok = playApprovalChime("normal", { force: true });
      showToast(ok ? "已播放授权提示音" : "当前环境暂不支持播放提示音", ok ? "info" : "error");
    });
    const soundVolLabel = el("span", {
      "data-role": "approval-sound-volume-value",
      style: "min-width:34px;text-align:right;font-size:11px;font-variant-numeric:tabular-nums;color:var(--ink-muted);",
      text: `${state.approvalSoundVolume}%`,
    });
    const soundVolSlider = el("input", {
      type: "range",
      min: "0",
      max: "100",
      step: "5",
      value: String(state.approvalSoundVolume),
      "data-action": "approval-sound-volume",
      "aria-label": "提示音音量",
      disabled: !state.approvalSound,
      style: "flex:1 1 auto;height:4px;accent-color:#3367e8;cursor:pointer;",
    });
    soundVolSlider.addEventListener("input", () => {
      const nextVol = clampSoundVolume(soundVolSlider.value);
      state.approvalSoundVolume = nextVol;
      soundVolLabel.textContent = `${nextVol}%`;
    });
    soundVolSlider.addEventListener("change", () => {
      const nextVol = clampSoundVolume(soundVolSlider.value);
      setApprovalSoundVolume(nextVol);
      soundVolLabel.textContent = `${nextVol}%`;
      if (state.approvalSound && nextVol > 0) {
        playApprovalChime("normal", { force: true, volume: nextVol });
      }
    });
    body.append(
      el("div", { class: "gb-switch-row", "data-on": String(state.approvalSound) }, [
        el("div", { class: "gb-switch-left" }, [
          el("span", { class: "gb-icon-badge", "data-tone": state.approvalSound ? "cobalt" : "neutral" }, [
            svgIcon("bell", 13),
          ]),
          el("div", { class: "gb-switch-info" }, [
            el("div", { class: "gb-switch-title", text: "需要授权时发出提示音" }),
            el("div", {
              style: "font-size:11px;color:var(--ink-muted);margin-top:2px;",
              text: "走 Windows 本机音频发声，切去别的软件也能听到（若后台不响请看下方「后台设置」）",
            }),
            el(
              "div",
              {
                style: `display:flex;align-items:center;gap:8px;margin-top:7px;max-width:260px;opacity:${state.approvalSound ? "1" : "0.45"};`,
              },
              [
                el("span", { style: "font-size:11px;color:var(--ink-muted);white-space:nowrap;", text: "音量" }),
                soundVolSlider,
                soundVolLabel,
              ]
            ),
          ]),
        ]),
        el("div", { class: "gb-switch-actions" }, [soundTestBtn, soundToggle]),
      ])
    );

    const popupToggle = el("button", {
      type: "button",
      class: "gb-toggle-pill",
      role: "switch",
      "data-action": "toggle-approval-popup",
      "aria-checked": String(state.approvalPopup),
      "aria-label": "需要授权时弹出提醒",
    });
    popupToggle.addEventListener("click", () => {
      const next = !state.approvalPopup;
      setApprovalPopup(next);
      if (next) {
        showApprovalPopup({
          title: "桌面提醒弹窗已开启",
          detail: "需要确认权限时会在屏幕右下角弹出此置顶小窗（浏览器外可见、不抢焦点）。",
          sound: false,
          force: true,
        });
      }
      showToast(next ? "已开启桌面弹窗提醒" : "已关闭桌面弹窗提醒", "info");
      renderTop();
    });
    const popupTestBtn = el("button", {
      type: "button",
      class: "gb-btn-ghost",
      "data-action": "test-approval-popup",
      title: "测试浏览器外桌面置顶弹窗",
      text: "测试",
    });
    popupTestBtn.addEventListener("click", () => {
      showApprovalPopup({
        title: "Gemini Bridge 等待授权（测试）",
        detail: "需要授权时会在桌面右下角弹出此置顶小窗，切去别的软件也能看到。",
        sound: state.approvalSound,
        force: true,
      });
    });
    const bgHelpBtn = el("button", {
      type: "button",
      class: "gb-btn-ghost",
      "data-action": "toggle-bg-alert-help",
      "aria-expanded": String(Boolean(state.bgAlertHelpOpen)),
      title: "查看如何避免 Chrome 切到后台时冻结 Gemini 提醒",
      text: state.bgAlertHelpOpen ? "收起教程" : "后台设置",
    });
    bgHelpBtn.addEventListener("click", () => {
      state.bgAlertHelpOpen = !state.bgAlertHelpOpen;
      renderTop();
    });
    body.append(
      el("div", { class: "gb-switch-row", "data-on": String(state.approvalPopup) }, [
        el("div", { class: "gb-switch-left" }, [
          el("span", { class: "gb-icon-badge", "data-tone": state.approvalPopup ? "cobalt" : "neutral" }, [
            svgIcon("popup", 13),
          ]),
          el("div", { class: "gb-switch-info" }, [
            el("div", { class: "gb-switch-title", text: "需要授权时弹出桌面提醒" }),
            el("div", {
              style: "font-size:11px;color:var(--ink-muted);margin-top:2px;",
              text: "在屏幕右下角弹出浏览器外原生置顶小窗（不抢焦点），点「切回 Gemini」直接跳回对话",
            }),
          ]),
        ]),
        el("div", { class: "gb-switch-actions" }, [bgHelpBtn, popupTestBtn, popupToggle]),
      ])
    );

    if (state.bgAlertHelpOpen) {
      const CHROME_PERF_URL = "chrome://settings/performance";
      const CHROME_OCCLUSION_FLAGS =
        "--disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows";
      const makeCopyBtn = (textToCopy, label) => {
        const btn = el("button", {
          type: "button",
          class: "gb-btn-ghost",
          style: "padding:2px 8px;font-size:11px;flex:0 0 auto;",
          text: label,
        });
        btn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(textToCopy);
            showToast("已复制到剪贴板", "ok");
          } catch {
            showToast("复制失败，请手动选中复制", "error");
          }
        });
        return btn;
      };
      body.append(
        el(
          "div",
          {
            "data-section": "bg-alert-help",
            style:
              "margin:-2px 0 8px;padding:10px 12px;border-radius:12px;border:1px solid var(--hairline);background:var(--surface-soft, rgba(127,127,127,0.06));font-size:11.5px;line-height:1.55;color:var(--ink-soft, var(--ink));",
          },
          [
            el("div", {
              style: "font-weight:600;margin-bottom:6px;color:var(--ink);",
              text: "切到别的软件不响 / 不弹窗？2 步关闭 Chrome 后台遮挡冻结：",
            }),
            el("div", { style: "margin-bottom:6px;" }, [
              el("div", {
                text: "1. 地址栏打开下面设置，在「始终让这些网站保持活跃状态」里添加 gemini.google.com：",
              }),
              el(
                "div",
                {
                  style:
                    "display:flex;align-items:center;gap:6px;margin-top:4px;padding:4px 8px;border-radius:8px;background:var(--surface, rgba(127,127,127,0.08));border:1px solid var(--hairline);",
                },
                [
                  el("code", {
                    style: "flex:1 1 auto;font-size:11px;word-break:break-all;user-select:all;",
                    text: CHROME_PERF_URL,
                  }),
                  makeCopyBtn(CHROME_PERF_URL, "复制地址"),
                ]
              ),
            ]),
            el("div", { style: "margin-bottom:6px;" }, [
              el("div", {
                text: "2. 右键桌面 Chrome 快捷方式 → 属性 →「目标」末尾空一格后追加参数，彻底退出 Chrome 后用该快捷方式重开：",
              }),
              el(
                "div",
                {
                  style:
                    "display:flex;align-items:center;gap:6px;margin-top:4px;padding:4px 8px;border-radius:8px;background:var(--surface, rgba(127,127,127,0.08));border:1px solid var(--hairline);",
                },
                [
                  el("code", {
                    style: "flex:1 1 auto;font-size:11px;word-break:break-all;user-select:all;",
                    text: CHROME_OCCLUSION_FLAGS,
                  }),
                  makeCopyBtn(CHROME_OCCLUSION_FLAGS, "复制参数"),
                ]
              ),
            ]),
            el("div", {
              style: "font-size:11px;color:var(--ink-muted);",
              text: "提示：切去别的软件时直接 Alt+Tab 或全屏盖住即可，不要点 Chrome 最小化；若要在浏览器里切其他标签页，把 Gemini 拖成独立窗口放背后即可。",
            }),
          ]
        )
      );
    }

    const mainTicketRow = renderSessionTicketsToggleRow();
    if (mainTicketRow) body.append(mainTicketRow);

    if (canRefreshTunnel()) {
      const refreshTsBtn = el("button", {
        type: "button",
        class: "gb-btn-ghost",
        "data-action": "settings-tunnel-refresh",
        disabled: state.tunnelRefreshing,
        text: state.tunnelRefreshing ? "重连中…" : "一键重连",
      });
      refreshTsBtn.addEventListener("click", () => runRefreshTunnel());
      body.append(
        el("div", { class: "gb-switch-row", "data-on": "false" }, [
          el("div", { class: "gb-switch-left" }, [
            el("span", { class: "gb-icon-badge", "data-tone": "neutral" }, [svgIcon("cloud", 13)]),
            el("div", { class: "gb-switch-info" }, [
              el("div", { class: "gb-switch-title", text: "刷新 Tailscale 公网隧道" }),
              el("div", {
                style: "font-size:11px;color:var(--ink-muted);margin-top:2px;",
                text: "电脑休眠醒来或报 DEADLINE_EXCEEDED / URL_UNREACHABLE 时点此秒刷 Funnel 路由",
              }),
            ]),
          ]),
          refreshTsBtn,
        ])
      );
    }

    if (state.policySaveState === "error") {
      const errRow = el(
        "div",
        { style: "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;" },
        [el("span", { style: "font-size:12px;color:var(--danger);", text: state.policySaveMessage })]
      );
      if (state.policySaveCode === "revision_conflict") {
        const reloadBtn = el("button", { type: "button", class: "gb-btn-ghost", text: "刷新最新配置" });
        reloadBtn.addEventListener("click", () => refreshAll(true, false));
        errRow.append(reloadBtn);
      }
      body.append(errRow);
    }

    // 3. 全部细粒度控制默认收起在「更多设置」
    const moreChev = svgIcon("chevRight", 12, "gb-chev");
    moreChev.setAttribute("data-open", String(state.moreSettingsOpen));
    const moreBtn = el(
      "button",
      {
        type: "button",
        class: "gb-more-toggle",
        "aria-expanded": String(state.moreSettingsOpen),
      },
      [
        moreChev,
        el("span", { text: state.moreSettingsOpen ? "收起更多设置" : "更多设置" }),
      ]
    );
    moreBtn.addEventListener("click", () => {
      state.moreSettingsOpen = !state.moreSettingsOpen;
      renderTop();
    });
    body.append(moreBtn);

    if (state.moreSettingsOpen) {
      const adv = el("div", { class: "gb-advanced-wrap" });

      const setField = (k, v) => {
        draft[k] = v;
        state.policyDirty = JSON.stringify(draft) !== state.policyBaseline;
        state.policySaveState = "idle";
        renderTop();
      };
      const setTask = (taskName, v) => {
        draft.tasks = { ...(draft.tasks ?? {}), [taskName]: v };
        state.policyDirty = JSON.stringify(draft) !== state.policyBaseline;
        state.policySaveState = "idle";
        renderTop();
      };
      const setPlugin = (permKey, v) => {
        draft.plugins = { ...(draft.plugins ?? {}), [permKey]: v };
        state.policyDirty = JSON.stringify(draft) !== state.policyBaseline;
        state.policySaveState = "idle";
        renderTop();
      };
      const makeRow = (name, sub, value, onPick, warn = false) =>
        el("div", { class: "gb-prow" }, [
          el("div", { class: "gb-prow-info" }, [
            el("div", { class: "gb-prow-name", text: name }),
            sub ? el("div", { class: warn ? "gb-prow-sub warn" : "gb-prow-sub", text: sub }) : null,
          ]),
          renderTri(value, saving, onPick),
        ]);

      const hasCommandCap = supportsCommandPolicy(dash, draft);
      const removeCmdPrefix = (prefix) => {
        draft.commandAllowPrefixes = sanitizeCommandPrefixes(
          (draft.commandAllowPrefixes ?? []).filter((p) => p !== prefix)
        );
        state.policyDirty = JSON.stringify(draft) !== state.policyBaseline;
        state.policySaveState = "idle";
        renderTop();
      };
      const leftRows = [
        el("h4", { class: "gb-box-title", text: `细分权限与预设任务 · ${project.path}` }),
        makeRow("读取文件", "查看代码与搜索", draft.read, (v) => setField("read", v)),
        makeRow("修改文件", "补丁与写入（不含删除）", draft.write, (v) => setField("write", v)),
      ];
      if (hasCommandCap) {
        leftRows.push(
          makeRow(
            "运行命令行",
            "以当前系统账号权限执行终端命令（可触及项目外路径）",
            draft.command ?? "deny",
            (v) => setField("command", v),
            draft.command === "allow"
          )
        );
        const prefixes = sanitizeCommandPrefixes(draft.commandAllowPrefixes);
        if (prefixes.length > 0 && draft.command === "ask") {
          leftRows.push(
            el("div", { class: "gb-prefix-bar", "aria-label": "已放行的同类命令" }, [
              el("span", { class: "gb-prefix-label", text: "已放行同类：" }),
              ...prefixes.map((prefix) => {
                const delBtn = el("button", {
                  type: "button",
                  class: "gb-prefix-del",
                  disabled: saving,
                  title: `撤销始终允许 ${prefix}`,
                  "aria-label": `撤销始终允许 ${prefix}`,
                  text: "×",
                });
                delBtn.addEventListener("click", () => removeCmdPrefix(prefix));
                return el("span", { class: "gb-prefix-chip" }, [el("span", { text: prefix }), delBtn]);
              }),
            ])
          );
        }
      }
      for (const t of project.tasks) {
        leftRows.push(makeRow(`任务 · ${t}`, "", draft.tasks?.[t] ?? "deny", (v) => setTask(t, v)));
      }
      const leftBox = el("div", { class: "gb-box" }, leftRows);

      const rightBox = el("div", { class: "gb-box gb-box-danger" }, [
        el("h4", { class: "gb-box-title", text: "高危操作 · 独立管控" }),
        makeRow("删除文件", "移入回收站仍独立授权", draft.delete, (v) => setField("delete", v)),
        makeRow("Git 推送", "向远端推送提交", draft.push, (v) => setField("push", v)),
        makeRow("电源控制", "影响整台电脑", draft.power, (v) => setField("power", v), true),
      ]);

      adv.append(el("div", { class: "gb-perm-cols" }, [leftBox, rightBox]));

      // 仅当后端加载了可选插件（如 Godot / Web 扩展包）时才动态渲染插件权限分组
      if (installedPlugins.length > 0) {
        if (!state.cookieSync.loaded && installedPlugins.some((pl) => pl?.permissionKey === "web")) {
          refreshCookieSyncStatus();
        }
        if (!state.browserCursor.loaded && installedPlugins.some((pl) => pl?.permissionKey === "web")) {
          refreshBrowserCursorStatus();
        }
        const pluginNodes = [];
        for (const pl of installedPlugins) {
          pluginNodes.push(
            makeRow(
              pl.name || pl.id,
              pl.description || `插件权限组：${pl.permissionKey}`,
              draft.plugins?.[pl.permissionKey] ?? "deny",
              (v) => setPlugin(pl.permissionKey, v),
              pl.risk === "high"
            )
          );
          if (
            pl?.permissionKey === "web" &&
            (typeof transport.syncBrowserCookies === "function" || typeof transport.clearBrowserCookies === "function")
          ) {
            const cs = state.cookieSync;
            const timeStr =
              cs.syncedAt > 0
                ? new Date(cs.syncedAt * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                : "";
            const statusText = cs.status === "failed" ? "上次导入失败，请重新同步"
              : cs.status === "partial" ? "部分 Cookies 未能导入"
              : cs.status === "pending" ? "已提交，等待内置浏览器导入"
              : cs.hasSynced
              ? `已同步 ${cs.count} 条 Cookies${timeStr ? `（${timeStr}）` : ""}（已自动排除 Google 域名防风控）`
              : "默认独立隔离；点击可将其他网站 Cookies 同步给内置浏览器（自动排除 Google 域名防风控）";
            const syncCookiesBtn = el("button", {
              type: "button",
              class: "gb-btn-ghost",
              "data-action": "sync-browser-cookies",
              disabled: cs.busy,
              text: cs.busy ? "同步中…" : cs.hasSynced ? "重新同步 Cookies" : "继承当前 Cookies",
            });
            syncCookiesBtn.addEventListener("click", () => runSyncBrowserCookies());
            const clearCookiesBtn = el("button", {
              type: "button",
              class: "gb-btn-ghost",
              "data-action": "clear-browser-cookies",
              disabled: cs.busy || !cs.hasSynced,
              text: "清空",
            });
            clearCookiesBtn.addEventListener("click", () => runClearBrowserCookies());
            pluginNodes.push(
              el(
                "div",
                {
                  "data-section": "web-cookie-sync",
                  style:
                    "display:flex;align-items:center;justify-content:space-between;gap:10px;margin:4px 0 8px;padding:7px 10px;border-radius:10px;background:var(--surface-soft, rgba(127,127,127,0.06));border:1px solid var(--hairline);",
                },
                [
                  el("div", { style: "min-width:0;flex:1 1 auto;" }, [
                    el("div", {
                      style: "font-size:11.5px;font-weight:600;color:var(--ink);",
                      text: "内置浏览器 · 继承当前浏览器 Cookies",
                    }),
                    el("div", {
                      style: "font-size:11px;color:var(--ink-muted);margin-top:2px;line-height:1.4;",
                      text: statusText,
                    }),
                  ]),
                  el("div", { style: "display:flex;align-items:center;gap:6px;flex:0 0 auto;" }, [
                    syncCookiesBtn,
                    clearCookiesBtn,
                  ]),
                ]
              )
            );
          }
          if (pl?.permissionKey === "web" && typeof transport.setBrowserCursorEnabled === "function") {
            const bc = state.browserCursor;
            const toggleCursorBtn = el("button", {
              type: "button",
              class: bc.enabled ? "gb-btn-primary" : "gb-btn-ghost",
              "data-action": "toggle-browser-cursor",
              disabled: bc.busy,
              text: bc.busy ? "切换中…" : bc.enabled ? "鼠标轨迹：开" : "鼠标轨迹：关",
            });
            toggleCursorBtn.addEventListener("click", () => toggleBrowserCursorTrace());
            pluginNodes.push(
              el(
                "div",
                {
                  "data-section": "web-cursor-trace",
                  style:
                    "display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 8px;padding:7px 10px;border-radius:10px;background:var(--surface-soft, rgba(127,127,127,0.06));border:1px solid var(--hairline);",
                },
                [
                  el("div", { style: "min-width:0;flex:1 1 auto;" }, [
                    el("div", {
                      style: "font-size:11.5px;font-weight:600;color:var(--ink);",
                      text: "内置浏览器 · AI 鼠标轨迹",
                    }),
                    el("div", {
                      style: "font-size:11px;color:var(--ink-muted);margin-top:2px;line-height:1.4;",
                      text: "可见内置浏览器操作时显示平滑箭头、蓝色拖尾、点击波纹与滚动指示（截图自动隐藏，双端实时互通）",
                    }),
                  ]),
                  el("div", { style: "display:flex;align-items:center;gap:6px;flex:0 0 auto;" }, [
                    toggleCursorBtn,
                  ]),
                ]
              )
            );
          }
        }
        const pluginBox = el("div", { class: "gb-box" }, [
          el("h4", { class: "gb-box-title", text: `已安装可选插件 · ${installedPlugins.length}` }),
          ...pluginNodes,
        ]);
        adv.append(pluginBox);
      }

      const footActions = el("div", { class: "gb-apr-actions" });
      if (state.policyDirty && !saving) {
        const resetBtn = el("button", { type: "button", class: "gb-btn-ghost", text: "还原" });
        resetBtn.addEventListener("click", () => {
          state.policyDraft = JSON.parse(state.policyBaseline);
          state.policyDirty = false;
          renderTop();
        });
        footActions.append(resetBtn);
      }
      const saveBtn = el("button", {
        type: "button",
        class: "gb-btn-primary",
        disabled: notInstalled || saving || !state.policyDirty,
        text: notInstalled ? "后端未接入" : saving ? "保存中…" : "保存细分设置",
      });
      saveBtn.addEventListener("click", () => savePolicyObject(state.policyDraft));
      footActions.append(saveBtn);

      adv.append(
        el("div", { class: "gb-perm-foot" }, [
          el("span", {
            style: "font-size:11.5px;color:var(--ink-muted);",
            text: notInstalled
              ? "后端未接入权限拦截（仅预览）"
              : state.policyDirty
                ? "有未保存改动"
                : `版本 v${state.policyRevision}`,
          }),
          footActions,
        ])
      );

      // Gemini 网页 @ 菜单挂载的目标连接名称（供「激活工具」按钮精准选中）
      const connInput = el("input", {
        type: "text",
        class: "gb-ws-input",
        value: state.connectorNameDraft,
        placeholder: `默认：${defaultConnectorName}`,
        "aria-label": "Gemini 网页连接名称",
        "data-field": "connector-name",
      });
      connInput.addEventListener("input", () => {
        state.connectorNameDraft = connInput.value;
      });
      const saveConnectorName = () => {
        const next = normalizeConnectorName(connInput.value);
        setConnectorName(next);
        showToast(`已保存连接名「${effectiveConnectorName()}」`, "ok");
        renderAll();
      };
      connInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          saveConnectorName();
        }
      });
      const connSaveBtn = el("button", {
        type: "button",
        class: "gb-btn-ghost",
        "data-action": "save-connector-name",
        text: "保存",
      });
      connSaveBtn.addEventListener("click", saveConnectorName);

      const connectorBox = el("div", { class: "gb-box", "data-section": "connector-name" }, [
        el("h4", { class: "gb-box-title", text: "网页一键激活 · Gemini 连接名称" }),
        el("div", { class: "gb-connector-inline-form" }, [connInput, connSaveBtn]),
        el("div", {
          style: "font-size:11.5px;color:var(--ink-muted);margin-top:6px;line-height:1.45;",
          text: `点击灵动岛「激活」或自动续挂时，直接向输入框头部粘贴「@${defaultConnectorName} 」（留空则默认「${defaultConnectorName}」，不依赖 @ 下拉菜单、不会误点 Skill）。`,
        }),
      ]);
      adv.append(connectorBox);

      body.append(adv);
    }
  }
  body.append(renderVersionFooterNode());
}
