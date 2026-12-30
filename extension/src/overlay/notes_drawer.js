import { isHomeUrlPath } from "./geometry.js";
import { OWNER_NOTE_STATUS_META } from "./labels.js";
import { el, formatAction, formatTime } from "../renderers.js";

export function renderNotesDrawer({
  body, currentChatSession, dash, renderTop, state, submitCancelNote, submitEnqueueNote, transport
}) {
  const notes = Array.isArray(dash.ownerNotes) ? dash.ownerNotes : [];
  const connections = Array.isArray(dash.connections) ? dash.connections : [];
  const mode = state.noteMode === "steer" ? "steer" : "note";
  const submitting = state.noteSubmitting;

  const wrap = el("div", { class: "gb-notes-wrap" });

  const modeNoteBtn = el("button", {
    type: "button",
    class: "gb-notes-seg-btn",
    "data-mode": "note",
    "aria-pressed": String(mode === "note"),
    disabled: submitting,
    text: "普通补充",
  });
  const modeSteerBtn = el("button", {
    type: "button",
    class: "gb-notes-seg-btn",
    "data-mode": "steer",
    "aria-pressed": String(mode === "steer"),
    disabled: submitting,
    text: "转向打断",
  });
  modeNoteBtn.addEventListener("click", () => {
    state.noteMode = "note";
    renderTop();
  });
  modeSteerBtn.addEventListener("click", () => {
    state.noteMode = "steer";
    renderTop();
  });

  const curPath = location.pathname || "/";
  const curSess = currentChatSession(dash);
  const canScopeSession = Boolean(!isHomeUrlPath(curPath) && curSess);
  const effectiveScope = canScopeSession && state.noteScope !== "global" ? "session" : "global";

  const scopeSeg = canScopeSession
    ? (() => {
        const sessBtn = el("button", {
          type: "button",
          class: "gb-notes-seg-btn",
          "data-scope": "session",
          "aria-pressed": String(effectiveScope === "session"),
          disabled: submitting,
          text: "本会话",
        });
        const globalBtn = el("button", {
          type: "button",
          class: "gb-notes-seg-btn",
          "data-scope": "global",
          "aria-pressed": String(effectiveScope === "global"),
          disabled: submitting,
          text: "全部会话",
        });
        sessBtn.addEventListener("click", () => {
          state.noteScope = "session";
          renderTop();
        });
        globalBtn.addEventListener("click", () => {
          state.noteScope = "global";
          renderTop();
        });
        return el("div", { class: "gb-notes-seg", role: "group", "aria-label": "投递范围" }, [sessBtn, globalBtn]);
      })()
    : null;

  const visibleNotes = notes.filter((n) => {
    if (n.scope === "session" && n.sessionPath && !isHomeUrlPath(curPath)) {
      return n.sessionPath === curPath;
    }
    return true;
  });
  const queuedCount = visibleNotes.filter((n) => n.status === "queued").length;
  wrap.append(
    el("div", { class: "gb-notes-bar" }, [
      el("div", { class: "gb-notes-seg", role: "group", "aria-label": "插话类型" }, [modeNoteBtn, modeSteerBtn]),
      scopeSeg,
      queuedCount > 0 ? el("span", { class: "gb-chip", "data-tone": "cobalt", text: `排队中 ${queuedCount}` }) : null,
    ]),
    el("p", {
      class: "gb-notes-hint",
      "data-mode": mode,
      text:
        mode === "steer"
          ? "会在写入或命令启动前拦下操作，直接返回你的原话让 Gemini 转向。"
          : "随下一次工具结果送达一次，不中断当前执行；排队超 30 分钟自动过期。",
    })
  );

  if (connections.length > 1) {
    const sel = el("select", {
      class: "gb-notes-select",
      "aria-label": "目标连接",
      disabled: submitting,
    });
    sel.append(el("option", { value: "*", text: "全部连接" }));
    for (const c of connections) {
      sel.append(el("option", { value: c.id, text: c.label || c.id }));
    }
    sel.value = connections.some((c) => c.id === state.noteCid) ? state.noteCid : "*";
    sel.addEventListener("change", () => {
      state.noteCid = sel.value || "*";
    });
    wrap.append(sel);
  }

  const sendBtn = el("button", {
    type: "button",
    class: mode === "steer" ? "gb-btn-danger" : "gb-btn-primary",
    "data-action": "gb-note-send",
    disabled: submitting || !state.noteDraft.trim(),
    text: submitting ? "发送中…" : mode === "steer" ? "发送转向" : "发送补充",
  });
  const textarea = el("textarea", {
    class: "gb-notes-textarea",
    rows: "2",
    "data-gb-note-input": "1",
    disabled: submitting,
    placeholder:
      mode === "steer"
        ? "输入转向指令（Enter 发送，Shift+Enter 换行）"
        : "输入补充说明（Enter 发送，Shift+Enter 换行）",
    "aria-label": "中途插话内容",
  });
  textarea.value = state.noteDraft;
  textarea.addEventListener("input", () => {
    state.noteDraft = textarea.value;
    sendBtn.disabled = submitting || !textarea.value.trim();
  });
  textarea.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      if (!submitting && textarea.value.trim()) submitEnqueueNote();
    }
  });
  sendBtn.addEventListener("click", () => submitEnqueueNote());

  wrap.append(
    el("div", { class: "gb-notes-composer" }, [
      textarea,
      el("div", { class: "gb-notes-actions" }, [sendBtn]),
    ])
  );

  if (visibleNotes.length === 0) {
    wrap.append(el("div", { class: "gb-empty", text: "暂无插话记录。" }));
  } else {
    const list = el("div", { class: "gb-notes-list", "aria-label": "最近插话记录" });
    const connMap = new Map(connections.map((c) => [c.id, c.label || c.id]));
    for (const note of visibleNotes.slice(0, 10)) {
      const stMeta = OWNER_NOTE_STATUS_META[note.status] ?? { label: note.status, tone: "neutral" };
      const isSteer = note.mode === "steer";
      const sender = String(note.from ?? "").trim();
      const isAgentSender = Boolean(sender && sender.toLowerCase() !== "owner");
      const cancelling = state.cancellingNoteIds.has(note.id);
      const tagChildren = [
        el("span", {
          class: "gb-chip",
          "data-tone": isSteer ? "danger" : "neutral",
          text: isSteer ? "转向" : "补充",
        }),
        el("span", { class: "gb-chip", "data-tone": stMeta.tone, text: stMeta.label }),
      ];
      if (note.scope === "global") {
        tagChildren.push(el("span", { class: "gb-chip", "data-tone": "neutral", text: "广播" }));
      } else if (note.scope === "session") {
        tagChildren.push(el("span", { class: "gb-chip", "data-tone": "neutral", text: "本会话" }));
      }
      if (isAgentSender) {
        tagChildren.push(
          el("span", {
            class: "gb-chip",
            "data-tone": "cobalt",
            "data-sender": sender,
            text: `来自 ${sender}`,
          })
        );
      }
      const row = el(
        "div",
        {
          class: "gb-note-row",
          "data-note-id": note.id,
          "data-status": note.status,
          "data-mode": note.mode,
          "data-from": sender || "owner",
        },
        [
          el("div", { class: "gb-note-head" }, [
            el("div", { class: "gb-note-tags" }, tagChildren),
            el("span", { class: "gb-note-time", text: formatTime(note.createdAt) }),
          ]),
          el("p", { class: "gb-note-text", text: note.text }),
        ]
      );

      const metaParts = [];
      if (note.deliveredTool) metaParts.push(`送达：${formatAction(note.deliveredTool)}`);
      if (note.cid && note.cid !== "*") metaParts.push(`连接：${connMap.get(note.cid) || note.cid}`);
      if (metaParts.length > 0 || note.status === "queued") {
        const foot = el("div", { class: "gb-note-foot" }, [
          el("span", { class: "gb-note-meta", text: metaParts.join(" · ") }),
        ]);
        if (note.status === "queued" && typeof transport.cancelNote === "function") {
          const cancelBtn = el("button", {
            type: "button",
            class: "gb-btn-ghost",
            "data-action": "gb-note-cancel",
            "data-note-id": note.id,
            disabled: cancelling,
            text: cancelling ? "撤回中…" : "撤回",
          });
          cancelBtn.addEventListener("click", () => submitCancelNote(note.id));
          foot.append(cancelBtn);
        }
        row.append(foot);
      }
      list.append(row);
    }
    wrap.append(list);
  }
  body.append(wrap);
}
