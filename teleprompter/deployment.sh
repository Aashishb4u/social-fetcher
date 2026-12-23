#!/usr/bin/env bash
# Installs, builds and (re)starts the app under PM2 on port 5005. Run with `npm run pm2`.
set -euo pipefail
cd "$(dirname "$0")"

PORT=5005 # keep the same as ecosystem.config.cjs

node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' \
  || { echo "Node.js 22.18 or later is needed, found $(node -v)." >&2; exit 1; }
command -v pm2 >/dev/null || { echo "PM2 is not installed. Run: npm install -g pm2" >&2; exit 1; }

# The build needs the dev dependencies, even if NODE_ENV=production is set on this machine.
npm ci --include=dev
NODE_ENV=production npm run build

pm2 startOrRestart ecosystem.config.cjs --update-env

for _ in $(seq 30); do
  if curl -fs "http://127.0.0.1:$PORT" | grep -q "<title>Teleprompter</title>" && [ "$(pm2 pid teleprompter)" -gt 0 ]; then
    pm2 save
    echo "Deployed: http://127.0.0.1:$PORT"
    exit 0
  fi
  sleep 1
done
echo "The app did not answer on port $PORT. See: pm2 logs teleprompter" >&2
exit 1
