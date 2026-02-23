require('dotenv').config();

const { Telegraf } = require('telegraf');
const { config } = require('./config');
const { query, closePool } = require('./db');
const { getActor, isAuthorized } = require('./auth');
const { formatCurrency, toUpperSafe } = require('./format');

if (!config.botToken) {
  throw new Error('BOT_TOKEN is required');
}

const bot = new Telegraf(config.botToken);
let lowStockPollInFlight = false;

function getCommandArgs(ctx) {
  const text = ctx.message && ctx.message.text ? ctx.message.text.trim() : '';
  const firstSpace = text.indexOf(' ');

  if (firstSpace === -1) {
    return '';
  }

  return text.slice(firstSpace + 1).trim();
}

function commandGuard(allowedRoles, handler) {
  return async (ctx) => {
    try {
      const actor = await getActor(ctx.from.id);
      if (!isAuthorized(actor, allowedRoles)) {
        await ctx.reply('Access denied. Your Telegram ID is not authorized for this action.');
        return;
      }

      await handler(ctx, actor);
    } catch (error) {
      console.error('command failed', error);
      await ctx.reply(`Request failed: ${error.message}`);
    }
  };
}

bot.start(
  commandGuard(['ADMIN', 'STAFF'], async (ctx, actor) => {
    const shared = [
      '/stock [query|low] - Search inventory or show low stock',
      '/debtors [amount|date] - Outstanding debts',
      '/daily - Today revenue/profit summary',
      '/remind <invoice_no> - Generate reminder text'
    ];

    const adminOnly = [
      '/update restock <sku> <qty> [note]',
      '/update adjust <sku> <delta> [note]',
      '/update price <sku> <new_price>',
      '/update cost <sku> <new_cost>',
      '/pay <invoice_no> <amount> [note]'
    ];

    const message = [
      `Welcome ${actor.fullName || 'User'} (${actor.role})`,
      '',
      'Available commands:',
      ...shared,
      ...(actor.role === 'ADMIN' ? ['', 'Admin commands:', ...adminOnly] : [])
    ].join('\n');

    await ctx.reply(message);
  })
);

bot.help(
  commandGuard(['ADMIN', 'STAFF'], async (ctx) => {
    await ctx.reply('Use /start to see commands for your role.');
  })
);

bot.command(
  'stock',
  commandGuard(['ADMIN', 'STAFF'], async (ctx) => {
    const args = getCommandArgs(ctx);

    if (!args || args.toLowerCase() === 'low') {
      const result = await query(
        `
          SELECT sku, item_name, stock_quantity, low_stock_threshold, selling_price, profit_per_unit
          FROM vw_inventory_overview
          WHERE is_active = TRUE
            AND is_low_stock = TRUE
          ORDER BY stock_quantity ASC, sku ASC
          LIMIT 30
        `
      );

      if (result.rows.length === 0) {
        await ctx.reply('No low-stock items right now.');
        return;
      }

      const lines = result.rows.map((row) => {
        return [
          `${row.sku} - ${row.item_name}`,
          `stock: ${row.stock_quantity} (threshold: ${row.low_stock_threshold})`,
          `sell: ${formatCurrency(row.selling_price)} | profit/unit: ${formatCurrency(row.profit_per_unit)}`
        ].join('\n');
      });

      await ctx.reply(`Low-stock items (${result.rows.length})\n\n${lines.join('\n\n')}`);
      return;
    }

    const pattern = `%${args}%`;
    const result = await query(
      `
        SELECT sku, item_name, brand, model, stock_quantity, selling_price, profit_per_unit, is_low_stock
        FROM vw_inventory_overview
        WHERE is_active = TRUE
          AND (
            sku ILIKE $1
            OR item_name ILIKE $1
            OR brand ILIKE $1
            OR model ILIKE $1
          )
        ORDER BY stock_quantity ASC, sku ASC
        LIMIT 20
      `,
      [pattern]
    );

    if (result.rows.length === 0) {
      await ctx.reply('No inventory match found.');
      return;
    }

    const lines = result.rows.map((row) => {
      const lowFlag = row.is_low_stock ? ' [LOW]' : '';
      return `${row.sku}${lowFlag}\n${row.item_name} (${row.brand} ${row.model})\nstock: ${row.stock_quantity} | sell: ${formatCurrency(row.selling_price)} | profit: ${formatCurrency(row.profit_per_unit)}`;
    });

    await ctx.reply(`Inventory matches (${result.rows.length})\n\n${lines.join('\n\n')}`);
  })
);

bot.command(
  'debtors',
  commandGuard(['ADMIN', 'STAFF'], async (ctx) => {
    const args = getCommandArgs(ctx).toLowerCase();
    const orderBy = args === 'date' ? 'invoice_date ASC, balance DESC' : 'balance DESC, invoice_date ASC';

    const result = await query(
      `
        SELECT invoice_number, customer_name, customer_phone, balance, amount_paid, total_owed, invoice_date
        FROM vw_outstanding_debtors
        ORDER BY ${orderBy}
        LIMIT 30
      `
    );

    if (result.rows.length === 0) {
      await ctx.reply('No outstanding debts.');
      return;
    }

    const lines = result.rows.map((row) => {
      const invoiceDate = String(row.invoice_date).slice(0, 10);
      return [
        `${row.invoice_number} | ${row.customer_name} (${row.customer_phone})`,
        `balance: ${formatCurrency(row.balance)} | paid: ${formatCurrency(row.amount_paid)} / ${formatCurrency(row.total_owed)}`,
        `invoice date: ${invoiceDate}`
      ].join('\n');
    });

    await ctx.reply(`Outstanding debtors (${result.rows.length})\n\n${lines.join('\n\n')}\n\nUse /remind <invoice_no> or /pay <invoice_no> <amount>`);
  })
);

bot.command(
  'daily',
  commandGuard(['ADMIN', 'STAFF'], async (ctx) => {
    const summaryResult = await query('SELECT * FROM fn_daily_summary(CURRENT_DATE)');
    const topItemsResult = await query('SELECT * FROM fn_top_selling_items(CURRENT_DATE, $1)', [5]);

    const summary = summaryResult.rows[0];
    const reportDate = String(summary.report_date).slice(0, 10);
    const topLines = topItemsResult.rows.length
      ? topItemsResult.rows.map((row, index) => `${index + 1}. ${row.sku} - ${row.item_name} | qty: ${row.total_quantity} | value: ${formatCurrency(row.total_value)}`)
      : ['No sales items today yet.'];

    const output = [
      `Daily summary (${reportDate})`,
      `Invoices: ${summary.total_invoices}`,
      `Revenue: ${formatCurrency(summary.total_revenue)}`,
      `Profit: ${formatCurrency(summary.total_profit)}`,
      `Cash: ${formatCurrency(summary.cash_revenue)}`,
      `Credit: ${formatCurrency(summary.credit_revenue)}`,
      '',
      'Top selling items:',
      ...topLines
    ].join('\n');

    await ctx.reply(output);
  })
);

bot.command(
  'update',
  commandGuard(['ADMIN'], async (ctx, actor) => {
    const rawArgs = getCommandArgs(ctx);

    if (!rawArgs) {
      await ctx.reply('Usage: /update restock|adjust|price|cost <sku> <value> [note]');
      return;
    }

    const [actionRaw, skuRaw, valueRaw, ...noteParts] = rawArgs.split(/\s+/);
    const action = String(actionRaw || '').toLowerCase();
    const sku = toUpperSafe(skuRaw);
    const note = noteParts.join(' ').trim();

    if (!sku || !valueRaw) {
      await ctx.reply('Usage: /update restock|adjust|price|cost <sku> <value> [note]');
      return;
    }

    if (action === 'restock') {
      const qty = Number(valueRaw);
      if (!Number.isInteger(qty) || qty <= 0) {
        await ctx.reply('Restock quantity must be a positive integer.');
        return;
      }

      await query(
        'SELECT apply_stock_movement($1, $2, $3, $4, $5, $6)',
        [sku, 'RESTOCK', qty, actor.telegramUserId, note || 'Restock via Telegram', 'BOT_UPDATE']
      );

      await ctx.reply(`Restock recorded for ${sku}: +${qty}`);
      return;
    }

    if (action === 'adjust') {
      const delta = Number(valueRaw);
      if (!Number.isInteger(delta) || delta === 0) {
        await ctx.reply('Adjustment delta must be a non-zero integer (e.g. -2 or 5).');
        return;
      }

      await query(
        'SELECT apply_stock_movement($1, $2, $3, $4, $5, $6)',
        [sku, 'ADJUSTMENT', delta, actor.telegramUserId, note || 'Manual adjustment via Telegram', 'BOT_UPDATE']
      );

      await ctx.reply(`Adjustment recorded for ${sku}: ${delta > 0 ? '+' : ''}${delta}`);
      return;
    }

    if (action === 'price') {
      const price = Number(valueRaw);
      if (!Number.isFinite(price) || price < 0) {
        await ctx.reply('New selling price must be a non-negative number.');
        return;
      }

      const result = await query(
        `
          UPDATE inventory_items
          SET selling_price = $2
          WHERE sku = $1
            AND is_active = TRUE
          RETURNING sku, selling_price, profit_per_unit
        `,
        [sku, price]
      );

      if (result.rows.length === 0) {
        await ctx.reply(`SKU not found or inactive: ${sku}`);
        return;
      }

      const row = result.rows[0];
      await ctx.reply(`Price updated for ${row.sku}. Sell: ${formatCurrency(row.selling_price)} | Profit/unit: ${formatCurrency(row.profit_per_unit)}`);
      return;
    }

    if (action === 'cost') {
      const cost = Number(valueRaw);
      if (!Number.isFinite(cost) || cost < 0) {
        await ctx.reply('New cost price must be a non-negative number.');
        return;
      }

      const result = await query(
        `
          UPDATE inventory_items
          SET cost_price = $2
          WHERE sku = $1
            AND is_active = TRUE
          RETURNING sku, cost_price, profit_per_unit
        `,
        [sku, cost]
      );

      if (result.rows.length === 0) {
        await ctx.reply(`SKU not found or inactive: ${sku}`);
        return;
      }

      const row = result.rows[0];
      await ctx.reply(`Cost updated for ${row.sku}. Cost: ${formatCurrency(row.cost_price)} | Profit/unit: ${formatCurrency(row.profit_per_unit)}`);
      return;
    }

    await ctx.reply('Unknown update action. Use restock, adjust, price, or cost.');
  })
);

bot.command(
  'pay',
  commandGuard(['ADMIN'], async (ctx, actor) => {
    const rawArgs = getCommandArgs(ctx);
    const [invoiceNumber, amountRaw, ...noteParts] = rawArgs.split(/\s+/);
    const note = noteParts.join(' ').trim();

    if (!invoiceNumber || !amountRaw) {
      await ctx.reply('Usage: /pay <invoice_no> <amount> [note]');
      return;
    }

    const amount = Number(amountRaw);
    if (!Number.isFinite(amount) || amount <= 0) {
      await ctx.reply('Payment amount must be a positive number.');
      return;
    }

    await query('SELECT record_debt_payment($1, $2, $3, $4)', [invoiceNumber, amount, actor.telegramUserId, note || 'Payment recorded via Telegram']);

    const debtResult = await query(
      `
        SELECT
          si.invoice_number,
          da.status,
          da.total_owed,
          da.amount_paid,
          da.balance
        FROM debt_accounts da
        JOIN sales_invoices si ON si.id = da.invoice_id
        WHERE si.invoice_number = $1
        LIMIT 1
      `,
      [invoiceNumber]
    );

    if (debtResult.rows.length === 0) {
      await ctx.reply(`Payment recorded, but debt summary for ${invoiceNumber} was not found.`);
      return;
    }

    const debt = debtResult.rows[0];
    await ctx.reply(
      `Payment saved for ${debt.invoice_number}\nStatus: ${debt.status}\nPaid: ${formatCurrency(debt.amount_paid)} / ${formatCurrency(debt.total_owed)}\nBalance: ${formatCurrency(debt.balance)}`
    );
  })
);

bot.command(
  'remind',
  commandGuard(['ADMIN', 'STAFF'], async (ctx, actor) => {
    const invoiceNumber = getCommandArgs(ctx).split(/\s+/)[0];

    if (!invoiceNumber) {
      await ctx.reply('Usage: /remind <invoice_no>');
      return;
    }

    const result = await query('SELECT fn_generate_debtor_reminder($1, $2) AS message', [invoiceNumber, actor.telegramUserId]);
    await ctx.reply(`Reminder text for ${invoiceNumber}:\n\n${result.rows[0].message}\n\nCopy and send externally.`);
  })
);

bot.catch((error) => {
  console.error('telegram bot error', error);
});

async function getAdminTargets() {
  const ids = new Set(config.adminTelegramIds);
  const dbAdmins = await query(`SELECT telegram_user_id FROM app_users WHERE role = 'ADMIN' AND is_active = TRUE`);

  for (const row of dbAdmins.rows) {
    ids.add(Number(row.telegram_user_id));
  }

  return [...ids].filter((id) => Number.isInteger(id) && id > 0);
}

async function sendLowStockAlerts() {
  if (lowStockPollInFlight) {
    return;
  }

  lowStockPollInFlight = true;

  try {
    const lowStockRows = await query('SELECT sku, item_name, stock_quantity, low_stock_threshold FROM vw_low_stock_queue LIMIT 30');

    if (lowStockRows.rows.length === 0) {
      return;
    }

    const adminTargets = await getAdminTargets();
    if (adminTargets.length === 0) {
      return;
    }

    for (const row of lowStockRows.rows) {
      const text = `Low-stock alert\n${row.sku} - ${row.item_name}\nCurrent: ${row.stock_quantity}\nThreshold: ${row.low_stock_threshold}`;
      let delivered = false;

      await Promise.all(
        adminTargets.map((telegramUserId) =>
          bot.telegram
            .sendMessage(telegramUserId, text)
            .then(() => {
              delivered = true;
            })
            .catch((error) => {
              console.error(`failed low-stock alert to ${telegramUserId}`, error.message);
            })
        )
      );

      if (delivered) {
        await query('SELECT mark_low_stock_alert_notified($1)', [row.sku]);
      }
    }
  } finally {
    lowStockPollInFlight = false;
  }
}

setInterval(() => {
  sendLowStockAlerts().catch((error) => {
    console.error('low-stock poll failed', error);
  });
}, 60_000);

(async () => {
  await bot.launch();
  console.log('telegram bot started');

  process.once('SIGINT', async () => {
    bot.stop('SIGINT');
    await closePool();
    process.exit(0);
  });

  process.once('SIGTERM', async () => {
    bot.stop('SIGTERM');
    await closePool();
    process.exit(0);
  });
})();
