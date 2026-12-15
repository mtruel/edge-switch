@echo off
rem SPDX-License-Identifier: GPL-3.0-or-later
rem Copyright (C) 2026 Mathias Truel
rem Installe Edge Switch pour l'utilisateur courant et le lance au demarrage de Windows.
rem Strategies essayees dans l'ordre : 1. uv   2. py (lanceur Python)   3. python
setlocal
set "DEST=%LOCALAPPDATA%\edge-switch"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "PROGRAMS=%APPDATA%\Microsoft\Windows\Start Menu\Programs"
set "SCRIPT=%DEST%\edge_switch_windows.py"

rem ---------------------------------------------------------------- 1. uv
where uv >nul 2>&1 || goto :try_py
echo Strategie : uv
set "RUN=uv run"
set "UVW="
set "MIN="
for /f "delims=" %%i in ('where uvw 2^>nul') do if not defined UVW set "UVW=%%i"
if defined UVW goto :uv_ok
rem pas de uvw (uv sans fenetre) : uv dans une fenetre reduite
for /f "delims=" %%i in ('where uv') do if not defined UVW set "UVW=%%i"
set "MIN=/min"
:uv_ok
set "LAUNCHER=start "" %MIN% "%UVW%" run"
goto :install

rem ---------------------------------------------------------------- 2. py
:try_py
py -c "import sys" >nul 2>&1 || goto :try_python
echo Strategie : py
set "PY=py"
goto :pip

rem ---------------------------------------------------------------- 3. python
:try_python
rem "python" peut etre le faux raccourci du Microsoft Store : on verifie qu'il s'execute vraiment.
python -c "import sys" >nul 2>&1 || goto :no_python
echo Strategie : python
set "PY=python"
goto :pip

:pip
echo Installation de hidapi...
%PY% -m pip install --user --upgrade hidapi || goto :error
set "RUN=%PY%"
set "PYW="
for /f "delims=" %%i in ('%PY% -c "import sys,os;print(os.path.join(os.path.dirname(sys.executable),'pythonw.exe'))"') do set "PYW=%%i"
if not exist "%PYW%" goto :no_pythonw
set "LAUNCHER=start "" "%PYW%""
goto :install

:no_pythonw
rem pas de pythonw : Python dans une fenetre reduite
for /f "delims=" %%i in ('%PY% -c "import sys;print(sys.executable)"') do set "PYW=%%i"
set "LAUNCHER=start "" /min "%PYW%""
goto :install

rem ---------------------------------------------------------------- installation
:install
if not exist "%DEST%" mkdir "%DEST%"
del "%LOCALAPPDATA%\lift_switch.json" >nul 2>&1
copy /Y "%~dp0..\lift_switch.py" "%DEST%\" >nul || goto :error
copy /Y "%~dp0edge_switch_windows.py" "%DEST%\" >nul || goto :error

echo.
echo Test de la souris (elle doit etre connectee a ce PC) :
%RUN% "%DEST%\lift_switch.py" --probe

rem Lancement au demarrage, et lanceur de la fenetre de reglages.
> "%STARTUP%\edge-switch.cmd" echo @%LAUNCHER% "%SCRIPT%"
> "%DEST%\reglages.cmd" echo @%LAUNCHER% "%SCRIPT%" --settings
rem Raccourci dans le menu Demarrer (si PowerShell est autorise sur ce poste).
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('%PROGRAMS%\Edge Switch - Reglages.lnk');$s.TargetPath='%DEST%\reglages.cmd';$s.WindowStyle=7;$s.Save()" >nul 2>&1 && set "SHORTCUT=1"

rem Une version deja lancee voit le script change et s'arrete d'elle-meme : on lui laisse 2 s.
timeout /t 2 /nobreak >nul
%LAUNCHER% "%SCRIPT%"

echo.
echo Installe dans %DEST% et lance. Il demarrera aussi a chaque ouverture de session.
if defined SHORTCUT (
    echo Reglages : menu Demarrer, "Edge Switch - Reglages"
) else (
    echo Reglages : %DEST%\reglages.cmd
)
echo Journal : %DEST%\edge-switch.log
pause
exit /b 0

:no_python
echo Ni uv, ni py, ni python n'ont ete trouves.
echo Installe uv (sans droits admin) : https://docs.astral.sh/uv/
goto :error

:error
echo Echec de l'installation.
pause
exit /b 1
