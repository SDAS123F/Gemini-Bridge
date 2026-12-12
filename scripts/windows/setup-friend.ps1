$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$pkgRoot = if (Test-Path (Join-Path (Split-Path $PSScriptRoot -Parent) 'source')) { Split-Path $PSScriptRoot -Parent } else { Split-Path (Split-Path $PSScriptRoot -Parent) -Parent }
$baseDir = Join-Path $env:LOCALAPPDATA 'GeminiBridge'
$installDir = Join-Path $baseDir 'install'
$venvDir = Join-Path $installDir 'venv'
$venvPy = Join-Path $venvDir 'Scripts\python.exe'
$bridgeSrc = Join-Path $baseDir 'source\Gemini-Bridge-Antigravity'
$extDest = Join-Path $baseDir 'extension-chromium'

Write-Host '==============================================================' -ForegroundColor Cyan
Write-Host '   Gemini Bridge（Antigravity 全机增强版 v0.1.6）一键安装器   ' -ForegroundColor Cyan
Write-Host '==============================================================' -ForegroundColor Cyan
Write-Host ''

function Find-Python311Plus {
    $candidates = @()
    if (Get-Command py -ErrorAction SilentlyContinue) {
        foreach ($ver in @('-3.12', '-3.13', '-3.11', '-3')) {
            try {
                $out = & py $ver -c "import sys; print(sys.executable); print(sys.version_info.major, sys.version_info.minor)" 2>$null
                if ($out -and $out.Count -ge 2) {
                    $exe = $out[0].Trim()
                    $parts = $out[1].Trim() -split '\s+'
                    if ([int]$parts[0] -eq 3 -and [int]$parts[1] -ge 11 -and (Test-Path $exe)) {
                        return $exe
                    }
                }
            } catch {}
        }
    }
    foreach ($cmd in @('python', 'python3')) {
        $c = Get-Command $cmd -ErrorAction SilentlyContinue
        if ($c) {
            try {
                $out = & $c.Source -c "import sys; print(sys.executable); print(sys.version_info.major, sys.version_info.minor)" 2>$null
                if ($out -and $out.Count -ge 2) {
                    $exe = $out[0].Trim()
                    $parts = $out[1].Trim() -split '\s+'
                    if ([int]$parts[0] -eq 3 -and [int]$parts[1] -ge 11 -and (Test-Path $exe)) {
                        return $exe
                    }
                }
            } catch {}
        }
    }
    return $null
}

function Pip-Install-Smart([string]$PyExe, [string[]]$PipArgs) {
    # 优先走阿里云镜像（国内快），失败自动回退官方 PyPI
    & $PyExe -m pip install -i https://mirrors.aliyun.com/pypi/simple/ --trusted-host mirrors.aliyun.com --default-timeout 90 @PipArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Host '[提示] 镜像源重试失败，自动切换官方 PyPI 源...' -ForegroundColor Yellow
        & $PyExe -m pip install -i https://pypi.org/simple --default-timeout 120 @PipArgs
        if ($LASTEXITCODE -ne 0) {
            throw "pip install 失败：$($PipArgs -join ' ')"
        }
    }
}

Write-Host '[1/6] 检测 Python 3.11+ 环境...' -ForegroundColor Cyan
$pyHost = Find-Python311Plus
if (-not $pyHost) {
    Write-Host '[错误] 未找到 Python 3.11 或更高版本！' -ForegroundColor Red
    Write-Host '请先安装 Python 3.12（安装时务必勾选 Add python.exe to PATH）：' -ForegroundColor Yellow
    Write-Host '  https://www.python.org/downloads/windows/' -ForegroundColor White
    Write-Host '或终端运行：winget install Python.Python.3.12' -ForegroundColor White
    exit 1
}
Write-Host "  已找到：$pyHost" -ForegroundColor Green

Write-Host '[2/6] 复制增强版源码与预构建 Chromium 扩展到本机固定目录...' -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $baseDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $baseDir 'source') | Out-Null
if (Test-Path $bridgeSrc) { Remove-Item -Recurse -Force $bridgeSrc }
$srcDir = if (Test-Path (Join-Path $pkgRoot 'source')) { Join-Path $pkgRoot 'source' } else { $pkgRoot }; Copy-Item -Recurse -Force (Join-Path $srcDir 'backend') (Join-Path $bridgeSrc 'backend'); New-Item -ItemType Directory -Force -Path (Join-Path $bridgeSrc 'plugins') | Out-Null; Copy-Item -Recurse -Force (Join-Path $srcDir 'plugins\machine') (Join-Path $bridgeSrc 'plugins\machine'); Copy-Item -Recurse -Force (Join-Path $srcDir 'plugins\web') (Join-Path $bridgeSrc 'plugins\web'); if (Test-Path (Join-Path $srcDir 'extension\src')) { New-Item -ItemType Directory -Force -Path (Join-Path $bridgeSrc 'extension') | Out-Null; Copy-Item -Recurse -Force (Join-Path $srcDir 'extension\src') (Join-Path $bridgeSrc 'extension\src') }

if (Test-Path $extDest) {
    Get-ChildItem -Path $extDest -Force | Remove-Item -Recurse -Force
} else {
    New-Item -ItemType Directory -Force -Path $extDest | Out-Null
}
$extSrc = if (Test-Path (Join-Path $pkgRoot 'extension-chromium')) { Join-Path $pkgRoot 'extension-chromium' } else { Join-Path $pkgRoot 'dist\chromium' }; if (-not (Test-Path $extSrc)) { throw '请先运行 node extension/build.mjs --target=chromium 构建扩展，或直接下载 Releases 中的整合压缩包' }; Copy-Item -Recurse -Force (Join-Path $extSrc '*') $extDest
Write-Host "  扩展固定目录（请在浏览器加载这个路径）：$extDest" -ForegroundColor Green

Write-Host '[3/6] 创建独立 Python 虚拟环境并安装核心与 3 大增强插件...' -ForegroundColor Cyan
if (-not (Test-Path $venvPy)) {
    & $pyHost -m venv $venvDir
    if ($LASTEXITCODE -ne 0) { throw '创建虚拟环境失败' }
}
Pip-Install-Smart $venvPy @('setuptools>=69', 'wheel')
Pip-Install-Smart $venvPy @('--no-build-isolation', '-e', (Join-Path $bridgeSrc 'backend'))
Pip-Install-Smart $venvPy @('--no-build-isolation', '-e', (Join-Path $bridgeSrc 'plugins\machine'))
Pip-Install-Smart $venvPy @('--no-build-isolation', '-e', (Join-Path $bridgeSrc 'plugins\web'))

# 同步 CLI 到 install/bin 并加入用户 PATH
$bridgeVenvExe = Join-Path $venvDir 'Scripts\gemini-bridge.exe'
$cliDir = Join-Path $installDir 'bin'
New-Item -ItemType Directory -Force -Path $cliDir | Out-Null
Copy-Item -Force $bridgeVenvExe (Join-Path $cliDir 'gemini-bridge.exe')
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($cliDir -notin ($userPath -split ';')) {
    [Environment]::SetEnvironmentVariable('Path', (($userPath, $cliDir | Where-Object { $_ }) -join ';'), 'User')
}

Write-Host '[4/6] 初始化默认工作区...' -ForegroundColor Cyan
$bridgeBin = Join-Path $cliDir 'gemini-bridge.exe'
& $bridgeBin init | Out-Null
$defaultWs = Join-Path $env:USERPROFILE 'gemini-bridge-workspace'
New-Item -ItemType Directory -Force -Path $defaultWs | Out-Null
try { & $bridgeBin add $defaultWs 2>$null | Out-Null } catch {}

Write-Host '[5/6] 绑定浏览器扩展（Native Messaging）...' -ForegroundColor Cyan
Write-Host ''
Write-Host '  请现在打开 Chrome 或 Edge 地址栏输入：chrome://extensions （Edge 为 edge://extensions）' -ForegroundColor Yellow
Write-Host '  1. 开启右上角「开发者模式」' -ForegroundColor White
Write-Host '  2. 点「加载已解压的扩展程序」，选择下面这个固定目录（已自动复制到剪贴板）：' -ForegroundColor White
Write-Host "     $extDest" -ForegroundColor Green
Write-Host '  3. 复制扩展卡片上显示的 32 位「ID」粘贴到下方并回车（留空可稍后手动绑定）：' -ForegroundColor White
try { Set-Clipboard -Value $extDest } catch {}
Write-Host ''
$extId = (Read-Host '请粘贴浏览器扩展 ID（32位小写字母）').Trim()
if ($extId) {
    & $bridgeBin install-host --chrome-id $extId
    Write-Host "  已成功注册 Chrome/Edge Native Host：$extId" -ForegroundColor Green
} else {
    & $bridgeBin install-host
    Write-Host '  已跳过 Chrome ID（后续随时可运行 gemini-bridge install-host --chrome-id <ID> 补绑）' -ForegroundColor Yellow
}

Write-Host '[6/6] 生成启动脚本与桌面快捷方式...' -ForegroundColor Cyan
Copy-Item -Force (Join-Path $PSScriptRoot 'start-bridge.ps1') (Join-Path $baseDir 'start-bridge.ps1')
$desktopBat = Join-Path ([Environment]::GetFolderPath('Desktop')) '启动 Gemini Bridge.bat'
$batSrc = if (Test-Path (Join-Path $PSScriptRoot '启动 Gemini Bridge.bat')) { Join-Path $PSScriptRoot '启动 Gemini Bridge.bat' } else { Join-Path $pkgRoot '启动 Gemini Bridge.bat' }; Copy-Item -Force $batSrc $desktopBat

Write-Host ''
Write-Host '==============================================================' -ForegroundColor Green
Write-Host '  全部安装完成！已校验挂载的增强插件：' -ForegroundColor Green
& $venvPy -c "
import importlib.metadata as md
for p in sorted(md.entry_points(group='gemini_bridge.plugins'), key=lambda x: x.name):
    pl = p.load()
    print(f'   - {p.name:12s} | {pl.name} ({pl.risk})')
"
Write-Host "  桌面快捷方式已创建：$desktopBat" -ForegroundColor White
Write-Host '  下一步：双击桌面的「启动 Gemini Bridge.bat」，详见「使用说明（先看我）.md」' -ForegroundColor Cyan
Write-Host '==============================================================' -ForegroundColor Green
