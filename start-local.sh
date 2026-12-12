#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
BACKEND_PORT="${GRANULER_BACKEND_PORT:-8019}"
FRONTEND_PORT="${GRANULER_FRONTEND_PORT:-5188}"

export DYLD_LIBRARY_PATH="/opt/anaconda3/pkgs/libsqlite-3.53.4-h34a968b_103/lib:${DYLD_LIBRARY_PATH:-}"
export GRANULER_BACKEND_URL="http://127.0.0.1:${BACKEND_PORT}"

cd "$ROOT"
"$ROOT/.venv/bin/python" -m uvicorn backend.app.main:app --host 127.0.0.1 --port "$BACKEND_PORT" &
BACK_PID=$!
trap 'kill "$BACK_PID" 2>/dev/null || true' EXIT

cd "$ROOT/frontend"
npm run dev -- --port "$FRONTEND_PORT" --strictPort
