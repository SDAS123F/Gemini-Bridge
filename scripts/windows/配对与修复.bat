@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title Gemini Bridge 配对与修复
if exist "%~dp0scripts\配对与修复.ps1" (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\配对与修复.ps1"
) else if exist "%~dp0配对与修复.ps1" (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0配对与修复.ps1"
) else (
    echo [错误] 未找到配对脚本 配对与修复.ps1，请确认已完整解压后再运行。
)
pause
