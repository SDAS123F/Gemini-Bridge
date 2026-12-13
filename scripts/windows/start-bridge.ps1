$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Host.UI.RawUI.WindowTitle = 'Gemini Bridge（Antigravity 增强版）'

# 统一锁定为脚本所在安装根目录，确保数据库、配置、检查点与记忆库全部集中不散落
$registered = [Environment]::GetEnvironmentVariable('GEMINI_BRIDGE_STATE_DIR', 'User')
$baseDir = if ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'install\bin\gemini-bridge.exe'))) {
    $PSScriptRoot
} elseif ($registered) {
    $registered
} elseif ($env:GEMINI_BRIDGE_STATE_DIR) {
    $env:GEMINI_BRIDGE_STATE_DIR
} else {
    Join-Path $env:LOCALAPPDATA 'GeminiBridge'
}

$env:GEMINI_BRIDGE_STATE_DIR = $baseDir
$env:GEMINI_BRIDGE_CHECKPOINT_DIR = Join-Path $baseDir 'checkpoints'
$env:GEMINI_BRIDGE_MEMORY_DIR = Join-Path $baseDir 'memory'

$machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$npmBin = Join-Path $env:APPDATA 'npm'
$bridgeBin = Join-Path $baseDir 'install\bin'
$tsDefaultBin = Join-Path $env:ProgramFiles 'Tailscale'
$env:Path = "$bridgeBin;$tsDefaultBin;$npmBin;$env:Path;$machinePath;$userPath"
$env:PYTHONUNBUFFERED = '1'

# 类 Antigravity 同轮顺滑审批：点击「允许一次」后 15 秒内自动同轮继续（留足安全余量防网页端 60 秒超时）
$env:GEMINI_BRIDGE_APPROVAL_WAIT_SECONDS = '15'
# 关闭繁琐的「会话编号：GB-...」注入，使用清爽的全局权限模式（也可在界面设置里随时切换）
$env:GEMINI_BRIDGE_DISABLE_SESSION_TICKETS = '1'
# 如本机也安装了 OpenAI Codex CLI 并希望点名调用，可取消下行注释：
# $env:GEMINI_BRIDGE_ENABLE_CODEX = '1'

# 自动复用本机已安装的 Chrome / Edge 作为无头预览浏览器（零额外 C 盘占用）
if (-not $env:GEMINI_BRIDGE_WEB_BROWSER_BIN) {
    foreach ($cand in @(
        'C:\Program Files\Google\Chrome\Application\chrome.exe',
        'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
        (Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'),
        'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
        'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
    )) {
        if ($cand -and (Test-Path $cand)) {
            $env:GEMINI_BRIDGE_WEB_BROWSER_BIN = $cand
            break
        }
    }
}

$port = 47645
$bridgeExe = Join-Path $bridgeBin 'gemini-bridge.exe'
if (-not (Test-Path -LiteralPath $bridgeExe -PathType Leaf)) {
    Write-Host '[错误] 尚未检测到已安装的 gemini-bridge，请先双击「一键安装（首次运行）.bat」！' -ForegroundColor Red
    Read-Host '按回车键关闭窗口'
    exit 1
}

Write-Host '======================================================' -ForegroundColor Cyan
Write-Host '    Gemini Bridge 本机服务（Antigravity 增强版）     ' -ForegroundColor Cyan
Write-Host '======================================================' -ForegroundColor Cyan
Write-Host "  数据与缓存目录：$baseDir" -ForegroundColor DarkGray
Write-Host ''

# 检查是否已有实例正在运行或端口已被占用
try {
    $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    if ($listeners.Port -contains $port) {
        Write-Host "[提示] 端口 $port 已被占用，请检查是否已启动 Bridge 或有其他程序监听。" -ForegroundColor Yellow
        Read-Host '按回车键关闭本窗口'
        exit 1
    }
} catch {
    Write-Warning "无法检查监听端口，将由服务启动时确认：$_"
}

function Find-TailscaleExe {
    $cmd = Get-Command tailscale.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($cmd) { return $cmd.Source }
    foreach ($folder in @($env:ProgramW6432, [Environment]::GetEnvironmentVariable('ProgramFiles(x86)'))) {
        if ($folder) {
            $candidate = Join-Path $folder 'Tailscale\tailscale.exe'
            if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
        }
    }
    return $null
}

function Resolve-TailscaleState([string]$TsExe) {
    $res = [pscustomobject]@{
        Installed = [bool]$TsExe
        BackendState = '无法读取状态，请检查 Tailscale 服务'
        Origin = $null
    }
    if (-not $TsExe) { return $res }
    $raw = & $TsExe status --json 2>&1
    $statusExit = $LASTEXITCODE
    $json = ($raw | Where-Object { $_ -is [string] }) -join [Environment]::NewLine
    $raw | Where-Object { $_ -isnot [string] } | ForEach-Object { Write-Warning "$_" }
    try {
        $ts = $json | ConvertFrom-Json -ErrorAction Stop
        if ($ts.BackendState) { $res.BackendState = [string]$ts.BackendState }
        if ($statusExit -ne 0) {
            $res.BackendState += " (status 退出码 $statusExit)"
        } elseif ($ts.BackendState -eq 'Running') {
            $dns = ([string]$ts.Self.DNSName).TrimEnd('.')
            if ($ts.CurrentTailnet.MagicDNSEnabled -eq $false -or $dns -notmatch '^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net$') {
                $res.BackendState = '请检查 MagicDNS 与设备域名'
            } else {
                $res.Origin = "https://$dns"
            }
        }
    } catch { Write-Warning "tailscale status 未返回有效 JSON（退出码 $statusExit）" }
    return $res
}

# 优先自动检测本机 Tailscale 固定域名（永久域名，重启不变）
$tailscaleExe = if (-not $env:GEMINI_BRIDGE_ORIGIN) { Find-TailscaleExe }
$tsState = Resolve-TailscaleState $tailscaleExe
$tailscaleOrigin = $tsState.Origin

# 如果已安装 Tailscale 但尚未登录/启动，明确提醒并允许原地登录重试（避免误报未安装）
if (-not $env:GEMINI_BRIDGE_ORIGIN -and $tsState.Installed -and -not $tailscaleOrigin) {
    while (-not $tailscaleOrigin) {
        Write-Host "[提示] 检测到本机已安装 Tailscale，但尚未连接就绪（当前状态：$($tsState.BackendState)）。" -ForegroundColor Yellow
        Write-Host '  - 请从托盘登录并连接 Tailscale；已连接时请检查管理台 MagicDNS 与 HTTPS。' -ForegroundColor White
        $cfFallback = Get-Command cloudflared -ErrorAction SilentlyContinue
        $prompt = if ($cfFallback) {
            '检查完成后按回车重试（输入 c 回车改用 Cloudflare 临时隧道）'
        } else {
            '检查完成后按回车重试（输入 q 回车退出）'
        }
        $choice = (Read-Host $prompt).Trim().ToLowerInvariant()
        if ($choice -eq 'c' -and $cfFallback) { break }
        if ($choice -eq 'q') { exit 0 }
        $tsState = Resolve-TailscaleState $tailscaleExe
        $tailscaleOrigin = $tsState.Origin
    }
}

# 支持用户通过环境变量手动指定固定反代域名
if ($env:GEMINI_BRIDGE_ORIGIN) {
    $tailscaleOrigin = $env:GEMINI_BRIDGE_ORIGIN.TrimEnd('/')
}

if ($tailscaleOrigin) {
    $mcpUrl = "$tailscaleOrigin/mcp"
    if (-not $env:GEMINI_BRIDGE_ORIGIN -and $tailscaleOrigin -match '\.ts\.net$' -and $tailscaleExe) {
        while ($true) {
            Write-Host "[1/2] 检测到本机 Tailscale，正在确认 Funnel 转发 (443 -> 127.0.0.1:$port)..." -ForegroundColor Cyan
            # 首次授权时 CLI 可能等待网页确认，必须边读边显示两个输出流。
            $needsAuth = $false
            $privateOnly = $false
            & $tailscaleExe funnel --bg $port 2>&1 | ForEach-Object {
                $line = "$_"
                Write-Host $line
                if ($line -match 'https?://login\.tailscale\.com/|not\s+enabled|enable\s+funnel|access\s+denied|forbidden|^\s*(error|failed)\b') {
                    $needsAuth = $true
                }
                if ($line -match 'Available within your tailnet') { $privateOnly = $true }
                if ($line -match 'Available on the internet|Funnel started|Funnel is running') {
                    $privateOnly = $false
                    $needsAuth = $false
                }
            }
            $funnelExit = $LASTEXITCODE
            if ($funnelExit -eq 0 -and -not $needsAuth) {
                if ($privateOnly) { Write-Warning '只检测到 tailnet 内网提示，请检查公网 Funnel 是否启用。' }
                Write-Host '  Funnel 命令已完成，请确认上方地址可从公网访问。' -ForegroundColor Green
                break
            }
            Write-Host "[注意] 请检查 Funnel 授权、MagicDNS、HTTPS 和 ACL（退出码 $funnelExit）。" -ForegroundColor Yellow
            $nextStep = (Read-Host '请先打开上方链接启用 Funnel（或检查 Tailscale 管理台 DNS/HTTPS 与 ACL），完成后按回车重试；输入 s 回车跳过').Trim().ToLowerInvariant()
            if ($nextStep -eq 's') {
                Write-Host '[警告] 已跳过 Funnel 校验，公网回调可能无法到达本机！' -ForegroundColor Yellow
                break
            }
        }
    }
    try { Set-Clipboard -Value $mcpUrl -ErrorAction Stop; Write-Host '已复制 MCP 地址。' }
    catch { Write-Warning '剪贴板不可用，请手动复制下面的地址。' }
    Write-Host "[2/2] 正在启动本机 MCP 服务（永久固定域名模式）..." -ForegroundColor Cyan
    Write-Host ''
    Write-Host '======================================================' -ForegroundColor Green
    Write-Host '  MCP 地址（请等待下方服务实际启动完成后再配对）：' -ForegroundColor Green
    Write-Host "  $mcpUrl" -ForegroundColor White
    Write-Host '======================================================' -ForegroundColor Green
    Write-Host '  - 首次配对后，以后重启电脑再双击本图标即可直接用' -ForegroundColor Gray
    Write-Host '  - 使用期间请保持本窗口开启；不用时按 Ctrl+C 或点 × 关闭' -ForegroundColor Gray
    Write-Host '======================================================' -ForegroundColor Green
    Write-Host ''
    Write-Host '  网页出现配对码后，双击「配对与修复.bat」，选择 1。' -ForegroundColor Cyan
    & $bridgeExe serve --origin $tailscaleOrigin --port $port
} elseif (Get-Command cloudflared -ErrorAction SilentlyContinue) {
    Write-Host '[模式] 启用 Cloudflare 免费公网隧道...' -ForegroundColor Cyan
    Write-Host '  - 启动后会打印一个 https://xxxx.trycloudflare.com/mcp 地址，复制到 Gemini 即可配对' -ForegroundColor Gray
    Write-Host '  - 想要重启后地址永不变，推荐安装 Tailscale 并开启 Funnel（完全免费）' -ForegroundColor Gray
    Write-Host ''
    Write-Host '  网页出现配对码后，双击「配对与修复.bat」，选择 1。' -ForegroundColor Cyan
    & $bridgeExe tunnel
} else {
    Write-Host '[提示] 未检测到 Tailscale 或 cloudflared 公网隧道工具！' -ForegroundColor Yellow
    Write-Host ''
    Write-Host '二选一装一个即可（推荐方案 1，地址永久固定）：' -ForegroundColor White
    Write-Host '  方案 1（推荐·永久域名）：安装 Tailscale -> https://tailscale.com/download' -ForegroundColor Green
    Write-Host '  方案 2（零注册·临时域名）：管理员/普通终端运行 winget install Cloudflare.cloudflared' -ForegroundColor Cyan
    Write-Host ''
    Write-Host '装完后重新双击本启动脚本即可自动识别并启动！' -ForegroundColor White
}

Write-Host ''
Read-Host '服务已停止，按回车键关闭窗口'
