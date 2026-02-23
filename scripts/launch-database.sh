#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is not installed or not on PATH."
  exit 1
fi

if [ ! -f .env ]; then
  echo ".env file not found in project root."
  echo "Create one from .env.example first."
  exit 1
fi

echo "Starting PostgreSQL container..."
docker compose up -d postgres

echo "Waiting for classy_postgres to become healthy..."
max_attempts=60
attempt=1
while [ "$attempt" -le "$max_attempts" ]; do
  status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' classy_postgres 2>/dev/null || true)"
  if [ "$status" = "healthy" ]; then
    break
  fi

  if [ "$attempt" -eq "$max_attempts" ]; then
    echo "Timed out waiting for PostgreSQL health."
    docker compose ps postgres || true
    exit 1
  fi

  sleep 2
  attempt=$((attempt + 1))
done

postgres_port="$(grep '^POSTGRES_PORT=' .env | cut -d'=' -f2- || true)"
postgres_db="$(grep '^POSTGRES_DB=' .env | cut -d'=' -f2- || true)"
postgres_user="$(grep '^POSTGRES_USER=' .env | cut -d'=' -f2- || true)"

postgres_port="${postgres_port:-5432}"
postgres_db="${postgres_db:-classytech}"
postgres_user="${postgres_user:-classy_admin}"

echo "Database is up and healthy."
echo "Host: localhost"
echo "Port: ${postgres_port}"
echo "Database: ${postgres_db}"
echo "User: ${postgres_user}"
