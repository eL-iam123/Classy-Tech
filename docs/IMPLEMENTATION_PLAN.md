# Implementation Plan (Mapped to PRD)

## Phase 1 - Infrastructure

Status: complete in this repository baseline.

- Docker Compose stack (`postgres`, `telegram-bot`, `crm`, `backup`)
- Persistent PostgreSQL volume
- Automated recurring dumps

## Phase 2 - Database

Status: complete for core domain entities.

Implemented entities and logic:
- `inventory_items`
- `stock_movements`
- `sales_invoices`, `sales_invoice_items` (immutable)
- `debt_accounts`, `debt_payments`
- `low_stock_alert_state`
- `app_users` with role support
- reporting helpers:
  - `fn_daily_summary(...)`
  - `fn_top_selling_items(...)`
  - `vw_outstanding_debtors`
  - `vw_low_stock_queue`

## Phase 3 - CRM

Status: implemented baseline (browser-based CRM service).

Implemented screens/workflows:
- login via Telegram user ID (mapped in `app_users`)
- dashboard with daily totals + top items + risk counts
- inventory:
  - create item
  - restock
  - adjustment
  - update cost/selling price
  - activate/deactivate SKU
- sales:
  - transactional invoice creation with multi-item lines
  - stock reduction via `apply_stock_movement(..., 'SALE', ...)`
  - credit sales auto-create debt accounts
- debts:
  - outstanding debt list
  - payment recording (`record_debt_payment(...)`)
- users (admin):
  - create/update staff/admin users
  - activate/deactivate users

Still recommended for production hardening:
- stronger authentication (password/OIDC) beyond Telegram ID cookie
- CSRF protection and stricter session controls
- API layer between UI and DB for stricter boundary control
- automated integration tests for full sales workflow

## Phase 4 - Telegram bot

Status: core baseline implemented.

Implemented commands:
- `/stock`
- `/debtors`
- `/daily`
- `/update`
- `/remind`
- `/pay`

Still recommended for production hardening:
- richer workflows (inline buttons for debtor actions)
- pagination for large result sets
- command audit logs
- rate limiting
- structured bot metrics and uptime alerts

## Production hardening checklist

- move secrets to managed secret store
- enable PostgreSQL TLS if accessed over public network
- add monitoring (health checks + alerting)
- add nightly restore test from backup
- add migration tool (Flyway/Prisma/Knex migrations)
- add automated tests for SQL triggers and bot commands
