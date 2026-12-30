import { STATUS_META } from "./labels.js";
import { el, formatAction, formatTime } from "../renderers.js";

const fields = ["action", "summary", "projectId", "sessionPath", "connectionId", "source", "log"];

export function matchesRecord(row, filter) {
  for (const key of ["sessionPath", "connectionId", "projectId"]) {
    if (key in filter && (!filter[key] || filter[key] !== row[key])) return false;
  }
  const query = filter.keyword?.trim().toLowerCase();
  return !query || fields.some(key => String(row[key] ?? "").toLowerCase().includes(query));
}

// Keep drawer pagination separate from the activity stream used by notifications and context estimates.
export function createRecordView({state, transport, renderTop, schedule, cancel, disposed}) {
  const view = {mode: "all", value: "", keyword: "", timer: null};
  let page = null;

  function update(changes, delay = 0) {
    Object.assign(view, changes);
    cancel(view.timer);
    view.timer = schedule(() => {
      view.timer = null;
      if (state.drawerTab === "records") renderTop();
    }, delay);
  }

  async function load(target, cursor) {
    if (target.busy) return;
    target.busy = true;
    try {
      const result = await transport.listActivity(cursor, {...target.filter, recordTotals: true});
      if (disposed() || page !== target) return;
      const ids = new Set(target.items.map(row => row.id));
      target.items.push(...(result.items || []).filter(row => !ids.has(row.id) && matchesRecord(row, target.filter)));
      target.next = result.nextCursor;
      target.totals = result.recordTotals;
      target.error = false;
    } catch {
      target.error = true;
    } finally {
      target.busy = false;
      if (!disposed() && target === page && state.drawerTab === "records") renderTop();
    }
  }

  function current(path) {
    const filter = {};
    if (view.mode === "current") filter.sessionPath = path;
    if (view.mode === "connectionId" || view.mode === "projectId") filter[view.mode] = view.value;
    if (view.keyword.trim()) filter.keyword = view.keyword.trim();
    const seq = state.dashboard?.activitySeq;
    // A draft may acquire a permanent path without adding any activity rows.
    const key = JSON.stringify([filter, seq ?? state.activities[0]?.id,
      state.dashboard?.chatSessions, state.dashboard?.connections, Boolean(state.transportError)]);
    if (page?.key !== key) {
      page = {key, filter, items: [], next: null, busy: false};
      if (!state.transportError && Number.isInteger(seq) && !Object.values(filter).includes("")) load(page, null);
      else page.local = true;
    }
    const target = page;
    const fallback = target.local || target.error || (target.busy && !target.items.length);
    const items = fallback ? state.activities.filter(row => matchesRecord(row, filter)) : target.items;
    if (target.local && !target.paged) target.next = state.activityNextCursor;
    return {filter, items, totals: fallback ? null : target.totals, next: target.next, busy: target.busy,
      error:target.error, more: () => {
        if (target.local) {
          target.items = items.slice();
          target.local = false;
          target.paged = true;
        }
        load(target, target.next);
      }, retry: () => { page = null; renderTop(); }};
  }
  return {view, update, current};
}

export function renderRecordsDrawer({body, state, records, submitStopCall}) {
  const {view, update} = records;
  const path = location.pathname.replace(/\/+$/, "");
  const calls = state.dashboard?.activeCalls || [];
  const controls = el("div", {class:"gb-mv-toolbar", style:"flex-wrap:wrap;gap:5px", "data-section":"record-filters"});
  const labels = [["current","当前对话"], ["all","全部"], ["connectionId","按来源"], ["projectId","按工作区"]];
  function choices(mode) {
    const result = new Map();
    const source = mode === "connectionId";
    for (const item of (source ? state.dashboard?.connections : state.dashboard?.projects) || []) {
      result.set(item.id, item.label || item.id);
    }
    for (const item of [...calls, ...state.activities]) {
      if (item[mode]) result.set(item[mode], source ? item.source || item[mode] : item[mode]);
    }
    return result;
  }
  for (const [mode,label] of labels) {
    const btn = el("button", {type:"button", class:"gb-mv-mini-btn", "data-action":"records-" + mode,
      "aria-pressed": String(view.mode === mode), "data-tone":view.mode === mode ? "primary" : null, text:label});
    btn.addEventListener("click", () => update({mode, value: choices(mode).keys().next().value || ""}));
    controls.append(btn);
  }
  if (view.mode === "connectionId" || view.mode === "projectId") {
    const select = el("select", {class:"gb-mv-search", "aria-label":"选择记录分组"});
    for (const [id, label] of choices(view.mode)) {
      select.append(el("option", {value:id, text:label === id ? label : label + " · " + id}));
    }
    select.value = view.value;
    select.addEventListener("change", () => update({value:select.value}));
    controls.append(select);
  }
  const input = el("input", {type:"search", class:"gb-mv-search", "data-field":"records-search",
    maxlength:"256", placeholder:"搜索工具、路径、工作区或日志", "aria-label":"记录关键词"});
  input.value = view.keyword;
  input.addEventListener("input", () => update({keyword:input.value}, 180));
  controls.append(input);
  body.append(controls);
  const page = records.current(path);
  const items = page.items;
  const running = calls.filter(row => matchesRecord(row, page.filter));
  const tokens = page.totals?.tokens ?? items.reduce((sum,row) => sum + Number(row.estTokens || 0), 0);
  body.append(el("div", {class:"gb-ctx-tip", "data-section":"records-total",
    text: (page.totals ? "分组" : "已载入") + " " + (page.totals?.count ?? items.length) + " 条 · 估算 " + tokens + " Token · 执行中 " + running.length}));
  if (view.mode === "current" && (state.dashboard?.preferences?.disableSessionTickets ||
      state.dashboard?.capabilities?.sessionTickets === false || ![...state.activities,...calls].some(row => row.sessionPath))) {
    body.append(el("div", {class:"gb-ctx-tip", text:"免会话编号的记录无法精确归属对话。请点击上方「按工作区」「按来源」或搜索关键词，开启会话编号后可精确分流新记录。"}));
  }
  if (page.error) {
    const retry = el("button", {class:"gb-mv-mini-btn", text:"分组读取失败，暂用近期记录 · 重试"});
    retry.addEventListener("click", page.retry);
    body.append(retry);
  }
  for (const call of running) {
    const live = el("div", {class:"gb-list-row", text:"执行中 · " + [call.source,call.action,call.summary].filter(Boolean).join(" · ")});
    if (call.stoppable && !state.transportError) {
      const stop = el("button", {type:"button",class:"gb-mv-mini-btn",text:"中止"});
      stop.addEventListener("click", () => {
        if (state.transportError || state.drawerTab !== "records") return;
        const current = records.current(location.pathname.replace(/\/+$/, ""));
        if (state.dashboard?.activeCalls?.some(r => r.id === call.id && r.stoppable && matchesRecord(r, current.filter))) {
          submitStopCall(call.id);
        }
      });
      live.append(stop);
    }
    body.append(live);
  }
  if (!items.length) body.append(el("div", {class:"gb-empty", text: page.busy ? "读取中…" : "暂无匹配的操作记录。"}));
  for (const a of items) {
      const meta = STATUS_META[a.status] ?? { label: a.status, tone: "neutral" };
      const row = el("div", { class: "gb-list-row" }, [
        el("div", { class: "gb-list-head" }, [
          el("strong", { text: formatAction(a.action, a.actionLabel) }),
          el("span", { class: "gb-chip", "data-tone": meta.tone, text: meta.label }),
        ]),
        el("div", {
          style: "font-size:11.5px;color:var(--ink-muted);margin-bottom:3px;",
          text: `${[a.source, a.projectId, a.sessionPath].filter(Boolean).join(" · ")} · ${formatTime(a.createdAt)}`.replace(/^ · /, ""),
        }),
        el("div", { style: "font-size:12.5px;color:var(--ink-sec);", text: a.summary || "" }),
      ]);
      if (a.log) {
        const det = el("details", { class: "gb-log-details", open: state.expandedLogIds.has(a.id) }, [
          el("summary", { text: "查看日志" }),
          el("pre", { class: "gb-log-pre", text: a.log }),
        ]);
        det.addEventListener("toggle", () => {
          if (det.open) {
            state.expandedLogIds.add(a.id);
            if (state.expandedLogIds.size > 100) state.expandedLogIds.delete(state.expandedLogIds.values().next().value);
          }
          else state.expandedLogIds.delete(a.id);
        });
        row.append(det);
      }
      body.append(row);
    }
  if (page.next) {
    const more = el("button", {type:"button", class:"gb-btn-ghost", disabled:page.busy, text:"加载更早记录"});
    more.addEventListener("click", page.more);
    body.append(more);
  }
}
