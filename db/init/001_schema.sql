BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE app_role AS ENUM ('ADMIN', 'STAFF');
CREATE TYPE movement_type AS ENUM ('RESTOCK', 'SALE', 'ADJUSTMENT', 'RETURN');
CREATE TYPE sale_type AS ENUM ('CASH', 'CREDIT');
CREATE TYPE debt_status AS ENUM ('UNPAID', 'PART_PAID', 'SETTLED');

CREATE TABLE app_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  telegram_user_id BIGINT NOT NULL UNIQUE,
  role app_role NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE inventory_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  compatibility_models TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  item_name TEXT NOT NULL,
  variant TEXT NOT NULL,
  cost_price NUMERIC(12, 2) NOT NULL CHECK (cost_price >= 0),
  selling_price NUMERIC(12, 2) NOT NULL CHECK (selling_price >= 0),
  profit_per_unit NUMERIC(12, 2) GENERATED ALWAYS AS (selling_price - cost_price) STORED,
  stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
  low_stock_threshold INTEGER NOT NULL DEFAULT 0 CHECK (low_stock_threshold >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id UUID NOT NULL REFERENCES inventory_items(id),
  sku_snapshot TEXT NOT NULL,
  movement_type movement_type NOT NULL,
  quantity_delta INTEGER NOT NULL CHECK (quantity_delta <> 0),
  actor_user_id UUID REFERENCES app_users(id),
  reference_type TEXT,
  reference_id UUID,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (movement_type IN ('RESTOCK', 'RETURN') AND quantity_delta > 0) OR
    (movement_type = 'SALE' AND quantity_delta < 0) OR
    (movement_type = 'ADJUSTMENT')
  )
);

CREATE TABLE customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE sales_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL UNIQUE,
  customer_id UUID REFERENCES customers(id),
  customer_name_snapshot TEXT NOT NULL,
  customer_phone_snapshot TEXT NOT NULL,
  sale_note TEXT,
  sale_type sale_type NOT NULL,
  subtotal NUMERIC(12, 2) NOT NULL CHECK (subtotal >= 0),
  discount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  vat_rate NUMERIC(5, 4) NOT NULL DEFAULT 0 CHECK (vat_rate >= 0 AND vat_rate <= 1),
  vat_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  total NUMERIC(12, 2) GENERATED ALWAYS AS (subtotal - discount) STORED,
  total_cost NUMERIC(12, 2) NOT NULL CHECK (total_cost >= 0),
  profit NUMERIC(12, 2) NOT NULL,
  sold_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  staff_user_id UUID NOT NULL REFERENCES app_users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (subtotal >= discount)
);

CREATE TABLE sales_invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES sales_invoices(id),
  item_id UUID REFERENCES inventory_items(id),
  sku_snapshot TEXT NOT NULL,
  item_name_snapshot TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_sell_price NUMERIC(12, 2) NOT NULL CHECK (unit_sell_price >= 0),
  unit_cost_price NUMERIC(12, 2) NOT NULL CHECK (unit_cost_price >= 0),
  line_total NUMERIC(12, 2) GENERATED ALWAYS AS ((quantity::NUMERIC) * unit_sell_price) STORED,
  line_profit NUMERIC(12, 2) GENERATED ALWAYS AS ((unit_sell_price - unit_cost_price) * (quantity::NUMERIC)) STORED
);

CREATE TABLE debt_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL UNIQUE REFERENCES sales_invoices(id),
  status debt_status NOT NULL DEFAULT 'UNPAID',
  total_owed NUMERIC(12, 2) NOT NULL CHECK (total_owed >= 0),
  amount_paid NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
  balance NUMERIC(12, 2) GENERATED ALWAYS AS (total_owed - amount_paid) STORED,
  last_payment_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (amount_paid <= total_owed)
);

CREATE TABLE debt_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  debt_id UUID NOT NULL REFERENCES debt_accounts(id),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor_user_id UUID REFERENCES app_users(id),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE low_stock_alert_state (
  item_id UUID PRIMARY KEY REFERENCES inventory_items(id) ON DELETE CASCADE,
  is_breached BOOLEAN NOT NULL DEFAULT FALSE,
  breached_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  last_notified_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE reminder_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  debt_id UUID NOT NULL REFERENCES debt_accounts(id),
  generated_text TEXT NOT NULL,
  generated_by UUID REFERENCES app_users(id),
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_inventory_items_search ON inventory_items ((LOWER(sku)), (LOWER(item_name)), (LOWER(brand)), (LOWER(model)));
CREATE INDEX idx_inventory_items_low_stock ON inventory_items (stock_quantity, low_stock_threshold) WHERE is_active = TRUE;
CREATE INDEX idx_stock_movements_item_time ON stock_movements (item_id, created_at DESC);
CREATE INDEX idx_sales_invoices_sold_at ON sales_invoices (sold_at DESC);
CREATE INDEX idx_sales_invoices_sale_type ON sales_invoices (sale_type);
CREATE INDEX idx_sales_items_invoice ON sales_invoice_items (invoice_id);
CREATE INDEX idx_debt_accounts_status_balance ON debt_accounts (status, balance DESC);
CREATE INDEX idx_debt_payments_debt_time ON debt_payments (debt_id, paid_at DESC);
CREATE INDEX idx_low_stock_alert_state_breached ON low_stock_alert_state (is_breached, last_notified_at);

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE TRIGGER tr_app_users_set_updated_at
BEFORE UPDATE ON app_users
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER tr_inventory_items_set_updated_at
BEFORE UPDATE ON inventory_items
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER tr_low_stock_alert_state_set_updated_at
BEFORE UPDATE ON low_stock_alert_state
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION prevent_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'sales_invoices'
     AND TG_OP = 'UPDATE'
     AND COALESCE(current_setting('classy.sales_write_context', TRUE), '') = 'invoice_adjustment' THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Table % is immutable. Create adjustments/refunds/new entries instead.', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER tr_sales_invoices_immutable
BEFORE UPDATE OR DELETE ON sales_invoices
FOR EACH ROW
EXECUTE FUNCTION prevent_mutation();

CREATE TRIGGER tr_sales_invoice_items_immutable
BEFORE UPDATE OR DELETE ON sales_invoice_items
FOR EACH ROW
EXECUTE FUNCTION prevent_mutation();

CREATE OR REPLACE FUNCTION enforce_stock_write_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.stock_quantity <> OLD.stock_quantity
     AND COALESCE(current_setting('classy.stock_write_context', TRUE), '') <> 'movement' THEN
    RAISE EXCEPTION 'Direct stock edits are blocked. Use apply_stock_movement().';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER tr_inventory_stock_guard
BEFORE UPDATE ON inventory_items
FOR EACH ROW
EXECUTE FUNCTION enforce_stock_write_guard();

CREATE OR REPLACE FUNCTION sync_low_stock_alert_state()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.stock_quantity <= NEW.low_stock_threshold THEN
    INSERT INTO low_stock_alert_state (item_id, is_breached, breached_at, resolved_at)
    VALUES (NEW.id, TRUE, NOW(), NULL)
    ON CONFLICT (item_id)
    DO UPDATE
      SET is_breached = TRUE,
          breached_at = CASE
            WHEN low_stock_alert_state.is_breached = FALSE THEN NOW()
            ELSE low_stock_alert_state.breached_at
          END,
          resolved_at = NULL;
  ELSE
    INSERT INTO low_stock_alert_state (item_id, is_breached, resolved_at, last_notified_at)
    VALUES (NEW.id, FALSE, NOW(), NULL)
    ON CONFLICT (item_id)
    DO UPDATE
      SET is_breached = FALSE,
          resolved_at = NOW(),
          last_notified_at = NULL;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER tr_inventory_sync_low_stock
AFTER INSERT OR UPDATE OF stock_quantity, low_stock_threshold ON inventory_items
FOR EACH ROW
EXECUTE FUNCTION sync_low_stock_alert_state();

CREATE OR REPLACE FUNCTION apply_stock_movement(
  p_item_sku TEXT,
  p_movement_type movement_type,
  p_quantity_delta INTEGER,
  p_actor_telegram_id BIGINT DEFAULT NULL,
  p_note TEXT DEFAULT NULL,
  p_reference_type TEXT DEFAULT NULL,
  p_reference_id UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
  v_item inventory_items%ROWTYPE;
  v_actor_id UUID;
  v_new_stock INTEGER;
  v_movement_id UUID;
  v_previous_stock_context TEXT;
BEGIN
  IF p_quantity_delta = 0 THEN
    RAISE EXCEPTION 'quantity_delta cannot be zero';
  END IF;

  IF p_movement_type = 'SALE' AND p_quantity_delta >= 0 THEN
    RAISE EXCEPTION 'SALE movement requires a negative quantity_delta';
  END IF;

  IF p_movement_type IN ('RESTOCK', 'RETURN') AND p_quantity_delta <= 0 THEN
    RAISE EXCEPTION '% movement requires a positive quantity_delta', p_movement_type;
  END IF;

  SELECT *
  INTO v_item
  FROM inventory_items
  WHERE sku = p_item_sku
    AND is_active = TRUE
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active inventory item with SKU % not found', p_item_sku;
  END IF;

  IF p_actor_telegram_id IS NOT NULL THEN
    SELECT id
    INTO v_actor_id
    FROM app_users
    WHERE telegram_user_id = p_actor_telegram_id
      AND is_active = TRUE;
  END IF;

  v_new_stock := v_item.stock_quantity + p_quantity_delta;

  IF v_new_stock < 0 THEN
    RAISE EXCEPTION 'Insufficient stock for SKU %: current %, attempted delta %', p_item_sku, v_item.stock_quantity, p_quantity_delta;
  END IF;

  v_previous_stock_context := current_setting('classy.stock_write_context', TRUE);
  PERFORM set_config('classy.stock_write_context', 'movement', TRUE);

  UPDATE inventory_items
  SET stock_quantity = v_new_stock
  WHERE id = v_item.id;

  INSERT INTO stock_movements (
    item_id,
    sku_snapshot,
    movement_type,
    quantity_delta,
    actor_user_id,
    note,
    reference_type,
    reference_id
  ) VALUES (
    v_item.id,
    v_item.sku,
    p_movement_type,
    p_quantity_delta,
    v_actor_id,
    p_note,
    p_reference_type,
    p_reference_id
  )
  RETURNING id INTO v_movement_id;

  PERFORM set_config('classy.stock_write_context', COALESCE(v_previous_stock_context, ''), TRUE);

  RETURN v_movement_id;
END;
$$;

CREATE OR REPLACE FUNCTION ensure_credit_debt_account()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.sale_type = 'CREDIT' THEN
    INSERT INTO debt_accounts (invoice_id, total_owed)
    VALUES (NEW.id, NEW.total);
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER tr_sales_invoice_credit_debt
AFTER INSERT ON sales_invoices
FOR EACH ROW
EXECUTE FUNCTION ensure_credit_debt_account();

CREATE OR REPLACE FUNCTION validate_debt_payment()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_balance NUMERIC(12, 2);
BEGIN
  SELECT balance
  INTO v_balance
  FROM debt_accounts
  WHERE id = NEW.debt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt account not found';
  END IF;

  IF NEW.amount > v_balance THEN
    RAISE EXCEPTION 'Payment %.2f exceeds outstanding balance %.2f', NEW.amount, v_balance;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER tr_validate_debt_payment
BEFORE INSERT ON debt_payments
FOR EACH ROW
EXECUTE FUNCTION validate_debt_payment();

CREATE OR REPLACE FUNCTION apply_debt_payment()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE debt_accounts
  SET amount_paid = amount_paid + NEW.amount,
      last_payment_at = NEW.paid_at,
      status = CASE
        WHEN (amount_paid + NEW.amount) = total_owed THEN 'SETTLED'::debt_status
        WHEN (amount_paid + NEW.amount) > 0 THEN 'PART_PAID'::debt_status
        ELSE 'UNPAID'::debt_status
      END
  WHERE id = NEW.debt_id;

  RETURN NEW;
END;
$$;

CREATE TRIGGER tr_apply_debt_payment
AFTER INSERT ON debt_payments
FOR EACH ROW
EXECUTE FUNCTION apply_debt_payment();

CREATE OR REPLACE FUNCTION record_debt_payment(
  p_invoice_number TEXT,
  p_amount NUMERIC(12, 2),
  p_actor_telegram_id BIGINT DEFAULT NULL,
  p_note TEXT DEFAULT NULL,
  p_paid_at TIMESTAMPTZ DEFAULT NOW()
)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
  v_debt_id UUID;
  v_actor_id UUID;
  v_payment_id UUID;
BEGIN
  IF p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be positive';
  END IF;

  SELECT da.id
  INTO v_debt_id
  FROM debt_accounts da
  JOIN sales_invoices si ON si.id = da.invoice_id
  WHERE si.invoice_number = p_invoice_number;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Debt account not found for invoice %', p_invoice_number;
  END IF;

  IF p_actor_telegram_id IS NOT NULL THEN
    SELECT id
    INTO v_actor_id
    FROM app_users
    WHERE telegram_user_id = p_actor_telegram_id
      AND is_active = TRUE;
  END IF;

  INSERT INTO debt_payments (debt_id, amount, paid_at, actor_user_id, note)
  VALUES (v_debt_id, p_amount, p_paid_at, v_actor_id, p_note)
  RETURNING id INTO v_payment_id;

  RETURN v_payment_id;
END;
$$;

CREATE OR REPLACE FUNCTION mark_low_stock_alert_notified(p_item_sku TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS $$
DECLARE
  v_item_id UUID;
BEGIN
  SELECT id INTO v_item_id FROM inventory_items WHERE sku = p_item_sku;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SKU % not found', p_item_sku;
  END IF;

  UPDATE low_stock_alert_state
  SET last_notified_at = NOW()
  WHERE item_id = v_item_id;
END;
$$;

CREATE VIEW vw_inventory_overview AS
SELECT
  i.id,
  i.sku,
  i.category,
  i.brand,
  i.model,
  i.compatibility_models,
  i.item_name,
  i.variant,
  i.cost_price,
  i.selling_price,
  i.profit_per_unit,
  i.stock_quantity,
  i.low_stock_threshold,
  i.is_active,
  (i.stock_quantity <= i.low_stock_threshold) AS is_low_stock,
  i.created_at,
  i.updated_at
FROM inventory_items i;

CREATE VIEW vw_outstanding_debtors AS
SELECT
  da.id AS debt_id,
  si.invoice_number,
  si.customer_name_snapshot AS customer_name,
  si.customer_phone_snapshot AS customer_phone,
  da.status,
  da.total_owed,
  da.amount_paid,
  da.balance,
  si.sold_at AS invoice_date,
  da.last_payment_at
FROM debt_accounts da
JOIN sales_invoices si ON si.id = da.invoice_id
WHERE da.balance > 0
ORDER BY da.balance DESC, si.sold_at ASC;

CREATE VIEW vw_low_stock_queue AS
SELECT
  i.sku,
  i.item_name,
  i.stock_quantity,
  i.low_stock_threshold,
  ls.breached_at,
  ls.last_notified_at
FROM low_stock_alert_state ls
JOIN inventory_items i ON i.id = ls.item_id
WHERE ls.is_breached = TRUE
  AND i.is_active = TRUE
  AND ls.last_notified_at IS NULL
ORDER BY ls.breached_at ASC;

CREATE OR REPLACE FUNCTION fn_daily_summary(p_report_date DATE DEFAULT CURRENT_DATE)
RETURNS TABLE (
  report_date DATE,
  total_invoices BIGINT,
  total_revenue NUMERIC(12, 2),
  total_profit NUMERIC(12, 2),
  cash_revenue NUMERIC(12, 2),
  credit_revenue NUMERIC(12, 2)
)
LANGUAGE sql
AS $$
  SELECT
    p_report_date AS report_date,
    COUNT(*) AS total_invoices,
    COALESCE(SUM(total), 0)::NUMERIC(12, 2) AS total_revenue,
    COALESCE(SUM(profit), 0)::NUMERIC(12, 2) AS total_profit,
    COALESCE(SUM(CASE WHEN sale_type = 'CASH' THEN total ELSE 0 END), 0)::NUMERIC(12, 2) AS cash_revenue,
    COALESCE(SUM(CASE WHEN sale_type = 'CREDIT' THEN total ELSE 0 END), 0)::NUMERIC(12, 2) AS credit_revenue
  FROM sales_invoices
  WHERE sold_at::DATE = p_report_date;
$$;

CREATE OR REPLACE FUNCTION fn_top_selling_items(
  p_report_date DATE DEFAULT CURRENT_DATE,
  p_limit INTEGER DEFAULT 5
)
RETURNS TABLE (
  sku TEXT,
  item_name TEXT,
  total_quantity BIGINT,
  total_value NUMERIC(12, 2)
)
LANGUAGE sql
AS $$
  SELECT
    sii.sku_snapshot AS sku,
    sii.item_name_snapshot AS item_name,
    SUM(sii.quantity)::BIGINT AS total_quantity,
    SUM(sii.line_total)::NUMERIC(12, 2) AS total_value
  FROM sales_invoice_items sii
  JOIN sales_invoices si ON si.id = sii.invoice_id
  WHERE si.sold_at::DATE = p_report_date
  GROUP BY sii.sku_snapshot, sii.item_name_snapshot
  ORDER BY total_quantity DESC, total_value DESC
  LIMIT p_limit;
$$;

CREATE OR REPLACE FUNCTION fn_generate_debtor_reminder(
  p_invoice_number TEXT,
  p_generated_by_telegram_id BIGINT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  v_debt RECORD;
  v_generated_by UUID;
  v_message TEXT;
BEGIN
  SELECT
    da.id AS debt_id,
    si.invoice_number,
    si.customer_name_snapshot AS customer_name,
    si.customer_phone_snapshot AS customer_phone,
    da.balance,
    da.total_owed,
    si.sold_at
  INTO v_debt
  FROM debt_accounts da
  JOIN sales_invoices si ON si.id = da.invoice_id
  WHERE si.invoice_number = p_invoice_number
    AND da.balance > 0;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No outstanding debt found for invoice %', p_invoice_number;
  END IF;

  IF p_generated_by_telegram_id IS NOT NULL THEN
    SELECT id
    INTO v_generated_by
    FROM app_users
    WHERE telegram_user_id = p_generated_by_telegram_id
      AND is_active = TRUE;
  END IF;

  v_message := format(
    'Hello %s, this is a gentle reminder that invoice %s still has an outstanding balance of NGN %s. Kindly make payment at your earliest convenience. Thank you.',
    v_debt.customer_name,
    v_debt.invoice_number,
    TO_CHAR(v_debt.balance, 'FM9999999990D00')
  );

  INSERT INTO reminder_logs (debt_id, generated_text, generated_by)
  VALUES (v_debt.debt_id, v_message, v_generated_by);

  RETURN v_message;
END;
$$;

COMMIT;
