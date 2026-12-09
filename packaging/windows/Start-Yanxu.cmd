@echo off
setlocal
pushd "%~dp0app" || exit /b 1
set "YANXU_BUNDLED_PYTHON=%~dp0runtime\python\python.exe"
set "PATH=%~dp0runtime;%~dp0runtime\python;%PATH%"
set "openBrowser=--open"
if /i "%~1"=="--no-browser" set "openBrowser="
"%~dp0runtime\node.exe" "bin\opencode-workbench.mjs" %openBrowser%
set "appExit=%errorlevel%"
popd
if not "%appExit%"=="0" if defined openBrowser pause
exit /b %appExit%
