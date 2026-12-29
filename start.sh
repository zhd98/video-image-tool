#!/usr/bin/env sh
cd "$(dirname "$0")" || exit 1
if [ ! -d node_modules ]; then
  echo "首次运行，正在安装依赖 sharp 等..."
  npm install || exit 1
fi
export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-32}"
exec node server/index.js
