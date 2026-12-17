#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
lsof -ti:8000 | xargs kill -9 2>/dev/null || true

export APP_ENV="${APP_ENV:-dev}"
exec .venv/bin/uvicorn app.main:app --reload --reload-dir app --host 0.0.0.0 --port 8000 --timeout-graceful-shutdown 3
