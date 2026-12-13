$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$parent = Split-Path $PSScriptRoot -Parent
$pkgRoot = if (Test-Path -LiteralPath (Join-Path $parent 'source\backend')) { $parent } else { Split-Path $parent -Parent }
$defaultBaseDir = Join-Path $env:LOCALAPPDATA 'GeminiBridge'
$previous = [Environment]::GetEnvironmentVariable('GEMINI_BRIDGE_STATE_DIR', 'User')

function Resolve-InstallRoot([string]$Value) {
    $path = [Environment]::ExpandEnvironmentVariables($Value.Trim().Trim('"')).Replace('/', '\')
    if ($path -match '^[a-z]:\\*$') { $path = $path.Substring(0,2) + '\GeminiBridge' }
    if ($path -notmatch '^[a-z]:\\' -or $path.Substring(2) -match '[<>:"|?*%;\x00-\x1f]') {
        throw '请使用本地绝对路径，如 D:\GeminiBridge。请检查环境变量和非法字符。'
    }
    foreach ($part in $path.Substring(3).Split('\')) {
        if ($part -match '[. ]$|^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)') {
            throw "无效目录名：$part"
        }
    }
    return [IO.Path]::GetFullPath($path).TrimEnd('\')
}

Write-Host '==============================================================' -ForegroundColor Cyan
Write-Host '   Gemini Bridge（Antigravity 全机增强版）一键安装器          ' -ForegroundColor Cyan
Write-Host '==============================================================' -ForegroundColor Cyan
Write-Host ''
Write-Host '  请选择专用安装目录。更换目录不会迁移旧数据。' -ForegroundColor Gray
Write-Host "  默认安装位置：$defaultBaseDir" -ForegroundColor Gray
Write-Host '  提示：如不想放在 C 盘，可直接输入其他盘路径（如 D:\GeminiBridge）。' -ForegroundColor Gray
Write-Host ''
$customDir = (Read-Host "请输入安装根目录（直接回车使用默认 $defaultBaseDir）").Trim().Trim('"')
if (-not $customDir) { $customDir = $defaultBaseDir }
$baseDir = Resolve-InstallRoot $customDir

$installDir = Join-Path $baseDir 'install'
$venvDir = Join-Path $installDir 'venv'
$venvPy = Join-Path $venvDir 'Scripts\python.exe'
$bridgeSrc = Join-Path $baseDir 'source\Gemini-Bridge-Antigravity'
$extDest = Join-Path $baseDir 'extension-chromium'
$checkpointsDir = Join-Path $baseDir 'checkpoints'
$memoryDir = Join-Path $baseDir 'memory'
$defaultWs = Join-Path $baseDir 'workspace'

# 让本安装进程及后续命令（init / install-host）立即使用统一的集中目录，且不向 C 盘写 pip 缓存
$env:GEMINI_BRIDGE_STATE_DIR = $baseDir
$env:GEMINI_BRIDGE_CHECKPOINT_DIR = $checkpointsDir
$env:GEMINI_BRIDGE_MEMORY_DIR = $memoryDir
$env:PIP_NO_CACHE_DIR = '1'
$env:PYTHONIOENCODING = 'utf-8'

function Find-Python311Plus {
    if (Get-Command py -ErrorAction SilentlyContinue) {
        foreach ($ver in @('-3.12', '-3.13', '-3.11', '-3')) {
            try {
                $out = & py $ver -c "import sys; print(sys.executable); print(sys.version_info.major, sys.version_info.minor)" 2>$null
                if ($out -and $out.Count -ge 2) {
                    $exe = $out[0].Trim()
                    $parts = $out[1].Trim() -split '\s+'
                    if ([int]$parts[0] -eq 3 -and [int]$parts[1] -ge 11 -and (Test-Path -LiteralPath $exe)) {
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
                    if ([int]$parts[0] -eq 3 -and [int]$parts[1] -ge 11 -and (Test-Path -LiteralPath $exe)) {
                        return $exe
                    }
                }
            } catch {}
        }
    }
    return $null
}

function Pip-Install-Smart([string]$PyExe, [string[]]$PipArgs) {
    # 关闭 pip 本地缓存避免占用 C 盘空间；优先走阿里云镜像（国内快），失败自动回退官方 PyPI
    & $PyExe -m pip install --no-cache-dir -i https://mirrors.aliyun.com/pypi/simple/ --trusted-host mirrors.aliyun.com --default-timeout 90 @PipArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Host '[提示] 镜像源重试失败，自动切换官方 PyPI 源...' -ForegroundColor Yellow
        & $PyExe -m pip install --no-cache-dir -i https://pypi.org/simple --default-timeout 120 @PipArgs
        if ($LASTEXITCODE -ne 0) {
            throw "pip install 失败：$($PipArgs -join ' ')"
        }
    }
}

Write-Host ''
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

Write-Host '[2/6] 复制增强版源码与预构建 Chromium 扩展到安装目录...' -ForegroundColor Cyan
$srcDir = if (Test-Path -LiteralPath (Join-Path $pkgRoot 'source\backend')) { Join-Path $pkgRoot 'source' } else { $pkgRoot }
$extSrc = if ($srcDir -eq $pkgRoot) { Join-Path $pkgRoot 'dist\chromium' } else { Join-Path $pkgRoot 'extension-chromium' }
if (-not (Test-Path -LiteralPath (Join-Path $extSrc 'manifest.json'))) {
    throw '请先运行 node extension/build.mjs --target=chromium 构建扩展，或下载完整整合包。'
}
foreach ($part in 'backend','plugins\machine','plugins\web') {
    if (-not (Test-Path -LiteralPath (Join-Path $srcDir "$part\pyproject.toml"))) { throw "缺少源码：$part" }
}
# 防止在复制源目录内部创建安装目录并递归复制自身。
foreach ($inputDir in @($extSrc, (Join-Path $srcDir 'backend'), (Join-Path $srcDir 'plugins'), (Join-Path $srcDir 'extension'))) {
    if (($baseDir + '\').StartsWith($inputDir + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw '安装目录不能位于待复制的源码或扩展目录内。'
    }
}
if ((Test-Path -LiteralPath $baseDir) -and (Get-ChildItem -LiteralPath $baseDir -Force | Select-Object -First 1) -and
    -not (Test-Path -LiteralPath (Join-Path $baseDir '.bridge-installing') -PathType Leaf) -and
    -not (Test-Path -LiteralPath (Join-Path $venvDir 'pyvenv.cfg'))) {
    throw '请使用空目录或已有的 Gemini Bridge 安装目录，避免覆盖其他文件。'
}
[IO.Directory]::CreateDirectory($baseDir) | Out-Null
$marker = Join-Path $baseDir '.bridge-installing'
[IO.File]::WriteAllText($marker,'Gemini Bridge setup')
foreach ($dir in $checkpointsDir,$memoryDir,$bridgeSrc,$extDest) {
    [IO.Directory]::CreateDirectory($dir) | Out-Null
}
$tempDir = Join-Path $baseDir 'temp'
[IO.Directory]::CreateDirectory($tempDir) | Out-Null
$env:TEMP = $tempDir
$env:TMP = $tempDir
Write-Host "  临时安装文件：$tempDir"
# 覆盖包内文件，不递归删除用户选择的目录。
foreach ($part in 'backend','plugins\machine','plugins\web','extension\src') {
    $from = Join-Path $srcDir $part
    if (Test-Path -LiteralPath $from) {
        $target = Split-Path (Join-Path $bridgeSrc $part) -Parent
        [IO.Directory]::CreateDirectory($target) | Out-Null
        Copy-Item -LiteralPath $from -Destination $target -Recurse -Force
    }
}
Get-ChildItem -LiteralPath $extSrc -Force | Copy-Item -Destination $extDest -Recurse -Force
Write-Host "  扩展固定目录（请在浏览器加载这个路径）：$extDest" -ForegroundColor Green

Write-Host '[3/6] 创建独立 Python 虚拟环境并安装核心与增强插件（无额外缓存）...' -ForegroundColor Cyan
if (!(Test-Path -LiteralPath $venvPy) -or !(Test-Path -LiteralPath (Join-Path $venvDir 'Scripts\pip.exe'))) {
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
[IO.Directory]::CreateDirectory($cliDir) | Out-Null
Copy-Item -Force -LiteralPath $bridgeVenvExe -Destination (Join-Path $cliDir 'gemini-bridge.exe')

Write-Host '[4/6] 初始化默认工作区...' -ForegroundColor Cyan
$bridgeBin = Join-Path $cliDir 'gemini-bridge.exe'
& $bridgeBin init | Out-Null
if ($LASTEXITCODE -ne 0) { throw '初始化失败' }
[IO.Directory]::CreateDirectory($defaultWs) | Out-Null
$registry = Get-Content -LiteralPath (Join-Path $baseDir 'projects.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($defaultWs -notin @($registry.projects.PSObject.Properties | ForEach-Object { $_.Value.root })) {
    & $bridgeBin add $defaultWs
    if ($LASTEXITCODE -ne 0) { throw '工作区注册失败，请检查已有项目名称或路径冲突。' }
}

Write-Host '[5/6] 绑定浏览器扩展（Native Messaging）...' -ForegroundColor Cyan
Write-Host ''
Write-Host '  请现在打开 Chrome 或 Edge 地址栏输入：chrome://extensions （Edge 为 edge://extensions）' -ForegroundColor Yellow
Write-Host '  1. 开启右上角「开发者模式」' -ForegroundColor White
Write-Host '  2. 点「加载已解压的扩展程序」，选择下面这个固定目录（已自动复制到剪贴板）：' -ForegroundColor White
Write-Host "     $extDest" -ForegroundColor Green
Write-Host '  3. 复制扩展卡片上显示的 32 位「ID」粘贴到下方并回车（输入 S 可稍后手动绑定）：' -ForegroundColor White
try { Set-Clipboard -Value $extDest } catch {}
Write-Host ''
while ($true) {
    $extId = (Read-Host '粘贴扩展 ID（32 位 a-p 小写字母），输入 S 明确跳过绑定').Trim()
    if ($extId -eq 's') {
        Write-Warning 'Chrome / Edge 尚未绑定。请稍后双击「配对与修复.bat」选择 2。'
        break
    }
    if ($extId -cnotmatch '^[a-p]{32}$') {
        Write-Warning 'ID 不正确，请从扩展详情页重新复制，不要输入配对码。'
        continue
    }
    & $bridgeBin install-host --chrome-id $extId
    if ($LASTEXITCODE -ne 0) { throw 'Native Host 注册失败' }
    Write-Host '已完成本机扩展注册，请刷新 Gemini 页面。' -ForegroundColor Green
    break
}

Write-Host '[6/6] 生成启动脚本与桌面快捷方式...' -ForegroundColor Cyan
Copy-Item -Force -LiteralPath (Join-Path $PSScriptRoot 'start-bridge.ps1') -Destination (Join-Path $baseDir 'start-bridge.ps1')
Copy-Item -Force -LiteralPath (Join-Path $PSScriptRoot '配对与修复.ps1') -Destination (Join-Path $baseDir '配对与修复.ps1')
$desktop = [Environment]::GetFolderPath('Desktop')
function New-BridgeLauncher([string]$Name,[string]$Script) {
    $local = Join-Path $baseDir $Name
    $lines = @('@echo off','setlocal DisableDelayedExpansion','chcp 65001 >nul',
        ('powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $baseDir $Script) + '"'))
    if ($Script -eq '配对与修复.ps1') { $lines += 'pause' } else { $lines += 'if errorlevel 1 pause' }
    [IO.File]::WriteAllLines($local, [string[]]$lines, (New-Object Text.UTF8Encoding($false)))
    try {
        $dest = Join-Path $desktop $Name
        Copy-Item -LiteralPath $local -Destination $dest -Force
        return $dest
    } catch {
        Write-Warning "无法写入桌面，请使用安装目录中的入口：$local"
        return $local
    }
}
$desktopBat = New-BridgeLauncher '启动 Gemini Bridge.bat' 'start-bridge.ps1'
$pairBat = New-BridgeLauncher '配对与修复.bat' '配对与修复.ps1'

Write-Host ''
Write-Host '==============================================================' -ForegroundColor Green
& $venvPy -c "
import importlib.metadata as md
for p in sorted(md.entry_points(group='gemini_bridge.plugins'), key=lambda x: x.name):
    pl = p.load()
    print(f'   - {p.name:12s} | {pl.name} ({pl.risk})')
"
Write-Host ''
if ($LASTEXITCODE -ne 0) { throw '插件加载失败' }
# 保留 PATH 中未展开的变量，清理默认位置及上次安装的 CLI。
$oldBins = @($cliDir, (Join-Path $defaultBaseDir 'install\bin'))
if ($previous) { $oldBins += $previous.TrimEnd('\') + '\install\bin' }
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
    $rawPath = $key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $other = $rawPath -split ';' | Where-Object {
        $_ -and [Environment]::ExpandEnvironmentVariables($_.Trim().Trim('"')).TrimEnd('\') -notin $oldBins
    }
    $key.SetValue('Path', (@($cliDir) + @($other) -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
} finally { $key.Dispose() }
foreach ($name in 'GEMINI_BRIDGE_STATE_DIR','GEMINI_BRIDGE_CHECKPOINT_DIR','GEMINI_BRIDGE_MEMORY_DIR') {
    [Environment]::SetEnvironmentVariable($name, [Environment]::GetEnvironmentVariable($name), 'User')
}
[IO.File]::Delete($marker)
Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
if ($extId -eq 's') { Write-Warning '程序安装完成，Chrome / Edge 尚未绑定，请使用配对与修复选项 2。' }
else { Write-Host '安装完成，请重新打开浏览器。' -ForegroundColor Green }
Write-Host '  [目录总览]' -ForegroundColor Cyan
Write-Host "   - 主目录与数据库 : $baseDir" -ForegroundColor White
Write-Host "   - 程序与虚拟环境 : $installDir" -ForegroundColor White
Write-Host "   - 源码目录       : $bridgeSrc" -ForegroundColor White
Write-Host "   - 浏览器扩展路径 : $extDest" -ForegroundColor White
Write-Host "   - 记忆库与检查点 : $memoryDir  |  $checkpointsDir" -ForegroundColor White
Write-Host "   - 默认工作区     : $defaultWs" -ForegroundColor White
Write-Host "   - 服务启动入口   : $desktopBat" -ForegroundColor White
Write-Host ''
Write-Host "   - 配对与修复入口 : $pairBat"
Write-Host '  下一步：双击「启动 Gemini Bridge.bat」，出现网页配对码后双击「配对与修复.bat」，详见「使用说明（先看我）.md」' -ForegroundColor Cyan
Write-Host '==============================================================' -ForegroundColor Green
