#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/local-oj"
FRONTEND="$ROOT/local-oj-ui"
PORT="${PORT:-8000}"

# Nạp .env ở root nếu có (đã gitignored): đặt MANAGEMENT_PASSWORD 1 lần cho mọi clone & docker compose
if [ -f "$ROOT/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.env"
  set +a
fi

CONFIG_DIR="${LOCAL_OJ_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.local-oj}}"
MGMT_PW_FILE="$CONFIG_DIR/management_password"

# Xem mật khẩu Management hiện tại mà không cần khởi động server
if [ "${1:-}" = "--show-management-password" ] || [ "${1:-}" = "--mgmt-password" ]; then
  if [ -n "${MANAGEMENT_PASSWORD:-}" ]; then
    echo "$MANAGEMENT_PASSWORD"
  elif [ -f "$MGMT_PW_FILE" ]; then
    cat "$MGMT_PW_FILE"
    echo
  elif [ -f "$BACKEND/oj_data/management_password.txt" ]; then
    cat "$BACKEND/oj_data/management_password.txt"
    echo
  else
    echo "[local-oj] Chưa có mật khẩu; chạy ./run.sh lần đầu để tự tạo." >&2
    exit 1
  fi
  exit 0
fi

# Cảnh báo nếu port đã có server cũ chạy (thường gây 405/404 khi vừa nạp code mới)
if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "[local-oj] Cảnh báo: cổng $PORT đang có process khác lắng nghe (server cũ?)." >&2
  echo "[local-oj] Hãy dừng process đó (Ctrl+C hoặc kill) rồi chạy lại ./run.sh để nạp code mới." >&2
fi

# Build frontend nếu chưa có hoặc source mới hơn dist (tránh chạy UI cũ)
DIST_INDEX="$FRONTEND/dist/index.html"
NEED_BUILD=0
if [ ! -f "$DIST_INDEX" ]; then
  NEED_BUILD=1
elif [ -n "$(find "$FRONTEND/src" "$FRONTEND/index.html" "$FRONTEND/package.json" -newer "$DIST_INDEX" -print -quit 2>/dev/null)" ]; then
  NEED_BUILD=1
fi
if [ "$NEED_BUILD" = "1" ]; then
  echo "[local-oj] Building frontend (local-oj-ui)..."
  (cd "$FRONTEND" && { [ -d node_modules ] || npm install; } && npm run build)
fi

# Python env
if [ ! -x "$BACKEND/.venv/bin/python" ]; then
  echo "[local-oj] Creating Python venv..."
  python3 -m venv "$BACKEND/.venv"
fi

"$BACKEND/.venv/bin/python" -m pip install -r "$BACKEND/requirements.txt" >/dev/null

echo "[local-oj] Starting on http://127.0.0.1:$PORT"
if [ -z "${MANAGEMENT_PASSWORD:-}" ]; then
  echo "[local-oj] Management password lưu tại $MGMT_PW_FILE (ngoài repo -> clone lại vẫn dùng chung)"
  echo "[local-oj] Xem lại mật khẩu: ./run.sh --show-management-password"
  echo "[local-oj] Đặt mật khẩu riêng: MANAGEMENT_PASSWORD=your-password ./run.sh (hoặc dòng MANAGEMENT_PASSWORD=... trong .env)"
fi
cd "$BACKEND"
exec "$BACKEND/.venv/bin/uvicorn" app:app --host 127.0.0.1 --port "$PORT"
