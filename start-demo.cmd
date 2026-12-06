@echo off
rem Presentation launcher: starts the campus backend AND the 3D twin, then opens the browser.
rem Two windows open (backend, twin). Keep both open during the demo; close them afterwards.
title Bidholi Twin - demo
cd /d "%~dp0"

rem 1. backend (skipped if it is already running)
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8000/public/twin -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo Starting the campus backend ...
  start "Campus backend" /min cmd /c "backend\start-backend.cmd"
  powershell -NoProfile -Command "for ($i=0; $i -lt 90; $i++) { try { Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8000/public/twin -TimeoutSec 2 | Out-Null; exit 0 } catch { Start-Sleep 2 } }; exit 1"
  if errorlevel 1 echo   The backend did not answer yet. The 3D twin still works; live data appears once it is up.
) else (
  echo Campus backend already running.
)

rem 2. the 3D twin (opens the browser; reuses a twin that is already running)
start "Bidholi Twin" cmd /c "start.cmd"
echo.
echo   3D twin:    http://localhost:3001
echo   Dashboard:  http://localhost:3001/dashboard.html
echo   Demo password: %LOCALAPPDATA%\upes-twin\seed-logins.txt
echo.
timeout /t 8 >nul
