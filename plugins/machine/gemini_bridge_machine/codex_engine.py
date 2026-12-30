"""Local OpenAI Codex CLI orchestrator bridge for Gemini Bridge (strictly opt-in)."""
from __future__ import annotations

import os
import re
import shutil
import tempfile
import time
import uuid
from pathlib import Path

DEFAULT_CODEX_MODEL = "gpt-6.2-sol"
DEFAULT_CODEX_REASONING = "medium"
MAX_FINAL_REPLY_CHARS = 32_000
_STALE_RUN_SECONDS = 24 * 3600

_SESSION_ID_RE = re.compile(r"session\s+id\s*:\s*([0-9a-zA-Z_-]{8,80})", re.IGNORECASE)


def is_codex_enabled() -> bool:
    """仅当本机显式设置 GEMINI_BRIDGE_ENABLE_CODEX=1 时启用 Codex 桥接能力。"""
    raw = os.environ.get("GEMINI_BRIDGE_ENABLE_CODEX", "").strip().lower()
    return raw in ("1", "true", "yes", "on")


def find_invoke_codex_script() -> Path:
    """定位本机 Antigravity 配套的 invoke-codex.mjs 封装脚本。"""
    candidates: list[Path] = []
    override = os.environ.get("GEMINI_BRIDGE_CODEX_SCRIPT", "").strip()
    if override:
        candidates.append(Path(os.path.expanduser(override)))
    home = Path.home()
    candidates.extend(
        [
            home / ".agents" / "skills" / "codex-orchestrator" / "scripts" / "invoke-codex.mjs",
            home / ".gemini" / "antigravity" / ".agents" / "skills" / "codex-orchestrator" / "scripts" / "invoke-codex.mjs",
            home / ".gemini" / "skills" / "codex-orchestrator" / "scripts" / "invoke-codex.mjs",
        ]
    )
    for p in candidates:
        if p.is_file():
            return p.resolve()
    raise FileNotFoundError(
        "未找到 invoke-codex.mjs 脚本。请确认 ~/.agents/skills/codex-orchestrator/scripts/invoke-codex.mjs 存在，"
        "或通过环境变量 GEMINI_BRIDGE_CODEX_SCRIPT 指定其路径。"
    )


def _ps_quote(value: str) -> str:
    """PowerShell 单引号字面量安全转义（杜绝引号、$ 变量与反引号注入）。"""
    return "'" + str(value).replace("'", "''") + "'"


def _cleanup_stale_runs(run_dir: Path) -> None:
    now = time.time()
    try:
        for child in run_dir.iterdir():
            if not child.is_file():
                continue
            try:
                if now - child.stat().st_mtime > _STALE_RUN_SECONDS:
                    child.unlink(missing_ok=True)
            except OSError:
                pass
    except OSError:
        pass


def prepare_codex_command(
    *,
    prompt: str,
    workdir: Path,
    mode: str = "edit",
    reasoning: str = DEFAULT_CODEX_REASONING,
    model: str = DEFAULT_CODEX_MODEL,
    resume_id: str | None = None,
    worktree: bool = False,
    ephemeral: bool = False,
) -> tuple[str, dict]:
    """将任务描述写入 UTF-8 临时文件并构造无转义风险的 invoke-codex.mjs 启动命令。"""
    clean_prompt = (prompt or "").strip()
    if not clean_prompt:
        raise ValueError("Codex prompt cannot be empty.")
    if mode not in ("edit", "readonly"):
        raise ValueError("mode must be 'edit' or 'readonly'.")
    if reasoning not in ("medium", "high"):
        raise ValueError("reasoning must be 'medium' or 'high'.")
    clean_model = (model or DEFAULT_CODEX_MODEL).strip() or DEFAULT_CODEX_MODEL

    script_path = find_invoke_codex_script()
    node_bin = shutil.which("node") or "node"

    run_dir = Path(tempfile.gettempdir()) / "gemini_bridge_codex"
    run_dir.mkdir(parents=True, exist_ok=True)
    _cleanup_stale_runs(run_dir)

    run_id = uuid.uuid4().hex[:12]
    prompt_file = (run_dir / f"{run_id}_prompt.md").resolve()
    output_file = (run_dir / f"{run_id}_output.md").resolve()
    prompt_file.write_text(clean_prompt, encoding="utf-8")

    args = [
        str(script_path),
        "--workdir",
        str(workdir),
        "--mode",
        mode,
        "--model",
        clean_model,
        "--reasoning",
        reasoning,
        "--prompt-file",
        str(prompt_file),
        "--output-file",
        str(output_file),
    ]
    clean_resume = (resume_id or "").strip()
    if clean_resume:
        args.extend(["--resume", clean_resume])
    if worktree and not clean_resume:
        args.append("--worktree")
    if ephemeral:
        args.append("--ephemeral")

    command = "& " + " ".join([_ps_quote(node_bin), *(_ps_quote(a) for a in args)])
    meta = {
        "run_id": run_id,
        "workdir": str(workdir),
        "mode": mode,
        "reasoning": reasoning,
        "model": clean_model,
        "resume_id": clean_resume or None,
        "prompt_file": str(prompt_file),
        "output_file": str(output_file),
        "script": str(script_path),
    }
    return command, meta


def extract_session_id(*texts: str) -> str | None:
    for text in texts:
        if not text:
            continue
        m = _SESSION_ID_RE.search(text)
        if m:
            return m.group(1)
    return None


def read_codex_output_file(output_file: str | Path) -> str:
    p = Path(output_file)
    if not p.is_file():
        return ""
    try:
        with p.open(encoding="utf-8", errors="replace") as source:
            text = source.read(MAX_FINAL_REPLY_CHARS + 1).strip()
    except OSError:
        return ""
    if len(text) > MAX_FINAL_REPLY_CHARS:
        return text[:MAX_FINAL_REPLY_CHARS] + "\n\n... (output truncated)"
    return text


def format_codex_result(cmd_res, meta: dict) -> dict:
    """将底层 CommandResult 与 --output-file 合并为结构化 Codex 结果。"""
    final_reply = read_codex_output_file(meta["output_file"])
    session_id = extract_session_id(cmd_res.stdout_tail, cmd_res.stderr_tail) or meta.get("resume_id")
    is_running = cmd_res.state == "running"
    hint = (
        "Codex 仍在执行中，请调用 codex_status(job_id='"
        + cmd_res.job_id
        + "', wait_seconds=25) 继续等待完成。"
        if is_running
        else (
            "Codex 已完成执行；若涉及代码或文件修改，请核对改动结果或 git diff 后向用户汇报。"
            if cmd_res.state == "succeeded"
            else "Codex 执行未成功，请查看 stderr_tail / stdout_tail 排查原因（如未登录或代理断连）。"
        )
    )
    return {
        "job_id": cmd_res.job_id,
        "state": cmd_res.state,
        "exit_code": cmd_res.exit_code,
        "elapsed_seconds": cmd_res.elapsed_seconds,
        "workdir": cmd_res.cwd,
        "model": meta["model"],
        "mode": meta["mode"],
        "reasoning": meta["reasoning"],
        "session_id": session_id,
        "output_file": meta["output_file"],
        "final_reply": final_reply,
        "stdout_tail": cmd_res.stdout_tail[-4000:],
        "stderr_tail": cmd_res.stderr_tail[-3000:],
        "hint": hint,
    }
