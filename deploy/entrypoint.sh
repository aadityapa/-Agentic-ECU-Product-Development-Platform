#!/bin/sh
# Starts the backend. On the first start the knowledge base and the boards
# brought along in the release (seed/) are copied into the data disk.
set -e
mkdir -p /data/projects
if [ -d /app/seed/_ide ] && [ ! -f /data/projects/_ide/knowledge.db ]; then
  cp -r /app/seed/_ide /data/projects/
fi
if [ -d /app/seed/_boards ]; then
  mkdir -p /data/projects/_boards
  cp -rn /app/seed/_boards/. /data/projects/_boards/ 2>/dev/null || true
fi
# the built web pages go to the volume nginx serves them from (new at every deployment)
if [ -d /srv/web ] && [ -d /app/web ]; then
  find /srv/web -mindepth 1 -delete 2>/dev/null || true
  cp -r /app/web/. /srv/web/
fi
exec python -m uvicorn app.main:app --host 0.0.0.0 --port 8009 \
     --proxy-headers --forwarded-allow-ips '*' --timeout-keep-alive 75
