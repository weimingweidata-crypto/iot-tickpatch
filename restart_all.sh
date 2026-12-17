#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo ">>> 停止旧的前后端进程 (8000 / 5173)..."
lsof -ti:8000 | xargs kill -9 2>/dev/null || true
lsof -ti:5173 | xargs kill -9 2>/dev/null || true
sleep 1

echo ">>> 后台启动后端 (8000)..."
(
  cd "$ROOT_DIR/backend"
  export APP_ENV="${APP_ENV:-dev}"
  nohup .venv/bin/uvicorn app.main:app --reload --reload-dir app --host 0.0.0.0 --port 8000 --timeout-graceful-shutdown 3 > /tmp/tickpatch_backend.log 2>&1 &
)

echo ">>> 后台启动前端 (5173)..."
(
  cd "$ROOT_DIR/frontend"
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
  nohup npm run dev > /tmp/tickpatch_frontend.log 2>&1 &
)

sleep 2
LOCAL_IP="$(ipconfig getifaddr en0 2>/dev/null || echo '127.0.0.1')"
echo ">>> 重启完成！"
echo "    前端地址: http://${LOCAL_IP}:5173/"
echo "    后端日志: tail -f /tmp/tickpatch_backend.log"
echo "    前端日志: tail -f /tmp/tickpatch_frontend.log"
