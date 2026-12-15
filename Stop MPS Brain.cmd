@echo off
title Stop MPS Brain
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\mps.ps1" stop
pause
