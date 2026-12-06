@echo off
rem Double-click to start the Bidholi Twin. Keep this window open while you use it.
rem   start.cmd --lan   also lets phones on the same Wi-Fi open it
title Bidholi Twin
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo   Node.js is not installed, or not on PATH. Install the LTS version from https://nodejs.org
  echo   then double-click start.cmd again.
  echo.
  pause
  exit /b 1
)
node serve.mjs --open %*
if errorlevel 1 pause
