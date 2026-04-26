#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"

cd "$APP_DIR"

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${PATH}"
HOST="${HOST:-0.0.0.0}"
PORT="${PORT:-3217}"

if [ ! -d node_modules ]; then
  echo "[run-prod] node_modules 不存在，执行 npm ci ..."
  npm ci
fi

echo "[run-prod] 执行 npm run build ..."
npm run build

echo "[run-prod] 启动生产服务：http://${HOST}:${PORT}"
exec npm run serve
