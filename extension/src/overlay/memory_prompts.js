const MV_KIND_META = {
  pin: { label: "📌 置顶", kind: "pin" },
  pitfall: { label: "⚠ 避坑", kind: "pitfall" },
  asset: { label: "🎨 资产", kind: "asset" },
  fact: { label: "📝 事实", kind: "fact" },
};

function buildWebMemoriesInjectPrompt(records, maxTotalChars = 5500) {
  if (!Array.isArray(records) || records.length === 0) {
    return "请先调用 machine_memory_recall 检索当前项目的长期记忆后继续。";
  }
  const header =
    `以下是我从本机记忆库主动注入的上下文记忆（共 ${records.length} 条）。` +
    "请直接吸收并严格遵守其中的规则、路径与经验，完成后简短确认「已加载记忆」即可等待我下一步指令：\n";
  const parts = [header];
  let used = header.length;
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const meta = MV_KIND_META[rec.kind] || MV_KIND_META.fact;
    const lines = [`\n### ${i + 1}. ${rec.title} [${meta.label} | 项目: ${rec.project || "global"}]`];
    if (Array.isArray(rec.tags) && rec.tags.length > 0) lines.push(`标签：${rec.tags.join(", ")}`);
    if (Array.isArray(rec.refs) && rec.refs.length > 0) lines.push(`关联文件：${rec.refs.slice(0, 5).join(" ; ")}`);
    const remaining = maxTotalChars - used - 220;
    if (remaining <= 120) {
      lines.push(`（内容精简，详情可调 machine_memory_recall 搜索「${rec.title}」）`);
      parts.push(lines.join("\n"));
      break;
    }
    let body = String(rec.content || "").trim();
    if (body.length > remaining) {
      body = body.slice(0, remaining) + `\n...(已截断，完整内容可调 machine_memory_recall 搜索「${rec.title}」)`;
    }
    lines.push(body);
    const chunk = lines.join("\n");
    parts.push(chunk);
    used += chunk.length;
  }
  return parts.join("\n");
}

function buildWebCheckpointInjectPrompt(ckpt, bodyText = "") {
  const wsNote = ckpt.workspace ? `（工作区：${ckpt.workspace}）` : "";
  const title = ckpt.title || ckpt.id;
  const cleanBody = String(bodyText || ckpt.preview || "").trim();
  if (Number(ckpt.chars || cleanBody.length) > 3200 || !cleanBody) {
    return (
      `请调用 machine_load_checkpoint(checkpoint_id="${ckpt.id}") 读取交接检查点「${title}」${wsNote}，` +
      `然后简明总结当前进度与下一步计划，等待我指示继续。\n快照摘要：${String(ckpt.preview || "").slice(0, 300)}`
    );
  }
  return (
    `以下是我从本机检查点「${title}」（ID: ${ckpt.id}）${wsNote}注入的交接上下文，` +
    `请直接恢复状态、简明复述下一步计划并等待我继续指令：\n\n${cleanBody}`
  );
}

function buildWorkspaceKickoffPrompt(project) {
  const rawPath = String(project?.path || "").trim();
  const parts = rawPath.split(/[\\/]/).filter(Boolean);
  const displayName = (parts.length > 0 ? parts[parts.length - 1] : "") || String(project?.id || "workspace");
  return (
    `当前优先工作区：${displayName}（\`${rawPath || project?.id || ""}\`）。` +
    `请优先在这个工作区内查找、读写与执行操作；` +
    `同时保留全机访问能力，必要时或我明确指定路径时也可以查看和处理工作区以外的内容。` +
    `\n\n请先确认已进入该工作区，再等待我的任务指令（或结合上方/下方说明开始）。`
  );
}

function workspaceDisplayLabel(project) {
  const rawPath = String(project?.path || "").trim();
  const parts = rawPath.split(/[\\/]/).filter(Boolean);
  const base = parts.length > 0 ? parts[parts.length - 1] : "";
  return base || String(project?.id || "workspace");
}

export { MV_KIND_META, buildWebCheckpointInjectPrompt, buildWebMemoriesInjectPrompt, buildWorkspaceKickoffPrompt, workspaceDisplayLabel };
