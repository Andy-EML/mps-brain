@echo off
title MPS Brain
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-mps.ps1" %*
pause
