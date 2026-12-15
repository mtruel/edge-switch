@echo off
rem SPDX-License-Identifier: GPL-3.0-or-later
rem Copyright (C) 2026 Mathias Truel
rem Installs Edge Switch for the current user and starts it at every login.
rem Tries, in order: 1. uv   2. py (Python launcher)   3. python
setlocal
set "DEST=%LOCALAPPDATA%\edge-switch"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "PROGRAMS=%APPDATA%\Microsoft\Windows\Start Menu\Programs"
set "SCRIPT=%DEST%\edge_switch_windows.py"

rem ---------------------------------------------------------------- 1. uv
where uv >nul 2>&1 || goto :try_py
echo Using: uv
set "RUN=uv run"
set "UVW="
set "MIN="
for /f "delims=" %%i in ('where uvw 2^>nul') do if not defined UVW set "UVW=%%i"
if defined UVW goto :uv_ok
rem no uvw (windowless uv): use uv in a minimized window
for /f "delims=" %%i in ('where uv') do if not defined UVW set "UVW=%%i"
set "MIN=/min"
:uv_ok
set "LAUNCHER=start "" %MIN% "%UVW%" run"
goto :install

rem ---------------------------------------------------------------- 2. py
:try_py
py -c "import sys" >nul 2>&1 || goto :try_python
echo Using: py
set "PY=py"
goto :pip

rem ---------------------------------------------------------------- 3. python
:try_python
rem "python" may be the Microsoft Store placeholder: check that it really runs.
python -c "import sys" >nul 2>&1 || goto :no_python
echo Using: python
set "PY=python"
goto :pip

:pip
echo Installing hidapi...
%PY% -m pip install --user --upgrade hidapi || goto :error
set "RUN=%PY%"
set "PYW="
for /f "delims=" %%i in ('%PY% -c "import sys,os;print(os.path.join(os.path.dirname(sys.executable),'pythonw.exe'))"') do set "PYW=%%i"
if not exist "%PYW%" goto :no_pythonw
set "LAUNCHER=start "" "%PYW%""
goto :install

:no_pythonw
rem no pythonw: use Python in a minimized window
for /f "delims=" %%i in ('%PY% -c "import sys;print(sys.executable)"') do set "PYW=%%i"
set "LAUNCHER=start "" /min "%PYW%""
goto :install

rem ---------------------------------------------------------------- install
:install
if not exist "%DEST%" mkdir "%DEST%"
rem Files from older versions
del "%LOCALAPPDATA%\lift_switch.json" >nul 2>&1
del "%DEST%\reglages.cmd" >nul 2>&1
del "%PROGRAMS%\Edge Switch - Reglages.lnk" >nul 2>&1
copy /Y "%~dp0..\lift_switch.py" "%DEST%\" >nul || goto :error
copy /Y "%~dp0edge_switch_windows.py" "%DEST%\" >nul || goto :error

echo.
echo Testing the mouse (it must be connected to this computer):
%RUN% "%DEST%\lift_switch.py" --probe

rem Start at login, and a launcher for the settings window.
> "%STARTUP%\edge-switch.cmd" echo @%LAUNCHER% "%SCRIPT%"
> "%DEST%\settings.cmd" echo @%LAUNCHER% "%SCRIPT%" --settings
rem Start menu shortcut (if PowerShell is allowed on this computer).
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('%PROGRAMS%\Edge Switch Settings.lnk');$s.TargetPath='%DEST%\settings.cmd';$s.WindowStyle=7;$s.Save()" >nul 2>&1 && set "SHORTCUT=1"

rem A running older version notices the new script and stops by itself: give it 2 s.
timeout /t 2 /nobreak >nul
%LAUNCHER% "%SCRIPT%"

echo.
echo Installed in %DEST% and started. It will also start at every login.
if defined SHORTCUT (
    echo Settings: Start menu, "Edge Switch Settings"
) else (
    echo Settings: %DEST%\settings.cmd
)
echo Log: %DEST%\edge-switch.log
pause
exit /b 0

:no_python
echo Found neither uv, py nor python.
echo Install uv (no admin rights needed): https://docs.astral.sh/uv/
goto :error

:error
echo Installation failed.
pause
exit /b 1
