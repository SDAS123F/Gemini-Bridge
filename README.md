# Gemini Bridge Plus

[English Overview](#english-overview) · [中文说明](#中文说明)

> **Windows-focused enhanced edition** of [Sword-New-New/Gemini-Bridge](https://github.com/Sword-New-New/Gemini-Bridge) (`v0.1.6`, MIT) — currently at **`v0.1.6-plus.15`**.

<a id="english-overview"></a>
## English Overview

**Gemini Bridge Plus** connects the Gemini web interface (`gemini.google.com`) to your local Windows machine over the standard **Model Context Protocol (MCP)** and **OAuth 2.0** (via Tailscale Funnel or `cloudflared`). It enables local file reading/writing, shell command execution, document parsing, and live frontend verification while keeping Gemini's native web search, Deep Research, and multimodal capabilities intact.

*Disclaimer: Independent personal open-source project; not affiliated with Google, Gemini, or Antigravity.*

### Key Enhancements Over Upstream (`v0.1.6`)
- **System-Wide & Atomic Batched MCP Ops (`plugins/machine`)**: Cross-directory search, batched inspection/execution (`machine_inspect`, `machine_read_batch`, `machine_exec_batch`, `machine_pipeline`), and `machine_edit_batch` with `atomic=True` rollback, OS critical-directory guards, and Recycle Bin deletion safety.
- **Context Meter, `/compact` Checkpoints & SQLite FTS5 Memory**: Real-time context usage estimation (`128K / 256K / 1M` thresholds), one-click `/compact` conversation checkpoints, automatic local work-ledger & `_workspace_anchor` injection, and a customizable SQLite FTS5 memory store with human-readable Markdown mirrors.
- **Local Synergy & Isolated Browser Runtime**: Image reading with compression and Windows offline OCR, office document parsing (`.pdf`, `.docx`, `.xlsx`, `.pptx`), clipboard text/screenshot sync, an isolated persistent Chromium/Edge browser (`browser_open`, `browser_snapshot`, `browser_act`, `browser_tabs`, `browser_close` with human-takeover pauses on login/CAPTCHA/payment), `web_audit`, and optional `codex_run` integration.
- **Windows UX & Reliability**: Native Windows audio + always-on-top desktop notifications for approvals and turn tool-call limits, multi-tab/multi-window auto-activation sync, Tailscale tunnel disconnect alerts, and one-click Windows installer & OAuth pairing scripts.

### Quick Start & Tests (Windows)
- **Requirements**: Windows 10/11, Python 3.11 or 3.12, Tailscale Funnel (recommended) or `cloudflared`, and Node.js 18+ (for building from source).
- **Run tests locally**:
  ```powershell
  node extension/test_frontend.mjs
  python -m unittest discover -s backend/tests -p "test_*.py" -v
  python -m unittest discover -s plugins/machine/tests -p "test_*.py" -v
  ```
- See the [Releases page](https://github.com/SDAS123F/Gemini-Bridge/releases/latest) for pre-packaged Windows builds, or read the full documentation in Chinese below.

---

<a id="中文说明"></a>
## 中文说明

基于 [Sword-New-New/Gemini-Bridge](https://github.com/Sword-New-New/Gemini-Bridge)（`v0.1.6`，MIT）维护的 Windows 增强版，当前版本 `v0.1.6-plus.15`。

核心目的是让 Gemini 网页端（`gemini.google.com`）通过标准本地 MCP 协议读写本机文件、跑命令、查文档和预览前端页面，同时保留网页端原有的联网搜索、Deep Research 和多模态能力。

本项目为个人开源工具，与 Google、Gemini 或 Antigravity 官方无关。使用前建议看一下文末的 [安全与使用须知](#安全与使用须知)。

---

## 更新记录

### `v0.1.6-plus.15`
- **修复 Issue #5 多连接身份管理与失配拒绝问题**：`connections` 新增配对时间与最近活跃时间元数据（兼容旧库平滑迁移），默认按最近活跃 / 配对时间倒序排列，`dashboard().lastToolCall` 补齐 `connectionId`；网页浮层与侧边栏将「连接身份」选择器移至权限主面板（取消「更多设置」内重复渲染），新增连接失配提醒与 **`切换到该连接`** 快捷按钮，并新增单连接精准吊销接口 `connections.revoke`（带二次确认、跨 SQLite 事务回滚及防旧快照复活，不影响同客户端其他活跃连接）。
- **Visual Attach 视觉回传队列与安全加固（18 项全面修复）**：新增双端共享 `visual_contract.py`，统一可信原图授权、真实图片格式 / 像素 / 大小预算（单图 16 MiB、单次 24 MiB、最多 4 张、3200 万像素）、Base64 严格校验、随机托管文件名与引用检查、按连接 / 会话 / 工作区隔离（支持 `draft:` 晋升，防多对话串贴）、损坏 JSON 防覆盖、粘贴租约与补偿清理；来源不明的连接默认不计入桌面角标，避免网页端图片污染桌面端。
- **全面安全审计加固与模块化重构（28 项优化）**：移除后台自动点击 Google 官方确认卡逻辑并强制前台可信点击；内置浏览器补充 Google 官方对话与账号页面只读保护及 iframe 复核；Playwright 最终导入环节补充六类 Google 域名与子域强制过滤；修复批量命令与多命令流水线父调用主键冲突、检查点迁移后跨目录删除、`Projects.select` 三元组解包及网页端 `Task` 模式作用域错误；`state_io.py` 统一独立跨进程文件锁与有限退避原子替换；SQLite 记忆库迁移改用 `Connection.backup()` 并补充事务回滚；全量递归 Schema 守卫覆盖所有工具定义；`extension/src/bridge_overlay.js` 拆分为 22 个职责清晰的 `overlay/*.js` 模块（主文件精简 55%）。

### `v0.1.6-plus.14`
- **Antigravity 风格 AI 虚拟鼠标轨迹（内置浏览器）**：`plugins/web/gemini_bridge_web/agent_browser.py` 新增平滑贝塞尔移动光标、蓝色发光渐变拖尾 Canvas、点击扩散波纹（双击双波纹）、动作胶囊气泡与滚动方向指示；改用 `bounding_box()` 定位修复纯 `text` 点击无高亮问题；截图前自动隐藏覆层、截完恢复可见，零干扰识图且不抢占系统物理鼠标；网页端权限设置「已安装可选插件」内置浏览器卡片新增 **`鼠标轨迹：开 / 关`** 实时开关（共享 `browser-profile/cursor_settings.json`，与桌面端互通）。
- **半自动双窗子代理队列（Neon ↔ Helium）**：新增 `backend/gemini_bridge/subagent_queue.py` 与 3 个零 `$ref` 扁平 Schema MCP 工具（`subagent_dispatch`、`subagent_report`、`subagent_status`），以及 `native_host.py` 本地队列接口；底部灵动岛新增 **`子代理`** 入口与抽屉（角标提示待接单/待验收数），支持 **`⚡ 填入 HELIUM`**、**`🚀 新对话派发`**、**`✅ 交回 NEON 验收`**、**`＋ 手动派单`**、**`🧹 清理已完成`**；全程零自动发送，由用户按 Enter 确认。
- **主代理编排模式 + 自动路由提示 + 防套娃保护**：子代理抽屉顶部新增 **`🧭 主代理模式：开 / 关`**、**`🌐 浏览器派 Helium`** 与 **`⚙ 重活派 Helium`**（共享 `subagent_settings.json`）；开启后 `auto_memory.py` 在 `_workspace_anchor` 中自动注入精简 `subagent_routing` 策略引导 Neon 自觉派单，并将 `subagent_*` 加入 `SKIP_ANCHOR_TOOLS` 防套娃；关闭时零字节输出、平时单窗零打扰。
- **仅子代理派单自动切 `Task` 模式**：点击子代理 **`⚡ 填入 HELIUM`** 或 **`🚀 新对话派发`** 时，仅在空白新对话首页且成对存在可见 `Chat / 对话` 与 `Task / 任务` 按钮时自动切到 `Task` 模式（不影响工作区、记忆注入与普通对话，绝不后台静默点击）。

### `v0.1.6-plus.13`
- **Antigravity 风格「工作区」选择器（优先当前工作区 · 保留全机可见）**：底栏新增 **`工作区`** 快捷入口，展开后可查看全部已登记本地工作区，支持一键 **`切换优先`**、**`⚡ 填入`**（切换优先工作区并向当前输入框写入工作区开场提示，不自动回车）、**`🚀 新对话`**（一键在目标工作区新开对话并自动注入开场说明）及 **`＋ 添加工作区`**。
- **后端自动注入 `active_workspace` 优先锚点（零 MCP Schema 改动）**：新对话首轮及长对话定期刷新 `_workspace_anchor` 时，即使该工作区尚无历史记忆或改动记录，也会自动携带 `active_workspace`（`id` / `root` / `priority: prefer_workspace_allow_external`），并在 `machine_*` 全机调用下回退绑定当前默认工作区——指导模型优先在选定工作区内操作，同时保留全机文件访问能力；已将 `read_image`、`window_screenshot` 加入 `SKIP_ANCHOR_TOOLS` 保持图片工具 2 块返回契约不变。

### `v0.1.6-plus.12`
- **可视化记忆库与一键自动注入**：灵动岛底栏新增「记忆 N」可视化记忆库抽屉，支持实时关键词搜索（不打断中文输入法）、三视图切换（`📌 记忆` / `📦 快照` / `📂 项目包`）、按项目与类型筛选、多选勾选合并注入，以及内联新建、编辑与删除记忆/检查点；点击 **`⚡ 注入`** 直接在当前对话挂载 `@Gemini Bridge` 并贴入结构化正文，点击 **`🚀 新对话`** 自动跳转到新对话并在输入框就绪后自动注入记忆。
- **上下文抽屉全面升级交互式记忆选择器**：重构「上下文窗口与压缩」面板排版与 `.gb-toggle-pill` 开关视觉，除「打开可视化记忆库」外，其余三个高频动作全部接入可视化选择器——**「存入指定项目记忆库」**可选定目标项目库、分类及新建/更新已有条目（精确携带 `project_scope` 与 `memory_id`）；**「选择拉取项目记忆」**可按项目库或单条记忆直贴正文或触发精准召回；**「选择续接记忆库 / 快照」**可自由挑选任意检查点快照或项目记忆库一键新开对话接取。
- **纯本地记忆库控制接口（零 Schema 变动）**：本机 Native Host 新增 `memory.list`、`memory.save`、`memory.delete`、`memory.checkpoint_read`、`memory.checkpoint_delete` 五个纯本地控制操作，不改动 MCP 工具定义、零 `Reconnecting` 风险。
- **修复默认状态目录下记忆库分裂问题**：修正 `settings.py` 在 `native-host.cmd` 传入系统默认 `GEMINI_BRIDGE_STATE_DIR` 时错误指向 `AppData\Local\GeminiBridge\memory` 旧副本的问题，确保网页端、MCP 主服务与本地工具统一读写同一份 `~/.gemini/bridge_memory` 记忆库（自定义目录设置仍优先）。
- **修复免会话编号模式下切换工作区不同步默认工作区问题（Issue #4）**：后端新增纯本地 `projects.set_default` 接口在线热切换默认工作区（零 Schema 变动，兼容旧后端无缝降级）；免会话编号模式下在底栏/侧栏下拉切换工作区自动同步更新后端默认工作区，开启会话编号模式则保留仅切权限视图并在下拉项旁提供显式「设为默认」按钮；仅剩初始占位 `workspace` 时，点「＋ 添加工作区」默认勾选「设为默认」。

### `v0.1.6-plus.11`
- **全自动防失忆账本与静默快照**：每次实质修改文件或跑命令时，本机后端自动维护工作账本并滚动更新检查点快照，无需手点 `/compact` 也会自动留档；新对话首次调工具或长对话每调几次工具时，后端自动在工具返回值末尾回灌极简 `_workspace_anchor`（含置顶规则、近期改动文件、命令结果与最新快照编号），全在本机完成，对谷歌 0 风控。
- **记忆文件夹快捷入口与可读镜像**：底栏上下文水位按钮旁新增记忆文件夹快捷图标，悬停直接显示存放路径与条数，点击立刻在资源管理器打开；目录内自动同步人类可直接双击查看的 `记忆库总览（只读镜像）.md` 和 `实时工作记忆（自动维护）.md`。
- **自定义记忆库存放位置**：上下文抽屉新增「自动防失忆与记忆位置」卡片，支持一键开关自动防失忆、直接打开记忆/检查点目录，以及手动输入或点击「浏览…」自定义记忆库文件夹（切换时自动安全复制旧记忆与检查点，支持一键恢复默认；升级时自动兼容旧版 `~/.gemini/bridge_memory` 数据）。
- **审批与生成中防误中断修复**：修复回答生成或等待审批期间自动续挂 `@` 误发 `Escape` 触发停止回答的问题（生成/审批期彻底禁止自动续挂与派发 `Escape`），并隔离浮窗内审批按钮的鼠标事件防止冒泡到宿主页。
- **一键激活重构为直接粘贴 `@` 机制**：彻底放弃脆弱的 `@` 下拉菜单扫描与点选，改为通过标准 `paste` 事件直接向输入框头部粘贴 `@Gemini Bridge `（等待 Quill 异步转成官方加粗芯片后再收尾，防双插，完整保留已有正文与多段换行），状态检测与点绿勾取消激活同步兼容芯片与纯文本 `@` 前缀，彻底免疫 Google `@` 菜单改版、永不误点 Skill、永不覆盖用户保存的连接名；同时修复设置抽屉轮询重绘跳回顶部与「保存」按钮竖排折行。

### `v0.1.6-plus.10`
- **单轮工具调用上限提醒**：检测到 Gemini 提示本轮工具调用次数已用完（需要回复「继续」）时，自动弹出右下角桌面置顶小窗并播放提示音，切到后台也能及时收到；点进旧聊天记录浏览历史消息不会误触发。
- **批量调用引导优化**：在 MCP 服务端指令与工具说明中强化单轮批量打包规划（优先合并使用 `machine_inspect`、`machine_pipeline`、`machine_edit_batch`、`machine_exec_batch` 与多步 `browser_act`），同时把 `machine_inspect` 的单次目录/搜索打包上限提高到 `8`，减少撞上限的概率。
- **多对话与多窗口自动激活修复**：修复同时用多个对话（侧边栏来回切对话、多标签页或双浏览器窗口）时另一个窗口经常要反复手动点「激活」的问题——已激活列表改为跨窗口合并并实时同步，同时补齐切对话后秒点空框、切回窗口恢复焦点、点击输入胶囊空白边沿以及发送事件被拦截时的自动续挂 `@` 与状态落盘。

### `v0.1.6-plus.9`
- **内置可视化浏览器**：新增 `browser_open`、`browser_snapshot`、`browser_act`、`browser_tabs`、`browser_close`，使用独立隔离 Profile、`@e1/@e2` 元素编号操控、操作蓝框高亮，遇到验证码/登录/支付页自动暂停等待人工接管。
- **可选 Cookie 继承**：可在设置面板按需将当前浏览器登录态同步到内置浏览器（自动排除 Google 相关域名，导入加密存储后立即销毁明文）。
- **提示音音量滑块**：在「需要授权时发出提示音」下方新增 `0–100%` 音量调节。

### `v0.1.6-plus.8`
- **Windows 桌面置顶弹窗与原生提示音**：等待审批或网页确认时改走本机原生音频与浏览器外置顶小窗，点击「切回 Gemini」直接切回对应标签页，解决浏览器切后台无声的问题。
- **后台提醒引导与文档整理**：设置面板新增 Chrome 后台保活指引，精简重写 README 与页内用法说明。

---

## 和原版的主要区别

### 1. 全机读写、批量操作与系统保护
- 新增 `machine` 和 `machine_ops` 插件，可以跨目录检索代码、读写任意位置的文本、整理文件或在指定目录执行 PowerShell 命令，不再局限于预先登记的单个项目目录。
- 新增 `machine_inspect`、`machine_read_batch`、`machine_edit_batch`、`machine_exec_batch` 和 `machine_pipeline`，把多步读写和语法/构建校验合并成更少的工具调用，减少撞上网页端单轮调用步数上限的概率。
- `machine_edit_batch` 默认开启 `atomic=True`：先在内存中校验所有替换项，全部通过再落盘，中途出错按原字节回滚，并在报错里带出最接近的代码上下文方便直接修正。
- 做了基础的系统目录保护，拒绝修改或删除盘符根目录、`C:\Windows`、`Program Files`、`ProgramData`、系统用户目录、用户主目录根以及 Bridge 自己的凭据目录；批量删除默认进回收站。

### 2. 上下文水位、本地检查点与记忆库
- 网页底栏会估算当前对话的上下文占用（支持 `128K / 256K / 1M` 三档警戒线）。后端会按工具实际返回内容估算 token 写入活动记录，前端按当前对话路径与访问时间做统计隔离，刷新页面后也不会归零。
- 支持一键 `/compact`：把当前进度整理成检查点存到本地 `checkpoints/` 目录，新开空白对话后点一下即可续接。
- 内置基于 SQLite FTS5 的本地记忆库（`memory/`），跨对话可以保存和检索项目背景、约定与历史结论。

### 3. 本地协同能力
- **看图与 OCR**：支持读取本机任意图片，自动压缩尺寸以减少上下文开销，并附带 Windows 离线 OCR 文本提取。
- **办公文档解析**：支持通过 `machine_parse_doc` 直接读取 `.pdf`、`.docx`、`.xlsx`、`.pptx` 内容。
- **剪贴板互通**：可直接读取 Windows 剪贴板里的文字或截图，也能把整理好的结果写回剪贴板。
- **内置浏览器与前端检查**：新增独立可视化的内置浏览器（`browser_open`、`browser_snapshot`、`browser_act`、`browser_tabs`、`browser_close`），复用本机 Chrome/Edge 并使用完全隔离的持久化 Profile（`<安装目录>\browser-profile\`），支持 `@e1/@e2` 元素编号操控、操作蓝框高亮、多标签页、可选继承当前浏览器登录态（自动排除 Google 域名）以及验证码/登录/支付页人工接管检测；原有 `web_audit` 继续支持本机开发页面体检。
- **Skills 与 Codex**：可读取 `~/.agents/skills` 或 `~/.gemini/skills` 里的 `SKILL.md`；本机装了 OpenAI Codex CLI 的话，也可以通过环境变量按需开启 `codex_run`。

### 4. 页内体验与稳定性
- **连接与超时处理**：无状态 `GET /mcp` 直接返回 `405`，避免挂起；审批队列支持 4 并发，默认同轮等待 15 秒，避免触发网页端 60 秒超时；Native Messaging 改为复用长连接。
- **长对话自动续挂 `@`**：可选开启，在已激活 Bridge 的会话里自动补挂连接器，减少聊久了之后模型忘记挂载工具的情况。
- **授权与上限桌面提醒**：等待本机审批、网页确认，或触发单轮工具调用上限提示回复「继续」时，走 Windows 本机原生音频发声（支持 `0–100%` 音量调节），并在屏幕右下角弹出浏览器外置顶小窗（不抢焦点，点一下直接切回对应 Gemini 标签页），可在面板里独立开关与测试。
- **隧道断连提醒**：检测到电脑休眠或 Tailscale 隧道超时断开时，页内会弹出提醒并支持一键刷新隧道。
- **面板开关与检查更新**：在网页设置、扩展侧边栏和桌面端设置里都可以直接开关「免会话编号（关闭 `GB-...` 凭证）」；内置「检查更新」功能，仅从 `SDAS123F/Gemini-Bridge` 拉取发布包并支持失败回滚。
- **安全精简**：移除了云端沙箱 `curl` 双向大文件传输接口（`machine_transfer_download` / `machine_transfer_upload` 及 `/machine-download`、`/machine-upload` 路由），仅保留标准 MCP 工具。

---

## 安装与首次配对（Windows）

### 环境要求
- Windows 10 / 11
- Python 3.11 或 3.12（安装时勾选 `Add python.exe to PATH`）
- 公网隧道工具（二选一）：
  - **Tailscale Funnel（推荐）**：免费固定 HTTPS 域名，配对一次后重启电脑不用重新改地址，配置见下一节。
  - **cloudflared（备选）**：`winget install Cloudflare.cloudflared`。每次重启域名会变，需要重新在 Gemini 里改连接器地址。
- *仅源码构建需要*：Node.js 18+
- *可选*：`winget install BurntSushi.ripgrep.MSVC`（装完后全机文本搜索会快很多）

### 方式一：下载 Release 整合包（推荐）
1. 去 [Releases 页面](https://github.com/SDAS123F/Gemini-Bridge/releases/latest) 下载最新的 `Gemini-Bridge-Antigravity-*.zip` 并解压。
2. 双击解压目录里的 `一键安装（首次运行）.bat`。
   - 安装路径回车默认使用 `%LOCALAPPDATA%\GeminiBridge`，也可以输入自定义目录（如 `D:\GeminiBridge`）。安装器使用 `--no-cache-dir`，不会在 C 盘堆 pip 缓存。
3. 打开 Chrome（`chrome://extensions`）或 Edge（`edge://extensions`），打开右上角「开发者模式」，点击「加载已解压的扩展程序」，选中 `<安装目录>\extension-chromium`。
4. 把浏览器里显示的 32 位扩展 ID 粘贴回安装窗口完成绑定。

### 方式二：从源码安装
```powershell
git clone https://github.com/SDAS123F/Gemini-Bridge.git
cd Gemini-Bridge

# 构建 Chromium 扩展到 dist/chromium/
node extension/build.mjs --target=chromium

# 运行 Windows 安装脚本
.\scripts\windows\一键安装（首次运行）.bat
```

### 启动与首次配对
1. 双击桌面生成的 `启动 Gemini Bridge.bat`。
   - 如果还没开启 Tailscale Funnel，窗口会直接输出 Tailscale 返回的启用链接，浏览器打开点启用后重跑即可。
   - 启动成功后，固定地址 `https://<机器名>.<你的tailnet>.ts.net/mcp` 会自动复制到剪贴板。
2. 打开 [Gemini Apps / Connectors](https://gemini.google.com/apps)，点 `+ Custom` 添加连接器，名称填 `Gemini Bridge`，地址粘贴刚复制的 `https://.../mcp`。
3. 跳转到本机 OAuth 授权确认页时，页面会给出一个 **48 位配对码**：
   - 双击安装目录（或整合包目录）里的 **`配对与修复.bat`**，选择配对确认，把 48 位配对码粘贴进去回车即可完成授权，不需要自己切 PowerShell 敲命令。
   - 以后如果重装扩展、换浏览器导致扩展连不上本机，同样双击 `配对与修复.bat` 可以直接重新绑定 32 位扩展 ID。

### 目录结构
所有程序文件和数据都放在你选定的同一个 `<安装目录>` 下，不会散落在别处：
- `install\`：独立 Python 虚拟环境与 `gemini-bridge.exe`
- `source\`：后端与插件源码（面板点「检查更新」时原地升级这里）
- `extension-chromium\`：浏览器扩展目录
- `workspace\`：默认注册的工作区目录
- `memory\`、`checkpoints\`：本地记忆库与 `/compact` 检查点
- `control.sqlite3`、`owner.sqlite3`、`preferences.json`、`projects.json`：本地数据库与配置

---

## Tailscale Funnel 配置

比起 `cloudflared` 每次重启换随机域名，Tailscale Funnel 会给本机分一个固定的 `*.ts.net` HTTPS 地址，日常用起来更省事，也不容易因为频繁更换连接器地址触发异常校验。

1. **安装并登录 Tailscale**：去 [tailscale.com/download/windows](https://tailscale.com/download/windows) 下载安装（或运行 `winget install Tailscale.Tailscale`），托盘登录账号。终端跑 `tailscale status` 能看到本机名和 `100.x.x.x` IP 就说明连上了。
2. **开启 MagicDNS 和 HTTPS**：打开 [Tailscale DNS 设置页](https://login.tailscale.com/admin/dns)，确认 MagicDNS 已开启，在页面下方点击 **Enable HTTPS**。
3. **开启 Funnel 转发**：在 PowerShell 里执行：
   ```powershell
   tailscale funnel --bg 47645
   ```
   首次运行会打印一条 `https://login.tailscale.com/f/funnel?node=...` 的确认链接，在浏览器打开点 **Enable Funnel**，然后把上面命令再执行一遍。
4. **确认生效**：运行 `tailscale funnel status`，看到类似下面带 `(Funnel on)` 的输出就可以了：
   ```text
   https://<机器名>.<你的tailnet>.ts.net (Funnel on)
   |-- / proxy http://127.0.0.1:47645
   ```

日常排查命令：
- 查看状态：`tailscale funnel status`
- 长期不用时关闭公网转发：`tailscale funnel off`
- 如果提示 ACL 权限不足，去 [Tailscale ACL 页面](https://login.tailscale.com/admin/acls) 检查 `nodeAttrs` 是否有 Funnel 权限（通过第 3 步链接开启的一般会自动写好）。

---

## 常见用法示例

装好后点网页底栏的「小书本」图标可以看到内置模板，也可以直接用自然语言让 Gemini 调用：

- **读剪贴板**：复制一段报错日志或 `Win+Shift+S` 截完图后直接发：`读一下我剪贴板里的内容，帮我定位原因，把修复后的代码写回剪贴板`。
- **读本地办公文档**：`用 machine_parse_doc 读一下桌面上的 报告.docx，帮我核对数据并整理一份修改版写回桌面`。
- **改代码并验证**：`先用 machine_inspect 看一下这个项目的结构，再用 machine_pipeline 把需求改完并跑一遍测试`。
- **前端页面检查**：`启动本地前端服务，用 web_audit 检查一下有没有白屏、Console 报错、横向溢出或裂图，有问题直接修完复测`。
- **长对话压缩续接**：上下文占用高的时候点底栏水位条 -> 保存检查点（`/compact`），新开一个对话再点「新对话续接最新检查点」。

---

## 常用设置与环境变量

大部分常用开关（例如 **免会话编号 / 关闭 `GB-...` 凭证**、**自动续挂 `@`**、**授权提示音**、**桌面提醒弹窗**、**Gemini 连接名称**、**权限模式**）都可以直接在网页桥接面板或扩展设置里改，重启后自动保留。

> **如果切到别的软件全屏盖住 Chrome 时不响 / 不弹窗**：这是因为 Chrome 默认会冻结被完全遮挡的后台窗口渲染。按下面两步设置后重启 Chrome 即可（设置面板「后台设置」里也内置了一键复制）：
> 1. 地址栏打开 `chrome://settings/performance`，在「始终让这些网站保持活跃状态」添加 `gemini.google.com`；
> 2. 右键 Chrome 快捷方式 → 属性 →「目标」末尾空一格追加 `--disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows`，彻底退出 Chrome 后用该快捷方式重开（切软件时不要点 Chrome 最小化）。

如果需要细调启动行为，可以编辑安装目录下的 `start-bridge.ps1`：

| 环境变量 | 默认值 | 说明 |
| :--- | :---: | :--- |
| `GEMINI_BRIDGE_APPROVAL_WAIT_SECONDS` | `15` | 点击「允许一次」后的同轮等待秒数，不建议超过 15 秒 |
| `GEMINI_BRIDGE_DISABLE_SESSION_TICKETS` | `1` | 默认关闭输入框的「会话编号：GB-...」注入；若已在 UI 设置里切过开关，以 UI 保存的设置为准 |
| `GEMINI_BRIDGE_WEB_BROWSER_BIN` | 自动探测 | 指定供 `web_audit` 复用的 Chrome / Edge 路径 |
| `GEMINI_BRIDGE_ENABLE_CODEX` | 未开启 | 设为 `1` 后暴露本机 OpenAI Codex CLI 工具（`codex_run`） |

---

## 安全与使用须知

1. **为什么首次配对必须本机确认**：Tailscale Funnel 会把本地端口映射到公网 HTTPS 地址。OAuth 授权页绝不能做成自动放行，必须由机主在本机用 `配对与修复.bat` 输入配对码确认，避免公网扫描或他人误触发授权。
2. **关于网页端风控**：
   - 后端只走标准远程 MCP + OAuth 2.0，不抓包也不绕过官方配额。
   - 建议保持设置里的「自动跳过网页权限确认（`skipWebConsent`）」为**关闭**状态，由人工点击确认。
   - 尽量使用固定的 Tailscale 域名和稳定的网络节点，不要高并发刷请求，也不要把个人的 MCP 地址或授权链接发给别人。不用时关掉黑框窗口即可。
3. **本机操作风险**：高权限的文件写入、删除和终端命令都需要你在本机授权。清理文件或跑陌生脚本前请看清审批卡片里的路径和命令。
4. **免责声明**：本工具按 [MIT License](LICENSE) 按现状（AS-IS）提供。因违反目标平台服务条款、误授权、暴露个人端点或模型输出错误导致的账号限制、数据丢失或其他损失，需由使用者自行承担。

---

## 本地测试

在仓库根目录执行：

```powershell
# 前端扩展测试
node extension/test_frontend.mjs

# 后端测试
python -m unittest discover -s backend/tests -p "test_*.py" -v

# 全机插件与 MCP Schema 兼容性测试
python -m unittest discover -s plugins/machine/tests -p "test_*.py" -v
```

---

## License

[MIT License](LICENSE)

原项目版权归 [Sword-New-New](https://github.com/Sword-New-New/Gemini-Bridge) 所有，增强部分版权归 SDAS123F 所有。
