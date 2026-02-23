@echo off
setlocal EnableExtensions EnableDelayedExpansion

cd /d "%~dp0\.."

if not exist ".env" (
  echo .env file not found in project root.
  echo Create one from .env.example first.
  pause
  exit /b 1
)

where docker >nul 2>nul
if errorlevel 1 (
  echo Docker is not installed or not on PATH.
  pause
  exit /b 1
)

echo Starting PostgreSQL container...
docker compose up -d postgres
if errorlevel 1 (
  echo Failed to start postgres service.
  pause
  exit /b 1
)

echo Waiting for classy_postgres to become healthy...
set /a ATTEMPTS=0
:WAIT_LOOP
set HEALTH=
for /f "delims=" %%H in ('docker inspect --format "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}" classy_postgres 2^>nul') do set HEALTH=%%H

if /i "!HEALTH!"=="healthy" goto READY

set /a ATTEMPTS+=1
if !ATTEMPTS! GEQ 60 (
  echo Timed out waiting for PostgreSQL health.
  docker compose ps postgres
  pause
  exit /b 1
)

timeout /t 2 /nobreak >nul
goto WAIT_LOOP

:READY
set POSTGRES_PORT=5432
set POSTGRES_DB=classytech
set POSTGRES_USER=classy_admin

for /f "tokens=1,* delims==" %%A in (.env) do (
  if /i "%%A"=="POSTGRES_PORT" set POSTGRES_PORT=%%B
  if /i "%%A"=="POSTGRES_DB" set POSTGRES_DB=%%B
  if /i "%%A"=="POSTGRES_USER" set POSTGRES_USER=%%B
)

echo Database is up and healthy.
echo Host: localhost
echo Port: !POSTGRES_PORT!
echo Database: !POSTGRES_DB!
echo User: !POSTGRES_USER!

pause
exit /b 0
