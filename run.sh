#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/local-oj"
FRONTEND="$ROOT/local-oj-ui"

# Build frontend if missing (so backend can serve it in single-process mode)
if [ ! -f "$FRONTEND/dist/index.html" ]; then
  echo "[local-oj] Building frontend (local-oj-ui)..."
  (cd "$FRONTEND" && npm install && npm run build)
fi

# Python env
if [ ! -x "$BACKEND/.venv/bin/python" ]; then
  echo "[local-oj] Creating Python venv..."
  python3 -m venv "$BACKEND/.venv"
fi

"$BACKEND/.venv/bin/python" -m pip install -r "$BACKEND/requirements.txt" >/dev/null

echo "[local-oj] Starting on http://127.0.0.1:8000"
cd "$BACKEND"
exec "$BACKEND/.venv/bin/uvicorn" app:app --host 127.0.0.1 --port 8000
