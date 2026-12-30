import { el, formatInstallCommand, isWindowsPlatform, sampleProjectPath } from "../renderers.js";
import { svgIcon } from "./icons.js";

export function createSetupForms({
  state, transport, refreshAll, renderAll, setTimeout, showToast, submitWorkspaceAdd,
}) {
  function renderWorkspaceAddBox() {
    const formState = state.workspaceAddForm;
    const win = isWindowsPlatform();
    const form = el("form", {
      class: "gb-ws-box",
      role: "dialog",
      "aria-label": "添加工作区",
      novalidate: "novalidate",
    });

    form.append(
      el("div", { class: "gb-ws-head" }, [
        el("div", { class: "gb-ws-head-main" }, [
          el("span", { class: "gb-icon-badge", "data-tone": "cobalt" }, [svgIcon("folder", 14)]),
          el("h4", { class: "gb-ws-title", text: "添加工作区" }),
        ]),
      ]),
      el("p", {
        class: "gb-ws-hint",
        text: "登记本机已有目录后即可在灵动岛切换和配置权限；新工作区默认不自动授予新权限。",
      })
    );

    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.className = "gb-ws-input";
    pathInput.name = "workspace-path";
    pathInput.setAttribute("data-field", "workspace-path");
    pathInput.setAttribute("autocomplete", "off");
    pathInput.setAttribute("spellcheck", "false");
    pathInput.placeholder = sampleProjectPath(win);
    pathInput.value = formState.path || "";
    pathInput.disabled = Boolean(formState.submitting);

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "gb-ws-input";
    nameInput.name = "workspace-name";
    nameInput.setAttribute("data-field", "workspace-name");
    nameInput.setAttribute("autocomplete", "off");
    nameInput.setAttribute("spellcheck", "false");
    nameInput.placeholder = "留空按目录名自动命名";
    nameInput.value = formState.name || "";
    nameInput.disabled = Boolean(formState.submitting);

    const defCheckbox = document.createElement("input");
    defCheckbox.type = "checkbox";
    defCheckbox.setAttribute("data-field", "workspace-default");
    defCheckbox.checked = Boolean(formState.makeDefault);
    defCheckbox.disabled = Boolean(formState.submitting);

    const defLabel = el(
      "label",
      { class: "gb-ws-check", "data-checked": String(Boolean(formState.makeDefault)) },
      [defCheckbox, el("span", { text: "设为默认工作区（若同目录已存在则切换为默认）" })]
    );

    const cancelBtn = el("button", {
      type: "button",
      class: "gb-btn-ghost",
      disabled: Boolean(formState.submitting),
      text: "取消",
    });
    cancelBtn.addEventListener("click", () => {
      if (state.workspaceAddForm?.submitting) return;
      state.workspaceAddForm = null;
      renderAll();
    });

    const submitBtn = el("button", {
      type: "submit",
      class: "gb-btn-primary",
      "data-action": "submit-workspace-add",
      disabled: Boolean(formState.submitting) || !String(formState.path || "").trim(),
      text: formState.submitting ? "添加中…" : "添加工作区",
    });

    const handleFieldKeyDown = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        if (!state.workspaceAddForm?.submitting) {
          state.workspaceAddForm = null;
          renderAll();
        }
      } else if (ev.key === "Enter" && !ev.isComposing) {
        ev.stopPropagation();
      }
    };

    pathInput.addEventListener("input", () => {
      formState.path = pathInput.value;
      submitBtn.disabled = Boolean(formState.submitting) || !String(formState.path || "").trim();
    });
    pathInput.addEventListener("keydown", handleFieldKeyDown);

    nameInput.addEventListener("input", () => {
      formState.name = nameInput.value;
    });
    nameInput.addEventListener("keydown", handleFieldKeyDown);

    defCheckbox.addEventListener("change", () => {
      formState.makeDefault = defCheckbox.checked;
      defLabel.setAttribute("data-checked", String(formState.makeDefault));
    });

    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      submitWorkspaceAdd();
    });

    form.append(
      el("label", { class: "gb-ws-field" }, [
        el("span", { class: "gb-ws-label", text: "本机目录绝对路径 *" }),
        pathInput,
      ]),
      el("label", { class: "gb-ws-field" }, [
        el("span", { class: "gb-ws-label", text: "工作区名称（可选）" }),
        nameInput,
      ]),
      defLabel
    );

    if (formState.error) {
      form.append(el("div", { class: "gb-ws-error", role: "alert", text: formState.error }));
    }

    form.append(el("div", { class: "gb-ws-foot" }, [cancelBtn, submitBtn]));
    return form;
  }

  function renderSetupGuideContent() {
    const dash = state.dashboard;
    const svcReady = !state.transportError && dash?.service?.state === "ready";
    const needsPair = svcReady && dash?.enforcement === "active" && (dash?.connections?.length ?? 0) === 0;
    const isOfflineOnly = !state.transportError && !svcReady;
    const isChromium = transport.browserKind === "chromium";
    const extId = transport.extensionId || "";
    const win = isWindowsPlatform();
    const step1Cmd = formatInstallCommand({ isWindows: win, extId: isChromium ? extId : "" });
    const sampleProj = sampleProjectPath(win);

    let steps;
    let introText;
    let statusHint;

    if (needsPair) {
      const origin = dash?.service?.origin || "";
      const hasPublicOrigin = /^https:\/\//i.test(origin);
      introText = hasPublicOrigin
        ? "本机服务已在线，还差最后一步：将 MCP 地址填入 Gemini 网页并确认配对即可生效。"
        : "本机服务当前以纯本地模式运行（未配置公网 HTTPS 地址，OAuth 授权元数据仍指向本机）。请先停掉当前 serve 进程，再二选一用公网地址重启后再到 Gemini 网页贴入 /mcp 链接。";
      statusHint = hasPublicOrigin
        ? "状态：本机服务在线，等待首次连接配对"
        : "状态：纯本地服务在线（需配置公网 HTTPS 地址才能配对）";
      steps = hasPublicOrigin
        ? [
            {
              num: "1",
              title: "复制本机 MCP 地址并粘贴到 Gemini 网页的 MCP 连接设置",
              cmd: `${origin.replace(/\/$/, "")}/mcp`,
            },
            {
              num: "2",
              title: "按浏览器提示确认配对码，完成后点下方重新检测",
              cmd: "gemini-bridge approve <浏览器显示的配对码>",
            },
          ]
        : [
            {
              num: "1",
              title: "方式 A（推荐免费隧道）：先停掉当前 serve，再启动隧道获取公网 /mcp",
              cmd: "gemini-bridge tunnel",
            },
            {
              num: "2",
              title: "方式 B（自带 HTTPS 反代）：先停掉当前 serve，指定公网域名重启后再填 /mcp",
              cmd: "gemini-bridge serve --origin https://<你的公网域名>",
            },
            {
              num: "3",
              title: "按浏览器提示确认配对码，完成后点下方重新检测",
              cmd: "gemini-bridge approve <浏览器显示的配对码>",
            },
          ];
    } else if (isOfflineOnly) {
      introText =
        "浏览器已识别本机通信助手，但本机服务尚未运行。在终端启动后点击下方「重新检测」即可开始使用。";
      statusHint = "状态：本机服务未响应";
      steps = [
        { num: "1", title: "一键启动本机服务与免费 HTTPS 隧道（推荐）", cmd: "gemini-bridge tunnel" },
        { num: "2", title: "或仅启动纯本机服务（自带 HTTPS 反代时使用）", cmd: "gemini-bridge serve" },
      ];
    } else {
      introText =
        "浏览器插件已就绪！按下面 3 步在电脑终端装好本机服务，即可在 Gemini 网页内实时审批与管控项目权限。";
      statusHint = state.transportError || "状态：未检测到本机助手";
      steps = [
        { num: "1", title: "安装本机服务并注册当前浏览器通信助手", cmd: step1Cmd },
        { num: "2", title: "登记允许 Gemini 访问的项目目录", cmd: `gemini-bridge add ${sampleProj}` },
        { num: "3", title: "同时启动本机服务与免费 HTTPS 隧道，贴入 Gemini", cmd: "gemini-bridge tunnel" },
      ];
    }

    if (win && !needsPair) {
      introText = isOfflineOnly
        ? "扩展已连接到本机助手，请启动服务并保持窗口开启。"
        : "若尚未安装，请先完整解压并运行一键安装。请从安装目录加载扩展，勿加载压缩包内副本。";
      steps = isOfflineOnly
        ? [{ num: "1", title: "双击桌面或安装目录中的启动入口，等待服务启动", cmd: "启动 Gemini Bridge.bat", hint: true }]
        : [{ num: "1", title: "复制当前扩展 ID，粘贴到安装器或「配对与修复.bat」选项 2", cmd: step1Cmd },
           { num: "2", title: "完成绑定后启动服务，再刷新 Gemini 页面", cmd: "启动 Gemini Bridge.bat", hint: true }];
    }
    if (win && needsPair) {
      for (const step of steps) {
        if (step.cmd.startsWith("gemini-bridge approve")) {
          step.title = "双击「配对与修复.bat」，选择 1，粘贴自己的配对码并确认";
          step.cmd = "回到浏览器点击 Continue to application";
          step.hint = true;
        }
      }
    }

    const wrap = el("div", { class: "gb-setup" }, [
      el("p", {
        class: "gb-setup-intro",
        text: introText,
      }),
    ]);

    const list = el("div", { class: "gb-setup-list" });
    for (const s of steps) {
      const copyBtn = el("button", { type: "button", class: "gb-copy-btn", text: "复制" });
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(s.cmd);
          copyBtn.textContent = "已复制";
          setTimeout(() => {
            copyBtn.textContent = "复制";
          }, 1600);
        } catch {
          showToast("请手动选中复制命令", "error");
        }
      });
      list.append(
        el("div", { class: "gb-setup-step" }, [
          el("div", { class: "gb-setup-head" }, [
            el("span", { class: "gb-setup-num", text: s.num }),
            el("span", { class: "gb-setup-title", text: s.title }),
          ]),
          el("div", { class: "gb-setup-cmd-row" }, [
            el("code", { class: "gb-setup-cmd", text: s.cmd }),
            ...(s.hint ? [] : [copyBtn]),
          ]),
        ])
      );
    }
    wrap.append(list);

    const retryBtn = el("button", {
      type: "button",
      class: "gb-btn-primary",
      disabled: state.loading,
      text: state.loading ? "检测中…" : "重新检测连接",
    });
    retryBtn.addEventListener("click", () => refreshAll(true, false));

    wrap.append(
      el("div", { class: "gb-setup-foot" }, [
        el("span", {
          style: "font-size:11.5px;color:var(--ink-muted);",
          text: statusHint,
        }),
        retryBtn,
      ])
    );
    return wrap;
  }

  return { renderWorkspaceAddBox, renderSetupGuideContent };
}
