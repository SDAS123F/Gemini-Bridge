@echo off
chcp 65001 >nul
title Gemini Bridge（Antigravity 增强版）
if exist "%LOCALAPPDATA%\GeminiBridge\start-bridge.ps1" (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%LOCALAPPDATA%\GeminiBridge\start-bridge.ps1"
) else (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-bridge.ps1"
)
