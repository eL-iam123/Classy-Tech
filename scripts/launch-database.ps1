$ErrorActionPreference = 'Stop'

$root = Split-Path -Path $PSScriptRoot -Parent
Set-Location $root

if (-not (Test-Path '.env')) {
  Write-Host '.env file not found in project root.' -ForegroundColor Red
  Write-Host 'Create one from .env.example first.' -ForegroundColor Yellow
  exit 1
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Write-Host 'Docker is not installed or not on PATH.' -ForegroundColor Red
  exit 1
}

Write-Host 'Starting PostgreSQL container...'
docker compose up -d postgres | Out-Host

Write-Host 'Waiting for classy_postgres to become healthy...'
$maxAttempts = 60
for ($i = 0; $i -lt $maxAttempts; $i++) {
  $status = ''
  try {
    $status = docker inspect --format "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}" classy_postgres 2>$null
  } catch {
    $status = ''
  }

  if ($status -eq 'healthy') {
    break
  }

  if ($i -eq ($maxAttempts - 1)) {
    Write-Host 'Timed out waiting for PostgreSQL health.' -ForegroundColor Red
    docker compose ps postgres | Out-Host
    exit 1
  }

  Start-Sleep -Seconds 2
}

$envMap = @{
  POSTGRES_PORT = '5432'
  POSTGRES_DB   = 'classytech'
  POSTGRES_USER = 'classy_admin'
}

Get-Content .env | ForEach-Object {
  if ($_ -match '^(?<k>[A-Z0-9_]+)=(?<v>.*)$') {
    $k = $matches.k
    $v = $matches.v
    if ($envMap.ContainsKey($k) -and $v) {
      $envMap[$k] = $v
    }
  }
}

Write-Host 'Database is up and healthy.' -ForegroundColor Green
Write-Host "Host: localhost"
Write-Host "Port: $($envMap.POSTGRES_PORT)"
Write-Host "Database: $($envMap.POSTGRES_DB)"
Write-Host "User: $($envMap.POSTGRES_USER)"
