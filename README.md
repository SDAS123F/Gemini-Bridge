# Gemini Bridge Plus（全机工作区增强版）

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg)](https://www.python.org/)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-0078D6.svg)](#快速安装windows-一键安装)

> **致谢与开源声明**：本项目基于开源项目 [**Sword-New-New/Gemini-Bridge**](https://github.com/Sword-New-New/Gemini-Bridge)（`v0.1.6`，MIT License）进行深度二次开发与功能增强。衷心感谢原作者构建了出色的本地 MCP 桥接底座与页内审批体验！
>
> **独立开源声明**：本项目为社区个人免费开源工具，与 Google、Gemini 或 Antigravity 官方无任何隶属、合作或授权关系；所有功能均在用户自有账号与平台服务条款及官方配额范围内运行。使用前请务必完整阅读文末的 [**安全、防风控建议与免责声明**](#安全防风控建议与免责声明)。

把 **Gemini 网页端（`gemini.google.com`）** 升级为类 Antigravity 体验的全机本地协作工作区——既拥有接近桌面 IDE 的全盘操控、超级流水线、办公文档直读、前端自动验页与上下文续航，又保留网页端原生的 **Google 实时搜索、Deep Research 与多模态交互** 优势。

> **安全精简说明**：为降低触发平台沙箱外连审计与风控的概率，本版已**移除**「Task 云端沙箱 `curl` 双向大文件直传（`machine_transfer_download` / `machine_transfer_upload`）」及对应的 `/machine-download`、`/machine-upload` 路由，仅保留标准本机 MCP 协作能力。

---

## 与原版对比：本增强版新增了什么？

| 维度 | 原版 Gemini Bridge | 本增强版（SDAS123F Fork） |
| :--- | :--- | :--- |
| **作用范围** | 仅限已手动登记的项目目录 | 新增 **`machine` + `machine_ops`** 插件，突破目录限制支持全机搜索、磁盘摸底、跨盘整理与任意目录 PowerShell（硬性锁死系统核心目录与凭据目录） |
| **速度与单轮步数** | 单文件逐次读写，易撞网页端单轮 ~10–15 步上限 | 新增 **`machine_inspect`**（1 步摸底）+ **`machine_pipeline`**（1 步原子修改 + 语法检查/打包）+ `read/edit/exec_batch`，吞吐提升 **5–8 倍** |
| **防半修改烂尾** | 单次替换失败可能残留半修改文件 | **`machine_edit_batch` 默认 `atomic=True`** 内存预检全过才落盘，失败自动附带最接近代码的**带行号上下文**实现零额外 `read` 自愈 |
| **防卡死与断连** | 无状态 `GET /mcp` 易挂起 300s；审批串行易堵车 | 按 MCP 规范对无状态 `GET /mcp` **0 ms 秒回 `405`** 彻底消灭 300s 幽灵连接；审批队列改为 **4 并发**；默认 15s 审批 + 25s 执行超时永不撞 Google 60s 断连墙 |
| **上下文续航** | 网页端看不到上下文消耗，长聊易变钝 | 页内桥接栏实时显示 **上下文窗口水位（`128K / 256K / 1M`）** + 一键 **`/compact`** 落盘本地无损检查点 + **新对话一键续接** |
| **本机协同工具** | 仅支持已登记项目纯文本与图片 | 新增 **全机智能看图（自动 WebP 瘦身 + Windows 离线 OCR 双保险）**、**PDF/Word/Excel/PPT 直读**、**Windows 剪贴板双向互通** |
| **前端项目自检** | 基础网页打开与截图 | 新增 **`web_audit`** 一键检查白屏、Console/网络报错、横向溢出元素与裂图；自动复用本机 Chrome / Edge（零额外 C 盘下载） |
| **页内引导体验** | 需自行记忆工具名 | 桥接栏新增交互式 **「用法小百科」**（5 大分类、10 套现成模板，点右上角 **一键填入** 自动挂载连接器） |
| **Skills & Codex** | 无 | 支持读取本机 `~/.agents/skills` / `~/.gemini/skills` 中的 `SKILL.md`（网页端输入 `/tdd` 等直接加载）；支持通过环境变量可选启用本机 Codex CLI 桥接 |

---

## 5 个立竿见影的实战玩法

1. **剪贴板「零粘贴」魔法**：在任意软件里 `Ctrl+C` 一段报错/表格，或 `Win+Shift+S` 截完图，不用往聊天框粘，直接发：
   > 读一下我剪贴板里的内容（如果是截图就看图），帮我解决并把最终可直接用的结果写回我剪贴板
2. **本地办公文档直读与润色写回**：
   > 用 `machine_parse_doc` 读取桌面上的《报告.docx》（或 `.pdf`/`.xlsx`/`.pptx`），结合 Google 最新联网资料审校润色，并用 `machine_write` 把整理好的版本写回桌面
3. **2 步改完项目并自动编译打包**：
   > 先用 `machine_inspect` 一次性摸清项目代码，再用 `machine_pipeline` 原子改完功能并自动跑语法检查与打包
4. **前端页面一键体检与自愈**：
   > 启动当前前端项目并用 `web_audit` 检查 Console 报错、白屏、横向溢出和裂图，发现问题直接修完复验
5. **无限续航 `/compact`**：当桥接栏上下文水位变黄/变红时，点水位胶囊 → **一键压缩 (`/compact`)** → 新开空白对话 → 点 **新对话续接最新检查点**。

---

## 快速安装（Windows 一键安装）

### 前置准备
- **Windows 10 / 11** + **Python 3.11 / 3.12**（安装时请勾选 `Add python.exe to PATH`）
- **Node.js 18+**（源码构建浏览器扩展用；若直接下载 Releases 中的整合压缩包则无需 Node）
- **公网隧道工具（强烈推荐方案 A）**：
  - **方案 A（强烈推荐·永久固定域名，重启不重绑，更稳更低风控）**：安装 [Tailscale](https://tailscale.com/download) 并开启 Funnel（见下方 [**Tailscale Funnel 保姆级配置教程**](#tailscale-funnel-配置教程推荐永久固定域名)）
  - **方案 B（临时体验备选）**：终端运行 `winget install Cloudflare.cloudflared`（每次重启域名会变化，需反复重绑连接器，不建议长期主力使用）
- *（可选加速）* `winget install BurntSushi.ripgrep.MSVC` 让全机全文检索提速 10 倍

### 方式一：小白直接下载整合包（推荐，免装 Node.js）
1. 前往 [**Releases 最新版**](https://github.com/SDAS123F/Gemini-Bridge/releases/latest) 下载最新整合压缩包并解压到任意英文/常规路径；
2. 双击解压目录里的 **`一键安装（首次运行）.bat`**，按窗口提示自动建环境并绑定浏览器扩展；
3. 按下方教程完成 Tailscale Funnel 配置后，双击桌面生成的 **`启动 Gemini Bridge.bat`** 完成一次配对即可使用。

### 方式二：开发者源码构建安装
```powershell
git clone https://github.com/SDAS123F/Gemini-Bridge.git
cd Gemini-Bridge

# 1. 构建 Chromium 扩展（产出 dist/chromium/）
node extension/build.mjs --target=chromium

# 2. 双击或运行 Windows 一键安装脚本（自动建 venv、装依赖与 3 大插件、引导绑定扩展、生成桌面启动器）
.\scripts\windows\一键安装（首次运行）.bat
```

安装时回车默认装至 `%LOCALAPPDATA%\GeminiBridge`，或输入自定义目录如 `D:\GeminiBridge`。请选择空目录或原安装目录，盘符根会自动追加 `GeminiBridge`。切换目录不会迁移旧数据，请重新加载扩展并绑定 ID，重开浏览器和终端。安装器使用 `--no-cache-dir` 关闭 pip 缓存。
1. 在 Chrome (`chrome://extensions`) 或 Edge (`edge://extensions`) 开启「开发者模式」，点「加载已解压的扩展程序」选择 `<安装目录>\extension-chromium`（默认 `%LOCALAPPDATA%\GeminiBridge\extension-chromium`），将 32 位扩展 ID 贴回安装窗口完成绑定；
2. 双击桌面生成的 **`启动 Gemini Bridge.bat`**（若尚未在 Tailscale 后台开启 Funnel，窗口会直接展示 Tailscale 返回的启用链接，按提示完成授权即可），把自动复制的 `https://.../mcp` 地址填入 [Gemini Connectors](https://gemini.google.com/apps)（`+ Custom`）完成一次配对；
3. 点桥接栏 **小书本图标（用法小百科）** 即可一键体验全部功能！

> **安装与数据目录结构（全部集中于同一个 `<安装目录>`）：**
> - `<安装目录>\install\`：独立 Python 虚拟环境与 `gemini-bridge.exe`
> - `<安装目录>\source\`：插件源码（支持面板「检查更新」一键升级）
> - `<安装目录>\extension-chromium\`：浏览器扩展加载目录
> - `<安装目录>\workspace\`：安装器注册的工作区
> - `<安装目录>\memory\` & `<安装目录>\checkpoints\`：本地记忆库与 `/compact` 检查点
> - `<安装目录>\control.sqlite3` / `owner.sqlite3` / `preferences.json` / `projects.json`：本机数据库、凭据与配置文件

---

## Tailscale Funnel 配置教程（推荐·永久固定域名）

> **为什么推荐 Tailscale Funnel 而不是 `cloudflared` 临时隧道？**
> - `cloudflared` 免费临时隧道每次重启都会生成新的 `*.trycloudflare.com` 随机域名，需要频繁在 Gemini 网页端重新添加连接器、反复走 OAuth 授权，且公共临时域名更容易被服务端安全策略限流或拦截。
> - **Tailscale Funnel 完全免费**，会为你分配专属固定 HTTPS 域名（`https://<机器名>.<你的tailnet>.ts.net`），**只需配对一次，以后重启电脑双击 `启动 Gemini Bridge.bat` 即可直接连上**，省心且稳定性高得多。

### 第 1 步：安装并登录 Tailscale（Windows）
1. 前往官网 [https://tailscale.com/download/windows](https://tailscale.com/download/windows) 下载安装包（或打开 PowerShell 运行 `winget install Tailscale.Tailscale`）。
2. 安装后双击启动右下角托盘里的 Tailscale 图标，点击 **Log in**，用 GitHub / Google / Microsoft 任意账号完成登录。
3. 打开 PowerShell 验证是否已连入网络：
   ```powershell
   tailscale status
   ```
   能看到本机名称与 `100.x.x.x` 内网 IP 即表示登录成功。

### 第 2 步：在 Tailscale 网页后台开启 MagicDNS 与 HTTPS 证书
1. 浏览器打开 Tailscale 管理台 DNS 页面：[https://login.tailscale.com/admin/dns](https://login.tailscale.com/admin/dns)
2. 确认 **MagicDNS** 已开启（默认通常为开启状态）。
3. 向下滚动找到 **HTTPS Certificates**，点击 **Enable HTTPS** 启用自动 HTTPS 证书签发。

### 第 3 步：首次授权开启 Funnel
1. 打开 PowerShell 运行以下命令，把本地 `47645` 端口映射到你的 Tailscale 固定 HTTPS 域名：
   ```powershell
   tailscale funnel --bg 47645
   ```
2. **如果是第一次使用 Funnel**，终端会打印一条类似 `https://login.tailscale.com/f/funnel?node=...` 的授权链接：
   - 复制该链接在浏览器打开，点击 **Enable Funnel** 确认开启；
   - 回到终端再执行一次 `tailscale funnel --bg 47645`。
3. 检查是否生效：
   ```powershell
   tailscale funnel status
   ```
   如果看到类似下面的输出（带有 `(Funnel on)`），说明公网 HTTPS 固定域名已经就绪：
   ```text
   https://<你的机器名>.<你的tailnet>.ts.net (Funnel on)
   |-- / proxy http://127.0.0.1:47645
   ```

### 第 4 步：一键启动并绑定到 Gemini 网页端
1. 双击桌面上的 **`启动 Gemini Bridge.bat`**。脚本会自动检测到你的 `*.ts.net` 域名、确认 Funnel 转发在线，并把固定 MCP 地址 `https://<你的机器名>.<你的tailnet>.ts.net/mcp` 自动复制到剪贴板。
2. 打开 [https://gemini.google.com/apps](https://gemini.google.com/apps)，点击 **`+ Custom`**（添加自定义连接器）：
   - 名称可填 `Gemini Bridge`（与扩展设置保持一致）；
   - 地址粘贴剪贴板里的 `https://<你的机器名>.<你的tailnet>.ts.net/mcp`；
   - 点击连接并完成一次本机 OAuth 授权页面确认。
3. 以后每次使用只需双击 **`启动 Gemini Bridge.bat`**（不用时直接关闭黑框即可，本机端口关闭后外部无法访问）。

### 常用维护与排查命令
- **查看当前 Funnel 转发状态**：`tailscale funnel status`
- **彻底关闭 Funnel 暴露**（长期不用时可选）：`tailscale funnel off`
- **提示 `Funnel is not enabled` / `ACL` 权限不足**：前往 [https://login.tailscale.com/admin/acls](https://login.tailscale.com/admin/acls)，确认 `nodeAttrs` 中包含 Funnel 权限（新账号按第 3 步终端给出的链接点击开启时，Tailscale 会自动帮你写入 ACL）。
- **国内网络登录/连通提示**：Tailscale 节点连接本身通常可直连，但首次打开 `login.tailscale.com` 管理台或让 Google 服务器回调连接器时，请确保本机网络能稳定连通 Tailscale 协调服务器（通常无需将 `*.ts.net` 流量绕行高延迟节点）。

---

## 可选高级环境变量（在 `start-bridge.ps1` 中配置）

| 环境变量 | 默认值 | 说明 |
| :--- | :---: | :--- |
| `GEMINI_BRIDGE_APPROVAL_WAIT_SECONDS` | `15` | 点击「允许一次」的同轮等待秒数（建议 ≤ 15s 以防触发网页端 60s 超时） |
| `GEMINI_BRIDGE_DISABLE_SESSION_TICKETS` | `1` | 设为 `1` 关闭输入框自动注入「会话编号：GB-...」，使用清爽全局权限模式 |
| `GEMINI_BRIDGE_WEB_BROWSER_BIN` | 自动探测 | 指定本机 Chrome / Edge 路径供 `web_audit` 复用（零额外下载 Chromium） |
| `GEMINI_BRIDGE_ENABLE_CODEX` | 未开启 | 若本机装有 OpenAI Codex CLI 并希望点名调用（`codex_run`），设为 `1` 即可启用 |

---

## 安全、防风控建议与免责声明

### 1. 降低平台风控风险的推荐用法
- **走标准协议，不启用自动点击**：后端严格采用标准远程 MCP over Streamable HTTP + OAuth 2.0，不抓包、不劫持接口、不绕过官方配额；**请保持扩展设置中的「自动跳过网页权限确认（`skipWebConsent`）」处于关闭状态**，避免产生非人工触发的合成点击行为。
- **使用固定域名与稳定干净的代理 IP**：优先使用 Tailscale Funnel 固定域名，避免频繁更换 `*.trycloudflare.com` 临时地址反复触发连接器 OAuth 绑定；同时保持代理节点稳定、低复用，避免短时间频繁跨地区切换 IP。
- **控制调用节奏与重要账号隔离**：请按正常开发节奏使用，避免多窗口高并发或长时间无人值守高频连续调用；如主力谷歌账号绑定了关键个人/商业资产（核心 Gmail、Drive、GCP、Google Pay 等），建议谨慎评估或使用独立工作账号隔离使用。
- **妥善保管个人端点**：**本工具仅限个人本机自用，严禁将个人固定 MCP 地址、Tailscale 域名或 OAuth 授权链接分享给他人**；不使用时建议关闭启动窗口。

### 2. 本地系统硬性保护
- `machine_ops` 物理拒绝修改/移动/删除盘符根目录（`C:\`、`D:\` 等）、`C:\Windows`、`Program Files`、`ProgramData`、`C:\Users`、用户家目录根与 Bridge 自身凭据目录；批量删除默认进入 Windows 回收站。
- 涉及文件写入、覆盖、删除或本机命令执行前，请务必在审批卡片中仔细核对路径与命令内容；大范围清理文件时建议切换至「审批模式」。

### 3. 免责声明（Disclaimer）
1. **非官方独立项目**：本项目为开源社区个人维护的第三方工具，与 Google LLC、Gemini 或 Antigravity 官方不存在任何隶属、合作、认可或授权关系。
2. **合规与账号风险自担**：任何第三方浏览器扩展或自定义连接器均可能受到目标平台前端改版、服务条款调整或风控策略变化的影响。使用者应自行确保其使用方式符合所在地区法律法规以及 Google / Gemini、Tailscale 等相关平台的服务条款（ToS）。**严禁将本项目用于批量自动化刷请求、绕过配额、账号滥用或任何违规用途。因使用本项目引发的任何账号限流、功能受限、人机校验或封禁等后果，均由使用者自行承担，作者与贡献者不承担任何责任。**
3. **本机数据与操作风险自担**：本工具具备本机文件读写、编辑及终端命令执行能力，所有高权限操作均依赖使用者在本机主动授权放行。因使用者误授权、配置不当、暴露隧道地址或模型输出偏差导致的本机文件丢失、数据损坏、隐私泄露或系统异常，均由使用者自行承担全部责任。
4. **按「现状」提供**：本项目依据 [MIT License](LICENSE) 按「现状（AS-IS）」免费开源提供，不附带任何明示或暗示的适用性、稳定性、安全性或持续可用性担保。下载、安装或使用本项目即视为您已完整阅读、理解并同意上述全部条款。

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
