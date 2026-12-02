#!/bin/bash
set -euo pipefail

APP_DIR="${GEEPERS_CHAT_DIR:-$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)}"
cd -- "$APP_DIR"
export NODE_ENV=production
exec node dist/index.js
