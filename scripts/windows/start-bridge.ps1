$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Host.UI.RawUI.WindowTitle = 'Gemini Bridge（Antigravity 增强版）'

$machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$npmBin = Join-Path $env:APPDATA 'npm'
$bridgeBin = Join-Path $env:LOCALAPPDATA 'GeminiBridge\install\bin'
$env:Path = "$bridgeBin;$npmBin;$machinePath;$userPath"
$env:PYTHONUNBUFFERED = '1'

# 类 Antigravity 同轮顺滑审批：点击「允许一次」后 15 秒内自动同轮继续（留足安全余量防网页端 60 秒超时）
$env:GEMINI_BRIDGE_APPROVAL_WAIT_SECONDS = '15'
# 关闭繁琐的「会话编号：GB-...」注入，使用清爽的全局权限模式（如需分聊天独立权限可删除此行）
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
if (-not (Test-Path $bridgeExe)) {
    $cmd = Get-Command gemini-bridge -ErrorAction SilentlyContinue
    if ($cmd) { $bridgeExe = $cmd.Source }
}
if (-not $bridgeExe -or -not (Test-Path $bridgeExe)) {
    Write-Host '[错误] 尚未检测到已安装的 gemini-bridge，请先双击「一键安装（首次运行）.bat」！' -ForegroundColor Red
    Read-Host '按回车键关闭窗口'
    exit 1
}

Write-Host '======================================================' -ForegroundColor Cyan
Write-Host '    Gemini Bridge 本机服务（Antigravity 增强版）     ' -ForegroundColor Cyan
Write-Host '======================================================' -ForegroundColor Cyan
Write-Host ''

# 检查是否已有实例正在运行
$existing = Get-Process -Name 'gemini-bridge' -ErrorAction SilentlyContinue
if ($existing) {
    Write-Host '[提示] Gemini Bridge 已在后台运行中！直接打开 https://gemini.google.com/app 即可使用。' -ForegroundColor Yellow
    Write-Host ''
    Read-Host '按回车键关闭本窗口'
    exit 0
}

# 优先自动检测本机 Tailscale 固定域名（永久域名，重启不变）
$tailscaleOrigin = $null
if (Get-Command tailscale -ErrorAction SilentlyContinue) {
    try {
        $tsJson = & tailscale status --json 2>$null | ConvertFrom-Json
        $dns = $tsJson.Self.DNSName
        if ($dns) {
            $dns = $dns.TrimEnd('.')
            if ($dns -match '\.ts\.net$') {
                $tailscaleOrigin = "https://$dns"
            }
        }
    } catch {}
}

# 也支持用户通过环境变量手动指定固定反代域名
if ($env:GEMINI_BRIDGE_ORIGIN) {
    $tailscaleOrigin = $env:GEMINI_BRIDGE_ORIGIN.TrimEnd('/')
}

if ($tailscaleOrigin) {
    $mcpUrl = "$tailscaleOrigin/mcp"
    if ($tailscaleOrigin -match '\.ts\.net$') {
        Write-Host "[1/2] 检测到本机 Tailscale，正在确认 Funnel 转发 (443 -> 127.0.0.1:$port)..." -ForegroundColor Cyan
        & tailscale funnel --bg $port 2>&1 | Out-Null
    }
    try { Set-Clipboard -Value $mcpUrl } catch {}
    Write-Host "[2/2] 正在启动本机 MCP 服务（永久固定域名模式）..." -ForegroundColor Cyan
    Write-Host ''
    Write-Host '======================================================' -ForegroundColor Green
    Write-Host '  [就绪] 你的永久固定 MCP 地址（已复制到剪贴板）：' -ForegroundColor Green
    Write-Host "  $mcpUrl" -ForegroundColor White
    Write-Host '======================================================' -ForegroundColor Green
    Write-Host '  - 首次配对后，以后重启电脑再双击本图标即可直接用' -ForegroundColor Gray
    Write-Host '  - 若提示 Tailscale Funnel 未开启，按其终端链接点一下启用即可' -ForegroundColor Gray
    Write-Host '  - 使用期间请保持本窗口开启；不用时按 Ctrl+C 或点 × 关闭' -ForegroundColor Gray
    Write-Host '======================================================' -ForegroundColor Green
    Write-Host ''
    & $bridgeExe serve --origin $tailscaleOrigin --port $port
} elseif (Get-Command cloudflared -ErrorAction SilentlyContinue) {
    Write-Host '[模式] 未检测到 Tailscale，自动启用 Cloudflare 免费公网隧道...' -ForegroundColor Cyan
    Write-Host '  - 启动后会打印一个 https://xxxx.trycloudflare.com/mcp 地址，复制到 Gemini 即可配对' -ForegroundColor Gray
    Write-Host '  - 想要重启后地址永不变，推荐安装 Tailscale 并开启 Funnel（完全免费）' -ForegroundColor Gray
    Write-Host ''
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
