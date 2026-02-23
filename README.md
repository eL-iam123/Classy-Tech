# Classy Technology

Inventory & credit CRM foundation with a Telegram middleware bot, backed by PostgreSQL on Docker.

## What is implemented

- Dockerized infrastructure for:
  - PostgreSQL (persistent)
  - Telegram bot (Node.js)
  - CRM web app (browser-based, Windows-friendly)
  - Automated daily backups
- Database schema for:
  - inventory
  - stock movement audit trail
  - sales invoices + immutable sales records
  - debt accounts + payment lifecycle
  - low-stock alert state
- Database business logic:
  - stock cannot go negative
  - every stock update goes through `apply_stock_movement(...)`
  - credit sales auto-create debt accounts
  - debt payments auto-update status (`UNPAID`, `PART_PAID`, `SETTLED`)
  - helper functions for daily report and reminder text
- Telegram bot commands:
  - `/stock`
  - `/debtors`
  - `/daily`
  - `/remind`
  - `/update` (admin)
  - `/pay` (admin)
  - background low-stock alerts to admins
- CRM workflows:
  - role-based login using `app_users`
  - inventory entry/search/update
  - sales invoice creation (multi-item, transactional)
  - debt payment recording
  - end-of-day summary report page (printable, date-based)
  - dashboard daily summary

## Project structure

```text
.
├── docker-compose.yml
├── .env.example
├── db/
│   ├── init/
│   │   ├── 001_schema.sql
│   │   └── 002_seed.sql
│   ├── backup.sh
│   └── backups/
├── bot/
│   ├── Dockerfile
│   ├── package.json
│   └── src/
├── crm/
│   ├── Dockerfile
│   ├── package.json
│   └── src/
└── docs/
    └── IMPLEMENTATION_PLAN.md
```

## Quick start

1. Create environment file.

```bash
cp .env.example .env
```

2. Update `.env` with secure values:
- `POSTGRES_PASSWORD`
- `BOT_TOKEN`
- `ADMIN_TELEGRAM_IDS`
- `CRM_PORT` (optional, defaults to `8080`)

3. Start stack.

```bash
docker compose up -d --build
```

4. Check logs.

```bash
docker compose logs -f postgres telegram-bot crm backup
```

5. Open CRM:

```text
http://localhost:<CRM_PORT>
```

Example for current `.env` value:

```text
http://localhost:8081
```

## One-click database launcher

Use one of these launch files to start PostgreSQL only (without bot/CRM):

- Windows (double-click): `scripts/launch-database.bat`
- Windows PowerShell: `scripts/launch-database.ps1`
- Linux/macOS: `scripts/launch-database.sh`

Each launcher:
- starts `postgres` via Docker Compose
- waits for health status
- prints host, port, db name, and user from `.env`

## First admin setup

Admin IDs from `.env` (`ADMIN_TELEGRAM_IDS`) are auto-bootstrapped into `app_users` when CRM starts.

Manual SQL option:

```sql
INSERT INTO app_users (full_name, telegram_user_id, role)
VALUES ('Business Owner', 123456789, 'ADMIN');
```

Staff users can be created in CRM from `/users` (admin only).

## CRM usage

- Login with your Telegram ID.
- `Inventory`:
  - add new item
  - SKU is auto-generated uniquely on item creation
  - restock/adjust quantity (audit logged)
  - update cost/selling price (admin)
  - activate/deactivate SKU
  - brand + model suggestions preloaded for Nigerian market (`crm/src/brands.js`)
- `Sales`:
  - create invoice with guided item picker (`Category -> Brand -> Model -> Item`)
  - invoice number is auto-generated as `INV-YYYYMMDD-HHMMSS-XXX` (Lagos time)
  - optional `sale note` field for context/audit trail
  - optional VAT toggle adds `7.5%` to invoice totals
  - stock is decremented using `SALE` movement
  - credit sale auto-creates debt account
  - print invoice receipt from `Record + Print` or `Recent Sales -> Print`
  - receipt page includes `Hide Profit` toggle for customer-facing prints
  - receipt page can send receipt to Telegram as `PDF` or `Image` (requires valid `BOT_TOKEN`)
- `Debts`:
  - view outstanding balances
  - record payments (admin)
  - print debt invoice statement (items + payment ledger + balance due)
- `Users`:
  - create/activate/deactivate staff/admin users (admin)
- `Reports`:
  - end-of-day summary page with date filter
  - printable report with sales totals, top items, and debt payments collected

## Bot commands

### Shared (`ADMIN`, `STAFF`)

- `/stock low` -> show low-stock items
- `/stock <query>` -> search by SKU/name/brand/model
- `/debtors [amount|date]` -> outstanding balances
- `/daily` -> invoices, revenue, profit, cash vs credit, top items
- `/remind <invoice_no>` -> generates reminder message text

### Admin only

- `/update restock <sku> <qty> [note]`
- `/update adjust <sku> <delta> [note]`
- `/update price <sku> <new_selling_price>`
- `/update cost <sku> <new_cost_price>`
- `/pay <invoice_no> <amount> [note]`

## Database notes

- Sales records are immutable (`sales_invoices`, `sales_invoice_items`).
- To change stock safely, use:

```sql
SELECT apply_stock_movement('SKU123', 'RESTOCK', 10, 123456789, 'New delivery');
SELECT apply_stock_movement('SKU123', 'SALE', -1, 123456789, 'Invoice INV-1001');
SELECT apply_stock_movement('SKU123', 'ADJUSTMENT', -2, 123456789, 'Count correction');
```

- To record debt payment:

```sql
SELECT record_debt_payment('INV-1001', 5000, 123456789, 'Part payment');
```

## Backups

- Backup container creates `*.dump` files in `db/backups/`.
- Schedule and retention are controlled by:
  - `BACKUP_INTERVAL_HOURS`
  - `BACKUP_RETENTION_DAYS`

Restore example:

```bash
pg_restore --clean --if-exists \
  --host localhost --port 5432 \
  --username <user> --dbname <db> db/backups/<file>.dump
```

## Current scope status

- Phase 1 (Infrastructure): implemented
- Phase 2 (Database): implemented
- Phase 3 (CRM UI): implemented (browser-based baseline)
- Phase 4 (Telegram bot): core command baseline implemented
