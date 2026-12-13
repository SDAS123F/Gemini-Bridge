$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:PYTHONIOENCODING = 'utf-8'
$base = [Environment]::GetEnvironmentVariable('GEMINI_BRIDGE_STATE_DIR','User')
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'install\bin\gemini-bridge.exe')) { $base = $PSScriptRoot }
if (!$base) { $base = Join-Path $env:LOCALAPPDATA 'GeminiBridge' }
$env:GEMINI_BRIDGE_STATE_DIR = $base
$bridge = Join-Path $base 'install\bin\gemini-bridge.exe'
if (!(Test-Path -LiteralPath $bridge -PathType Leaf)) { throw '未找到程序，请先双击一键安装。' }
Write-Host "当前安装目录：$base"
Write-Host '1  确认刚刚在 Gemini 网页发起的配对（直接回车）'
Write-Host '2  重新绑定 Chrome / Edge 扩展 ID'
$choice = (Read-Host '请选择 1 或 2，输入 q 退出').Trim()
if ($choice -eq '2') {
    $ext = Join-Path $base 'extension-chromium'
    Write-Host "在 chrome://extensions 或 edge://extensions 打开开发者模式，加载此目录：$ext"
    Write-Host '重新绑定会替换原有 Chromium 扩展授权。只绑定你从上面目录加载的扩展。'
    $id = (Read-Host '粘贴扩展 ID（32 位 a-p 小写字母）').Trim()
    if ($id -cnotmatch '^[a-p]{32}$') { throw '扩展 ID 无效，未修改绑定。' }
    & $bridge install-host --chrome-id $id
    if ($LASTEXITCODE) { throw '绑定失败，请查看上方错误。' }
    Write-Host '绑定成功。重新加载该扩展并刷新 Gemini 页面。' -ForegroundColor Green
    exit 0
}
if ($choice -notin @('', '1')) { exit 0 }
if (!(Test-Path -LiteralPath (Join-Path $base 'runtime.json'))) { throw '请先启动 Gemini Bridge 并保持服务窗口开启。' }
Write-Host '仅限自己刚在 Gemini 发起的连接。请核对浏览器授权页的域名与启动窗口一致。' -ForegroundColor Yellow
Write-Host '请勿使用他人发来的配对码。请勿向任何人发送配对码。'
while ($true) {
    $code = (Read-Host '粘贴授权页 One-time request code 后的 48 位字符（不要粘贴网址或命令，输入 q 取消）').Trim()
    if ($code -eq 'q') { exit 0 }
    if ($code -cmatch '^[0-9a-f]{48}$') { break }
    Write-Warning '配对码格式错误（应为 48 位小写十六进制字符，与 32 位扩展 ID 不同），请重新复制粘贴。'
}
if ((Read-Host '确认这是你本人发起的连接并允许配对？输入 Y 确认，其他键取消').Trim() -ne 'y') { exit 0 }
& $bridge approve $code
if ($LASTEXITCODE) { throw '配对失败，请检查服务是否仍在运行，或回到 Gemini 重新发起配对。' }
Write-Host '已确认。请回浏览器等待页面刷新，点击 Continue to application 完成连接。' -ForegroundColor Green
