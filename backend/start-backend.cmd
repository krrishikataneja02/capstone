@echo off
rem Starts the campus backend (FastAPI) on http://127.0.0.1:8000 for the 3D twin.
rem Everything heavy lives OUTSIDE OneDrive in %LOCALAPPDATA%\upes-twin:
rem   venv\              Python packages (~600 MB, would otherwise sync)
rem   twin.db            SQLite database (rewritten every minute by the simulator)
rem   seed-logins.txt    the demo accounts' password, written on first run
rem Uses MySQL instead if DATABASE_URL is set before running this.
setlocal
cd /d "%~dp0"
set "TWIN_HOME=%LOCALAPPDATA%\upes-twin"
set "PY=%TWIN_HOME%\venv\Scripts\python.exe"
if not exist "%TWIN_HOME%" mkdir "%TWIN_HOME%"

if not exist "%PY%" (
  echo First run: creating the Python environment in %TWIN_HOME%\venv ...
  py -3.12 -m venv "%TWIN_HOME%\venv" || python -m venv "%TWIN_HOME%\venv" || goto :fail
)
if not exist "%TWIN_HOME%\installed.flag" (
  echo Installing packages, this takes a few minutes once ...
  "%PY%" -m pip install --disable-pip-version-check -q -r requirements.txt || goto :fail
  echo ok> "%TWIN_HOME%\installed.flag"
)

if not defined DATABASE_URL set "DATABASE_URL=sqlite:///%TWIN_HOME:\=/%/twin.db"
if not defined SIMULATOR_ENABLED set "SIMULATOR_ENABLED=true"
if not defined SIMULATOR_INTERVAL_SECONDS set "SIMULATOR_INTERVAL_SECONDS=60"
set "SEED_LOGINS_FILE=%TWIN_HOME%\seed-logins.txt"
set "PYTHONDONTWRITEBYTECODE=1"

"%PY%" -m alembic upgrade head || goto :fail
"%PY%" -m scripts.seed || goto :fail
"%PY%" -m scripts.link_twin

echo.
echo   Campus backend running:  http://127.0.0.1:8000/docs
echo   The 3D twin reads it at:  http://localhost:3001  (start.cmd, separate window)
echo   Demo logins:              %SEED_LOGINS_FILE%
echo   Keep this window open. Closing it stops the backend.
echo.
"%PY%" -m uvicorn app.main:app --host 127.0.0.1 --port 8000
goto :eof

:fail
echo.
echo   The backend could not start. Read the error above.
pause
exit /b 1
