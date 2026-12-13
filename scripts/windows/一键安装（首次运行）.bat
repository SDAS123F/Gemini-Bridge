@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title Gemini Bridge（Antigravity 增强版）一键安装
if exist "%~dp0scripts\setup-friend.ps1" (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup-friend.ps1"
) else if exist "%~dp0setup-friend.ps1" (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-friend.ps1"
) else (
    echo [错误] 未找到安装脚本 setup-friend.ps1，请先完整解压整个压缩包后再双击运行！
)
pause
