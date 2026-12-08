@echo off
chcp 65001 >nul
title Gemini Bridge（Antigravity 增强版）一键安装
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-friend.ps1"
pause
