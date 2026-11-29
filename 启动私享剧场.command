#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
export PATH="$SCRIPT_DIR/.runtime/node/bin:$PATH"
cd "$SCRIPT_DIR"

echo "=================================================="
echo "  🎬 正在启动 StoryCrew · 私享剧场 (Novel Harness)"
echo "  引擎底座：DeepSeek Harness (@deepseek-ai/cordis)"
echo "=================================================="

if [ ! -d "$SCRIPT_DIR/apps/web/dist" ] || [ ! -d "$SCRIPT_DIR/apps/server/dist" ]; then
  echo "首次运行检测到尚未构建产物，正在自动构建..."
  npm run build
fi

PORT="${PORT:-3480}"
(sleep 1.2 && open "http://127.0.0.1:$PORT") &
exec node "$SCRIPT_DIR/apps/server/dist/index.js"
