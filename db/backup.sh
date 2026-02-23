#!/bin/sh
set -eu

interval_hours="${BACKUP_INTERVAL_HOURS:-24}"
retention_days="${BACKUP_RETENTION_DAYS:-14}"

mkdir -p /backups

echo "backup service started (interval=${interval_hours}h, retention=${retention_days}d)"

while true; do
  timestamp="$(date +%Y%m%d_%H%M%S)"
  file="/backups/classytech_${timestamp}.dump"

  echo "[$(date -Iseconds)] creating backup: ${file}"
  pg_dump \
    --host=postgres \
    --port=5432 \
    --username="${POSTGRES_USER}" \
    --format=custom \
    --file="${file}" \
    "${POSTGRES_DB}"

  find /backups -type f -name '*.dump' -mtime "+${retention_days}" -delete

  sleep "$((interval_hours * 3600))"
done
