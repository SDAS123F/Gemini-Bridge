"""Unit and integration tests for gemini-bridge-machine (read-only + whole-machine ops)."""
from __future__ import annotations

import asyncio
import contextlib
import json
import os
import sqlite3
import stat
import tempfile
import unittest
from pathlib import Path

from gemini_bridge.command_runtime import CommandJobs
from gemini_bridge.service import build_app, server_instructions
from gemini_bridge_machine.checkpoint_engine import list_checkpoints, load_checkpoint, save_checkpoint
from gemini_bridge_machine.clipboard_engine import read_clipboard
from gemini_bridge_machine.memory_engine import manage_memories, recall_memories, save_memory
from gemini_bridge_machine.codex_engine import (
    extract_session_id,
    format_codex_result,
    is_codex_enabled,
    prepare_codex_command,
)
from gemini_bridge_machine.doc_engine import parse_machine_doc
from gemini_bridge_machine.image_engine import load_machine_image
from gemini_bridge_machine.ops_engine import (
    assert_mutable_path,
    copy_machine_path,
    delete_machine_paths,
    edit_machine_file,
    edit_machine_files_batch,
    mkdir_machine,
    move_machine_items,
    write_machine_file,
)
from gemini_bridge_machine.search_engine import (
    analyze_disk_usage,
    grep_machine,
    inspect_machine_bundle,
    list_drives,
    list_machine_dir,
    outline_machine_files,
    read_machine_file,
    read_machine_files_batch,
    search_machine_files,
)
from gemini_bridge_machine.skills_engine import list_local_skills, load_local_skill


class MachinePluginTests(unittest.TestCase):
    def test_drives_search_disk_usage_read_and_outline(self) -> None:
        drives = list_drives()
        self.assertTrue(len(drives) >= 1)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            state_dir = root / "bridge_state"
            state_dir.mkdir()
            secret_file = state_dir / "owner.sqlite3"
            secret_file.write_text("TOP_SECRET_TOKEN", encoding="utf-8")

            work = root / "workspace"
            work.mkdir()
            py_file = work / "demo_antigravity_search.py"
            py_file.write_text(
                "class DemoEngine:\n"
                "    def run_fast(self):\n"
                "        return 'MAGIC_NEEDLE_42'\n",
                encoding="utf-8",
            )
            gbk_file = work / "中文说明.txt"
            gbk_file.write_bytes("第一行：中文 GBK 测试\n第二行：ANTIGRAVITY_OK\n".encode("gb18030"))
            big_folder = work / "heavy_cache"
            big_folder.mkdir()
            big_file = big_folder / "dump.bin"
            big_file.write_bytes(b"X" * (2 * 1024 * 1024))

            blocked = (state_dir.resolve(),)

            # 1. File name search
            found = search_machine_files(
                "demo_antigravity",
                scope="custom",
                roots=[str(root)],
                blocked_roots=blocked,
            )
            paths = [m["path"] for m in found["matches"]]
            self.assertIn(str(py_file), paths)
            self.assertFalse(any("bridge_state" in p for p in paths))

            # 2. Disk usage analysis
            usage = analyze_disk_usage(
                str(work),
                max_depth=2,
                min_file_mb=1.0,
                blocked_roots=blocked,
            )
            self.assertTrue(any(d["path"] == str(big_folder) for d in usage["largest_dirs"]))
            self.assertTrue(any(f["path"] == str(big_file) for f in usage["largest_files"]))

            # 3. Batch grep
            grepped = grep_machine(
                queries=["MAGIC_NEEDLE_42", "TOP_SECRET_TOKEN"],
                roots=[str(root)],
                blocked_roots=blocked,
            )
            self.assertEqual(len(grepped["results"]), 2)
            self.assertTrue(any(m["path"] == str(py_file) for m in grepped["results"][0]["matches"]))
            self.assertEqual(grepped["results"][1]["matches"], [])

            # 4. Directory listing & state protection
            listed = list_machine_dir(str(work), blocked_roots=blocked)
            names = {e["name"] for e in listed["entries"]}
            self.assertIn("demo_antigravity_search.py", names)
            with self.assertRaises(PermissionError):
                list_machine_dir(str(state_dir), blocked_roots=blocked)

            # 5. Read UTF-8/GB18030 & state protection
            read_gbk = read_machine_file(str(gbk_file), blocked_roots=blocked)
            self.assertIn("中文 GBK 测试", read_gbk["content"])
            self.assertEqual(read_gbk["encoding"], "gb18030")
            with self.assertRaises(PermissionError):
                read_machine_file(str(secret_file), blocked_roots=blocked)

            # 6. Outline & Batch Read
            outlined = outline_machine_files([str(py_file), str(secret_file)], blocked_roots=blocked)
            self.assertTrue(outlined["files"][0]["ok"])
            sym_names = [s["name"] for s in outlined["files"][0]["symbols"]]
            self.assertIn("DemoEngine", sym_names)
            self.assertIn("run_fast", sym_names)
            self.assertFalse(outlined["files"][1]["ok"])

            batch_read = read_machine_files_batch(
                [
                    {"path": str(py_file), "start_line": 1, "max_lines": 10},
                    {"path": str(gbk_file), "start_line": 1, "max_lines": 10},
                    {"path": str(secret_file), "start_line": 1, "max_lines": 10},
                ],
                blocked_roots=blocked,
            )
            self.assertEqual(batch_read["succeeded"], 2)
            self.assertEqual(batch_read["failed"], 1)
            self.assertIn("MAGIC_NEEDLE_42", batch_read["files"][0]["content"])
            self.assertIn("中文 GBK 测试", batch_read["files"][1]["content"])
            self.assertFalse(batch_read["files"][2]["ok"])

            # 7. Super read-only probe (machine_inspect)
            inspected = inspect_machine_bundle(
                list_dirs=[str(work)],
                search_query="demo_antigravity",
                search_roots=[str(root)],
                grep_queries=["MAGIC_NEEDLE_42"],
                grep_roots=[str(work)],
                outline_paths=[str(py_file)],
                read_items=[{"path": str(py_file), "start_line": 1, "max_lines": 10}],
                blocked_roots=blocked,
            )
            self.assertTrue(inspected["dirs"][0]["ok"])
            self.assertTrue(any(m["path"] == str(py_file) for m in inspected["search"]["matches"]))
            self.assertTrue(any(m["path"] == str(py_file) for m in inspected["grep"]["results"][0]["matches"]))
            self.assertTrue(inspected["outlines"]["files"][0]["ok"])
            self.assertEqual(inspected["reads"]["succeeded"], 1)

    def test_whole_machine_ops_and_safety_guardrails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            state_dir = root / "bridge_state"
            state_dir.mkdir()
            blocked = (state_dir.resolve(),)

            # 1. Hard safety guardrails refuse critical system & root paths
            for dangerous in (
                str(state_dir),
                str(state_dir / "owner.sqlite3"),
                str(Path.home()),
                "C:\\",
                "D:\\",
                "C:\\Windows",
                "C:\\Windows\\System32\\cmd.exe",
            ):
                with self.assertRaises(PermissionError, msg=f"Should refuse {dangerous}"):
                    assert_mutable_path(dangerous, blocked, allow_nonexistent=True)

            # 2. Write, edit, mkdir, copy, move
            notes = root / "nested" / "note.txt"
            wres = write_machine_file(str(notes), "alpha\nbeta\n", overwrite=False, blocked_roots=blocked)
            self.assertTrue(wres["created"])
            self.assertTrue(notes.is_file())

            eres = edit_machine_file(str(notes), "beta", "gamma", blocked_roots=blocked)
            self.assertEqual(eres["replaced"], 1)
            self.assertIn("-beta", eres["diff"])
            self.assertIn("+gamma", eres["diff"])

            batch_edit = edit_machine_files_batch(
                [
                    {"path": str(notes), "old_text": "alpha", "new_text": "ALPHA"},
                    {"path": str(notes), "old_text": "gamma", "new_text": "GAMMA"},
                ],
                atomic=True,
                blocked_roots=blocked,
            )
            self.assertTrue(batch_edit["applied"])
            self.assertEqual(batch_edit["succeeded"], 2)
            self.assertEqual(batch_edit["failed"], 0)
            self.assertEqual(notes.read_text(encoding="utf-8"), "ALPHA\nGAMMA\n")

            # 2b. Atomic rollback & fuzzy line-numbered hint on partial miss
            code_f = root / "pet_demo.py"
            code_f.write_text(
                "class PetWindow:\n"
                "    def _on_tray_activated(self):\n"
                "        self.show_window()\n"
                "    def _ensure_topmost(self):\n"
                "        self.raise_()\n",
                encoding="utf-8",
            )
            failed_atomic = edit_machine_files_batch(
                [
                    {"path": str(code_f), "old_text": "self.show_window()", "new_text": "self.show_now()"},
                    {"path": str(code_f), "old_text": "def _ensure_topmost_typo(self):", "new_text": "def x(self):"},
                ],
                atomic=True,
                blocked_roots=blocked,
            )
            self.assertFalse(failed_atomic["applied"])
            self.assertEqual(failed_atomic["failed"], 1)
            # 确认磁盘文件一字节未变（无半修改残留）
            self.assertIn("self.show_window()", code_f.read_text(encoding="utf-8"))
            self.assertNotIn("self.show_now()", code_f.read_text(encoding="utf-8"))
            # 确认报错附带最接近行号上下文提示
            err_msg = failed_atomic["results"][1]["error"]
            self.assertIn("最接近的代码片段", err_msg)
            self.assertIn("_ensure_topmost", err_msg)

            folder_a = root / "folder_a"
            mkdir_machine(str(folder_a), blocked_roots=blocked)
            self.assertTrue(folder_a.is_dir())

            copied = root / "folder_a" / "note_copy.txt"
            copy_machine_path(str(notes), str(copied), blocked_roots=blocked)
            self.assertTrue(copied.is_file())

            moved = root / "organized" / "note_final.txt"
            mres = move_machine_items(
                [{"source": str(copied), "destination": str(moved)}],
                blocked_roots=blocked,
            )
            self.assertEqual(mres["succeeded"], 1)
            self.assertTrue(moved.is_file())
            self.assertFalse(copied.exists())

            # 3. Permanent delete of read-only file + directory
            junk_dir = root / "junk_dir"
            junk_dir.mkdir()
            ro_file = junk_dir / "readonly.log"
            ro_file.write_bytes(b"0" * (512 * 1024))
            os.chmod(ro_file, stat.S_IREAD)
            dres = delete_machine_paths([str(junk_dir), str(moved)], mode="permanent", blocked_roots=blocked)
            self.assertEqual(dres["succeeded"], 2)
            self.assertFalse(junk_dir.exists())
            self.assertFalse(moved.exists())

            # 4. Arbitrary-directory PowerShell execution via CommandJobs
            async def run_shell():
                jobs = CommandJobs()
                try:
                    return await jobs.run(
                        "Write-Output ('CWD_OK:' + (Get-Location).Path)",
                        folder_a,
                        "cid-test",
                        "demo",
                        15,
                        False,
                    )
                finally:
                    await jobs.shutdown()

            cmd_res = asyncio.run(run_shell())
            self.assertEqual(cmd_res.exit_code, 0)
            self.assertIn("CWD_OK:", cmd_res.stdout_tail)
            self.assertIn("folder_a", cmd_res.stdout_tail)

    def test_skills_discovery_exclusion_and_loading(self) -> None:
        old_flag = os.environ.pop("GEMINI_BRIDGE_ENABLE_CODEX", None)
        try:
            from unittest.mock import patch
            with tempfile.TemporaryDirectory() as td:
                for skill in ("tdd", "frontend-design", "codex-orchestrator", "swarm_pane"):
                    folder = Path(td) / skill
                    folder.mkdir()
                    (folder / "SKILL.md").write_text(f"---\nname: {skill}\ndescription: Test discovery\n---\n" + "example " * 12)
                with patch.dict(os.environ, GEMINI_BRIDGE_SKILLS_DIRS=td):
                    self._verify_skills()
        finally:
            if old_flag is None:
                os.environ.pop("GEMINI_BRIDGE_ENABLE_CODEX", None)
            else:
                os.environ["GEMINI_BRIDGE_ENABLE_CODEX"] = old_flag

    def _verify_skills(self):
        listed = list_local_skills()
        names = {s["name"].casefold() for s in listed["skills"]}
        self.assertIn("tdd", names)
        self.assertIn("frontend-design", names)
        # 默认关闭开关时，跨 Agent 派单与 Antigravity 内部宿主技能被自动过滤
        self.assertNotIn("codex-orchestrator", names)
        self.assertNotIn("swarm_pane", names)

        loaded = load_local_skill("/tdd")
        self.assertTrue(loaded["ok"])
        self.assertIn("content", loaded)
        self.assertTrue(len(loaded["content"]) > 50)

        with self.assertRaises(PermissionError):
            load_local_skill("tdd", subpath="../secret.txt")

        # 开启 GEMINI_BRIDGE_ENABLE_CODEX=1 后，codex-orchestrator 解锁且全局指令启用 codex_run
        os.environ["GEMINI_BRIDGE_ENABLE_CODEX"] = "1"
        self.assertTrue(is_codex_enabled())
        listed_on = list_local_skills()
        names_on = {s["name"].casefold() for s in listed_on["skills"]}
        self.assertIn("codex-orchestrator", names_on)
        self.assertNotIn("swarm_pane", names_on)
        self.assertIn("codex_run", server_instructions())

    def test_codex_command_preparation_and_opt_in_tools(self) -> None:
        old_flag = os.environ.get("GEMINI_BRIDGE_ENABLE_CODEX")
        try:
            with tempfile.TemporaryDirectory() as tmp:
                work = Path(tmp) / "demo_proj"
                work.mkdir()
                cmd, meta = prepare_codex_command(
                    prompt="请用只读模式检查当前目录（含中文与 '单引号' 测试）",
                    workdir=work,
                    mode="readonly",
                    reasoning="medium",
                )
                self.assertIn("invoke-codex.mjs", cmd)
                self.assertIn("--prompt-file", cmd)
                self.assertIn("--output-file", cmd)
                self.assertTrue(Path(meta["prompt_file"]).is_file())
                self.assertIn("'单引号'", Path(meta["prompt_file"]).read_text(encoding="utf-8"))

                Path(meta["output_file"]).write_text("CODEX_FINAL_OK", encoding="utf-8")
                dummy = type(
                    "DummyRes",
                    (),
                    {
                        "job_id": "job123",
                        "state": "succeeded",
                        "exit_code": 0,
                        "elapsed_seconds": 3.2,
                        "cwd": str(work),
                        "stdout_tail": "session id: 0195abcd-1234-5678-9999-abcdef012345\ndone",
                        "stderr_tail": "",
                    },
                )()
                formatted = format_codex_result(dummy, meta)
                self.assertEqual(formatted["final_reply"], "CODEX_FINAL_OK")
                self.assertEqual(formatted["session_id"], "0195abcd-1234-5678-9999-abcdef012345")
                self.assertEqual(extract_session_id("Session ID: abcdef123456"), "abcdef123456")

                # 校验 build_app 在关闭/开启开关时对 MCP tools/list 的真实暴露行为
                import httpx
                import secrets

                def list_mcp_tools(state_dir: Path) -> set[str]:
                    return asyncio.run(fetch_tools(state_dir))

                async def fetch_tools(state_dir):
                    secret = secrets.token_urlsafe(24)
                    endpoint = "/mcp/" + secret
                    from gemini_bridge.schema_guard import check_input_schema
                    state_dir.mkdir(exist_ok=True)
                    (state_dir / "projects.json").write_text('{"default": null, "projects": {}}', encoding="utf-8")
                    app = build_app(
                        state_dir,
                        47645,
                        "https://example.org",
                        nonce="test-nonce",
                        auth_mode="secret-url",
                        secret_token=secret,
                    )
                    headers = {
                        "Accept": "application/json, text/event-stream",
                        "Content-Type": "application/json",
                        "Host": "example.org",
                    }
                    async with app.router.lifespan_context(app), httpx.AsyncClient(
                        transport=httpx.ASGITransport(app=app), base_url="https://example.org"
                    ) as client:
                        # 无状态模式下 GET /mcp 必须秒回 405，彻底消灭 300s 幽灵挂起连接
                        get_resp = await client.get(
                            endpoint,
                            headers={"Accept": "text/event-stream", "Host": "example.org"},
                        )
                        self.assertEqual(get_resp.status_code, 405)
                        self.assertIn("POST", get_resp.headers.get("allow", ""))

                        init = await client.post(
                            endpoint,
                            headers=headers,
                            json={
                                "jsonrpc": "2.0",
                                "id": 1,
                                "method": "initialize",
                                "params": {
                                    "protocolVersion": "2025-03-26",
                                    "capabilities": {},
                                    "clientInfo": {"name": "test", "version": "1.0"},
                                },
                            },
                        )
                        self.assertEqual(init.status_code, 200)
                        resp = await client.post(
                            endpoint,
                            headers=headers,
                            json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
                        )
                        self.assertEqual(resp.status_code, 200)
                        data = resp.json()
                        tools_list = data["result"]["tools"]
                        # 守卫：禁止任何工具在 anyOf 内嵌 $ref，且禁止 machine_*/codex_* 出现多层 $ref 嵌套（避免触发 Gemini 网页端 Reconnecting）
                        for tool_obj in tools_list:
                            tname = tool_obj["name"]
                            schema = tool_obj.get("inputSchema") or {}
                            check_input_schema(tname, schema)
                            if tname == "machine_pipeline":
                                for key in ("atomic_edits", "steps"):
                                    self.assertEqual(schema["properties"][key]["type"], "array")
                                    self.assertNotIn(key, schema.get("required", []))
                            self.assertEqual("session_id" in schema.get("properties", {}),
                                             os.getenv("GEMINI_BRIDGE_DISABLE_SESSION_TICKETS") != "1")
                            if tname.startswith(("machine_", "codex_")):
                                for dname, dobj in (schema.get("$defs") or {}).items():
                                    self.assertNotIn(
                                        "$ref",
                                        json.dumps(dobj),
                                        msg=f"Nested $ref inside $defs.{dname} of {tname}",
                                    )
                            for pname, pobj in (schema.get("properties") or {}).items():
                                if "anyOf" in pobj:
                                    self.assertNotIn(
                                        "$ref",
                                        json.dumps(pobj["anyOf"]),
                                        msg=f"$ref inside anyOf for {tname}.{pname}",
                                    )
                        return {t["name"] for t in tools_list}

                os.environ.pop("GEMINI_BRIDGE_ENABLE_CODEX", None)
                tools_off = list_mcp_tools(Path(tmp) / "state_off")
                self.assertNotIn("codex_run", tools_off)
                self.assertNotIn("machine_transfer_download", tools_off)
                self.assertNotIn("machine_transfer_upload", tools_off)
                self.assertTrue(
                    {
                        "machine_exec",
                        "machine_read_batch",
                        "machine_read_image",
                        "machine_parse_doc",
                        "machine_clipboard_read",
                        "machine_clipboard_write",
                        "machine_edit_batch",
                        "machine_exec_batch",
                        "machine_inspect",
                        "machine_pipeline",
                        "machine_save_checkpoint",
                        "machine_list_checkpoints",
                        "machine_load_checkpoint",
                        "machine_memory_save",
                        "machine_memory_recall",
                        "machine_memory_manage",
                    }.issubset(tools_off)
                )

                from unittest.mock import patch
                with patch.dict(os.environ, GEMINI_BRIDGE_DISABLE_SESSION_TICKETS="1"):
                    self.assertEqual(list_mcp_tools(Path(tmp) / "off_no_tickets"), tools_off)
                os.environ["GEMINI_BRIDGE_ENABLE_CODEX"] = "1"
                with_tickets = list_mcp_tools(Path(tmp) / "on_tickets")
                for prefix in ("web_", "browser_", "machine_", "codex_", "subagent_"):
                    self.assertTrue(any(n.startswith(prefix) for n in with_tickets))
                os.environ["GEMINI_BRIDGE_DISABLE_SESSION_TICKETS"] = "1"
                try:
                    tools_on = list_mcp_tools(Path(tmp) / "state_on")
                    self.assertTrue({"codex_run", "codex_status", "codex_stop"}.issubset(tools_on))
                    self.assertEqual(tools_on, with_tickets)
                    self.assertEqual(len(tools_on), len(tools_off) + 3)
                    self.assertNotIn("会话编号", server_instructions())
                finally:
                    os.environ.pop("GEMINI_BRIDGE_DISABLE_SESSION_TICKETS", None)
        finally:
            if old_flag is None:
                os.environ.pop("GEMINI_BRIDGE_ENABLE_CODEX", None)
            else:
                os.environ["GEMINI_BRIDGE_ENABLE_CODEX"] = old_flag

    def test_context_checkpoint_save_list_and_load(self) -> None:
        old_dir = os.environ.get("GEMINI_BRIDGE_CHECKPOINT_DIR")
        try:
            with tempfile.TemporaryDirectory() as tmp:
                os.environ["GEMINI_BRIDGE_CHECKPOINT_DIR"] = tmp
                saved = save_checkpoint(
                    title="应用托盘隐藏功能",
                    summary="已完成右键菜单隐藏与托盘恢复核心逻辑。",
                    key_files=[r"D:\Projects\MyApp\main.py"],
                    decisions=["保持窗口置顶，隐藏后暂停置顶定时器"],
                    next_steps=["执行 PyInstaller 重新打包并实测"],
                    workspace_hint=r"D:\Projects\MyApp",
                )
                self.assertTrue(saved["ok"])
                cid = saved["checkpoint_id"]
                self.assertTrue(cid.startswith("CKPT-"))

                listed = list_checkpoints(query="托盘")
                self.assertEqual(listed["count"], 1)
                self.assertEqual(listed["checkpoints"][0]["id"], cid)

                loaded = load_checkpoint(checkpoint_id="latest")
                self.assertEqual(loaded["checkpoint_id"], cid)
                self.assertIn("应用托盘隐藏功能", loaded["content"])
                self.assertIn("main.py", loaded["content"])
        finally:
            if old_dir is None:
                os.environ.pop("GEMINI_BRIDGE_CHECKPOINT_DIR", None)
            else:
                os.environ["GEMINI_BRIDGE_CHECKPOINT_DIR"] = old_dir

    def test_memory_vault_save_recall_manage_and_chinese_search(self) -> None:
        old_dir = os.environ.get("GEMINI_BRIDGE_MEMORY_DIR")
        try:
            with tempfile.TemporaryDirectory() as tmp:
                os.environ["GEMINI_BRIDGE_MEMORY_DIR"] = tmp
                ref_img = Path(tmp) / "dance_atlas_6x5.png"
                ref_img.write_bytes(b"\x89PNG\r\n\x1a\n")
                proj = r"D:\Projects\PetApp"

                pin_res = save_memory(
                    title="古风舞画风与帧数铁律",
                    content="严格保持 512x512 透明底，30 帧无缝循环。",
                    kind="pin",
                    project_scope=proj,
                    tags="画风,帧数",
                )
                self.assertTrue(pin_res["ok"])
                self.assertFalse(pin_res["updated"])

                # 同标题同作用域再次保存 -> 自动 upsert 覆盖而不新增冗余条
                pin_upd = save_memory(
                    title="古风舞画风与帧数铁律",
                    content="严格保持 512x512 透明底，45 帧补齐后无缝循环。",
                    kind="pin",
                    project_scope=proj.lower(),
                )
                self.assertTrue(pin_upd["updated"])
                self.assertEqual(pin_upd["memory"]["id"], pin_res["memory"]["id"])

                asset_res = save_memory(
                    title="无损参考图锚点",
                    content="补帧前必须先查看此 6x5 图集参考。",
                    kind="asset",
                    project_scope=proj,
                    refs=[str(ref_img)],
                    tags="参考图",
                )
                pitfall_res = save_memory(
                    title="RIFE 透明边缘残影",
                    content="需做平滑 smoothstep alpha 去重影处理。",
                    kind="pitfall",
                    project_scope=proj,
                    tags="补帧,去重影",
                )
                save_memory(
                    title="其他无关项目笔记",
                    content="毫不相关的内容",
                    kind="fact",
                    project_scope=r"D:\Other\App",
                )

                # 不传 query 也自动置顶召回本项目 pin + asset，且精准返回存在的可看参考图
                recalled = recall_memories(project_scope=proj, query="去重影")
                ids = [m["id"] for m in recalled["memories"]]
                self.assertIn(pin_res["memory"]["id"], ids)
                self.assertIn(asset_res["memory"]["id"], ids)
                self.assertIn(pitfall_res["memory"]["id"], ids)
                self.assertEqual(recalled["image_refs"], [str(ref_img)])
                self.assertNotIn("其他无关项目笔记", json.dumps(recalled, ensure_ascii=False))

                listed = manage_memories(action="list", project_scope=proj)
                self.assertEqual(listed["count"], 3)

                deleted = manage_memories(action="delete", memory_id=pitfall_res["memory"]["id"])
                self.assertEqual(deleted["deleted"], 1)
                self.assertEqual(manage_memories(action="list", project_scope=proj)["count"], 2)
        finally:
            if old_dir is None:
                os.environ.pop("GEMINI_BRIDGE_MEMORY_DIR", None)
            else:
                os.environ["GEMINI_BRIDGE_MEMORY_DIR"] = old_dir

    def test_smart_image_loader_optimizes_large_png_and_protects_state(self) -> None:
        from PIL import Image as PilImage

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            state_dir = root / "bridge_state"
            state_dir.mkdir()
            secret_img = state_dir / "secret.png"
            PilImage.new("RGB", (64, 64), (10, 20, 30)).save(secret_img, format="PNG")

            big_img = root / "huge_screenshot.png"
            # 生成带噪点的 2400x1400 大图（PNG 体积 > 1 MB）验证自动高清瘦身
            import random
            rng = random.Random(42)
            raw_pixels = bytes(rng.getrandbits(8) for _ in range(2400 * 1400 * 3))
            PilImage.frombytes("RGB", (2400, 1400), raw_pixels).save(big_img, format="PNG")
            self.assertGreater(big_img.stat().st_size, 500 * 1024)

            res = load_machine_image(
                str(big_img),
                auto_optimize=True,
                max_dimension=1200,
                include_ocr=False,
                blocked_roots=(state_dir.resolve(),),
            )
            meta = json.loads(res[0])
            self.assertTrue(meta["optimized"])
            self.assertEqual(meta["format"], "webp")
            self.assertLessEqual(meta["bytes"], 450 * 1024)
            self.assertEqual(meta["original_dimensions"], "2400x1400")
            self.assertEqual(meta["sent_dimensions"], "1200x700")

            with self.assertRaises(PermissionError):
                load_machine_image(str(secret_img), include_ocr=False, blocked_roots=(state_dir.resolve(),))

    def test_office_doc_parser_and_clipboard(self) -> None:
        import zipfile

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            state_dir = root / "bridge_state"
            state_dir.mkdir()
            blocked = (state_dir.resolve(),)

            # 1. Word (.docx)
            docx_p = root / "report.docx"
            with zipfile.ZipFile(docx_p, "w") as zf:
                zf.writestr(
                    "word/document.xml",
                    '<?xml version="1.0" encoding="UTF-8"?>'
                    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                    '<w:body><w:p><w:r><w:t>中文 Word 测试正文</w:t></w:r></w:p>'
                    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>列A</w:t></w:r></w:p></w:tc>'
                    '<w:tc><w:p><w:r><w:t>列B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
                    '</w:body></w:document>',
                )
            dres = parse_machine_doc(str(docx_p), blocked_roots=blocked)
            self.assertEqual(dres["doc_type"], "docx")
            self.assertIn("中文 Word 测试正文", dres["content"])
            self.assertIn("| 列A | 列B |", dres["content"])

            # 2. Excel (.xlsx)
            xlsx_p = root / "sheet.xlsx"
            with zipfile.ZipFile(xlsx_p, "w") as zf:
                zf.writestr(
                    "xl/sharedStrings.xml",
                    '<?xml version="1.0" encoding="UTF-8"?>'
                    '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                    '<si><t>项目名</t></si><si><t>示例应用</t></si></sst>',
                )
                zf.writestr(
                    "xl/worksheets/sheet1.xml",
                    '<?xml version="1.0" encoding="UTF-8"?>'
                    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
                    '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
                    '</sheetData></worksheet>',
                )
            xres = parse_machine_doc(str(xlsx_p), blocked_roots=blocked)
            self.assertEqual(xres["doc_type"], "xlsx")
            self.assertIn("示例应用", xres["content"])

            # 3. PowerPoint (.pptx)
            pptx_p = root / "deck.pptx"
            with zipfile.ZipFile(pptx_p, "w") as zf:
                zf.writestr(
                    "ppt/slides/slide1.xml",
                    '<?xml version="1.0" encoding="UTF-8"?>'
                    '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
                    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
                    '<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第一页演示标题</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
                )
            pres = parse_machine_doc(str(pptx_p), blocked_roots=blocked)
            self.assertEqual(pres["doc_type"], "pptx")
            self.assertIn("第一页演示标题", pres["content"])

            # 4. 只读剪贴板健康检查（不覆写用户现有剪贴板内容）
            clip = read_clipboard(save_image_if_present=False)
            self.assertTrue(clip["ok"])
            self.assertIn(clip["kind"], ("text", "files", "empty"))

    def test_build_app_loads_all_three_plugins(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "state"
            state.mkdir()
            (state / "projects.json").write_text('{"default": null, "projects": {}}', encoding="utf-8")
            app = build_app(
                state,
                47645,
                "https://bridge.example.org",
                nonce="test-nonce",
            )
            self.assertIsNotNone(app)
            with contextlib.closing(sqlite3.connect(state / "control.sqlite3")) as db:
                row = db.execute("SELECT data FROM catalogs").fetchone()
            catalog = json.loads(row[0])
            by_id = {p["id"]: p for p in catalog["plugins"]}
            self.assertIn("machine", by_id)
            self.assertIn("machine_ops", by_id)
            self.assertIn("web", by_id)
            self.assertEqual(by_id["machine"]["risk"], "normal")
            self.assertEqual(by_id["machine_ops"]["risk"], "high")

    def test_project_cwd_batch_and_pipeline(self):
        from gemini_bridge.permission_engine import Permissions, ProtectedMCP
        from gemini_bridge.plugins import PluginContext
        from gemini_bridge.project_registry import Projects
        from gemini_bridge.control_store import KEYS
        from gemini_bridge_machine.ops_plugin import MachineOpsPlugin
        from gemini_bridge.subagent_queue import list_tasks
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            state = root / "state"
            state.mkdir()
            folder = root / "中文 directory"
            folder.mkdir()
            registry = {"demo": dict(root=str(folder), tasks={}, instructions=[])}
            path = state / "projects.json"
            path.write_text(json.dumps(dict(projects=registry, default="demo")))
            projects = Projects(path, root, state)
            auth = Mock(issuer="fixture")
            auth.connections.return_value = {"user": "local"}
            mcp = ProtectedMCP("fixture")
            ctx = PluginContext(mcp, projects, state, auth)
            MachineOpsPlugin().register_tools(ctx)
            engine = Permissions(mcp, projects, auth, state / "control.sqlite3", ctx)
            policy = dict.fromkeys(KEYS, "deny")
            policy.update(connectionId="user", plugins={"machine_ops":"allow"}, tasks={})
            engine.store.save("demo", policy, 0, registry, {"machine_ops"})
            async def scenario():
                await engine.call("user", "subagent_dispatch", dict(title="job", instructions="check"))
                self.assertEqual(list_tasks(state)["tasks"][0]["workspacePath"], str(folder))
                for tool, arguments in [
                    ("machine_exec_batch", {"commands": [{"command": "echo ok"}] * 2}),
                    ("machine_pipeline", {"steps": [{"action": "exec", "command": "echo ok"}] * 2}),
                ]:
                    response = await engine.call("user", tool, arguments)
                    data = response.structuredContent or json.loads(response.content[0].text)
                    self.assertEqual(data["succeeded"], 2, data)
                    self.assertFalse(engine.local_jobs)
                    self.assertFalse(engine.store.dashboard(engine.instance)["activeCalls"])
            import warnings
            with warnings.catch_warnings():
                warnings.filterwarnings("error", message="Pydantic serializer warnings.*")
                asyncio.run(scenario())

    def test_subagent_queue_and_native_ops(self) -> None:
        from gemini_bridge import native_host, subagent_queue

        with tempfile.TemporaryDirectory() as td:
            sdir = Path(td)
            enq = subagent_queue.enqueue_task(
                sdir,
                title="整理首页结构",
                instructions="拆分 header 组件并运行 npm test",
                target_model="helium",
                from_model="neon",
                workspace="rp1",
                workspace_path="D:\\rp1",
            )
            tid = enq["task"]["id"]
            self.assertEqual(enq["counts"]["pending"], 1)

            listed = native_host.dispatch({"v": 1, "op": "subagent.list"}, directory=sdir)
            self.assertTrue(listed["ok"], listed)
            self.assertEqual(listed["data"]["counts"]["pending"], 1)

            claimed = native_host.dispatch({"v": 1, "op": "subagent.claim", "id": tid}, directory=sdir)
            self.assertTrue(claimed["ok"], claimed)
            self.assertEqual(claimed["data"]["task"]["status"], "running")

            rep = subagent_queue.report_task(
                sdir,
                task_id=tid,
                summary="已完成拆分，测试通过",
                status="done",
                artifacts=["D:\\rp1\\Header.vue"],
            )
            self.assertEqual(rep["task"]["status"], "done")
            self.assertEqual(rep["counts"]["done"], 1)

            clr = native_host.dispatch({"v": 1, "op": "subagent.clear_done"}, directory=sdir)
            self.assertTrue(clr["ok"], clr)
            self.assertEqual(clr["data"]["cleared"], 1)

            # Orchestrator mode routing hint injected into auto_memory anchor when ON, silent when OFF
            from gemini_bridge import auto_memory

            self.assertIsNone(subagent_queue.build_subagent_routing_hint(sdir))
            s_on = native_host.dispatch(
                {"v": 1, "op": "subagent.settings_set", "orchestratorEnabled": True, "delegateBrowser": True, "delegateHeavy": False},
                directory=sdir,
            )
            self.assertTrue(s_on["ok"], s_on)
            self.assertTrue(s_on["data"]["settings"]["orchestratorEnabled"])
            hint = subagent_queue.build_subagent_routing_hint(sdir)
            self.assertIsNotNone(hint)
            self.assertIn("browser_open", hint["policy"])
            self.assertIn("防套娃", hint["policy"])
            anchor = auto_memory.build_anchor_if_due(
                sdir,
                cid="test-orch-cid",
                session_key="s-orch",
                tool_name="read_file",
            )
            self.assertIsNotNone(anchor)
            self.assertIn("subagent_routing", anchor)
            self.assertIsNone(
                auto_memory.build_anchor_if_due(
                    sdir,
                    cid="test-orch-cid",
                    session_key="s-orch",
                    tool_name="subagent_dispatch",
                )
            )


if __name__ == "__main__":
    unittest.main()
