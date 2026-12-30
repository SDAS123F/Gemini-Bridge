function buildSubagentWorkerPrompt(task) {
  const tid = String(task?.id || "");
  const title = String(task?.title || "");
  const ws = String(task?.workspace || "");
  const wsPath = String(task?.workspacePath || "");
  const fromM = String(task?.fromModel || "neon").toUpperCase();
  const lines = [`你现在作为执行子代理，接手来自 ${fromM} 的子任务 \`${tid}\`：${title}`];
  if (ws || wsPath) {
    lines.push(`优先工作区：${ws && wsPath ? `\`${ws}\` (${wsPath})` : `\`${ws || wsPath}\``}（优先处理该目录，必要时仍可查看外部路径）`);
  }
  lines.push("", "执行要求：", String(task?.instructions || "").trim(), "", `完成后请务必调用 \`subagent_report(task_id="${tid}", status="done"|"failed", summary="精简结果", artifacts_csv="产出文件路径")\` 回报队列，并用简短中文说明结果。`);
  return lines.join("\n");
}

function buildSubagentReviewPrompt(task) {
  const tid = String(task?.id || "");
  const title = String(task?.title || "");
  const tm = String(task?.targetModel || "helium").toUpperCase();
  const st = task?.status === "done" ? "已完成" : task?.status === "failed" ? "执行失败/受阻" : String(task?.status || "");
  const lines = [`子代理 ${tm} 的任务 \`${tid}\`（${title}）${st}。`, `执行摘要：${String(task?.summary || "").trim() || "（无摘要）"}`];
  if (Array.isArray(task?.artifacts) && task.artifacts.length) {
    lines.push("相关产出文件：" + task.artifacts.slice(0, 10).map((a) => `\`${a}\``).join("、"));
  }
  lines.push(`请先核对结果（必要时调 \`subagent_status(task_id="${tid}")\`），决定验收通过还是继续用 \`subagent_dispatch\` 派发下一步子任务。`);
  return lines.join("\n");
}

export { buildSubagentReviewPrompt, buildSubagentWorkerPrompt };
