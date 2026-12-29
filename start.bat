@echo off
chcp 65001 >nul
cd /d "%~dp0"

set "NODE_BIN=node"
if exist "runtime\node.exe" set "NODE_BIN=%~dp0runtime\node.exe"
if not defined UV_THREADPOOL_SIZE set "UV_THREADPOOL_SIZE=32"

if not exist node_modules (
  echo 首次运行，正在安装依赖 sharp 等...
  call npm install || exit /b 1
)

if not exist "FFmpeg 管理台.lnk" (
  "%NODE_BIN%" scripts\create-shortcut.js >nul 2>&1
)

start "" wscript.exe //B "%~dp0start-app.vbs"
