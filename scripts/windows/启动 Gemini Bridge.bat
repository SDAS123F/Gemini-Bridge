@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title Gemini Bridge（Antigravity 增强版）
if exist "%~dp0scripts\start-bridge.ps1" (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-bridge.ps1"
) else if exist "%~dp0start-bridge.ps1" (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-bridge.ps1"
) else (
    powershell -NoProfile -ExecutionPolicy Bypass -Command "$dir = [Environment]::GetEnvironmentVariable('GEMINI_BRIDGE_STATE_DIR','User'); if (!$dir) { $dir = $env:GEMINI_BRIDGE_STATE_DIR }; if (!$dir) { $dir = Join-Path $env:LOCALAPPDATA 'GeminiBridge' }; $script = Join-Path $dir 'start-bridge.ps1'; if (Test-Path -LiteralPath $script) { & $script; exit } else { exit 2 }"
    if not errorlevel 2 goto :eof
    echo [错误] 未找到 start-bridge.ps1，请先双击「一键安装（首次运行）.bat」！
    pause
)
