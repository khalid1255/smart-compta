#!/bin/sh
set -eu

DATA_DIR_TARGET="${DATA_DIR:-/data}"
mkdir -p "$DATA_DIR_TARGET" "$DATA_DIR_TARGET/documents" "$DATA_DIR_TARGET/backups"

if [ -n "${DB_PATH:-}" ] && [ "${DB_PATH}" != ":memory:" ]; then
  DB_DIR="$(dirname "$DB_PATH")"
  mkdir -p "$DB_DIR" "$DB_DIR/documents" "$DB_DIR/backups"
fi

if [ "$(id -u)" = "0" ]; then
  find "$DATA_DIR_TARGET" ! -user node -exec chown node:node {} + 2>/dev/null || chown -R node:node "$DATA_DIR_TARGET"
  if [ -n "${DB_PATH:-}" ] && [ "${DB_PATH}" != ":memory:" ]; then
    DB_DIR="$(dirname "$DB_PATH")"
    find "$DB_DIR" ! -user node -exec chown node:node {} + 2>/dev/null || chown -R node:node "$DB_DIR"
  fi
  exec gosu node "$@"
fi

exec "$@"
