@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo 首次运行，正在安装依赖 sharp 等...
  call npm install || exit /b 1
)
node server\index.js
