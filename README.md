# Gemini Bridge Plus（全机工作区增强版）

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](https://www.python.org/)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6.svg)](#快速安装windows-一键安装)

> **致谢与开源声明**：本项目基于开源项目 [**Sword-New-New/Gemini-Bridge**](https://github.com/Sword-New-New/Gemini-Bridge)（`v0.1.6`，MIT License）进行深度二次开发与功能增强。衷心感谢原作者构建了出色的本地 MCP 桥接底座与页内审批体验！
>
> **独立开源声明**：本项目为社区个人免费开源工具，与 Google、Gemini 或 Antigravity 官方无任何隶属、合作或授权关系；所有功能均在用户自有账号与平台服务条款及官方配额范围内运行。

把 **Gemini 网页端（`gemini.google.com`，全面兼容 `Chat` 与 `Task` 模式）** 升级为类 Antigravity 体验的全机本地协作与云端算力混合工作区——既拥有接近桌面 IDE 的全盘操控、超级流水线、前端自动验页与上下文续航，又充分发挥网页端独有的 **Google 实时搜索、Deep Research、Task 云算力沙箱、Nano Banana 多模态与跨设备手机远程操控** 优势。

---

## 与原版对比：本增强版新增了什么？

| 维度 | 原版 Gemini Bridge | 本增强版（SDAS123F Fork） |
| :--- | :--- | :--- |
| **作用范围** | 仅限已手动登记的项目目录 | 新增 **`machine` + `machine_ops`** 插件，突破目录限制支持全机搜索、磁盘摸底、跨盘整理与任意目录 PowerShell（硬性锁死系统核心目录与凭据目录） |
| **速度与单轮步数** | 单文件逐次读写，易撞网页端单轮 ~10–15 步上限 | 新增 **`machine_inspect`**（1 步摸底）+ **`machine_pipeline`**（1 步原子修改 + 语法检查/打包）+ `read/edit/exec_batch`，吞吐提升 **5–8 倍** |
| **防半修改烂尾** | 单次替换失败可能残留半修改文件 | **`machine_edit_batch` 默认 `atomic=True`** 内存预检全过才落盘，失败自动附带最接近代码的**带行号上下文**实现零额外 `read` 自愈 |
| **防卡死与断连** | 无状态 `GET /mcp` 易挂起 300s；审批串行易堵车 | 按 MCP 规范对无状态 `GET /mcp` **0 ms 秒回 `405`** 彻底消灭 300s 幽灵连接；审批队列改为 **4 并发**；默认 15s 审批 + 25s 执行超时永不撞 Google 60s 断连墙 |
| **上下文续航** | 网页端看不到上下文消耗，长聊易变钝 | 页内桥接栏实时显示 **上下文窗口水位（`128K / 256K / 1M`）** + 一键 **`/compact`** 落盘本地无损检查点 + **新对话一键续接** |
| **网页端协同工具** | 仅支持已登记项目纯文本与图片 | 新增 **全机智能看图（自动 WebP 瘦身 + Windows 离线 OCR 双保险）**、**PDF/Word/Excel/PPT 直读**、**Windows 剪贴板双向互通**、**Task 云算力 ↔ 全机 256 MiB 双向加密直传** |
| **前端项目自检** | 基础网页打开与截图 | 新增 **`web_audit`** 一键检查白屏、Console/网络报错、横向溢出元素与裂图；自动复用本机 Chrome / Edge（零额外 C 盘下载） |
| **页内引导体验** | 需自行记忆工具名 | 桥接栏新增交互式 **「用法小百科」**（5 大分类、12 套现成模板，点右上角 **一键填入** 自动挂载连接器） |
| **Skills & Codex** | 无 | 支持读取本机 `~/.agents/skills` / `~/.gemini/skills` 中的 `SKILL.md`（网页端输入 `/tdd` 等直接加载）；支持通过环境变量可选启用本机 Codex CLI 桥接 |

---

## 6 个立竿见影的实战玩法

1. **剪贴板「零粘贴」魔法**：在任意软件里 `Ctrl+C` 一段报错/表格，或 `Win+Shift+S` 截完图，不用往聊天框粘，直接发：
   > 读一下我剪贴板里的内容（如果是截图就看图），帮我解决并把最终可直接用的结果写回我剪贴板
2. **本地办公文档直读 + 云算力精修回传**：
   > 用 `machine_parse_doc` 读取桌面上的《报告.docx》（或 `.pdf`/`.xlsx`/`.pptx`），结合 Google 最新联网资料审校润色，在云端生成排版精美的终版文档并通过 `machine_transfer_upload` 直接传回桌面
3. **联动 Google `Task` 云端沙箱处理大素材**：
   > 用 `machine_transfer_download` 把本地数据拉进云端沙箱，用云算力统计并生成交互式 HTML 报告，传回桌面后用 `web_audit` 自动验页
4. **手机出门在外隔空取家里电脑文件**（配合 Tailscale 永久固定域名）：
   > 用 `machine_search_files` 找到电脑里最近改过的《xxx》，签发一条 10 分钟加密下载直链发我
5. **2 步改完项目并自动编译打包**：
   > 先用 `machine_inspect` 一次性摸清项目代码，再用 `machine_pipeline` 原子改完功能并自动跑语法检查与打包
6. **无限续航 `/compact`**：当桥接栏上下文水位变黄/变红时，点水位胶囊 → **一键压缩 (`/compact`)** → 新开空白对话 → 点 **新对话续接最新检查点**。

---

## 快速安装（Windows 一键安装）

### 前置准备
- **Windows 10 / 11** + **Python 3.11 / 3.12**（安装时请勾选 `Add python.exe to PATH`）
- **Node.js 18+**（源码构建浏览器扩展用；若直接下载 Releases 中的整合压缩包则无需 Node）
- **公网隧道工具（二选一，推荐方案 A）**：
  - **方案 A（推荐·永久固定域名，重启不重绑）**：安装 [Tailscale](https://tailscale.com/download) 并开启 Funnel
  - **方案 B（零注册·临时域名）**：终端运行 `winget install Cloudflare.cloudflared`
- *（可选加速）* `winget install BurntSushi.ripgrep.MSVC` 让全机全文检索提速 10 倍

### 方式一：小白直接下载整合包（推荐，免装 Node.js）
1. 前往 [**Releases 最新版**](https://github.com/SDAS123F/Gemini-Bridge/releases/latest) 下载 `Gemini-Bridge-Antigravity版-v0.1.6.zip` 并解压到任意英文/常规路径；
2. 双击解压目录里的 **`一键安装（首次运行）.bat`**，按窗口提示自动建环境并绑定浏览器扩展；
3. 双击桌面生成的 **`启动 Gemini Bridge.bat`** 完成一次配对即可使用（详见包内 `使用说明（先看我）.md`）。

### 方式二：开发者源码构建安装
```powershell
git clone https://github.com/SDAS123F/Gemini-Bridge.git
cd Gemini-Bridge

# 1. 构建 Chromium 扩展（产出 dist/chromium/）
node extension/build.mjs --target=chromium

# 2. 双击或运行 Windows 一键安装脚本（自动建 venv、装依赖与 3 大插件、引导绑定扩展、生成桌面启动器）
.\scripts\windows\一键安装（首次运行）.bat
```

安装完成后：
1. 在 Chrome (`chrome://extensions`) 或 Edge (`edge://extensions`) 开启「开发者模式」，点「加载已解压的扩展程序」选择 `%LOCALAPPDATA%\GeminiBridge\extension-chromium`，将 32 位扩展 ID 贴回安装窗口完成绑定；
2. 双击桌面生成的 **`启动 Gemini Bridge.bat`**，把自动复制的 `https://.../mcp` 地址填入 [Gemini Connectors](https://gemini.google.com/apps)（`+ Custom`）完成一次配对；
3. 点桥接栏 **小书本图标（用法小百科）** 即可一键体验全部功能！

---

## 可选高级环境变量（在 `start-bridge.ps1` 中配置）

| 环境变量 | 默认值 | 说明 |
| :--- | :---: | :--- |
| `GEMINI_BRIDGE_APPROVAL_WAIT_SECONDS` | `15` | 点击「允许一次」的同轮等待秒数（建议 ≤ 15s 以防触发网页端 60s 超时） |
| `GEMINI_BRIDGE_DISABLE_SESSION_TICKETS` | `1` | 设为 `1` 关闭输入框自动注入「会话编号：GB-...」，使用清爽全局权限模式 |
| `GEMINI_BRIDGE_WEB_BROWSER_BIN` | 自动探测 | 指定本机 Chrome / Edge 路径供 `web_audit` 复用（零额外下载 Chromium） |
| `GEMINI_BRIDGE_ENABLE_CODEX` | 未开启 | 若本机装有 OpenAI Codex CLI 并希望点名调用（`codex_run`），设为 `1` 即可启用 |

---

## 安全、合规与免责声明
- **标准官方协议与默认手动确认**：后端严格采用标准远程 MCP over Streamable HTTP + OAuth 2.0，不抓包、不劫持接口、不绕过官方配额限制；前端扩展默认保留每次操作的手动审批（`skipWebConsent` 默认关闭），不含无人值守挂机或高频刷请求逻辑。
- **硬性系统保护**：`machine_ops` 物理拒绝修改/移动/删除盘符根目录（`C:\`、`D:\` 等）、`C:\Windows`、`Program Files`、`ProgramData`、`C:\Users`、用户家目录根与 Bridge 自身凭据目录；批量删除默认进入 Windows 回收站。
- **短效加密传输与隐私隔离**：云端直传采用 256-bit 随机票据，默认 10 分钟过期、用完即毁。**本工具仅限个人本机自用，严禁将个人固定 MCP 地址或隧道域名分享给他人。**
- **使用风险自担**：全机读写与终端命令执行均需使用者自行在本机授权放行，涉及修改、删除或执行命令前请仔细核对内容。本项目依据 [MIT License](LICENSE) 按「现状（AS-IS）」提供，不作任何明示或暗示担保，因个人授权或误操作导致的本地数据变动需由使用者自行承担。

---

## 测试验证

```powershell
# 前端扩展回归测试
node extension/test_frontend.mjs

# 后端全机插件与 Google Schema 兼容性守卫测试
python -m unittest discover -s plugins/machine/tests -p "test_*.py" -v
```

## License

基于 [MIT License](LICENSE) 开源。原项目版权归 [Sword-New-New](https://github.com/Sword-New-New/Gemini-Bridge) 所有，增强模块与文档版权归 SDAS123F 所有。
