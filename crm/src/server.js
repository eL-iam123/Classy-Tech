require('dotenv').config();

const crypto = require('crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const { config } = require('./config');
const { query, withTransaction, closePool } = require('./db');
const {
  NIGERIA_MARKET_PHONE_BRANDS,
  NIGERIA_MARKET_PHONE_MODELS_BY_BRAND,
  NIGERIA_MARKET_PHONE_MODELS
} = require('./brands');

const app = express();
const DEFAULT_INVENTORY_CATEGORIES = [
  'Power Flex',
  'Touch Pad',
  'Sub Board',
  'Screens',
  'Batteries',
  'Speakers',
  'Ports',
  'Charging Ports (Single)',
  'Flex',
  'Screws',
  'IC',
  'Repair Tools',
  'Screwdrivers',
  'Gum / Adhesive',
  'Tools',
  'Cameras',
  'Back Glass',
  'Housing',
  'Accessories',
  'Chargers',
  'Other'
];
const DEFAULT_VARIANT_OPTIONS = ['OEM', 'COPY'];
const IPHONE_VARIANT_OPTIONS = ['GX OLED', 'JK INCELL', 'ZY INCELL', 'DD OLED'];
const TOOL_VARIANT_OPTIONS = ['STANDARD'];
const TOOL_ONLY_CATEGORIES = ['TOOLS', 'REPAIR TOOLS', 'SCREWDRIVERS', 'GUM / ADHESIVE'];
const PHONE_PART_CATEGORY_KEYWORDS = [
  'SCREEN',
  'BATTERY',
  'PORT',
  'FLEX',
  'IC',
  'CAMERA',
  'BACK GLASS',
  'HOUSING',
  'SUB BOARD',
  'TOUCH PAD',
  'POWER FLEX',
  'SPEAKER'
];
const BACK_GLASS_COLOR_OPTIONS_BY_BRAND = {
  APPLE: [
    'JET BLACK',
    'BLACK',
    'MATTE BLACK',
    'SPACE GRAY',
    'SPACE BLACK',
    'BLACK',
    'WHITE',
    'SILVER',
    'GOLD',
    'ROSE GOLD',
    'BLUE',
    'SIERRA BLUE',
    'PACIFIC BLUE',
    'GREEN',
    'MIDNIGHT GREEN',
    'ALPINE GREEN',
    'YELLOW',
    'PINK',
    'CORAL',
    'PURPLE',
    'DEEP PURPLE',
    'TEAL',
    'ULTRAMARINE',
    'MIDNIGHT',
    'STARLIGHT',
    'RED',
    'BLACK TITANIUM',
    'WHITE TITANIUM',
    'NATURAL TITANIUM',
    'DESERT TITANIUM',
    'BLUE TITANIUM'
  ],
  SAMSUNG: [
    'PHANTOM BLACK',
    'GREEN',
    'LAVENDER',
    'CREAM',
    'LIME',
    'SKY BLUE',
    'GRAPHITE',
    'RED',
    'TITANIUM BLACK',
    'TITANIUM GRAY',
    'TITANIUM VIOLET',
    'TITANIUM YELLOW',
    'TITANIUM BLUE',
    'TITANIUM ORANGE',
    'TITANIUM GREEN',
    'ONYX BLACK',
    'MARBLE GRAY',
    'COBALT VIOLET',
    'AMBER YELLOW',
    'SAPPHIRE BLUE',
    'SANDSTONE ORANGE',
    'JADE GREEN',
    'TITANIUM SILVERBLUE',
    'TITANIUM WHITESILVER',
    'TITANIUM PINKGOLD',
    'TITANIUM JETBLACK',
    'TITANIUM JADEGREEN',
    'NAVY',
    'SILVER SHADOW',
    'ICYBLUE',
    'MINT',
    'BLUEBLACK',
    'CORALRED',
    'PINKGOLD'
  ]
};
const BACK_GLASS_GENERIC_COLOR_OPTIONS = [
  'BLACK',
  'WHITE',
  'BLUE',
  'GREEN',
  'RED',
  'PURPLE',
  'GOLD',
  'SILVER',
  'PINK',
  'GRAY'
];
const DEFAULT_TOOL_TYPES = [
  'SCREWDRIVER SET',
  'HEAT GUN',
  'SOLDERING IRON',
  'TWEEZER',
  'SPUDGER / PRY TOOL',
  'OPENING PICK',
  'SUCTION CUP',
  'GLUE / GUM',
  'CLEANING BRUSH',
  'MULTIMETER',
  'SCREW BOX'
];

app.use(express.urlencoded({ extended: false }));
app.use(express.json({ limit: '20mb' }));
app.use(cookieParser());

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCurrency(value) {
  const numeric = Number(value || 0);
  return `₦${numeric.toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function formatPhoneDisplay(value) {
  const cleaned = String(value || '').trim();
  return cleaned || 'N/A';
}

function parseCompatibilityModels(value) {
  const raw = String(value || '');
  if (!raw.trim()) {
    return [];
  }

  const seen = new Set();
  const parsed = [];
  const chunks = raw
    .split(/[\n,;]+/)
    .map((token) => token.trim())
    .filter(Boolean);

  for (const token of chunks) {
    const normalized = token.toUpperCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      parsed.push(normalized);
    }
  }

  return parsed.slice(0, 60);
}

function formatCompatibilityModels(value) {
  if (!Array.isArray(value)) {
    return '';
  }

  return value
    .map((entry) => String(entry || '').trim())
    .filter(Boolean)
    .join(', ');
}

function normalizeVariantInput(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
    .slice(0, 40);
}

function normalizeCategoryName(value) {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

function isToolInventoryCategory(category) {
  const normalized = normalizeCategoryName(category);

  if (!normalized) {
    return false;
  }

  if (TOOL_ONLY_CATEGORIES.includes(normalized)) {
    return true;
  }

  return (
    normalized.includes('TOOL') ||
    normalized.includes('SCREWDRIVER') ||
    normalized.includes('ADHESIVE') ||
    normalized.includes('GUM')
  );
}

function isPhonePartInventoryCategory(category) {
  const normalized = normalizeCategoryName(category);

  if (!normalized) {
    return false;
  }

  return PHONE_PART_CATEGORY_KEYWORDS.some((keyword) => normalized.includes(keyword));
}

function isBackGlassInventoryCategory(category) {
  return normalizeCategoryName(category).includes('BACK GLASS');
}

function resolveBackGlassBrandKey(brand) {
  const normalized = String(brand || '')
    .trim()
    .toUpperCase();

  if (normalized.includes('APPLE')) {
    return 'APPLE';
  }

  if (normalized.includes('SAMSUNG')) {
    return 'SAMSUNG';
  }

  return 'GENERIC';
}

function isIphoneVariantSelection({ brand, model }) {
  const brandText = String(brand || '')
    .trim()
    .toUpperCase();
  const modelText = String(model || '')
    .trim()
    .toUpperCase();

  return brandText === 'APPLE' || modelText.includes('IPHONE');
}

function getAllowedInventoryVariants({ category, brand, model }) {
  if (isBackGlassInventoryCategory(category)) {
    return TOOL_VARIANT_OPTIONS;
  }

  if (!isPhonePartInventoryCategory(category)) {
    return TOOL_VARIANT_OPTIONS;
  }

  return isIphoneVariantSelection({ brand, model }) ? IPHONE_VARIANT_OPTIONS : DEFAULT_VARIANT_OPTIONS;
}

function generateInventoryItemName({ brand, model, partModel, description, backGlassColor, variant }) {
  const brandText = String(brand || '').trim();
  const modelText = String(model || '').trim();
  const partModelText = String(partModel || '').trim();
  const descriptionText = String(description || '').trim();
  const backGlassColorText = String(backGlassColor || '').trim();
  const variantText = String(variant || '')
    .trim()
    .toUpperCase();
  const base = [brandText, modelText, descriptionText, backGlassColorText, partModelText].filter(Boolean).join(' ');

  if (!base) {
    return '';
  }

  if (variantText) {
    return `${base} - ${variantText}`;
  }

  return base;
}

function roundMoney(value) {
  const numeric = Number(value || 0);
  return Number(numeric.toFixed(2));
}

function appendSaleNote(existingNote, addition, maxLength = 500) {
  const existing = String(existingNote || '').trim();
  const extra = String(addition || '').trim();
  if (!extra) {
    return existing || null;
  }

  if (!existing) {
    return extra.slice(0, maxLength);
  }

  const combined = `${existing} | ${extra}`;
  return combined.length <= maxLength ? combined : combined.slice(0, maxLength);
}

function formatDateTimeLagos(value = new Date()) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(value);
}

function generateInvoiceNumber(date = new Date()) {
  const dateParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(date);

  const partMap = {};
  for (const part of dateParts) {
    if (part.type !== 'literal') {
      partMap[part.type] = part.value;
    }
  }

  const stamp = `${partMap.year}${partMap.month}${partMap.day}-${partMap.hour}${partMap.minute}${partMap.second}`;
  const randomSuffix = String(Math.floor(Math.random() * 900) + 100);
  return `INV-${stamp}-${randomSuffix}`;
}

function normalizeSkuToken(rawValue, fallback, maxLength = 4) {
  const token = String(rawValue || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, maxLength);
  return token || fallback;
}

function generateInventorySku({ category, brand, model, itemName, variant }) {
  const categoryToken = normalizeSkuToken(category, 'CAT', 3);
  const brandToken = normalizeSkuToken(brand, 'BRD', 3);
  const modelToken = normalizeSkuToken(model, 'MOD', 4);
  const itemToken = normalizeSkuToken(itemName, 'ITM', 4);
  const variantToken = normalizeSkuToken(variant, 'VAR', 4);
  const timestamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(2, 14);
  const randomSuffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `SKU-${categoryToken}-${brandToken}-${modelToken}-${itemToken}-${variantToken}-${timestamp}-${randomSuffix}`;
}

function isInvoiceNumberConflict(error) {
  const constraint = String((error && error.constraint) || '');
  const detail = String((error && error.detail) || '');
  return (
    error &&
    error.code === '23505' &&
    (constraint.includes('sales_invoices_invoice_number_key') || detail.includes('(invoice_number)'))
  );
}

function isSkuConflict(error) {
  const constraint = String((error && error.constraint) || '');
  const detail = String((error && error.detail) || '');
  return error && error.code === '23505' && (constraint.includes('inventory_items_sku_key') || detail.includes('(sku)'));
}

function renderReceiptPage({ invoice, items, actor = null, autoPrint = false }) {
  const soldAt = String(invoice.sold_at || '').replace('T', ' ').slice(0, 19);
  const phoneLabel = formatPhoneDisplay(invoice.customer_phone_snapshot);
  const goodsSubtotal = items.reduce((sum, item) => sum + Number(item.line_total || 0), 0);
  const vatRate = Number(invoice.vat_rate || 0);
  const vatAmount = Number(invoice.vat_amount || 0);
  const vatLabel = vatRate > 0 ? `VAT (${(vatRate * 100).toFixed(1)}%)` : 'VAT';
  const saleNote = String(invoice.sale_note || '').trim();
  const saleNoteTag = saleNote ? `<div><strong>Note:</strong> ${escapeHtml(saleNote)}</div>` : '';
  const paymentState =
    invoice.sale_type === 'CREDIT'
      ? `${invoice.debt_status || 'UNPAID'} | Paid: ${formatCurrency(invoice.amount_paid || 0)} | Balance: ${formatCurrency(invoice.debt_balance || invoice.total || 0)}`
      : 'Paid in full (CASH)';
  const debtInvoiceAction =
    invoice.sale_type === 'CREDIT'
      ? `<a href="/debts/${encodeURIComponent(String(invoice.invoice_number || ''))}/invoice" target="_blank" rel="noopener">Open Live Debt Invoice</a>`
      : '';

  const itemRows = items.length
    ? items
        .map((item, index) => {
          return `
            <tr>
              <td>${index + 1}</td>
              <td>${escapeHtml(item.sku_snapshot)}</td>
              <td>${escapeHtml(item.item_name_snapshot)}</td>
              <td>${escapeHtml(item.quantity)}</td>
              <td>${escapeHtml(formatCurrency(item.unit_sell_price))}</td>
              <td>${escapeHtml(formatCurrency(item.line_total))}</td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="6">No line items found.</td></tr>';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Receipt ${escapeHtml(invoice.invoice_number)} | Classy Technology</title>
    <style>
      :root {
        --ink: #111827;
        --muted: #4b5563;
        --line: #d1d5db;
        --paper: #ffffff;
        --bg: #f3f4f6;
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        background: var(--bg);
        color: var(--ink);
        font-family: "Segoe UI", Arial, sans-serif;
        font-weight: 600;
        padding: 20px;
      }

      .toolbar {
        max-width: 820px;
        margin: 0 auto 12px;
        display: flex;
        justify-content: space-between;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }

      .toolbar button,
      .toolbar a {
        border: 1px solid #9ca3af;
        border-radius: 8px;
        background: #fff;
        color: #111827;
        padding: 8px 12px;
        font-size: 14px;
        font-weight: 700;
        text-decoration: none;
      }

      .toolbar-right {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }

      .toolbar-right select,
      .toolbar-right input {
        border: 1px solid #9ca3af;
        border-radius: 8px;
        background: #fff;
        color: #111827;
        padding: 8px 10px;
        font-size: 14px;
        font-weight: 700;
      }

      .toolbar-right select,
      .toolbar-right select option {
        text-transform: uppercase;
        font-weight: 800;
      }

      .receipt {
        max-width: 820px;
        margin: 0 auto;
        background: var(--paper);
        border: 1px solid var(--line);
        border-radius: 10px;
        padding: 20px;
      }

      .header {
        display: flex;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
        border-bottom: 1px solid var(--line);
        padding-bottom: 12px;
        margin-bottom: 12px;
      }

      h1 {
        margin: 0 0 4px;
        font-size: 24px;
        font-weight: 800;
      }

      .muted {
        color: var(--muted);
        font-weight: 600;
      }

      .meta {
        font-size: 14px;
        line-height: 1.5;
        font-weight: 700;
      }

      .block {
        margin-bottom: 14px;
      }

      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 14px;
      }

      th,
      td {
        border: 1px solid var(--line);
        padding: 8px;
        text-align: left;
      }

      th {
        background: #f9fafb;
        font-weight: 800;
      }

      .totals {
        margin-top: 12px;
        display: grid;
        gap: 5px;
        justify-content: end;
        font-size: 14px;
      }

      .totals .line {
        display: flex;
        gap: 20px;
        justify-content: space-between;
        min-width: 280px;
      }

      .grand {
        font-weight: 700;
        font-size: 16px;
      }

      .footer {
        margin-top: 18px;
        border-top: 1px solid var(--line);
        padding-top: 10px;
        font-size: 12px;
        color: var(--muted);
        font-weight: 700;
      }

      .hide-profit .profit-sensitive {
        display: none;
      }

      @media print {
        body {
          background: #fff;
          padding: 0;
        }

        .toolbar {
          display: none;
        }

        .receipt {
          border: none;
          border-radius: 0;
          padding: 0;
          max-width: none;
        }
      }
    </style>
  </head>
  <body>
    <div class="toolbar">
      <a href="/sales">Back to Sales</a>
      <div class="toolbar-right">
        ${debtInvoiceAction}
        <select id="telegram-format">
          <option value="pdf">Send PDF</option>
          <option value="image">Send Image</option>
        </select>
        <input id="telegram-chat-id" type="number" placeholder="Telegram chat ID" value="${escapeHtml(actor && actor.telegramUserId ? actor.telegramUserId : '')}" />
        <button type="button" id="send-telegram-receipt">Send to Telegram</button>
        <button type="button" id="toggle-profit">Hide Profit</button>
        <button type="button" onclick="window.print()">Print Receipt</button>
      </div>
      <div id="telegram-send-status" class="muted" style="font-size:12px;flex-basis:100%;"></div>
    </div>

    <section class="receipt">
      <div class="header">
        <div>
          <h1>CLASSY TECHNOLOGY</h1>
          <div class="muted">Sales Receipt</div>
        </div>
        <div class="meta">
          <div><strong>Invoice:</strong> ${escapeHtml(invoice.invoice_number)}</div>
          <div><strong>Date:</strong> ${escapeHtml(soldAt)}</div>
          <div><strong>Type:</strong> ${escapeHtml(invoice.sale_type)}</div>
          <div><strong>Staff:</strong> ${escapeHtml(invoice.staff_name || 'N/A')}</div>
        </div>
      </div>

      <div class="block meta">
        <div><strong>Customer:</strong> ${escapeHtml(invoice.customer_name_snapshot)}</div>
        <div><strong>Phone:</strong> ${escapeHtml(phoneLabel)}</div>
        ${saleNoteTag}
        <div><strong>Payment State:</strong> ${escapeHtml(paymentState)}</div>
      </div>

      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>SKU</th>
            <th>Item</th>
            <th>Qty</th>
            <th>Unit Sell</th>
            <th>Line Total</th>
          </tr>
        </thead>
        <tbody>${itemRows}</tbody>
      </table>

      <div class="totals">
        <div class="line"><span>Goods Subtotal</span><span>${escapeHtml(formatCurrency(goodsSubtotal))}</span></div>
        <div class="line"><span>${escapeHtml(vatLabel)}</span><span>${escapeHtml(formatCurrency(vatAmount))}</span></div>
        <div class="line"><span>Discount</span><span>${escapeHtml(formatCurrency(invoice.discount))}</span></div>
        <div class="line grand"><span>Total</span><span>${escapeHtml(formatCurrency(invoice.total))}</span></div>
        <div class="line profit-sensitive"><span>Total Cost</span><span>${escapeHtml(formatCurrency(invoice.total_cost))}</span></div>
        <div class="line profit-sensitive"><span>Profit</span><span>${escapeHtml(formatCurrency(invoice.profit))}</span></div>
      </div>

      <div class="footer">
        Generated from Classy Technology.
      </div>
    </section>
    <script src="https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js"></script>
    <script src="https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js"></script>
    <script>
      (function () {
        var toggleButton = document.getElementById('toggle-profit');
        var sendButton = document.getElementById('send-telegram-receipt');
        var formatSelect = document.getElementById('telegram-format');
        var chatIdInput = document.getElementById('telegram-chat-id');
        var statusNode = document.getElementById('telegram-send-status');
        var invoiceNumber = ${JSON.stringify(String(invoice.invoice_number || ''))};

        function setStatus(message, isError) {
          if (!statusNode) {
            return;
          }
          statusNode.textContent = message || '';
          statusNode.style.color = isError ? '#9e1c1c' : '#4b5563';
        }

        async function captureReceiptPngDataUrl() {
          if (typeof window.html2canvas !== 'function') {
            throw new Error('Image capture library not available.');
          }
          var receiptNode = document.querySelector('.receipt');
          if (!receiptNode) {
            throw new Error('Receipt section not found.');
          }
          var canvas = await window.html2canvas(receiptNode, {
            scale: 2,
            backgroundColor: '#ffffff',
            useCORS: true
          });
          return canvas.toDataURL('image/png');
        }

        async function buildPdfDataUrlFromPng(pngDataUrl) {
          if (!window.jspdf || !window.jspdf.jsPDF) {
            throw new Error('PDF library not available.');
          }

          var image = await new Promise(function (resolve, reject) {
            var img = new Image();
            img.onload = function () {
              resolve(img);
            };
            img.onerror = function () {
              reject(new Error('Failed to load receipt image for PDF.'));
            };
            img.src = pngDataUrl;
          });

          var jsPDF = window.jspdf.jsPDF;
          var pdf = new jsPDF({ orientation: 'p', unit: 'pt', format: 'a4' });
          var pageWidth = pdf.internal.pageSize.getWidth();
          var pageHeight = pdf.internal.pageSize.getHeight();
          var margin = 20;
          var printableHeight = pageHeight - margin * 2;
          var imageWidth = pageWidth - margin * 2;
          var imageHeight = image.height * (imageWidth / image.width);
          var offsetY = 0;
          var remainingHeight = imageHeight;

          while (remainingHeight > 0) {
            pdf.addImage(pngDataUrl, 'PNG', margin, margin - offsetY, imageWidth, imageHeight);
            remainingHeight -= printableHeight;
            offsetY += printableHeight;
            if (remainingHeight > 0) {
              pdf.addPage();
            }
          }

          return pdf.output('datauristring');
        }

        async function sendReceiptToTelegram() {
          if (!sendButton || !formatSelect || !chatIdInput) {
            return;
          }

          var format = String(formatSelect.value || 'pdf').toLowerCase();
          var chatId = String(chatIdInput.value || '').trim();
          if (!chatId) {
            throw new Error('Enter Telegram chat ID first.');
          }

          setStatus('Preparing receipt file...');
          var pngDataUrl = await captureReceiptPngDataUrl();
          var fileDataUrl = format === 'pdf' ? await buildPdfDataUrlFromPng(pngDataUrl) : pngDataUrl;

          setStatus('Sending to Telegram...');
          var response = await fetch('/sales/' + encodeURIComponent(invoiceNumber) + '/send-telegram', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              format: format,
              chat_id: chatId,
              file_data_url: fileDataUrl
            })
          });

          var payload = await response.json().catch(function () {
            return {};
          });

          if (!response.ok || payload.ok !== true) {
            throw new Error(payload.error || 'Telegram send failed.');
          }

          setStatus('Receipt sent to Telegram successfully.');
        }

        if (toggleButton) {
          toggleButton.addEventListener('click', function () {
            document.body.classList.toggle('hide-profit');
            toggleButton.textContent = document.body.classList.contains('hide-profit') ? 'Show Profit' : 'Hide Profit';
          });
        }

        if (sendButton) {
          sendButton.addEventListener('click', async function () {
            sendButton.disabled = true;
            try {
              await sendReceiptToTelegram();
            } catch (error) {
              setStatus(error && error.message ? error.message : 'Failed to send receipt.', true);
            } finally {
              sendButton.disabled = false;
            }
          });
        }
      })();
    </script>
    ${autoPrint ? '<script>window.addEventListener("load", function () { window.print(); });</script>' : ''}
  </body>
</html>`;
}

function renderDebtInvoicePage({ debt, items, payments, autoPrint = false, generatedAt = new Date() }) {
  const soldAt = String(debt.sold_at || '').replace('T', ' ').slice(0, 19);
  const lastPaymentAt = String(debt.last_payment_at || '').replace('T', ' ').slice(0, 19);
  const phoneLabel = formatPhoneDisplay(debt.customer_phone_snapshot);
  const goodsSubtotal = items.reduce((sum, item) => sum + Number(item.line_total || 0), 0);
  const vatRate = Number(debt.vat_rate || 0);
  const vatAmount = Number(debt.vat_amount || 0);
  const vatLabel = vatRate > 0 ? `VAT (${(vatRate * 100).toFixed(1)}%)` : 'VAT';
  const saleNote = String(debt.sale_note || '').trim();
  const saleNoteTag = saleNote ? `<div><strong>Sale Note:</strong> ${escapeHtml(saleNote)}</div>` : '';
  const encodedInvoiceNumber = encodeURIComponent(String(debt.invoice_number || ''));
  const generatedAtText = formatDateTimeLagos(generatedAt);
  const totalOwedNumeric = Number(debt.total_owed || 0);

  const itemRows = items.length
    ? items
        .map((item, index) => {
          return `
            <tr>
              <td>${index + 1}</td>
              <td>${escapeHtml(item.sku_snapshot)}</td>
              <td>${escapeHtml(item.item_name_snapshot)}</td>
              <td>${escapeHtml(item.quantity)}</td>
              <td>${escapeHtml(formatCurrency(item.unit_sell_price))}</td>
              <td>${escapeHtml(formatCurrency(item.line_total))}</td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="6">No line items found.</td></tr>';

  let runningPaid = 0;
  const paymentRows = payments.length
    ? payments
        .map((payment, index) => {
          const paidAt = String(payment.paid_at || '').replace('T', ' ').slice(0, 19);
          const actor = String(payment.actor_name || '').trim();
          const paidAmount = Number(payment.amount || 0);
          runningPaid += paidAmount;
          const balanceAfter = Math.max(0, totalOwedNumeric - runningPaid);
          return `
            <tr>
              <td>${index + 1}</td>
              <td>${escapeHtml(paidAt || '-')}</td>
              <td>${escapeHtml(formatCurrency(paidAmount))}</td>
              <td>${escapeHtml(formatCurrency(balanceAfter))}</td>
              <td>${escapeHtml(actor || 'Unknown user')}</td>
              <td>${escapeHtml(payment.note || '')}</td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="6">No payments recorded yet.</td></tr>';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Live Debt Invoice ${escapeHtml(debt.invoice_number)} | Classy Technology</title>
    <style>
      :root {
        --ink: #111827;
        --muted: #4b5563;
        --line: #d1d5db;
        --paper: #ffffff;
        --bg: #f3f4f6;
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        background: var(--bg);
        color: var(--ink);
        font-family: "Segoe UI", Arial, sans-serif;
        font-weight: 600;
        padding: 20px;
      }

      .toolbar {
        max-width: 920px;
        margin: 0 auto 12px;
        display: flex;
        justify-content: space-between;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }

      .toolbar button,
      .toolbar a {
        border: 1px solid #9ca3af;
        border-radius: 8px;
        background: #fff;
        color: #111827;
        padding: 8px 12px;
        font-size: 14px;
        font-weight: 700;
        text-decoration: none;
      }

      .toolbar-right {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }

      .sheet {
        max-width: 920px;
        margin: 0 auto;
        background: var(--paper);
        border: 1px solid var(--line);
        border-radius: 10px;
        padding: 20px;
      }

      .header {
        display: flex;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
        border-bottom: 1px solid var(--line);
        padding-bottom: 12px;
        margin-bottom: 12px;
      }

      h1 {
        margin: 0 0 4px;
        font-size: 24px;
        font-weight: 800;
      }

      h2 {
        margin: 18px 0 10px;
        font-size: 16px;
        font-weight: 800;
      }

      .muted {
        color: var(--muted);
        font-weight: 600;
      }

      .meta {
        font-size: 14px;
        line-height: 1.5;
        font-weight: 700;
      }

      .block {
        margin-bottom: 14px;
      }

      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 14px;
      }

      th,
      td {
        border: 1px solid var(--line);
        padding: 8px;
        text-align: left;
      }

      th {
        background: #f9fafb;
        font-weight: 800;
      }

      .totals {
        margin-top: 12px;
        display: grid;
        gap: 5px;
        justify-content: end;
        font-size: 14px;
      }

      .totals .line {
        display: flex;
        gap: 20px;
        justify-content: space-between;
        min-width: 280px;
      }

      .grand {
        font-weight: 700;
        font-size: 16px;
      }

      .footer {
        margin-top: 18px;
        border-top: 1px solid var(--line);
        padding-top: 10px;
        font-size: 12px;
        color: var(--muted);
        font-weight: 700;
      }

      @media print {
        body {
          background: #fff;
          padding: 0;
        }

        .toolbar {
          display: none;
        }

        .sheet {
          border: none;
          border-radius: 0;
          padding: 0;
          max-width: none;
        }
      }
    </style>
  </head>
  <body>
    <div class="toolbar">
      <a href="/debts">Back to Debts</a>
      <div class="toolbar-right">
        <a href="/sales/${encodedInvoiceNumber}/receipt" target="_blank" rel="noopener">Open Sales Receipt</a>
        <button type="button" onclick="window.print()">Print Live Debt Invoice</button>
      </div>
    </div>

    <section class="sheet">
      <div class="header">
        <div>
          <h1>CLASSY TECHNOLOGY</h1>
          <div class="muted">Live Debt Invoice Statement</div>
        </div>
        <div class="meta">
          <div><strong>Invoice:</strong> ${escapeHtml(debt.invoice_number)}</div>
          <div><strong>Invoice Date:</strong> ${escapeHtml(soldAt)}</div>
          <div><strong>Statement Generated:</strong> ${escapeHtml(generatedAtText)} (Lagos)</div>
          <div><strong>Status:</strong> ${escapeHtml(debt.debt_status)}</div>
          <div><strong>Staff:</strong> ${escapeHtml(debt.staff_name || 'N/A')}</div>
        </div>
      </div>

      <div class="block meta">
        <div><strong>Customer:</strong> ${escapeHtml(debt.customer_name_snapshot)}</div>
        <div><strong>Phone:</strong> ${escapeHtml(phoneLabel)}</div>
        ${saleNoteTag}
        <div><strong>Last Payment:</strong> ${escapeHtml(lastPaymentAt || 'No payment yet')}</div>
      </div>

      <h2>Items Sold</h2>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>SKU</th>
            <th>Item</th>
            <th>Qty</th>
            <th>Unit Sell</th>
            <th>Line Total</th>
          </tr>
        </thead>
        <tbody>${itemRows}</tbody>
      </table>

      <div class="totals">
        <div class="line"><span>Goods Subtotal</span><span>${escapeHtml(formatCurrency(goodsSubtotal))}</span></div>
        <div class="line"><span>${escapeHtml(vatLabel)}</span><span>${escapeHtml(formatCurrency(vatAmount))}</span></div>
        <div class="line"><span>Discount</span><span>${escapeHtml(formatCurrency(debt.discount))}</span></div>
        <div class="line"><span>Total Owed</span><span>${escapeHtml(formatCurrency(debt.total_owed))}</span></div>
        <div class="line"><span>Total Paid</span><span>${escapeHtml(formatCurrency(debt.amount_paid))}</span></div>
        <div class="line grand"><span>Balance Due</span><span>${escapeHtml(formatCurrency(debt.debt_balance))}</span></div>
      </div>

      <h2>Payment Ledger</h2>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Paid At</th>
            <th>Amount</th>
            <th>Balance After</th>
            <th>Recorded By</th>
            <th>Note</th>
          </tr>
        </thead>
        <tbody>${paymentRows}</tbody>
      </table>

      <div class="footer">
        Live calculation snapshot generated at ${escapeHtml(generatedAtText)} (Africa/Lagos).
      </div>
    </section>
    ${autoPrint ? '<script>window.addEventListener("load", function () { window.print(); });</script>' : ''}
  </body>
</html>`;
}

function renderSaleEditPage({ invoice, items, returnHistory, selectableItems = [], actor = null }) {
  const soldAt = String(invoice.sold_at || '').replace('T', ' ').slice(0, 19);
  const phoneLabel = formatPhoneDisplay(invoice.customer_phone_snapshot);
  const encodedInvoiceNumber = encodeURIComponent(String(invoice.invoice_number || ''));
  const invoiceSaleType = String(invoice.sale_type || 'CASH').toUpperCase();
  const isCreditSale = invoiceSaleType === 'CREDIT';
  const canCancelSale = Boolean(actor && actor.role === 'ADMIN');
  const returnableItems = items.filter((item) => Number(item.returnable_qty || 0) > 0);
  const hasReturnableItems = returnableItems.length > 0;
  const saleVatRate = Number(invoice.vat_rate || 0);
  const saleDiscount = Number(invoice.discount || 0);
  const hasSelectableItems = selectableItems.length > 0;
  const isCancelledSale = String(invoice.sale_note || '')
    .toUpperCase()
    .includes('[CANCELLED');
  const selectableItemsJson = JSON.stringify(
    selectableItems.map((item) => ({
      sku: String(item.sku || '').trim().toUpperCase(),
      category: item.category || '',
      brand: item.brand || '',
      model: item.model || '',
      compatibility_models: Array.isArray(item.compatibility_models) ? item.compatibility_models : [],
      item_name: item.item_name || '',
      variant: String(item.variant || '').toUpperCase(),
      selling_price: Number(item.selling_price || 0),
      stock_quantity: Number(item.stock_quantity || 0)
    }))
  ).replace(/</g, '\\u003c');

  const returnableOptionTags = returnableItems
    .map((item) => {
      const label = `${item.sku_snapshot} - ${item.item_name_snapshot} | returnable ${item.returnable_qty} | unit ${formatCurrency(item.unit_sell_price)}`;
      return `<option value="${escapeHtml(item.sku_snapshot)}" data-max="${escapeHtml(item.returnable_qty)}" data-sell="${escapeHtml(item.unit_sell_price)}">${escapeHtml(
        label.toUpperCase()
      )}</option>`;
    })
    .join('');

  const itemRows = items.length
    ? items
        .map((item, index) => {
          return `
            <tr>
              <td>${index + 1}</td>
              <td>${escapeHtml(item.sku_snapshot)}</td>
              <td>${escapeHtml(item.item_name_snapshot)}</td>
              <td>${escapeHtml(item.quantity)}</td>
              <td>${escapeHtml(item.returned_qty)}</td>
              <td><strong>${escapeHtml(item.returnable_qty)}</strong></td>
              <td>${escapeHtml(formatCurrency(item.unit_sell_price))}</td>
              <td>${escapeHtml(formatCurrency(item.line_total))}</td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="8">No line items found.</td></tr>';

  const returnRows = returnHistory.length
    ? returnHistory
        .map((entry, index) => {
          const createdAt = String(entry.created_at || '').replace('T', ' ').slice(0, 19);
          const movementTag = String(entry.reference_type || 'SALE_RETURN')
            .replace('SALE_', '')
            .trim();
          return `
            <tr>
              <td>${index + 1}</td>
              <td>${escapeHtml(createdAt)}</td>
              <td>${escapeHtml(entry.sku_snapshot)}</td>
              <td>${escapeHtml(movementTag)}</td>
              <td>${escapeHtml(entry.quantity_delta)}</td>
              <td>${escapeHtml(entry.actor_name || 'Unknown user')}</td>
              <td>${escapeHtml(entry.note || '')}</td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="7">No return/cancel adjustments yet.</td></tr>';

  const debtInfo = isCreditSale
    ? `
      <div class="block meta">
        <div><strong>Debt Status:</strong> ${escapeHtml(invoice.debt_status || 'UNPAID')}</div>
        <div><strong>Total Owed:</strong> ${escapeHtml(formatCurrency(invoice.total_owed || 0))}</div>
        <div><strong>Amount Paid:</strong> ${escapeHtml(formatCurrency(invoice.amount_paid || 0))}</div>
        <div><strong>Balance:</strong> ${escapeHtml(formatCurrency(invoice.debt_balance || 0))}</div>
      </div>
    `
    : '';

  const cancellationWarning = isCancelledSale
    ? '<div class="warning">THIS SALE IS MARKED AS CANCELLED. ADDING OR RETURNING ITEMS IS DISABLED.</div>'
    : '';
  const cancellationRoleHint = canCancelSale
    ? ''
    : '<div class="warning">Only ADMIN can cancel a sale.</div>';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Edit Sale ${escapeHtml(invoice.invoice_number)} | Classy Technology</title>
    <style>
      :root {
        --ink: #111827;
        --muted: #4b5563;
        --line: #d1d5db;
        --paper: #ffffff;
        --bg: #f3f4f6;
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        background: var(--bg);
        color: var(--ink);
        font-family: "Segoe UI", Arial, sans-serif;
        font-weight: 600;
        padding: 20px;
      }

      .toolbar {
        max-width: 980px;
        margin: 0 auto 12px;
        display: flex;
        justify-content: space-between;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }

      .toolbar button,
      .toolbar a {
        border: 1px solid #9ca3af;
        border-radius: 8px;
        background: #fff;
        color: #111827;
        padding: 8px 12px;
        font-size: 14px;
        font-weight: 700;
        text-decoration: none;
        text-transform: uppercase;
      }

      .sheet {
        max-width: 980px;
        margin: 0 auto;
        background: var(--paper);
        border: 1px solid var(--line);
        border-radius: 10px;
        padding: 20px;
      }

      .header {
        display: flex;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
        border-bottom: 1px solid var(--line);
        padding-bottom: 12px;
        margin-bottom: 12px;
      }

      h1 {
        margin: 0 0 4px;
        font-size: 24px;
        font-weight: 800;
      }

      h2 {
        margin: 18px 0 10px;
        font-size: 16px;
        font-weight: 800;
      }

      .muted {
        color: var(--muted);
        font-weight: 600;
      }

      .meta {
        font-size: 14px;
        line-height: 1.5;
        font-weight: 700;
      }

      .block {
        margin-bottom: 14px;
      }

      .row {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
      }

      .row > * {
        flex: 1;
        min-width: 180px;
      }

      input,
      select,
      button {
        font: inherit;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid #bcc8db;
        background: #fff;
        font-weight: 700;
      }

      select,
      select option {
        text-transform: uppercase;
        font-weight: 800;
      }

      button {
        border-color: #0754c7;
        background: #0754c7;
        color: #fff;
        cursor: pointer;
        text-transform: uppercase;
      }

      button.secondary {
        background: #fff;
        color: #0754c7;
        border-color: #9cb7e6;
      }

      button.danger {
        background: #fff1f1;
        color: #9e1c1c;
        border-color: #f0b2b2;
      }

      .hint {
        margin-top: 6px;
        font-size: 13px;
        color: var(--muted);
        font-weight: 700;
      }

      .warning {
        margin-top: 8px;
        padding: 8px 10px;
        border: 1px solid #f3d6af;
        border-radius: 8px;
        background: #fff4e6;
        color: #975a16;
        font-size: 13px;
        font-weight: 700;
      }

      .sale-row-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }

      .sale-row-actions button {
        font-size: 12px;
        padding: 6px 8px;
      }

      .table-wrap {
        overflow-x: auto;
      }

      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 14px;
      }

      th,
      td {
        border: 1px solid var(--line);
        padding: 8px;
        text-align: left;
      }

      th {
        background: #f9fafb;
        font-weight: 800;
      }

      @media print {
        body {
          background: #fff;
          padding: 0;
        }

        .toolbar,
        .edit-card {
          display: none;
        }

        .sheet {
          border: none;
          border-radius: 0;
          padding: 0;
          max-width: none;
        }
      }
    </style>
  </head>
  <body>
    <div class="toolbar">
      <a href="/sales">Back to Sales</a>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <a href="/sales/${encodedInvoiceNumber}/receipt" target="_blank" rel="noopener">Print Receipt</a>
        ${isCreditSale ? `<a href="/debts/${encodedInvoiceNumber}/invoice" target="_blank" rel="noopener">Open Live Debt Invoice</a>` : ''}
      </div>
    </div>

    <section class="sheet">
      <div class="header">
        <div>
          <h1>Edit Sale / Customer Return</h1>
          <div class="muted">Use return adjustments to correct sold quantities.</div>
        </div>
        <div class="meta">
          <div><strong>Invoice:</strong> ${escapeHtml(invoice.invoice_number)}</div>
          <div><strong>Date:</strong> ${escapeHtml(soldAt)}</div>
          <div><strong>Type:</strong> ${escapeHtml(invoice.sale_type)}</div>
          <div><strong>Customer:</strong> ${escapeHtml(invoice.customer_name_snapshot)}</div>
          <div><strong>Phone:</strong> ${escapeHtml(phoneLabel)}</div>
          <div><strong>Staff:</strong> ${escapeHtml(invoice.staff_name || 'N/A')}</div>
          <div><strong>Total:</strong> ${escapeHtml(formatCurrency(invoice.total || 0))}</div>
        </div>
      </div>

      ${debtInfo}
      ${cancellationWarning}

      <div class="edit-card">
        <h2>Delete Invoice</h2>
        <form action="/sales/${encodedInvoiceNumber}/cancel" method="post">
          <div class="row">
            <input name="cancel_note" maxlength="500" placeholder="DELETE REASON (OPTIONAL)" ${isCancelledSale || !canCancelSale ? 'disabled' : ''} />
            <button class="danger" type="submit" ${isCancelledSale || !canCancelSale ? 'disabled' : ''}>Delete Invoice (Admin Only)</button>
          </div>
        </form>
        ${cancellationRoleHint}
        <div class="warning">
          This performs a safe delete: reverses remaining sold quantities back to stock and sets invoice totals to zero.
        </div>
      </div>

      <div class="edit-card">
        <h2>Add New Sale Items To This Invoice</h2>
        <form action="/sales/${encodedInvoiceNumber}/add-items" method="post">
          <div class="row">
            <select id="append-payment-type" name="append_payment_type" ${isCancelledSale ? 'disabled' : ''}>
              <option value="INVOICE_DEFAULT">USE INVOICE TYPE (${escapeHtml(invoiceSaleType)})</option>
              <option value="CASH">PAY WITH CASH (NOW)</option>
              <option value="CREDIT">PAY WITH CREDIT (OWE BALANCE)</option>
            </select>
            <input name="append_note" maxlength="500" placeholder="NOTE FOR THIS ADDITION (OPTIONAL)" />
          </div>
          <div class="hint" id="append-payment-hint"></div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Qty</th>
                  <th>Unit Sell</th>
                  <th>Stock Left</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody id="append-lines"></tbody>
            </table>
          </div>
          <div class="row">
            <button class="secondary" type="button" id="append-add-line" ${hasSelectableItems && !isCancelledSale ? '' : 'disabled'}>Add Item Line</button>
            <button type="submit" ${hasSelectableItems && !isCancelledSale ? '' : 'disabled'}>Add To Invoice</button>
          </div>
          <div class="hint">VAT RATE: ${(saleVatRate * 100).toFixed(2)}% | DISCOUNT STAYS: ${escapeHtml(formatCurrency(saleDiscount))}</div>
          <div class="hint" id="append-preview">ADDED GOODS: ₦0.00 | ADDED VAT: ₦0.00 | TOTAL ADDITION: ₦0.00</div>
          ${
            hasSelectableItems
              ? ''
              : '<div class="warning">NO ACTIVE INVENTORY ITEMS WITH STOCK ARE AVAILABLE TO ADD.</div>'
          }
        </form>
      </div>

      <div class="edit-card">
        <h2>Apply Return Adjustment</h2>
        <form action="/sales/${encodedInvoiceNumber}/return" method="post">
          <div class="row">
            <select id="return-sku" name="sku" required ${hasReturnableItems && !isCancelledSale ? '' : 'disabled'}>
              <option value="">SELECT ITEM TO RETURN</option>
              ${returnableOptionTags}
            </select>
            <input id="return-qty" name="quantity" type="number" min="1" step="1" placeholder="RETURN QTY" required ${hasReturnableItems && !isCancelledSale ? '' : 'disabled'} />
            <input id="return-note" name="note" placeholder="NOTE (OPTIONAL)" ${isCancelledSale ? 'disabled' : ''} />
            <button type="submit" ${hasReturnableItems && !isCancelledSale ? '' : 'disabled'}>Apply Return</button>
          </div>
        </form>
        <div class="hint" id="return-preview">SELECT AN ITEM TO PREVIEW RETURN GOODS VALUE.</div>
        ${
          hasReturnableItems
            ? ''
            : '<div class="warning">NO RETURNABLE QUANTITY LEFT ON THIS INVOICE.</div>'
        }
        ${
          isCreditSale
            ? '<div class="warning">FOR CREDIT SALES: RETURN IS BLOCKED IF AMOUNT PAID ALREADY EXCEEDS THE NEW ADJUSTED TOTAL.</div>'
            : ''
        }
      </div>

      <h2>Invoice Items</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>SKU</th>
              <th>Item</th>
              <th>Sold Qty</th>
              <th>Returned Qty</th>
              <th>Returnable Qty</th>
              <th>Unit Sell</th>
              <th>Line Total</th>
            </tr>
          </thead>
          <tbody>${itemRows}</tbody>
        </table>
      </div>

      <h2>Return History</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Time</th>
              <th>SKU</th>
              <th>Type</th>
              <th>Qty</th>
              <th>Actor</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>${returnRows}</tbody>
        </table>
      </div>
    </section>

    <script>
      (function () {
        var appendItems = ${selectableItemsJson};
        var invoiceVatRate = Number(${saleVatRate}) || 0;
        var invoiceSaleType = ${JSON.stringify(invoiceSaleType)};
        var isCreditSale = invoiceSaleType === 'CREDIT';
        var isCancelledSale = ${isCancelledSale ? 'true' : 'false'};

        function formatMoney(value) {
          var numeric = Number(value || 0);
          return '₦' + numeric.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }

        function initReturnPreview() {
          var skuSelect = document.getElementById('return-sku');
          var qtyInput = document.getElementById('return-qty');
          var preview = document.getElementById('return-preview');
          if (!skuSelect || !qtyInput || !preview) {
            return;
          }

          if (isCancelledSale) {
            preview.textContent = 'SALE IS CANCELLED. RETURN ACTIONS ARE DISABLED.';
            return;
          }

          function updatePreview() {
            var option = skuSelect.options[skuSelect.selectedIndex];
            if (!option || !option.value) {
              qtyInput.max = '';
              preview.textContent = 'SELECT AN ITEM TO PREVIEW RETURN GOODS VALUE.';
              return;
            }

            var maxQty = Number(option.getAttribute('data-max') || 0);
            var unitSell = Number(option.getAttribute('data-sell') || 0);
            if (maxQty > 0) {
              qtyInput.max = String(maxQty);
              if (!qtyInput.value || Number(qtyInput.value) < 1) {
                qtyInput.value = '1';
              }
              if (Number(qtyInput.value) > maxQty) {
                qtyInput.value = String(maxQty);
              }
            } else {
              qtyInput.max = '';
            }

            var qty = Number(qtyInput.value || 0);
            var value = qty > 0 ? qty * unitSell : 0;
            preview.textContent = 'RETURNABLE: ' + maxQty + ' | UNIT: ' + formatMoney(unitSell) + ' | GOODS VALUE: ' + formatMoney(value);
          }

          skuSelect.addEventListener('change', updatePreview);
          qtyInput.addEventListener('input', updatePreview);
          updatePreview();
        }

        function initAppendItems() {
          var lineContainer = document.getElementById('append-lines');
          var addLineButton = document.getElementById('append-add-line');
          var preview = document.getElementById('append-preview');
          var paymentSelect = document.getElementById('append-payment-type');
          var paymentHint = document.getElementById('append-payment-hint');
          if (!lineContainer || !addLineButton || !preview) {
            return;
          }

          function updatePaymentHint() {
            if (!paymentSelect || !paymentHint) {
              return;
            }

            var selected = String(paymentSelect.value || 'INVOICE_DEFAULT').toUpperCase();
            var resolved = selected === 'INVOICE_DEFAULT' ? invoiceSaleType : selected;

            if (resolved === 'CREDIT') {
              if (isCreditSale) {
                paymentHint.textContent = 'PAYMENT MODE: CREDIT. ADDED ITEMS INCREASE DEBT BALANCE.';
              } else {
                paymentHint.textContent = 'PAYMENT MODE: CREDIT. THIS CASH INVOICE WILL CONVERT TO CREDIT; OLD TOTAL STAYS AS PAID.';
              }
              return;
            }

            if (isCreditSale) {
              paymentHint.textContent = 'PAYMENT MODE: CASH. ADDED ITEMS ARE MARKED PAID NOW; DEBT BALANCE STAYS UNCHANGED.';
              return;
            }

            paymentHint.textContent = 'PAYMENT MODE: CASH. ADDED ITEMS ARE PAID IMMEDIATELY.';
          }

          function recalcAddedTotals() {
            var addedGoods = 0;
            var rows = lineContainer.querySelectorAll('tr');

            rows.forEach(function (row) {
              var select = row.querySelector('select[name="item_sku"]');
              if (!select || !select.value) {
                return;
              }
              var qty = Number((row.querySelector('input[name="item_qty"]') || {}).value || 0);
              var sell = Number((row.querySelector('input[name="item_price"]') || {}).value || 0);
              if (qty > 0 && sell >= 0) {
                addedGoods += qty * sell;
              }
            });

            var addedVat = addedGoods * invoiceVatRate;
            var addedTotal = addedGoods + addedVat;
            preview.textContent =
              'ADDED GOODS: ' +
              formatMoney(addedGoods) +
              ' | ADDED VAT: ' +
              formatMoney(addedVat) +
              ' | TOTAL ADDITION: ' +
              formatMoney(addedTotal);
          }

          function createAppendLine() {
            var row = document.createElement('tr');
            row.innerHTML =
              '<td><select name="item_sku" class="append-item-select" required></select></td>' +
              '<td><input name="item_qty" type="number" min="1" step="1" value="1" required /></td>' +
              '<td><input name="item_price" type="number" min="0" step="0.01" list="money-presets" required /></td>' +
              '<td><input type="text" class="append-item-stock" readonly /></td>' +
              '<td><div class="sale-row-actions"><button class="secondary append-line-clear" type="button">Clear</button><button class="danger append-line-remove" type="button">Remove</button></div></td>';

            var select = row.querySelector('.append-item-select');
            var qtyInput = row.querySelector('input[name="item_qty"]');
            var priceInput = row.querySelector('input[name="item_price"]');
            var stockInput = row.querySelector('.append-item-stock');
            var clearButton = row.querySelector('.append-line-clear');
            var removeButton = row.querySelector('.append-line-remove');

            select.innerHTML = '';
            var initial = document.createElement('option');
            initial.value = '';
            initial.textContent = 'SELECT ITEM';
            select.appendChild(initial);

            appendItems.forEach(function (item) {
              var option = document.createElement('option');
              option.value = item.sku;
              option.dataset.sell = String(item.selling_price || 0);
              option.dataset.stock = String(item.stock_quantity || 0);
              var compatibilitySuffix =
                Array.isArray(item.compatibility_models) && item.compatibility_models.length > 0
                  ? ' | COMPAT: ' + item.compatibility_models.join(', ')
                  : '';
              option.textContent = (
                item.category +
                ' | ' +
                item.brand +
                ' | ' +
                item.model +
                ' | ' +
                item.item_name +
                ' - ' +
                item.variant +
                ' (' +
                formatMoney(item.selling_price) +
                ')' +
                compatibilitySuffix
              ).toUpperCase();
              select.appendChild(option);
            });

            function syncFromSelection() {
              var option = select.options[select.selectedIndex];
              if (!option || !option.value) {
                priceInput.value = '';
                stockInput.value = '';
                recalcAddedTotals();
                return;
              }
              priceInput.value = Number(option.dataset.sell || 0).toFixed(2);
              stockInput.value = String(option.dataset.stock || '');
              recalcAddedTotals();
            }

            function clearLine() {
              select.value = '';
              qtyInput.value = '1';
              priceInput.value = '';
              stockInput.value = '';
              recalcAddedTotals();
            }

            select.addEventListener('change', syncFromSelection);
            qtyInput.addEventListener('input', recalcAddedTotals);
            priceInput.addEventListener('input', recalcAddedTotals);
            clearButton.addEventListener('click', clearLine);
            removeButton.addEventListener('click', function () {
              if (lineContainer.children.length <= 1) {
                clearLine();
                return;
              }
              row.remove();
              recalcAddedTotals();
            });

            return row;
          }

          if (!appendItems.length) {
            addLineButton.disabled = true;
            if (paymentSelect) {
              paymentSelect.disabled = true;
            }
            recalcAddedTotals();
            updatePaymentHint();
            return;
          }

          if (isCancelledSale) {
            addLineButton.disabled = true;
            if (paymentSelect) {
              paymentSelect.disabled = true;
            }
            preview.textContent = 'SALE IS CANCELLED. ADD-ITEM ACTIONS ARE DISABLED.';
            updatePaymentHint();
            return;
          }

          lineContainer.appendChild(createAppendLine());
          addLineButton.addEventListener('click', function () {
            lineContainer.appendChild(createAppendLine());
          });
          if (paymentSelect) {
            paymentSelect.addEventListener('change', updatePaymentHint);
          }
          updatePaymentHint();
          recalcAddedTotals();
        }

        initAppendItems();
        initReturnPreview();
      })();
    </script>
  </body>
</html>`;
}

function renderEndOfDaySummaryPage({
  reportDate,
  summary,
  topItems,
  invoices,
  debtPayments,
  debtPaymentTotals,
  autoPrint = false,
  generatedAt = new Date()
}) {
  const reportDateText = String(reportDate || summary.report_date || '').slice(0, 10);
  const generatedAtText = formatDateTimeLagos(generatedAt);

  const topRows = topItems.length
    ? topItems
        .map((row, index) => {
          return `
            <tr>
              <td>${index + 1}</td>
              <td>${escapeHtml(row.sku)}</td>
              <td>${escapeHtml(row.item_name)}</td>
              <td>${escapeHtml(row.total_quantity)}</td>
              <td>${escapeHtml(formatCurrency(row.total_value))}</td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="5">No sales items for this date.</td></tr>';

  const invoiceRows = invoices.length
    ? invoices
        .map((row) => {
          return `
            <tr>
              <td>${escapeHtml(row.invoice_number)}</td>
              <td>${escapeHtml(row.customer_name_snapshot)}</td>
              <td>${escapeHtml(row.sale_type)}</td>
              <td>${escapeHtml(formatCurrency(row.total))}</td>
              <td>${escapeHtml(formatCurrency(row.profit))}</td>
              <td>${escapeHtml(String(row.sold_at || '').replace('T', ' ').slice(0, 19))}</td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="6">No invoices for this date.</td></tr>';

  const debtPaymentRows = debtPayments.length
    ? debtPayments
        .map((row, index) => {
          return `
            <tr>
              <td>${index + 1}</td>
              <td>${escapeHtml(row.invoice_number)}</td>
              <td>${escapeHtml(row.customer_name)}</td>
              <td>${escapeHtml(formatCurrency(row.amount))}</td>
              <td>${escapeHtml(String(row.paid_at || '').replace('T', ' ').slice(0, 19))}</td>
              <td>${escapeHtml(row.actor_name || 'Unknown user')}</td>
              <td>${escapeHtml(row.note || '')}</td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="7">No debt payments recorded for this date.</td></tr>';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>End of Day Summary ${escapeHtml(reportDateText)} | Classy Technology</title>
    <style>
      :root {
        --ink: #111827;
        --muted: #4b5563;
        --line: #d1d5db;
        --paper: #ffffff;
        --bg: #f3f4f6;
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        background: var(--bg);
        color: var(--ink);
        font-family: "Segoe UI", Arial, sans-serif;
        font-weight: 600;
        padding: 20px;
      }

      .toolbar {
        max-width: 980px;
        margin: 0 auto 12px;
        display: flex;
        justify-content: space-between;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }

      .toolbar button,
      .toolbar a {
        border: 1px solid #9ca3af;
        border-radius: 8px;
        background: #fff;
        color: #111827;
        padding: 8px 12px;
        font-size: 14px;
        font-weight: 700;
        text-decoration: none;
      }

      .toolbar form {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
      }

      .toolbar input {
        border: 1px solid #9ca3af;
        border-radius: 8px;
        background: #fff;
        color: #111827;
        padding: 8px 10px;
        font-size: 14px;
        font-weight: 700;
      }

      .sheet {
        max-width: 980px;
        margin: 0 auto;
        background: var(--paper);
        border: 1px solid var(--line);
        border-radius: 10px;
        padding: 20px;
      }

      .header {
        display: flex;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
        border-bottom: 1px solid var(--line);
        padding-bottom: 12px;
        margin-bottom: 12px;
      }

      h1 {
        margin: 0 0 4px;
        font-size: 24px;
        font-weight: 800;
      }

      h2 {
        margin: 18px 0 10px;
        font-size: 16px;
        font-weight: 800;
      }

      .muted {
        color: var(--muted);
        font-weight: 600;
      }

      .meta {
        font-size: 14px;
        line-height: 1.5;
        font-weight: 700;
      }

      .kpis {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 8px;
      }

      .kpi {
        border: 1px solid var(--line);
        border-radius: 8px;
        padding: 10px;
        background: #f9fafb;
      }

      .kpi .label {
        color: var(--muted);
        font-size: 12px;
        text-transform: uppercase;
        font-weight: 800;
      }

      .kpi .value {
        font-weight: 700;
        margin-top: 4px;
      }

      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 14px;
      }

      th,
      td {
        border: 1px solid var(--line);
        padding: 8px;
        text-align: left;
      }

      th {
        background: #f9fafb;
        font-weight: 800;
      }

      .footer {
        margin-top: 18px;
        border-top: 1px solid var(--line);
        padding-top: 10px;
        font-size: 12px;
        color: var(--muted);
        font-weight: 700;
      }

      @media print {
        body {
          background: #fff;
          padding: 0;
        }

        .toolbar {
          display: none;
        }

        .sheet {
          border: none;
          border-radius: 0;
          padding: 0;
          max-width: none;
        }
      }
    </style>
  </head>
  <body>
    <div class="toolbar">
      <a href="/">Back to Dashboard</a>
      <form method="get" action="/reports/eod">
        <input type="date" name="date" value="${escapeHtml(reportDateText)}" />
        <button type="submit">Load Date</button>
        <a href="/reports/eod">Today</a>
      </form>
      <button type="button" onclick="window.print()">Print EOD Summary</button>
    </div>

    <section class="sheet">
      <div class="header">
        <div>
          <h1>CLASSY TECHNOLOGY</h1>
          <div class="muted">End of Day Summary</div>
        </div>
        <div class="meta">
          <div><strong>Report Date:</strong> ${escapeHtml(reportDateText)}</div>
          <div><strong>Generated:</strong> ${escapeHtml(generatedAtText)} (Lagos)</div>
        </div>
      </div>

      <div class="kpis">
        <div class="kpi"><div class="label">Invoices</div><div class="value">${escapeHtml(summary.total_invoices)}</div></div>
        <div class="kpi"><div class="label">Revenue</div><div class="value">${escapeHtml(formatCurrency(summary.total_revenue))}</div></div>
        <div class="kpi"><div class="label">Profit</div><div class="value">${escapeHtml(formatCurrency(summary.total_profit))}</div></div>
        <div class="kpi"><div class="label">Cash Sales</div><div class="value">${escapeHtml(formatCurrency(summary.cash_revenue))}</div></div>
        <div class="kpi"><div class="label">Credit Sales</div><div class="value">${escapeHtml(formatCurrency(summary.credit_revenue))}</div></div>
        <div class="kpi"><div class="label">Debt Payments</div><div class="value">${escapeHtml(formatCurrency(debtPaymentTotals.total_collected))}</div></div>
        <div class="kpi"><div class="label">Payment Count</div><div class="value">${escapeHtml(debtPaymentTotals.payment_count)}</div></div>
      </div>

      <h2>Top Selling Items</h2>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>SKU</th>
            <th>Item</th>
            <th>Qty</th>
            <th>Value</th>
          </tr>
        </thead>
        <tbody>${topRows}</tbody>
      </table>

      <h2>Sales Invoices (${escapeHtml(summary.total_invoices)})</h2>
      <table>
        <thead>
          <tr>
            <th>Invoice</th>
            <th>Customer</th>
            <th>Type</th>
            <th>Total</th>
            <th>Profit</th>
            <th>Date/Time</th>
          </tr>
        </thead>
        <tbody>${invoiceRows}</tbody>
      </table>

      <h2>Debt Payments Collected (${escapeHtml(debtPaymentTotals.payment_count)})</h2>
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Invoice</th>
            <th>Customer</th>
            <th>Amount</th>
            <th>Paid At</th>
            <th>Recorded By</th>
            <th>Note</th>
          </tr>
        </thead>
        <tbody>${debtPaymentRows}</tbody>
      </table>

      <div class="footer">
        Generated from Classy Technology reports module.
      </div>
    </section>
    ${autoPrint ? '<script>window.addEventListener("load", function () { window.print(); });</script>' : ''}
  </body>
</html>`;
}

function parsePositiveInteger(rawValue, fieldName) {
  const value = Number(rawValue);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive integer`);
  }
  return value;
}

function parseInteger(rawValue, fieldName) {
  const value = Number(rawValue);
  if (!Number.isInteger(value)) {
    throw new Error(`${fieldName} must be an integer`);
  }
  return value;
}

function parseNonNegativeNumber(rawValue, fieldName) {
  const value = Number(rawValue);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${fieldName} must be a non-negative number`);
  }
  return value;
}

function parseBase64DataUrl(rawDataUrl) {
  const dataUrl = String(rawDataUrl || '').trim();
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);

  if (!match) {
    throw new Error('Invalid file payload format.');
  }

  const mimeType = String(match[1] || '').toLowerCase();
  const base64 = match[2];
  const buffer = Buffer.from(base64, 'base64');

  if (!buffer.length) {
    throw new Error('Uploaded file payload is empty.');
  }

  return { mimeType, buffer };
}

async function sendTelegramFile({ botToken, chatId, format, fileBuffer, fileName, mimeType, caption }) {
  const endpoint = format === 'image' ? 'sendPhoto' : 'sendDocument';
  const fileField = format === 'image' ? 'photo' : 'document';

  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) {
    form.append('caption', caption);
  }
  form.append(fileField, new Blob([fileBuffer], { type: mimeType }), fileName);

  const response = await fetch(`https://api.telegram.org/bot${botToken}/${endpoint}`, {
    method: 'POST',
    body: form
  });
  const payload = await response.json().catch(() => ({}));

  if (!response.ok || payload.ok !== true) {
    const description = payload && payload.description ? String(payload.description) : 'Telegram API request failed.';
    throw new Error(description);
  }

  return payload.result;
}

async function fetchInvoiceReceiptData(invoiceNumber) {
  const normalizedInvoiceNumber = String(invoiceNumber || '')
    .trim()
    .toUpperCase();

  if (!normalizedInvoiceNumber) {
    throw new Error('Invoice number is required.');
  }

  const invoiceResult = await query(
    `
      SELECT
        si.id,
        si.invoice_number,
        si.customer_name_snapshot,
        si.customer_phone_snapshot,
        si.sale_note,
        si.sale_type,
        si.subtotal,
        si.discount,
        si.vat_rate,
        si.vat_amount,
        si.total,
        si.total_cost,
        si.profit,
        si.sold_at,
        au.full_name AS staff_name,
        da.status AS debt_status,
        da.amount_paid,
        da.balance AS debt_balance
      FROM sales_invoices si
      LEFT JOIN app_users au ON au.id = si.staff_user_id
      LEFT JOIN debt_accounts da ON da.invoice_id = si.id
      WHERE si.invoice_number = $1
      LIMIT 1
    `,
    [normalizedInvoiceNumber]
  );

  if (invoiceResult.rows.length === 0) {
    throw new Error(`Invoice not found: ${normalizedInvoiceNumber}`);
  }

  const invoice = invoiceResult.rows[0];
  const itemsResult = await query(
    `
      SELECT
        sku_snapshot,
        item_name_snapshot,
        quantity,
        unit_sell_price,
        unit_cost_price,
        line_total,
        line_profit
      FROM sales_invoice_items
      WHERE invoice_id = $1
      ORDER BY item_name_snapshot ASC, sku_snapshot ASC
    `,
    [invoice.id]
  );

  return {
    invoice,
    items: itemsResult.rows
  };
}

async function fetchDebtInvoiceData(invoiceNumber) {
  const normalizedInvoiceNumber = String(invoiceNumber || '')
    .trim()
    .toUpperCase();

  if (!normalizedInvoiceNumber) {
    throw new Error('Invoice number is required.');
  }

  const debtResult = await query(
    `
      SELECT
        si.id,
        si.invoice_number,
        si.customer_name_snapshot,
        si.customer_phone_snapshot,
        si.sale_note,
        si.sale_type,
        si.subtotal,
        si.discount,
        si.vat_rate,
        si.vat_amount,
        si.total,
        si.total_cost,
        si.profit,
        si.sold_at,
        au.full_name AS staff_name,
        da.id AS debt_id,
        da.status AS debt_status,
        da.total_owed,
        da.amount_paid,
        da.balance AS debt_balance,
        da.last_payment_at
      FROM sales_invoices si
      JOIN debt_accounts da ON da.invoice_id = si.id
      LEFT JOIN app_users au ON au.id = si.staff_user_id
      WHERE si.invoice_number = $1
      LIMIT 1
    `,
    [normalizedInvoiceNumber]
  );

  if (debtResult.rows.length === 0) {
    throw new Error(`Debt account not found: ${normalizedInvoiceNumber}`);
  }

  const debt = debtResult.rows[0];

  const itemsResult = await query(
    `
      SELECT
        sku_snapshot,
        item_name_snapshot,
        quantity,
        unit_sell_price,
        unit_cost_price,
        line_total,
        line_profit
      FROM sales_invoice_items
      WHERE invoice_id = $1
      ORDER BY item_name_snapshot ASC, sku_snapshot ASC
    `,
    [debt.id]
  );

  const paymentsResult = await query(
    `
      SELECT
        dp.amount,
        dp.paid_at,
        dp.note,
        au.full_name AS actor_name
      FROM debt_payments dp
      LEFT JOIN app_users au ON au.id = dp.actor_user_id
      WHERE dp.debt_id = $1
      ORDER BY dp.paid_at ASC, dp.created_at ASC, dp.id ASC
    `,
    [debt.debt_id]
  );

  return {
    debt,
    items: itemsResult.rows,
    payments: paymentsResult.rows
  };
}

function setFlash(res, type, message) {
  const payload = Buffer.from(JSON.stringify({ type, message }), 'utf8').toString('base64url');
  res.cookie('crm_flash', payload, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/'
  });
}

function getFlash(req, res) {
  const encoded = req.cookies.crm_flash;
  if (!encoded) {
    return null;
  }

  res.clearCookie('crm_flash', { path: '/' });

  try {
    const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
    const payload = JSON.parse(decoded);
    if (!payload || !payload.message) {
      return null;
    }
    return {
      type: payload.type === 'success' ? 'success' : 'error',
      message: String(payload.message)
    };
  } catch (_error) {
    return null;
  }
}

function renderPage({ title, actor, flash, body, activeNav }) {
  const actorTag = actor
    ? `<div class="actor">${escapeHtml(actor.fullName)} <span class="badge ${actor.role === 'ADMIN' ? 'badge-admin' : 'badge-staff'}">${escapeHtml(actor.role)}</span></div>`
    : '';

  const flashTag = flash
    ? `<div class="flash ${flash.type === 'success' ? 'flash-success' : 'flash-error'}">${escapeHtml(flash.message)}</div>`
    : '';

  const nav = actor
    ? `
      <div class="header-controls">
        <nav>
          <a class="${activeNav === 'dashboard' ? 'active' : ''}" href="/">Dashboard</a>
          <a class="${activeNav === 'inventory' ? 'active' : ''}" href="/inventory">Inventory</a>
          <a class="${activeNav === 'sales' ? 'active' : ''}" href="/sales">Sales</a>
          <a class="${activeNav === 'debts' ? 'active' : ''}" href="/debts">Debts</a>
          <a class="${activeNav === 'reports' ? 'active' : ''}" href="/reports/eod">Reports</a>
          ${actor.role === 'ADMIN' ? `<a class="${activeNav === 'users' ? 'active' : ''}" href="/users">Users</a>` : ''}
        </nav>
        <form action="/logout" method="post" class="logout-form">
          <button class="secondary" type="submit">Logout</button>
        </form>
      </div>
    `
    : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)} | Classy Technology</title>
    <style>
      :root {
        --bg: #f3f6fb;
        --card: #ffffff;
        --ink: #162133;
        --muted: #5a6d86;
        --brand: #0754c7;
        --brand-soft: #eaf2ff;
        --line: #d3deef;
        --success-bg: #e8f6ec;
        --success-ink: #115a2b;
        --error-bg: #fdecec;
        --error-ink: #9e1c1c;
        --warn-bg: #fff4e6;
        --warn-ink: #975a16;
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        font-family: "Segoe UI", "Trebuchet MS", sans-serif;
        background: var(--bg);
        color: var(--ink);
        line-height: 1.45;
        font-weight: 600;
      }

      .container {
        max-width: 1280px;
        margin: 0 auto;
        padding: 20px;
      }

      header {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        align-items: flex-start;
        gap: 12px;
        margin-bottom: 18px;
        background: linear-gradient(140deg, #ffffff 0%, #f6f9ff 100%);
        border: 1px solid var(--line);
        border-radius: 14px;
        padding: 14px 16px;
      }

      h1 {
        margin: 0;
        font-size: 26px;
        letter-spacing: 0.2px;
        font-weight: 800;
      }

      .subtitle {
        margin: 6px 0 0;
        color: var(--muted);
        font-size: 13px;
        font-weight: 700;
      }

      .header-controls {
        display: flex;
        gap: 10px;
        align-items: center;
        flex-wrap: wrap;
      }

      nav {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
      }

      nav a {
        text-decoration: none;
        color: var(--muted);
        padding: 8px 12px;
        border-radius: 8px;
        border: 1px solid #d8e3f5;
        background: #fff;
        font-size: 14px;
        font-weight: 700;
      }

      nav a.active {
        color: var(--brand);
        background: var(--brand-soft);
        border-color: #b6cbf6;
        font-weight: 600;
      }

      .actor {
        color: var(--muted);
        font-size: 14px;
        margin-top: 8px;
        font-weight: 700;
      }

      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
        gap: 14px;
      }

      .kpi-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
        gap: 12px;
      }

      .kpi-card {
        border: 1px solid var(--line);
        background: #f9fbff;
        border-radius: 12px;
        padding: 12px;
      }

      .kpi-label {
        color: var(--muted);
        font-size: 12px;
        text-transform: uppercase;
        letter-spacing: 0.5px;
        font-weight: 800;
      }

      .kpi-number {
        margin-top: 4px;
        font-weight: 700;
        font-size: 21px;
      }

      .card {
        background: var(--card);
        border: 1px solid var(--line);
        border-radius: 12px;
        padding: 16px;
      }

      .card h2 {
        margin-top: 0;
        font-size: 18px;
        font-weight: 800;
      }

      .muted {
        color: var(--muted);
        font-weight: 600;
      }

      .page-intro {
        margin: 0 0 10px;
        color: var(--muted);
        font-weight: 700;
      }

      .flash {
        margin-bottom: 14px;
        border-radius: 10px;
        padding: 10px 12px;
        border: 1px solid transparent;
      }

      .flash-success {
        background: var(--success-bg);
        color: var(--success-ink);
        border-color: #b7e4c3;
      }

      .flash-error {
        background: var(--error-bg);
        color: var(--error-ink);
        border-color: #f5bcbc;
      }

      form {
        display: grid;
        gap: 8px;
      }

      .row {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
      }

      .row > * {
        flex: 1;
        min-width: 140px;
      }

      input,
      select,
      textarea,
      button {
        font: inherit;
        padding: 8px 10px;
        border-radius: 8px;
        border: 1px solid #bcc8db;
        background: #fff;
        font-weight: 700;
      }

      select,
      select option {
        text-transform: uppercase;
        font-weight: 800;
      }

      input:focus,
      select:focus,
      textarea:focus {
        outline: 2px solid #d9e7ff;
        border-color: #97b6ec;
      }

      textarea {
        min-height: 120px;
        resize: vertical;
      }

      button {
        border-color: var(--brand);
        background: var(--brand);
        color: #fff;
        cursor: pointer;
        font-weight: 600;
      }

      button.secondary {
        background: #fff;
        color: var(--brand);
      }

      button.danger {
        background: #fff1f1;
        color: #9e1c1c;
        border-color: #f0b2b2;
      }

      .logout-form {
        display: inline-block;
      }

      .logout-form button {
        padding: 6px 10px;
      }

      .table-wrap {
        overflow-x: auto;
      }

      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 14px;
      }

      th,
      td {
        border-bottom: 1px solid var(--line);
        padding: 8px;
        text-align: left;
        vertical-align: top;
      }

      th {
        position: sticky;
        top: 0;
        background: #f8fbff;
        z-index: 1;
        font-weight: 800;
      }

      .brand-group-row td {
        background: #eef3ff;
        color: #1e3a8a;
        font-size: 12px;
        font-weight: 800;
        letter-spacing: 0.3px;
        text-transform: uppercase;
      }

      .badge {
        display: inline-block;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 12px;
        border: 1px solid var(--line);
        background: #fff;
        font-weight: 700;
      }

      .badge-low {
        color: #8a1c1c;
        border-color: #f0b2b2;
        background: #fff3f3;
      }

      .badge-admin {
        color: #1d4ed8;
        border-color: #c8d8ff;
        background: #eef3ff;
      }

      .badge-staff {
        color: #047857;
        border-color: #b6eadb;
        background: #ecfdf5;
      }

      .badge-success {
        color: #14532d;
        border-color: #b7e4c3;
        background: #eaf8ef;
      }

      .badge-warning {
        color: var(--warn-ink);
        border-color: #f3d6af;
        background: var(--warn-bg);
      }

      .badge-danger {
        color: #8a1c1c;
        border-color: #f0b2b2;
        background: #fff1f1;
      }

      .section-title {
        margin: 0 0 10px;
        font-weight: 800;
      }

      .small {
        font-size: 12px;
        font-weight: 700;
      }

      .tips {
        margin: 0;
        padding-left: 18px;
        color: var(--muted);
        font-size: 13px;
        font-weight: 700;
      }

      .tips li {
        margin: 4px 0;
      }

      .actions-grid {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 12px;
        align-items: start;
      }

      .actions-grid > form {
        min-width: 0;
        border: 1px solid var(--line);
        background: #f8fbff;
        border-radius: 10px;
        padding: 10px;
      }

      .actions-grid > form .small {
        display: block;
        margin-bottom: 2px;
        color: var(--ink);
        font-weight: 600;
      }

      .actions-grid > form input,
      .actions-grid > form select,
      .actions-grid > form textarea,
      .actions-grid > form button {
        width: 100%;
        min-width: 0;
      }

      .actions-grid > form button {
        margin-top: 2px;
      }

      .link-btn {
        display: inline-block;
        border: 1px solid #b8caf0;
        color: var(--brand);
        background: #eff5ff;
        padding: 5px 9px;
        border-radius: 8px;
        text-decoration: none;
        font-size: 12px;
        font-weight: 700;
      }

      .link-btn.danger {
        border-color: #f0b2b2;
        color: #9e1c1c;
        background: #fff1f1;
      }

      .table-actions {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: 6px;
      }

      .table-actions form {
        margin: 0;
      }

      .filter-pills {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
      }

      .filter-btn {
        display: inline-block;
        border: 1px solid #b8caf0;
        color: var(--brand);
        background: #eff5ff;
        padding: 6px 11px;
        border-radius: 999px;
        text-decoration: none;
        font-size: 12px;
        font-weight: 700;
      }

      .filter-btn.active {
        color: #fff;
        background: var(--brand);
        border-color: var(--brand);
      }

      .choice-row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }

      .choice-pill {
        position: relative;
      }

      .choice-pill input {
        position: absolute;
        opacity: 0;
        pointer-events: none;
      }

      .choice-pill span {
        display: inline-block;
        border: 1px solid #bcc8db;
        background: #fff;
        border-radius: 999px;
        padding: 8px 12px;
        cursor: pointer;
        font-size: 13px;
        font-weight: 700;
      }

      .choice-pill input:checked + span {
        border-color: #91b3ec;
        background: var(--brand-soft);
        color: var(--brand);
        font-weight: 600;
      }

      code {
        background: #f1f4fa;
        border: 1px solid #dce4f1;
        border-radius: 6px;
        padding: 1px 6px;
      }

      .quick-links {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 10px;
      }

      .quick-amount-row {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 6px;
      }

      .quick-amount-btn {
        border: 1px solid #b8caf0;
        color: var(--brand);
        background: #eff5ff;
        border-radius: 999px;
        padding: 3px 9px;
        font-size: 11px;
        font-weight: 600;
      }

      .submit-actions {
        display: flex;
        gap: 8px;
        flex-wrap: wrap;
      }

      .sale-row-actions {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .sale-validation {
        margin-top: 10px;
        border-radius: 8px;
        border: 1px solid #b8caf0;
        background: #eff5ff;
        color: #1e3a8a;
        padding: 8px 10px;
        font-size: 12px;
        font-weight: 700;
      }

      .sale-validation.warning {
        border-color: #f3d6af;
        background: #fff8ed;
        color: #8a5b00;
      }

      .sale-validation.error {
        border-color: #f0b2b2;
        background: #fff1f1;
        color: #9e1c1c;
      }

      tr.sale-row-stock-error td {
        background: #fff5f5;
      }

      .number-indicator {
        margin-top: 4px;
        color: var(--muted);
        font-size: 12px;
        font-weight: 700;
        line-height: 1.2;
      }

      .number-indicator.invalid {
        color: var(--error-ink);
      }

      .fold-card {
        padding: 0;
        overflow: hidden;
      }

      .fold-card > summary {
        list-style: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        cursor: pointer;
        padding: 14px 16px;
        user-select: none;
      }

      .fold-card > summary::-webkit-details-marker {
        display: none;
      }

      .fold-title {
        font-size: 18px;
        font-weight: 800;
      }

      .fold-subtitle {
        color: var(--muted);
        font-size: 12px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.4px;
      }

      .fold-indicator {
        color: var(--brand);
        font-size: 12px;
        font-weight: 800;
        text-transform: uppercase;
        letter-spacing: 0.4px;
      }

      .fold-body {
        padding: 0 16px 16px;
        border-top: 1px solid var(--line);
      }

      @media (max-width: 1180px) {
        .actions-grid {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }

      @media (max-width: 820px) {
        th,
        td {
          font-size: 12px;
        }

        header {
          padding: 12px;
        }

        .actions-grid {
          grid-template-columns: 1fr;
        }
      }
    </style>
  </head>
  <body>
    <div class="container">
      <header>
        <div>
          <h1>CLASSY TECHNOLOGY</h1>
          <p class="subtitle">Inventory and credit operations workspace</p>
          ${actorTag}
        </div>
        ${nav}
      </header>
      ${flashTag}
      <datalist id="money-presets">
        <option value="500"></option>
        <option value="1000"></option>
        <option value="1500"></option>
        <option value="2000"></option>
        <option value="2500"></option>
        <option value="3000"></option>
        <option value="5000"></option>
        <option value="10000"></option>
      </datalist>
      ${body}
      <script>
        (function () {
          function isNumericInput(element) {
            return element && element.tagName === 'INPUT' && element.type === 'number';
          }

          function isMoneyField(input) {
            const token = [input.name, input.id, input.placeholder, input.className]
              .join(' ')
              .toLowerCase();
            return /(price|cost|amount|discount|total|owed|payment|vat|revenue|profit|balance|sell)/.test(token);
          }

          function formatNumberText(input) {
            const raw = String(input.value || '').trim();
            if (!raw) {
              return '';
            }

            const numeric = Number(raw);
            if (!Number.isFinite(numeric)) {
              return 'Enter a valid number';
            }

            const hasDecimals = raw.includes('.') || String(input.step || '').includes('.');
            const options = hasDecimals
              ? { minimumFractionDigits: 2, maximumFractionDigits: 2 }
              : { maximumFractionDigits: 0 };
            const formattedCore = Math.abs(numeric).toLocaleString('en-NG', options);
            const formatted = numeric < 0 ? '-' + formattedCore : formattedCore;

            if (isMoneyField(input)) {
              return formatted + ' Naira';
            }
            return formatted;
          }

          function bindNumberInput(input) {
            if (!isNumericInput(input)) {
              return;
            }
            if (input.dataset.numberIndicatorBound === '1') {
              return;
            }

            input.dataset.numberIndicatorBound = '1';
            const indicator = document.createElement('div');
            indicator.className = 'number-indicator';
            indicator.hidden = true;
            indicator.setAttribute('aria-live', 'polite');
            input.insertAdjacentElement('afterend', indicator);

            function refreshIndicator() {
              const text = formatNumberText(input);
              if (!text) {
                indicator.hidden = true;
                indicator.textContent = '';
                indicator.classList.remove('invalid');
                return;
              }

              indicator.hidden = false;
              indicator.textContent = text;
              indicator.classList.toggle('invalid', text === 'Enter a valid number');
            }

            input.addEventListener('input', refreshIndicator);
            input.addEventListener('change', refreshIndicator);
            refreshIndicator();
          }

          function bindAllNumberInputs(rootNode) {
            if (!rootNode || !rootNode.querySelectorAll) {
              return;
            }
            rootNode.querySelectorAll('input[type="number"]').forEach(bindNumberInput);
          }

          bindAllNumberInputs(document);

          if (window.MutationObserver) {
            const observer = new MutationObserver(function (mutations) {
              mutations.forEach(function (mutation) {
                mutation.addedNodes.forEach(function (node) {
                  if (!node || node.nodeType !== 1) {
                    return;
                  }
                  if (isNumericInput(node)) {
                    bindNumberInput(node);
                  }
                  bindAllNumberInputs(node);
                });
              });
            });
            observer.observe(document.body, { childList: true, subtree: true });
          }

          document.addEventListener(
            'submit',
            function (event) {
              const form = event.target;
              if (!form || form.tagName !== 'FORM') {
                return;
              }

              const method = String(form.getAttribute('method') || 'get').toLowerCase();
              if (method !== 'post') {
                return;
              }

              if (form.dataset.submitting === '1') {
                event.preventDefault();
                return;
              }

              if (typeof form.checkValidity === 'function' && !form.checkValidity()) {
                return;
              }

              form.dataset.submitting = '1';
              const submitButtons = form.querySelectorAll('button[type="submit"], input[type="submit"]');
              submitButtons.forEach(function (button) {
                button.dataset.submitLocked = '1';
                button.disabled = true;
              });

              const submitter = event.submitter || document.activeElement;
              if (submitter && submitter.tagName === 'BUTTON') {
                submitter.dataset.originalText = submitter.textContent;
                submitter.textContent = 'Processing...';
              } else if (submitter && submitter.tagName === 'INPUT') {
                submitter.dataset.originalText = submitter.value;
                submitter.value = 'Processing...';
              }
            },
            true
          );
        })();
      </script>
    </div>
  </body>
</html>`;
}

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

async function resolveActorByTelegramId(rawId) {
  const telegramId = Number(rawId);

  if (!Number.isInteger(telegramId) || telegramId <= 0) {
    return null;
  }

  const result = await query(
    `
      SELECT id, full_name, telegram_user_id, role
      FROM app_users
      WHERE telegram_user_id = $1
        AND is_active = TRUE
      LIMIT 1
    `,
    [telegramId]
  );

  if (result.rows.length === 0) {
    return null;
  }

  const row = result.rows[0];
  return {
    id: row.id,
    fullName: row.full_name,
    telegramUserId: Number(row.telegram_user_id),
    role: row.role
  };
}

function requireRoles(roles) {
  return (req, res, next) => {
    if (!req.actor || !roles.includes(req.actor.role)) {
      setFlash(res, 'error', 'You are not allowed to perform this action.');
      res.redirect('/');
      return;
    }
    next();
  };
}

async function bootstrapUsersFromEnv() {
  for (const adminId of config.adminTelegramIds) {
    await query(
      `
        INSERT INTO app_users (full_name, telegram_user_id, role, is_active)
        VALUES ($1, $2, 'ADMIN', TRUE)
        ON CONFLICT (telegram_user_id)
        DO UPDATE SET
          role = 'ADMIN',
          is_active = TRUE,
          full_name = COALESCE(NULLIF(app_users.full_name, ''), EXCLUDED.full_name)
      `,
      [`Env Admin ${adminId}`, adminId]
    );
  }

  for (const staffId of config.staffTelegramIds) {
    await query(
      `
        INSERT INTO app_users (full_name, telegram_user_id, role, is_active)
        VALUES ($1, $2, 'STAFF', TRUE)
        ON CONFLICT (telegram_user_id)
        DO UPDATE SET
          role = CASE
            WHEN app_users.role = 'ADMIN' THEN 'ADMIN'
            ELSE 'STAFF'
          END,
          is_active = TRUE,
          full_name = COALESCE(NULLIF(app_users.full_name, ''), EXCLUDED.full_name)
      `,
      [`Env Staff ${staffId}`, staffId]
    );
  }
}

async function ensureSalesInvoiceAdjustmentSupport() {
  await query(`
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
  `);
}

async function ensureInventoryCompatibilitySupport() {
  await query(`
    ALTER TABLE inventory_items
    ADD COLUMN IF NOT EXISTS compatibility_models TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
  `);

  await query(`
    DROP VIEW IF EXISTS vw_inventory_overview;
  `);

  await query(`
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
  `);
}

app.get(
  '/health',
  asyncRoute(async (_req, res) => {
    await query('SELECT 1');
    res.json({ ok: true });
  })
);

app.get(
  '/login',
  asyncRoute(async (req, res) => {
    const existingActor = await resolveActorByTelegramId(req.cookies[config.cookieName]);
    if (existingActor) {
      res.redirect('/');
      return;
    }

    const flash = getFlash(req, res);
    const body = `
      <div class="card" style="max-width:520px;margin:40px auto;">
        <h2 class="section-title">Sign in to CRM</h2>
        <p class="page-intro">Use your Telegram user ID that is registered in <code>app_users</code>.</p>
        <ul class="tips">
          <li>Admin IDs in <code>ADMIN_TELEGRAM_IDS</code> are auto-added on startup.</li>
          <li>If login fails, ask an admin to create/activate your user in the <code>Users</code> page.</li>
        </ul>
        <form action="/login" method="post">
          <label class="small">Telegram User ID</label>
          <input name="telegram_user_id" type="number" placeholder="Example: 123456789" required />
          <button type="submit">Login</button>
        </form>
      </div>
    `;

    res.send(
      renderPage({
        title: 'Login',
        actor: null,
        flash,
        activeNav: '',
        body
      })
    );
  })
);

app.post(
  '/login',
  asyncRoute(async (req, res) => {
    const actor = await resolveActorByTelegramId(req.body.telegram_user_id);

    if (!actor) {
      setFlash(res, 'error', 'Login failed. Telegram ID is not registered or inactive.');
      res.redirect('/login');
      return;
    }

    res.cookie(config.cookieName, String(actor.telegramUserId), {
      httpOnly: true,
      sameSite: 'lax',
      path: '/'
    });

    setFlash(res, 'success', `Welcome ${actor.fullName}.`);
    res.redirect('/');
  })
);

app.post('/logout', (req, res) => {
  res.clearCookie(config.cookieName, { path: '/' });
  setFlash(res, 'success', 'Logged out.');
  res.redirect('/login');
});

app.use(
  asyncRoute(async (req, res, next) => {
    if (req.path === '/login' || req.path === '/health') {
      next();
      return;
    }

    const actor = await resolveActorByTelegramId(req.cookies[config.cookieName]);

    if (!actor) {
      setFlash(res, 'error', 'Please login first.');
      res.redirect('/login');
      return;
    }

    req.actor = actor;
    res.locals.flash = getFlash(req, res);

    next();
  })
);

app.get(
  '/',
  asyncRoute(async (req, res) => {
    const summaryResult = await query(
      `
        SELECT
          COUNT(*)::INT AS total_invoices,
          COALESCE(SUM(total), 0)::NUMERIC(12, 2) AS total_revenue,
          COALESCE(SUM(profit), 0)::NUMERIC(12, 2) AS total_profit,
          COALESCE(SUM(CASE WHEN sale_type = 'CASH' THEN total ELSE 0 END), 0)::NUMERIC(12, 2) AS cash_revenue,
          COALESCE(SUM(CASE WHEN sale_type = 'CREDIT' THEN total ELSE 0 END), 0)::NUMERIC(12, 2) AS credit_revenue
        FROM sales_invoices
        WHERE sold_at::DATE = CURRENT_DATE
          AND COALESCE(UPPER(sale_note), '') NOT LIKE '%[CANCELLED%'
      `
    );
    const topItemsResult = await query(
      `
        SELECT
          sii.sku_snapshot AS sku,
          sii.item_name_snapshot AS item_name,
          COALESCE(SUM(sii.quantity), 0)::INT AS total_quantity,
          COALESCE(SUM(sii.line_total), 0)::NUMERIC(12, 2) AS total_value
        FROM sales_invoice_items sii
        JOIN sales_invoices si ON si.id = sii.invoice_id
        WHERE si.sold_at::DATE = CURRENT_DATE
          AND COALESCE(UPPER(si.sale_note), '') NOT LIKE '%[CANCELLED%'
        GROUP BY sii.sku_snapshot, sii.item_name_snapshot
        ORDER BY total_quantity DESC, total_value DESC, sii.item_name_snapshot ASC
        LIMIT $1
      `,
      [5]
    );
    const lowStockResult = await query(
      `
        SELECT COUNT(*)::INT AS count
        FROM vw_inventory_overview
        WHERE is_active = TRUE
          AND is_low_stock = TRUE
      `
    );
    const debtResult = await query(
      `
        SELECT
          COUNT(*)::INT AS count,
          COALESCE(SUM(balance), 0)::NUMERIC(12, 2) AS total_balance
        FROM vw_outstanding_debtors
      `
    );
    const recentInvoicesResult = await query(
      `
        SELECT invoice_number, customer_name_snapshot, sale_type, total, sold_at
        FROM sales_invoices
        WHERE COALESCE(UPPER(sale_note), '') NOT LIKE '%[CANCELLED%'
        ORDER BY sold_at DESC
        LIMIT 10
      `
    );

    const summary = summaryResult.rows[0];
    const lowStockCount = lowStockResult.rows[0].count;
    const debtCount = debtResult.rows[0].count;
    const debtBalance = debtResult.rows[0].total_balance;

    const topRows = topItemsResult.rows.length
      ? topItemsResult.rows
          .map(
            (row, index) =>
              `<tr>
                <td>${index + 1}</td>
                <td>${escapeHtml(row.sku)}</td>
                <td>${escapeHtml(row.item_name)}</td>
                <td>${escapeHtml(row.total_quantity)}</td>
                <td>${escapeHtml(formatCurrency(row.total_value))}</td>
              </tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="muted">No sales for today yet.</td></tr>';

    const invoiceRows = recentInvoicesResult.rows.length
      ? recentInvoicesResult.rows
          .map(
            (row) =>
              `<tr>
                <td>${escapeHtml(row.invoice_number)}</td>
                <td>${escapeHtml(row.customer_name_snapshot)}</td>
                <td>${escapeHtml(row.sale_type)}</td>
                <td>${escapeHtml(formatCurrency(row.total))}</td>
                <td>${escapeHtml(String(row.sold_at).replace('T', ' ').slice(0, 19))}</td>
              </tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="muted">No invoices yet.</td></tr>';

    const body = `
      <div class="card">
        <h2 class="section-title">Daily Snapshot</h2>
        <p class="page-intro">Use this order for daily work: <strong>Inventory</strong> -> <strong>Sales</strong> -> <strong>Debts</strong>.</p>
        <div class="quick-links">
          <a class="link-btn" href="/inventory">Go to Inventory</a>
          <a class="link-btn" href="/sales">Record a Sale</a>
          <a class="link-btn" href="/debts">Check Debtors</a>
          <a class="link-btn" href="/reports/eod">End of Day Summary</a>
          ${req.actor.role === 'ADMIN' ? '<a class="link-btn" href="/users">Manage Users</a>' : ''}
        </div>
      </div>

      <div class="kpi-grid" style="margin-top:14px;">
        <div class="kpi-card">
          <div class="kpi-label">Invoices Today</div>
          <div class="kpi-number">${escapeHtml(summary.total_invoices)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Revenue</div>
          <div class="kpi-number">${escapeHtml(formatCurrency(summary.total_revenue))}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Profit</div>
          <div class="kpi-number">${escapeHtml(formatCurrency(summary.total_profit))}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Cash Sales</div>
          <div class="kpi-number">${escapeHtml(formatCurrency(summary.cash_revenue))}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Credit Sales</div>
          <div class="kpi-number">${escapeHtml(formatCurrency(summary.credit_revenue))}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Outstanding Debt</div>
          <div class="kpi-number">${escapeHtml(formatCurrency(debtBalance))}</div>
        </div>
      </div>

      <div class="grid" style="margin-top:14px;">
        <div class="card">
          <h2 class="section-title">Risk Queue</h2>
          <p>Low-stock items: <strong>${escapeHtml(lowStockCount)}</strong></p>
          <p>Outstanding debtors: <strong>${escapeHtml(debtCount)}</strong></p>
          <p class="muted small">Use Inventory low-stock view and Debts page to clear these first.</p>
        </div>
      </div>

      <div class="card" style="margin-top:14px;">
        <h2 class="section-title">Top Selling Items (Today)</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>SKU</th>
                <th>Item</th>
                <th>Qty</th>
                <th>Value</th>
              </tr>
            </thead>
            <tbody>${topRows}</tbody>
          </table>
        </div>
      </div>

      <div class="card" style="margin-top:14px;">
        <h2 class="section-title">Recent Invoices</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Customer</th>
                <th>Type</th>
                <th>Total</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>${invoiceRows}</tbody>
          </table>
        </div>
      </div>
    `;

    res.send(
      renderPage({
        title: 'Dashboard',
        actor: req.actor,
        flash: res.locals.flash,
        activeNav: 'dashboard',
        body
      })
    );
  })
);

app.get(
  '/reports/eod',
  asyncRoute(async (req, res) => {
    const reportDateRaw = String(req.query.date || '').trim();
    const reportDate = reportDateRaw === '' ? null : reportDateRaw;
    const autoPrint = req.query.autoprint === '1' || req.query.autoprint === 'true';

    if (reportDate && !/^\d{4}-\d{2}-\d{2}$/.test(reportDate)) {
      throw new Error('Report date must use YYYY-MM-DD format.');
    }

    const summaryResult = await query(
      `
        SELECT
          COALESCE($1::DATE, CURRENT_DATE) AS report_date,
          COUNT(*)::INT AS total_invoices,
          COALESCE(SUM(total), 0)::NUMERIC(12, 2) AS total_revenue,
          COALESCE(SUM(profit), 0)::NUMERIC(12, 2) AS total_profit,
          COALESCE(SUM(CASE WHEN sale_type = 'CASH' THEN total ELSE 0 END), 0)::NUMERIC(12, 2) AS cash_revenue,
          COALESCE(SUM(CASE WHEN sale_type = 'CREDIT' THEN total ELSE 0 END), 0)::NUMERIC(12, 2) AS credit_revenue
        FROM sales_invoices
        WHERE sold_at::DATE = COALESCE($1::DATE, CURRENT_DATE)
          AND COALESCE(UPPER(sale_note), '') NOT LIKE '%[CANCELLED%'
      `,
      [reportDate]
    );
    const topItemsResult = await query(
      `
        SELECT
          sii.sku_snapshot AS sku,
          sii.item_name_snapshot AS item_name,
          COALESCE(SUM(sii.quantity), 0)::INT AS total_quantity,
          COALESCE(SUM(sii.line_total), 0)::NUMERIC(12, 2) AS total_value
        FROM sales_invoice_items sii
        JOIN sales_invoices si ON si.id = sii.invoice_id
        WHERE si.sold_at::DATE = COALESCE($1::DATE, CURRENT_DATE)
          AND COALESCE(UPPER(si.sale_note), '') NOT LIKE '%[CANCELLED%'
        GROUP BY sii.sku_snapshot, sii.item_name_snapshot
        ORDER BY total_quantity DESC, total_value DESC, sii.item_name_snapshot ASC
        LIMIT $2
      `,
      [reportDate, 20]
    );
    const invoicesResult = await query(
      `
        SELECT
          invoice_number,
          customer_name_snapshot,
          sale_type,
          total,
          profit,
          sold_at
        FROM sales_invoices
        WHERE sold_at::DATE = COALESCE($1::DATE, CURRENT_DATE)
          AND COALESCE(UPPER(sale_note), '') NOT LIKE '%[CANCELLED%'
        ORDER BY sold_at ASC, invoice_number ASC
      `,
      [reportDate]
    );
    const debtPaymentTotalsResult = await query(
      `
        SELECT
          COALESCE(SUM(amount), 0)::NUMERIC(12, 2) AS total_collected,
          COUNT(*)::INT AS payment_count
        FROM debt_payments
        WHERE paid_at::DATE = COALESCE($1::DATE, CURRENT_DATE)
      `,
      [reportDate]
    );
    const debtPaymentsResult = await query(
      `
        SELECT
          si.invoice_number,
          si.customer_name_snapshot AS customer_name,
          dp.amount,
          dp.paid_at,
          COALESCE(au.full_name, 'Unknown user') AS actor_name,
          dp.note
        FROM debt_payments dp
        JOIN debt_accounts da ON da.id = dp.debt_id
        JOIN sales_invoices si ON si.id = da.invoice_id
        LEFT JOIN app_users au ON au.id = dp.actor_user_id
        WHERE dp.paid_at::DATE = COALESCE($1::DATE, CURRENT_DATE)
        ORDER BY dp.paid_at ASC, dp.created_at ASC, dp.id ASC
      `,
      [reportDate]
    );

    const summary = summaryResult.rows[0] || {
      report_date: reportDate || '',
      total_invoices: 0,
      total_revenue: 0,
      total_profit: 0,
      cash_revenue: 0,
      credit_revenue: 0
    };
    const resolvedReportDate = reportDate || String(summary.report_date || '').slice(0, 10);

    res.send(
      renderEndOfDaySummaryPage({
        reportDate: resolvedReportDate,
        summary,
        topItems: topItemsResult.rows,
        invoices: invoicesResult.rows,
        debtPayments: debtPaymentsResult.rows,
        debtPaymentTotals: debtPaymentTotalsResult.rows[0] || { total_collected: 0, payment_count: 0 },
        autoPrint,
        generatedAt: new Date()
      })
    );
  })
);

app.get(
  ['/inventory', '/inventory/search'],
  asyncRoute(async (req, res) => {
    const isSearchOnlyPage = req.path === '/inventory/search';
    const q = String(req.query.q || '').trim();
    const lowOnly = String(req.query.low || '') === '1';
    const variantFilter = normalizeVariantInput(req.query.variant);
    const focusSku = String(req.query.sku || '')
      .trim()
      .toUpperCase();
    const effectiveQuery = focusSku || q;
    const pattern = `%${effectiveQuery}%`;

    const inventoryResult = await query(
      `
        SELECT
          sku,
          category,
          brand,
          model,
          compatibility_models,
          item_name,
          variant,
          cost_price,
          selling_price,
          profit_per_unit,
          stock_quantity,
          low_stock_threshold,
          is_active,
          is_low_stock
        FROM vw_inventory_overview
        WHERE (
          $1 = ''
          OR sku ILIKE $2
          OR item_name ILIKE $2
          OR brand ILIKE $2
          OR model ILIKE $2
          OR array_to_string(compatibility_models, ', ') ILIKE $2
        )
          AND ($3 = FALSE OR (is_active = TRUE AND is_low_stock = TRUE))
          AND ($4 = '' OR UPPER(variant) = $4)
        ORDER BY
          is_active DESC,
          UPPER(COALESCE(brand, '')),
          UPPER(COALESCE(model, '')),
          UPPER(COALESCE(item_name, '')),
          UPPER(COALESCE(variant, '')),
          sku ASC
        LIMIT 200
      `,
      [effectiveQuery, pattern, lowOnly, variantFilter]
    );

    const countsResult = await query(
      `
        SELECT
          COUNT(*)::INT AS total_items,
          COALESCE(SUM(CASE WHEN is_active THEN 1 ELSE 0 END), 0)::INT AS active_items,
          COALESCE(SUM(CASE WHEN is_active AND is_low_stock THEN 1 ELSE 0 END), 0)::INT AS low_items
        FROM vw_inventory_overview
      `
    );
    const categoryListResult = await query(
      `
        SELECT DISTINCT category
        FROM inventory_items
        WHERE category IS NOT NULL
          AND category <> ''
        ORDER BY category ASC
      `
    );
    const brandListResult = await query(
      `
        SELECT DISTINCT brand
        FROM inventory_items
        WHERE brand IS NOT NULL
          AND brand <> ''
          AND (
            UPPER(COALESCE(category, '')) LIKE '%SCREEN%'
            OR UPPER(COALESCE(category, '')) LIKE '%BATTERY%'
            OR UPPER(COALESCE(category, '')) LIKE '%PORT%'
            OR UPPER(COALESCE(category, '')) LIKE '%FLEX%'
            OR UPPER(COALESCE(category, '')) LIKE '%IC%'
            OR UPPER(COALESCE(category, '')) LIKE '%CAMERA%'
            OR UPPER(COALESCE(category, '')) LIKE '%BACK GLASS%'
            OR UPPER(COALESCE(category, '')) LIKE '%HOUSING%'
            OR UPPER(COALESCE(category, '')) LIKE '%SUB BOARD%'
            OR UPPER(COALESCE(category, '')) LIKE '%TOUCH PAD%'
            OR UPPER(COALESCE(category, '')) LIKE '%POWER FLEX%'
            OR UPPER(COALESCE(category, '')) LIKE '%SPEAKER%'
          )
        ORDER BY brand ASC
      `
    );
    const modelListResult = await query(
      `
        SELECT DISTINCT model
        FROM inventory_items
        WHERE model IS NOT NULL
          AND model <> ''
          AND (
            UPPER(COALESCE(category, '')) LIKE '%SCREEN%'
            OR UPPER(COALESCE(category, '')) LIKE '%BATTERY%'
            OR UPPER(COALESCE(category, '')) LIKE '%PORT%'
            OR UPPER(COALESCE(category, '')) LIKE '%FLEX%'
            OR UPPER(COALESCE(category, '')) LIKE '%IC%'
            OR UPPER(COALESCE(category, '')) LIKE '%CAMERA%'
            OR UPPER(COALESCE(category, '')) LIKE '%BACK GLASS%'
            OR UPPER(COALESCE(category, '')) LIKE '%HOUSING%'
            OR UPPER(COALESCE(category, '')) LIKE '%SUB BOARD%'
            OR UPPER(COALESCE(category, '')) LIKE '%TOUCH PAD%'
            OR UPPER(COALESCE(category, '')) LIKE '%POWER FLEX%'
            OR UPPER(COALESCE(category, '')) LIKE '%SPEAKER%'
          )
        ORDER BY model ASC
      `
    );
    const toolTypeListResult = await query(
      `
        SELECT DISTINCT model
        FROM inventory_items
        WHERE model IS NOT NULL
          AND model <> ''
          AND NOT (
            UPPER(COALESCE(category, '')) LIKE '%SCREEN%'
            OR UPPER(COALESCE(category, '')) LIKE '%BATTERY%'
            OR UPPER(COALESCE(category, '')) LIKE '%PORT%'
            OR UPPER(COALESCE(category, '')) LIKE '%FLEX%'
            OR UPPER(COALESCE(category, '')) LIKE '%IC%'
            OR UPPER(COALESCE(category, '')) LIKE '%CAMERA%'
            OR UPPER(COALESCE(category, '')) LIKE '%BACK GLASS%'
            OR UPPER(COALESCE(category, '')) LIKE '%HOUSING%'
            OR UPPER(COALESCE(category, '')) LIKE '%SUB BOARD%'
            OR UPPER(COALESCE(category, '')) LIKE '%TOUCH PAD%'
            OR UPPER(COALESCE(category, '')) LIKE '%POWER FLEX%'
            OR UPPER(COALESCE(category, '')) LIKE '%SPEAKER%'
          )
        ORDER BY model ASC
      `
    );
    const brandModelListResult = await query(
      `
        SELECT DISTINCT brand, model
        FROM inventory_items
        WHERE brand IS NOT NULL
          AND brand <> ''
          AND model IS NOT NULL
          AND model <> ''
          AND (
            UPPER(COALESCE(category, '')) LIKE '%SCREEN%'
            OR UPPER(COALESCE(category, '')) LIKE '%BATTERY%'
            OR UPPER(COALESCE(category, '')) LIKE '%PORT%'
            OR UPPER(COALESCE(category, '')) LIKE '%FLEX%'
            OR UPPER(COALESCE(category, '')) LIKE '%IC%'
            OR UPPER(COALESCE(category, '')) LIKE '%CAMERA%'
            OR UPPER(COALESCE(category, '')) LIKE '%BACK GLASS%'
            OR UPPER(COALESCE(category, '')) LIKE '%HOUSING%'
            OR UPPER(COALESCE(category, '')) LIKE '%SUB BOARD%'
            OR UPPER(COALESCE(category, '')) LIKE '%TOUCH PAD%'
            OR UPPER(COALESCE(category, '')) LIKE '%POWER FLEX%'
            OR UPPER(COALESCE(category, '')) LIKE '%SPEAKER%'
          )
        ORDER BY brand ASC, model ASC
      `
    );
    const itemNameListResult = await query(
      `
        SELECT DISTINCT item_name
        FROM inventory_items
        WHERE item_name IS NOT NULL
          AND item_name <> ''
        ORDER BY item_name ASC
        LIMIT 500
      `
    );
    const activeSkuResult = await query(
      `
        SELECT sku, item_name, variant, stock_quantity, brand, model, compatibility_models
        FROM inventory_items
        WHERE is_active = TRUE
        ORDER BY sku ASC
      `
    );
    const stockNoteListResult =
      req.actor.role === 'ADMIN'
        ? await query(
            `
              SELECT DISTINCT note
              FROM stock_movements
              WHERE note IS NOT NULL
                AND BTRIM(note) <> ''
              ORDER BY note ASC
              LIMIT 300
            `
          )
        : { rows: [] };

    const inventorySkus = inventoryResult.rows.map((row) => String(row.sku || '').trim().toUpperCase()).filter(Boolean);
    const soldQtyResult =
      inventorySkus.length > 0
        ? await query(
            `
              SELECT
                sku_snapshot,
                COALESCE(SUM(ABS(quantity_delta)), 0)::INT AS sold_qty
              FROM stock_movements
              WHERE movement_type = 'SALE'
                AND sku_snapshot = ANY($1::TEXT[])
              GROUP BY sku_snapshot
            `,
            [inventorySkus]
          )
        : { rows: [] };
    const soldQtyBySku = new Map(
      soldQtyResult.rows.map((row) => [String(row.sku_snapshot || '').trim().toUpperCase(), Number(row.sold_qty || 0)])
    );

    const rows = inventoryResult.rows.length
      ? (() => {
          let previousBrand = '';
          return inventoryResult.rows
            .map((row) => {
              const currentBrand = String(row.brand || '').trim().toUpperCase() || 'UNBRANDED';
              const brandGroupRow =
                currentBrand !== previousBrand
                  ? `<tr class="brand-group-row"><td colspan="9">BRAND GROUP: ${escapeHtml(currentBrand)}</td></tr>`
                  : '';
              previousBrand = currentBrand;

            const lowBadge = row.is_low_stock ? '<span class="badge badge-low">LOW</span>' : '<span class="badge">OK</span>';
            const activeBadge = row.is_active
              ? '<span class="badge badge-success">ACTIVE</span>'
              : '<span class="badge badge-danger">INACTIVE</span>';
            const variantBadge = `<span class="badge">${escapeHtml(String(row.variant || '').toUpperCase())}</span>`;
            const quickActionParams = new URLSearchParams();
            quickActionParams.set('q', row.sku);
            quickActionParams.set('sku', row.sku);
            if (lowOnly) {
              quickActionParams.set('low', '1');
            }
            if (variantFilter) {
              quickActionParams.set('variant', variantFilter);
            }
            const adminQuickAction =
              req.actor.role === 'ADMIN'
                ? `
                  <a class="link-btn" href="/inventory?${quickActionParams.toString()}#actions">Use SKU in actions</a>
                `
                : '<span class="muted small">View only (staff)</span>';
            const soldQty = soldQtyBySku.get(String(row.sku || '').trim().toUpperCase()) || 0;
            const compatibilityText = formatCompatibilityModels(row.compatibility_models);
            const compatibilityLine = compatibilityText
              ? `<br/><span class="muted small">COMPATIBLE WITH: ${escapeHtml(compatibilityText)}</span>`
              : '';

            return `
              ${brandGroupRow}
              <tr>
                <td>
                  <strong>${escapeHtml(row.sku)}</strong><br/>
                  ${escapeHtml(row.item_name)}<br/>
                  <span class="muted small">${escapeHtml(row.brand)} ${escapeHtml(row.model)}</span><br/>
                  ${variantBadge}
                  ${compatibilityLine}
                </td>
                <td>${escapeHtml(row.category)}</td>
                <td>${escapeHtml(row.stock_quantity)}<br/>${lowBadge}</td>
                <td>${escapeHtml(soldQty)}</td>
                <td>${escapeHtml(formatCurrency(row.cost_price))}</td>
                <td>${escapeHtml(formatCurrency(row.selling_price))}</td>
                <td>${escapeHtml(formatCurrency(row.profit_per_unit))}</td>
                <td>${activeBadge}</td>
                <td>${adminQuickAction}</td>
              </tr>
            `;
            })
            .join('');
        })()
      : '<tr><td colspan="9" class="muted">No inventory match found.</td></tr>';

    const counts = countsResult.rows[0];
    const presetSku = focusSku || (effectiveQuery.length <= 25 ? effectiveQuery.toUpperCase() : '');
    const categoryOptions = [...new Set([...DEFAULT_INVENTORY_CATEGORIES, ...categoryListResult.rows.map((row) => row.category)])].sort((a, b) =>
      String(a).localeCompare(String(b))
    );
    const brandOptions = [...new Set([...NIGERIA_MARKET_PHONE_BRANDS, ...brandListResult.rows.map((row) => row.brand)])].sort((a, b) =>
      String(a).localeCompare(String(b))
    );
    const modelOptions = [...new Set([...NIGERIA_MARKET_PHONE_MODELS, ...modelListResult.rows.map((row) => row.model)])].sort((a, b) =>
      String(a).localeCompare(String(b))
    );

    const normalizedBrandToDisplay = new Map(
      brandOptions.map((brandName) => [String(brandName || '').trim().toLowerCase(), String(brandName)])
    );
    const modelSetsByBrand = new Map();

    function addModelToCatalog(brandName, modelName) {
      const normalizedBrand = String(brandName || '').trim().toLowerCase();
      const normalizedModel = String(modelName || '').trim();

      if (!normalizedBrand || !normalizedModel) {
        return;
      }

      if (!modelSetsByBrand.has(normalizedBrand)) {
        modelSetsByBrand.set(normalizedBrand, new Set());
      }

      modelSetsByBrand.get(normalizedBrand).add(normalizedModel);
    }

    Object.entries(NIGERIA_MARKET_PHONE_MODELS_BY_BRAND).forEach(([brandName, models]) => {
      models.forEach((modelName) => addModelToCatalog(brandName, modelName));
    });

    brandModelListResult.rows.forEach((row) => {
      addModelToCatalog(row.brand, row.model);
    });

    const modelCatalogByBrand = {};
    for (const [normalizedBrand, models] of modelSetsByBrand.entries()) {
      const displayBrand = normalizedBrandToDisplay.get(normalizedBrand) || normalizedBrand;
      modelCatalogByBrand[displayBrand] = [...models].sort((a, b) => String(a).localeCompare(String(b)));
    }

    const phonePartCategoryOptions = categoryOptions.filter((categoryName) => isPhonePartInventoryCategory(categoryName));
    const nonPhoneCategoryOptions = categoryOptions.filter((categoryName) => !isPhonePartInventoryCategory(categoryName));
    const categoryOptionTags = [
      phonePartCategoryOptions.length > 0
        ? `<optgroup label="PHONE PARTS">${phonePartCategoryOptions
            .map((categoryName) => `<option value="${escapeHtml(categoryName)}">${escapeHtml(String(categoryName).toUpperCase())}</option>`)
            .join('')}</optgroup>`
        : '',
      nonPhoneCategoryOptions.length > 0
        ? `<optgroup label="OTHER ITEMS">${nonPhoneCategoryOptions
            .map((categoryName) => `<option value="${escapeHtml(categoryName)}">${escapeHtml(String(categoryName).toUpperCase())}</option>`)
            .join('')}</optgroup>`
        : ''
    ]
      .filter(Boolean)
      .join('');
    const brandOptionTags = brandOptions
      .map((brandName) => `<option value="${escapeHtml(brandName)}">${escapeHtml(String(brandName).toUpperCase())}</option>`)
      .join('');
    const modelOptionTags = modelOptions
      .map((modelName) => `<option value="${escapeHtml(modelName)}">${escapeHtml(String(modelName).toUpperCase())}</option>`)
      .join('');
    const modelCatalogJson = JSON.stringify(modelCatalogByBrand).replace(/</g, '\\u003c');
    const allKnownModelsJson = JSON.stringify(modelOptions).replace(/</g, '\\u003c');
    const defaultVariantOptionsJson = JSON.stringify(DEFAULT_VARIANT_OPTIONS).replace(/</g, '\\u003c');
    const iphoneVariantOptionsJson = JSON.stringify(IPHONE_VARIANT_OPTIONS).replace(/</g, '\\u003c');
    const toolVariantOptionsJson = JSON.stringify(TOOL_VARIANT_OPTIONS).replace(/</g, '\\u003c');
    const toolCategoryKeywordsJson = JSON.stringify(TOOL_ONLY_CATEGORIES).replace(/</g, '\\u003c');
    const phonePartCategoryKeywordsJson = JSON.stringify(PHONE_PART_CATEGORY_KEYWORDS).replace(/</g, '\\u003c');
    const backGlassColorOptionsByBrandJson = JSON.stringify(BACK_GLASS_COLOR_OPTIONS_BY_BRAND).replace(/</g, '\\u003c');
    const backGlassGenericColorOptionsJson = JSON.stringify(BACK_GLASS_GENERIC_COLOR_OPTIONS).replace(/</g, '\\u003c');
    const toolTypeOptions = [...new Set([...DEFAULT_TOOL_TYPES, ...toolTypeListResult.rows.map((row) => row.model)])].sort((a, b) =>
      String(a).localeCompare(String(b))
    );
    const toolTypeOptionTags = toolTypeOptions
      .map((toolType) => `<option value="${escapeHtml(toolType)}">${escapeHtml(String(toolType).toUpperCase())}</option>`)
      .join('');
    const skuOptionTags = activeSkuResult.rows
      .map((row) => {
        const selected = row.sku === presetSku ? ' selected' : '';
        const compatibilityText = formatCompatibilityModels(row.compatibility_models);
        const compatibilitySuffix = compatibilityText ? `, compat: ${compatibilityText}` : '';
        const label = `${row.sku} - ${row.item_name} (${String(row.variant || '').toUpperCase()}, stock left: ${row.stock_quantity}${compatibilitySuffix})`;
        return `<option value="${escapeHtml(row.sku)}"${selected}>${escapeHtml(String(label).toUpperCase())}</option>`;
      })
      .join('');
    const searchSuggestionValues = [...new Set(
      [
        ...activeSkuResult.rows.map((row) => row.sku),
        ...activeSkuResult.rows.map((row) => row.item_name),
        ...activeSkuResult.rows.map((row) => `${row.brand || ''} ${row.model || ''}`.trim()),
        ...activeSkuResult.rows.flatMap((row) =>
          Array.isArray(row.compatibility_models) ? row.compatibility_models : []
        ),
        ...brandListResult.rows.map((row) => row.brand),
        ...NIGERIA_MARKET_PHONE_MODELS,
        ...modelListResult.rows.map((row) => row.model),
        ...itemNameListResult.rows.map((row) => row.item_name)
      ]
        .filter((value) => value && String(value).trim() !== '')
        .map((value) => String(value).trim())
    )]
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 700);
    const searchSuggestionTags = searchSuggestionValues
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join('');
    const stockNoteSuggestionTags = stockNoteListResult.rows
      .map((row) => String(row.note || '').trim())
      .filter((value) => value !== '')
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join('');
    const skuSelectHtml = `<select name="sku" required><option value="">SELECT SKU</option>${skuOptionTags}</select>`;
    const filterBaseParams = new URLSearchParams();
    if (effectiveQuery) {
      filterBaseParams.set('q', effectiveQuery);
    }
    if (lowOnly) {
      filterBaseParams.set('low', '1');
    }

    const variantAllParams = new URLSearchParams(filterBaseParams);
    const variantOemParams = new URLSearchParams(filterBaseParams);
    variantOemParams.set('variant', 'OEM');
    const variantCopyParams = new URLSearchParams(filterBaseParams);
    variantCopyParams.set('variant', 'COPY');

    const searchRouteBase = '/inventory/search';
    const variantAllHref = `${searchRouteBase}${variantAllParams.toString() ? `?${variantAllParams.toString()}` : ''}`;
    const variantOemHref = `${searchRouteBase}?${variantOemParams.toString()}`;
    const variantCopyHref = `${searchRouteBase}?${variantCopyParams.toString()}`;

    const searchCard = `
      <div class="card">
        <h2 class="section-title">Inventory Search</h2>
        <p class="page-intro">Start here: search items, then apply variant and stock filters.</p>
        <form method="get" action="${searchRouteBase}">
          <div class="row">
            <input name="q" value="${escapeHtml(effectiveQuery)}" placeholder="Search SKU, name, brand, model" list="inventory-search-suggestions" ${isSearchOnlyPage ? 'autofocus' : ''} />
            <label class="small" style="display:flex;align-items:center;gap:6px;padding:8px 4px;">
              <input type="checkbox" name="low" value="1" ${lowOnly ? 'checked' : ''} />
              Low-stock only
            </label>
            <input type="hidden" name="variant" value="${escapeHtml(variantFilter)}" />
            <button type="submit">Search</button>
            <a class="link-btn" href="${searchRouteBase}">Clear</a>
          </div>
        </form>
        <datalist id="inventory-search-suggestions">
          ${searchSuggestionTags}
        </datalist>
        <div class="filter-pills" style="margin-top:8px;">
          <span class="small muted">Variant:</span>
          <a class="filter-btn ${variantFilter === '' ? 'active' : ''}" href="${variantAllHref}">All</a>
          <a class="filter-btn ${variantFilter === 'OEM' ? 'active' : ''}" href="${variantOemHref}">OEM</a>
          <a class="filter-btn ${variantFilter === 'COPY' ? 'active' : ''}" href="${variantCopyHref}">COPY</a>
        </div>
      </div>
    `;

    const addCard =
      req.actor.role === 'ADMIN'
        ? `
          <div class="card" style="margin-top:14px;">
            <h2 class="section-title">Add Inventory Item</h2>
            <p class="page-intro">Choose category first. Brand/Model only appears for phone parts; all other categories use Type / Spec. SKU is auto-generated on save.</p>
            <form action="/inventory/new" method="post">
              <div class="row">
                <select id="inventory-category-select" name="category" required>
                  <option value="">SELECT CATEGORY</option>
                  ${categoryOptionTags}
                  <option value="__OTHER__">OTHER (TYPE NEW CATEGORY)</option>
                </select>
                <input id="inventory-category-other" name="category_other" placeholder="If Category is Other, type here" />
              </div>
              <div class="row" id="inventory-brand-row">
                <select id="inventory-brand-select" name="brand" required>
                  <option value="">SELECT BRAND</option>
                  ${brandOptionTags}
                  <option value="__OTHER__">OTHER (TYPE NEW BRAND)</option>
                </select>
                <input id="inventory-brand-other" name="brand_other" placeholder="If Brand is Other, type here" />
              </div>
              <div class="row" id="inventory-model-row">
                <select id="inventory-model-select" name="model_select" required>
                  <option value="">SELECT MODEL</option>
                  ${modelOptionTags}
                  <option value="__OTHER__">OTHER (TYPE NEW MODEL)</option>
                </select>
                <input id="inventory-model-other" name="model_other" placeholder="If Model is Other, type here" />
              </div>
              <div class="row" id="inventory-tool-type-row">
                <select id="inventory-tool-type-select" name="tool_type_select">
                  <option value="">SELECT TYPE / SPEC</option>
                  ${toolTypeOptionTags}
                  <option value="__OTHER__">OTHER (TYPE NEW TYPE / SPEC)</option>
                </select>
                <input id="inventory-tool-type-other" name="tool_type_other" placeholder="If Type / Spec is Other, type here" />
              </div>
              <div class="row">
                <input id="inventory-item-description" name="item_description" placeholder="Item description (optional: e.g. LCD, SPEAKER, CHARGING PORT)" />
              </div>
              <div class="row">
                <input id="inventory-part-model" name="part_model" placeholder="Part model/code (for batteries etc. e.g. BN44, BLP729)" />
              </div>
              <div class="row" id="inventory-back-glass-color-row">
                <select id="inventory-back-glass-color-select" name="back_glass_color_select">
                  <option value="">SELECT BACK GLASS COLOR</option>
                </select>
                <input id="inventory-back-glass-color-other" name="back_glass_color_other" placeholder="If Color is Other, type here" />
              </div>
              <div class="row">
                <input id="inventory-item-name" name="item_name" placeholder="Item name auto-generated from brand + model + description + color + part model + variant" readonly required />
              </div>
              <div class="row">
                <input
                  id="inventory-compatible-models"
                  name="compatible_models"
                  list="inventory-compatible-model-suggestions"
                  placeholder="Compatible models (optional, comma-separated e.g. A12, A13, CAMON 20)"
                />
              </div>
              <datalist id="inventory-compatible-model-suggestions"></datalist>
              <div>
                <label class="small">Variant</label>
                <select id="inventory-variant-select" name="variant" required></select>
                <p class="small muted" style="margin-top:6px;">Brand and Model are only for phone parts. Other categories use Type / Spec and STANDARD variant.</p>
              </div>
              <div class="row">
                <input name="cost_price" type="number" step="0.01" min="0" placeholder="Cost price" list="money-presets" required />
                <input name="selling_price" type="number" step="0.01" min="0" placeholder="Selling price" list="money-presets" required />
                <input name="initial_stock" type="number" min="0" placeholder="Initial stock" value="0" required />
                <input name="low_stock_threshold" type="number" min="0" placeholder="Low-stock threshold" value="0" required />
              </div>
              <button type="submit">Create Item</button>
            </form>
            <script>
              (function () {
                const categorySelect = document.getElementById('inventory-category-select');
                const categoryOtherInput = document.getElementById('inventory-category-other');
                const brandRow = document.getElementById('inventory-brand-row');
                const brandSelect = document.getElementById('inventory-brand-select');
                const brandOtherInput = document.getElementById('inventory-brand-other');
                const modelRow = document.getElementById('inventory-model-row');
                const modelSelect = document.getElementById('inventory-model-select');
                const modelOtherInput = document.getElementById('inventory-model-other');
                const toolTypeRow = document.getElementById('inventory-tool-type-row');
                const toolTypeSelect = document.getElementById('inventory-tool-type-select');
                const toolTypeOtherInput = document.getElementById('inventory-tool-type-other');
                const itemDescriptionInput = document.getElementById('inventory-item-description');
                const partModelInput = document.getElementById('inventory-part-model');
                const backGlassColorRow = document.getElementById('inventory-back-glass-color-row');
                const backGlassColorSelect = document.getElementById('inventory-back-glass-color-select');
                const backGlassColorOtherInput = document.getElementById('inventory-back-glass-color-other');
                const compatibleModelsInput = document.getElementById('inventory-compatible-models');
                const compatibleModelsDatalist = document.getElementById('inventory-compatible-model-suggestions');
                const itemNameInput = document.getElementById('inventory-item-name');
                const variantSelect = document.getElementById('inventory-variant-select');
                const modelsByBrand = ${modelCatalogJson};
                const allKnownModels = ${allKnownModelsJson};
                const defaultVariantOptions = ${defaultVariantOptionsJson};
                const iphoneVariantOptions = ${iphoneVariantOptionsJson};
                const toolVariantOptions = ${toolVariantOptionsJson};
                const toolCategoryKeywords = ${toolCategoryKeywordsJson};
                const phonePartCategoryKeywords = ${phonePartCategoryKeywordsJson};
                const backGlassColorOptionsByBrand = ${backGlassColorOptionsByBrandJson};
                const backGlassGenericColorOptions = ${backGlassGenericColorOptionsJson};

                if (
                  !categorySelect ||
                  !categoryOtherInput ||
                  !brandRow ||
                  !brandSelect ||
                  !brandOtherInput ||
                  !modelRow ||
                  !modelSelect ||
                  !modelOtherInput ||
                  !toolTypeRow ||
                  !toolTypeSelect ||
                  !toolTypeOtherInput ||
                  !itemDescriptionInput ||
                  !partModelInput ||
                  !backGlassColorRow ||
                  !backGlassColorSelect ||
                  !backGlassColorOtherInput ||
                  !compatibleModelsInput ||
                  !compatibleModelsDatalist ||
                  !itemNameInput ||
                  !variantSelect
                ) {
                  return;
                }

                function uniqueSorted(values) {
                  return [...new Set(values.filter(Boolean))].sort(function (a, b) {
                    return String(a).localeCompare(String(b));
                  });
                }

                function getSelectedCategoryText() {
                  if (categorySelect.value === '__OTHER__') {
                    return String(categoryOtherInput.value || '').trim();
                  }
                  return String(categorySelect.value || '').trim();
                }

                function normalizeCategory(value) {
                  return String(value || '')
                    .trim()
                    .replace(/\\s+/g, ' ')
                    .toUpperCase();
                }

                function isToolCategory() {
                  const normalized = normalizeCategory(getSelectedCategoryText());
                  if (!normalized) {
                    return false;
                  }

                  if (toolCategoryKeywords.includes(normalized)) {
                    return true;
                  }

                  return (
                    normalized.indexOf('TOOL') >= 0 ||
                    normalized.indexOf('SCREWDRIVER') >= 0 ||
                    normalized.indexOf('ADHESIVE') >= 0 ||
                    normalized.indexOf('GUM') >= 0
                  );
                }

                function isPhonePartCategory() {
                  const normalized = normalizeCategory(getSelectedCategoryText());
                  if (!normalized) {
                    return false;
                  }
                  return phonePartCategoryKeywords.some(function (keyword) {
                    return normalized.indexOf(String(keyword || '').toUpperCase()) >= 0;
                  });
                }

                function isBackGlassCategory() {
                  return normalizeCategory(getSelectedCategoryText()).indexOf('BACK GLASS') >= 0;
                }

                function resolveBackGlassBrandKey() {
                  const brandText = getSelectedBrandText().toUpperCase();
                  if (brandText.indexOf('APPLE') >= 0) {
                    return 'APPLE';
                  }
                  if (brandText.indexOf('SAMSUNG') >= 0) {
                    return 'SAMSUNG';
                  }
                  return 'GENERIC';
                }

                function syncToolTypeLabel() {
                  if (isToolCategory()) {
                    toolTypeSelect.options[0].textContent = 'SELECT TOOL TYPE';
                    toolTypeOtherInput.placeholder = toolTypeSelect.value === '__OTHER__'
                      ? 'If Tool type is Other, type here'
                      : 'If Tool type is Other, type here';
                    return;
                  }

                  toolTypeSelect.options[0].textContent = 'SELECT TYPE / SPEC';
                  toolTypeOtherInput.placeholder = toolTypeSelect.value === '__OTHER__'
                    ? 'If Type / Spec is Other, type here'
                    : 'If Type / Spec is Other, type here';
                }

                function categoryNeedsPartModel() {
                  return normalizeCategory(getSelectedCategoryText()).indexOf('BATTERY') >= 0;
                }

                function getSelectedToolTypeText() {
                  if (toolTypeSelect.value === '__OTHER__') {
                    return String(toolTypeOtherInput.value || '').trim();
                  }
                  return String(toolTypeSelect.value || '').trim();
                }

                function getBrandModelsByText(brandText) {
                  const lookupText = String(brandText || '').trim().toLowerCase();
                  if (!lookupText) {
                    return [];
                  }

                  const direct = modelsByBrand[brandText];
                  if (Array.isArray(direct) && direct.length > 0) {
                    return direct;
                  }

                  const matchedKey = Object.keys(modelsByBrand).find(function (key) {
                    return String(key || '').trim().toLowerCase() === lookupText;
                  });

                  if (!matchedKey) {
                    return [];
                  }

                  return Array.isArray(modelsByBrand[matchedKey]) ? modelsByBrand[matchedKey] : [];
                }

                function normalizeCompatibleToken(value) {
                  return String(value || '')
                    .trim()
                    .replace(/\s+/g, ' ')
                    .toUpperCase();
                }

                function parseCompatibleModelsInput(value) {
                  const raw = String(value || '');
                  const hasTrailingComma = /,\s*$/.test(raw);
                  const rawParts = raw.split(',');
                  const committedRaw = rawParts.length > 1 ? rawParts.slice(0, -1) : [];
                  const committedTokens = [];
                  const seenCommitted = new Set();

                  committedRaw.forEach(function (part) {
                    const token = normalizeCompatibleToken(part);
                    if (token && !seenCommitted.has(token)) {
                      seenCommitted.add(token);
                      committedTokens.push(token);
                    }
                  });

                  const activeRawPart = rawParts.length > 0 ? rawParts[rawParts.length - 1] : '';
                  const activeToken = hasTrailingComma ? '' : normalizeCompatibleToken(activeRawPart);

                  return {
                    committedTokens,
                    activeToken,
                    hasTrailingComma
                  };
                }

                let compatibleModelSuggestionPool = [];
                let compatibleModelSuggestionValues = [];

                function renderCompatibleModelSuggestions() {
                  const parsed = parseCompatibleModelsInput(compatibleModelsInput.value);
                  const committedSet = new Set(parsed.committedTokens);

                  let tokenSuggestions = compatibleModelSuggestionPool.filter(function (token) {
                    return !committedSet.has(token);
                  });

                  if (parsed.activeToken) {
                    tokenSuggestions = tokenSuggestions.filter(function (token) {
                      return token.startsWith(parsed.activeToken);
                    });
                  }

                  if (parsed.activeToken && !committedSet.has(parsed.activeToken)) {
                    const hasExactTyped = tokenSuggestions.some(function (token) {
                      return token === parsed.activeToken;
                    });
                    if (!hasExactTyped) {
                      tokenSuggestions.unshift(parsed.activeToken);
                    }
                  }

                  const values = [];
                  const seenValues = new Set();
                  tokenSuggestions.slice(0, 500).forEach(function (token) {
                    const fullValue = parsed.committedTokens.concat([token]).join(', ') + ', ';
                    if (!seenValues.has(fullValue)) {
                      seenValues.add(fullValue);
                      values.push(fullValue);
                    }
                  });

                  compatibleModelSuggestionValues = values;
                  compatibleModelsDatalist.innerHTML = '';
                  values.forEach(function (value) {
                    const option = document.createElement('option');
                    option.value = value;
                    compatibleModelsDatalist.appendChild(option);
                  });

                  compatibleModelsInput.placeholder = compatibleModelSuggestionPool.length > 0
                    ? 'Compatible models (type to autocomplete, press Enter or comma to add)'
                    : 'Compatible models (optional, comma-separated e.g. A12, A13, CAMON 20)';
                }

                function commitCompatibleModelTokenWithComma() {
                  const parsed = parseCompatibleModelsInput(compatibleModelsInput.value);
                  const pickedValue = compatibleModelSuggestionValues.length > 0
                    ? compatibleModelSuggestionValues[0]
                    : (parsed.activeToken ? parsed.committedTokens.concat([parsed.activeToken]).join(', ') + ', ' : '');

                  if (!pickedValue) {
                    return;
                  }

                  compatibleModelsInput.value = pickedValue;
                  renderCompatibleModelSuggestions();
                }

                function repopulateCompatibleModelSuggestions() {
                  let suggestions = [];

                  if (isPhonePartCategory()) {
                    const brandModels = uniqueSorted(getBrandModelsByText(getSelectedBrandText()));
                    suggestions = brandModels.length > 0 ? brandModels : uniqueSorted(allKnownModels);

                    const selectedModelText = String(getSelectedModelText() || '').trim();
                    if (selectedModelText) {
                      const index = suggestions.findIndex(function (value) {
                        return String(value || '').trim().toLowerCase() === selectedModelText.toLowerCase();
                      });

                      if (index >= 0) {
                        const [picked] = suggestions.splice(index, 1);
                        suggestions.unshift(picked);
                      } else {
                        suggestions.unshift(selectedModelText);
                      }
                    }
                  }

                  compatibleModelSuggestionPool = uniqueSorted(
                    suggestions.map(function (value) {
                      return normalizeCompatibleToken(value);
                    }).filter(Boolean)
                  );
                  renderCompatibleModelSuggestions();
                }

                function getSelectedBackGlassColorText() {
                  if (backGlassColorSelect.value === '__OTHER__') {
                    return String(backGlassColorOtherInput.value || '').trim();
                  }
                  return String(backGlassColorSelect.value || '').trim();
                }

                function setBackGlassColorOtherState() {
                  const needsOther = backGlassColorSelect.value === '__OTHER__';
                  backGlassColorOtherInput.required = needsOther;
                  backGlassColorOtherInput.style.display = needsOther ? 'block' : 'none';
                  if (!needsOther) {
                    backGlassColorOtherInput.value = '';
                  }
                  syncGeneratedItemName();
                }

                function repopulateBackGlassColorSelect() {
                  const previousValue = backGlassColorSelect.value;
                  const brandKey = resolveBackGlassBrandKey();
                  const colors = (backGlassColorOptionsByBrand[brandKey] || backGlassGenericColorOptions)
                    .map(function (value) {
                      return String(value || '').trim().toUpperCase();
                    })
                    .filter(Boolean);
                  const uniqueColors = [...new Set(colors)];

                  backGlassColorSelect.innerHTML = '';
                  const defaultOption = document.createElement('option');
                  defaultOption.value = '';
                  defaultOption.textContent = 'SELECT BACK GLASS COLOR';
                  backGlassColorSelect.appendChild(defaultOption);

                  uniqueColors.forEach(function (colorName) {
                    const option = document.createElement('option');
                    option.value = colorName;
                    option.textContent = colorName;
                    backGlassColorSelect.appendChild(option);
                  });

                  const otherOption = document.createElement('option');
                  otherOption.value = '__OTHER__';
                  otherOption.textContent = 'OTHER (TYPE NEW COLOR)';
                  backGlassColorSelect.appendChild(otherOption);

                  if (previousValue && uniqueColors.concat(['__OTHER__']).includes(previousValue)) {
                    backGlassColorSelect.value = previousValue;
                  } else {
                    backGlassColorSelect.value = '';
                  }

                  setBackGlassColorOtherState();
                }

                function hasSelectedBrand() {
                  if (brandSelect.value === '__OTHER__') {
                    return String(brandOtherInput.value || '').trim() !== '';
                  }
                  return String(brandSelect.value || '').trim() !== '';
                }

                function hasSelectedCategory() {
                  return String(getSelectedCategoryText() || '').trim() !== '';
                }

                function setPartModelState() {
                  const needsPartModel = categoryNeedsPartModel();
                  partModelInput.required = needsPartModel;
                  partModelInput.placeholder = needsPartModel
                    ? 'Battery model/code (required e.g. BN44, BLP729)'
                    : 'Part model/code (for batteries etc. e.g. BN44, BLP729)';
                  syncGeneratedItemName();
                }

                function setToolTypeOtherState() {
                  const needsOther = toolTypeSelect.value === '__OTHER__';
                  toolTypeOtherInput.required = needsOther;
                  toolTypeOtherInput.style.display = needsOther ? 'block' : 'none';
                  if (!needsOther) {
                    toolTypeOtherInput.value = '';
                  }
                  syncToolTypeLabel();
                  syncGeneratedItemName();
                }

                function setCategoryMode() {
                  if (!hasSelectedCategory()) {
                    toolTypeRow.style.display = 'none';
                    toolTypeSelect.required = false;
                    toolTypeSelect.disabled = true;
                    toolTypeSelect.value = '';
                    toolTypeOtherInput.required = false;
                    toolTypeOtherInput.style.display = 'none';
                    toolTypeOtherInput.value = '';

                    brandRow.style.display = 'none';
                    modelRow.style.display = 'none';
                    brandSelect.required = false;
                    modelSelect.required = false;
                    brandSelect.disabled = true;
                    modelSelect.disabled = true;
                    brandSelect.value = '';
                    brandOtherInput.required = false;
                    brandOtherInput.style.display = 'none';
                    brandOtherInput.value = '';
                    modelSelect.value = '';
                    modelOtherInput.required = false;
                    modelOtherInput.style.display = 'none';
                    modelOtherInput.value = '';

                    backGlassColorRow.style.display = 'none';
                    backGlassColorSelect.required = false;
                    backGlassColorSelect.disabled = true;
                    backGlassColorSelect.value = '';
                    backGlassColorOtherInput.required = false;
                    backGlassColorOtherInput.style.display = 'none';
                    backGlassColorOtherInput.value = '';

                    setPartModelState();
                    repopulateVariantSelect();
                    repopulateCompatibleModelSuggestions();
                    syncGeneratedItemName();
                    return;
                  }

                  const phonePartMode = isPhonePartCategory();
                  const backGlassMode = phonePartMode && isBackGlassCategory();
                  syncToolTypeLabel();

                  toolTypeRow.style.display = phonePartMode ? 'none' : '';
                  toolTypeSelect.required = !phonePartMode;
                  toolTypeSelect.disabled = phonePartMode;
                  if (phonePartMode) {
                    toolTypeSelect.value = '';
                  }
                  setToolTypeOtherState();

                  brandRow.style.display = phonePartMode ? '' : 'none';
                  modelRow.style.display = phonePartMode ? '' : 'none';
                  brandSelect.required = phonePartMode;
                  modelSelect.required = phonePartMode;
                  brandSelect.disabled = !phonePartMode;
                  modelSelect.disabled = true;
                  brandOtherInput.required = false;
                  modelOtherInput.required = false;

                  if (!phonePartMode) {
                    brandSelect.value = '';
                    brandOtherInput.value = '';
                    modelSelect.value = '';
                    modelOtherInput.value = '';
                    brandOtherInput.style.display = 'none';
                    modelOtherInput.style.display = 'none';
                  } else {
                    setBrandOtherState();
                    setModelOtherState();
                  }

                  backGlassColorRow.style.display = backGlassMode ? '' : 'none';
                  backGlassColorSelect.required = backGlassMode;
                  backGlassColorSelect.disabled = !backGlassMode;
                  if (!backGlassMode) {
                    backGlassColorSelect.value = '';
                    backGlassColorOtherInput.value = '';
                    backGlassColorOtherInput.required = false;
                    backGlassColorOtherInput.style.display = 'none';
                  } else {
                    repopulateBackGlassColorSelect();
                  }

                  setPartModelState();
                  repopulateVariantSelect();
                  repopulateCompatibleModelSuggestions();
                }

                function setCategoryOtherState() {
                  const needsOther = categorySelect.value === '__OTHER__';
                  categoryOtherInput.required = needsOther;
                  categoryOtherInput.style.display = needsOther ? 'block' : 'none';
                  if (!needsOther) {
                    categoryOtherInput.value = '';
                  }
                  setCategoryMode();
                }

                function setBrandOtherState() {
                  if (!isPhonePartCategory()) {
                    brandOtherInput.required = false;
                    brandOtherInput.style.display = 'none';
                    brandOtherInput.value = '';
                    modelSelect.disabled = true;
                    syncGeneratedItemName();
                    return;
                  }
                  const needsOther = brandSelect.value === '__OTHER__';
                  brandOtherInput.required = needsOther;
                  brandOtherInput.style.display = needsOther ? 'block' : 'none';
                  if (!needsOther) {
                    brandOtherInput.value = '';
                  }
                  modelSelect.disabled = !hasSelectedBrand();
                  repopulateVariantSelect();
                }

                function setModelOtherState() {
                  if (!isPhonePartCategory()) {
                    modelOtherInput.required = false;
                    modelOtherInput.style.display = 'none';
                    modelOtherInput.value = '';
                    syncGeneratedItemName();
                    return;
                  }
                  const needsOther = modelSelect.value === '__OTHER__';
                  modelOtherInput.required = needsOther;
                  modelOtherInput.style.display = needsOther ? 'block' : 'none';
                  if (!needsOther) {
                    modelOtherInput.value = '';
                  }
                  repopulateVariantSelect();
                }

                function getSelectedBrandText() {
                  if (!isPhonePartCategory()) {
                    return normalizeCategory(getSelectedCategoryText());
                  }
                  if (brandSelect.value === '__OTHER__') {
                    return String(brandOtherInput.value || '').trim();
                  }
                  return String(brandSelect.value || '').trim();
                }

                function getSelectedModelText() {
                  if (!isPhonePartCategory()) {
                    return getSelectedToolTypeText();
                  }
                  if (modelSelect.value === '__OTHER__') {
                    return String(modelOtherInput.value || '').trim();
                  }
                  return String(modelSelect.value || '').trim();
                }

                function getSelectedVariantText() {
                  return String(variantSelect.value || '').trim().toUpperCase();
                }

                function syncGeneratedItemName() {
                  const brandText = getSelectedBrandText();
                  const modelText = getSelectedModelText();
                  const descriptionText = String(itemDescriptionInput.value || '').trim();
                  const backGlassColorText = getSelectedBackGlassColorText();
                  const partModelText = String(partModelInput.value || '').trim();
                  const variantText = getSelectedVariantText();
                  const base = [brandText, modelText, descriptionText, backGlassColorText, partModelText].filter(Boolean).join(' ');

                  if (!base) {
                    itemNameInput.value = '';
                    return;
                  }

                  if (variantText) {
                    itemNameInput.value = base + ' - ' + variantText;
                    return;
                  }

                  itemNameInput.value = base;
                }

                function shouldUseIphoneVariants() {
                  if (!isPhonePartCategory()) {
                    return false;
                  }
                  const brandText = getSelectedBrandText().toUpperCase();
                  const modelText = getSelectedModelText().toUpperCase();
                  return brandText === 'APPLE' || modelText.includes('IPHONE');
                }

                function repopulateVariantSelect() {
                  const previousValue = variantSelect.value;
                  const variantOptions = isBackGlassCategory()
                    ? toolVariantOptions
                    : (!isPhonePartCategory()
                    ? toolVariantOptions
                    : (shouldUseIphoneVariants() ? iphoneVariantOptions : defaultVariantOptions));

                  variantSelect.innerHTML = '';
                  variantOptions.forEach(function (variantText) {
                    const option = document.createElement('option');
                    option.value = String(variantText || '').toUpperCase();
                    option.textContent = String(variantText || '').toUpperCase();
                    variantSelect.appendChild(option);
                  });

                  if (previousValue && variantOptions.some(function (value) { return String(value).toUpperCase() === previousValue; })) {
                    variantSelect.value = previousValue;
                  } else if (variantOptions.length > 0) {
                    variantSelect.value = String(variantOptions[0]).toUpperCase();
                  } else {
                    variantSelect.value = '';
                  }

                  syncGeneratedItemName();
                }

                function buildModelListForBrand(selectedBrand) {
                  if (!selectedBrand || selectedBrand === '__OTHER__') {
                    return uniqueSorted(allKnownModels);
                  }
                  return uniqueSorted(modelsByBrand[selectedBrand] || allKnownModels);
                }

                function repopulateModelSelect() {
                  const phonePartMode = isPhonePartCategory();
                  const previousValue = modelSelect.value;
                  const brandReady = hasSelectedBrand();
                  const modelList = phonePartMode && brandReady ? buildModelListForBrand(brandSelect.value) : [];

                  modelSelect.innerHTML = '';

                  const defaultOption = document.createElement('option');
                  defaultOption.value = '';
                  defaultOption.textContent = !phonePartMode
                    ? 'MODEL NOT REQUIRED FOR THIS CATEGORY'
                    : (!brandReady
                        ? 'SELECT BRAND FIRST'
                        : (brandSelect.value && brandSelect.value !== '__OTHER__'
                            ? 'SELECT MODEL (' + String(brandSelect.value || '').toUpperCase() + ')'
                            : 'SELECT MODEL'));
                  modelSelect.appendChild(defaultOption);

                  modelList.forEach(function (modelName) {
                    const option = document.createElement('option');
                    option.value = modelName;
                    option.textContent = String(modelName || '').toUpperCase();
                    modelSelect.appendChild(option);
                  });

                  if (phonePartMode && brandReady) {
                    const otherOption = document.createElement('option');
                    otherOption.value = '__OTHER__';
                    otherOption.textContent = 'OTHER (TYPE NEW MODEL)';
                    modelSelect.appendChild(otherOption);
                  }

                  const allowedValues = new Set(modelList.concat(['__OTHER__']));
                  if (phonePartMode && brandReady && previousValue && allowedValues.has(previousValue)) {
                    modelSelect.value = previousValue;
                  } else {
                    modelSelect.value = '';
                  }

                  modelSelect.disabled = !(phonePartMode && brandReady);

                  setModelOtherState();
                }

                categorySelect.addEventListener('change', setCategoryOtherState);
                categoryOtherInput.addEventListener('input', setCategoryMode);
                brandSelect.addEventListener('change', function () {
                  setBrandOtherState();
                  repopulateModelSelect();
                  if (isPhonePartCategory() && isBackGlassCategory()) {
                    repopulateBackGlassColorSelect();
                  }
                  repopulateCompatibleModelSuggestions();
                });

                modelSelect.addEventListener('change', function () {
                  setModelOtherState();
                  repopulateCompatibleModelSuggestions();
                });
                brandOtherInput.addEventListener('input', function () {
                  setBrandOtherState();
                  repopulateModelSelect();
                  if (isPhonePartCategory() && isBackGlassCategory()) {
                    repopulateBackGlassColorSelect();
                  }
                  repopulateCompatibleModelSuggestions();
                });
                modelOtherInput.addEventListener('input', function () {
                  repopulateVariantSelect();
                  repopulateCompatibleModelSuggestions();
                });
                toolTypeSelect.addEventListener('change', function () {
                  setToolTypeOtherState();
                  repopulateVariantSelect();
                  repopulateCompatibleModelSuggestions();
                });
                toolTypeOtherInput.addEventListener('input', syncGeneratedItemName);
                backGlassColorSelect.addEventListener('change', setBackGlassColorOtherState);
                backGlassColorOtherInput.addEventListener('input', syncGeneratedItemName);
                compatibleModelsInput.addEventListener('input', renderCompatibleModelSuggestions);
                compatibleModelsInput.addEventListener('keydown', function (event) {
                  if (event.key === 'Enter' || event.key === ',') {
                    const parsed = parseCompatibleModelsInput(compatibleModelsInput.value);
                    if (parsed.activeToken || compatibleModelSuggestionValues.length > 0) {
                      event.preventDefault();
                      commitCompatibleModelTokenWithComma();
                    }
                  }
                });
                itemDescriptionInput.addEventListener('input', syncGeneratedItemName);
                partModelInput.addEventListener('input', syncGeneratedItemName);
                variantSelect.addEventListener('change', syncGeneratedItemName);

                repopulateModelSelect();
                setCategoryOtherState();
                setBrandOtherState();
                repopulateCompatibleModelSuggestions();
                syncGeneratedItemName();
              })();
            </script>
          </div>
        `
        : '';

    const actionCard =
      req.actor.role === 'ADMIN'
        ? `
          <div class="card" id="actions" style="margin-top:14px;">
            <h2 class="section-title">Stock & Price Actions</h2>
            <p class="page-intro">Select or search an item, then use one of these actions. Every stock change is audit-logged.</p>
            <div class="actions-grid">
              <form action="/inventory/action/restock" method="post">
                <label class="small">Restock</label>
                ${skuSelectHtml}
                <input name="quantity" type="number" min="1" placeholder="Quantity to add" required />
                <input name="note" placeholder="Note (optional)" list="inventory-note-suggestions" />
                <button type="submit">Apply Restock</button>
              </form>
              <form action="/inventory/action/adjust" method="post">
                <label class="small">Adjustment (+/-)</label>
                ${skuSelectHtml}
                <input name="delta" type="number" placeholder="Delta (e.g. -2 or 5)" required />
                <input name="note" placeholder="Reason" list="inventory-note-suggestions" />
                <button type="submit">Apply Adjustment</button>
              </form>
              <form action="/inventory/action/price" method="post">
                <label class="small">Update Selling Price</label>
                ${skuSelectHtml}
                <input name="selling_price" type="number" step="0.01" min="0" placeholder="New selling price" list="money-presets" required />
                <button type="submit">Update Price</button>
              </form>
              <form action="/inventory/action/cost" method="post">
                <label class="small">Update Cost Price</label>
                ${skuSelectHtml}
                <input name="cost_price" type="number" step="0.01" min="0" placeholder="New cost price" list="money-presets" required />
                <button type="submit">Update Cost</button>
              </form>
              <form action="/inventory/action/toggle" method="post">
                <label class="small">Enable / Disable SKU</label>
                ${skuSelectHtml}
                <select name="is_active">
                  <option value="true">Set ACTIVE</option>
                  <option value="false">Set INACTIVE</option>
                </select>
                <button type="submit">Save Status</button>
              </form>
            </div>
            <datalist id="inventory-note-suggestions">
              ${stockNoteSuggestionTags}
            </datalist>
          </div>
        `
        : '';

    const listCard = `
      <div class="card" style="margin-top:14px;">
        <h2 class="section-title">Inventory List</h2>
        <p class="page-intro">Showing ${escapeHtml(inventoryResult.rows.length)} result(s). Use <code>Inventory Search</code> above to change filters.</p>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Category</th>
                <th>Stock Left</th>
                <th>Sold Qty</th>
                <th>Cost</th>
                <th>Sell</th>
                <th>Profit/u</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;

    const operationsCard = `
      <div class="card">
        <h2 class="section-title">Inventory Workspace</h2>
        <p class="page-intro">Inventory search has been moved to its own page for cleaner workflow.</p>
        <a class="link-btn" href="/inventory/search">Open Inventory Search</a>
      </div>
    `;

    const body = isSearchOnlyPage
      ? `
      ${searchCard}
      ${listCard}
    `
      : `
      ${operationsCard}

      <div class="kpi-grid" style="margin-top:14px;">
        <div class="kpi-card">
          <div class="kpi-label">All SKUs</div>
          <div class="kpi-number">${escapeHtml(counts.total_items)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Active SKUs</div>
          <div class="kpi-number">${escapeHtml(counts.active_items)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Low-Stock SKUs</div>
          <div class="kpi-number">${escapeHtml(counts.low_items)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Search Results</div>
          <div class="kpi-number">${escapeHtml(inventoryResult.rows.length)}</div>
        </div>
      </div>

      ${addCard}
      ${actionCard}
    `;

    res.send(
      renderPage({
        title: isSearchOnlyPage ? 'Inventory Search' : 'Inventory',
        actor: req.actor,
        flash: res.locals.flash,
        activeNav: 'inventory',
        body
      })
    );
  })
);

app.post(
  '/inventory/new',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const categoryRaw = String(req.body.category || '').trim();
    const category = categoryRaw === '__OTHER__' ? String(req.body.category_other || '').trim() : categoryRaw;
    const phonePartCategory = isPhonePartInventoryCategory(category);
    const nonPhoneCategory = !phonePartCategory;
    const brandRaw = String(req.body.brand || '').trim();
    const modelRaw = String(req.body.model_select || req.body.model || '').trim();
    const toolTypeRaw = String(req.body.tool_type_select || '').trim();
    const toolType = toolTypeRaw === '__OTHER__' ? String(req.body.tool_type_other || '').trim() : toolTypeRaw;
    const brand = nonPhoneCategory ? normalizeCategoryName(category) : (brandRaw === '__OTHER__' ? String(req.body.brand_other || '').trim() : brandRaw);
    const model = nonPhoneCategory ? toolType : (modelRaw === '__OTHER__' ? String(req.body.model_other || '').trim() : modelRaw);
    const itemDescription = String(req.body.item_description || '').trim();
    const partModel = String(req.body.part_model || '').trim();
    const backGlassColorRaw = String(req.body.back_glass_color_select || '').trim();
    const backGlassColor = backGlassColorRaw === '__OTHER__' ? String(req.body.back_glass_color_other || '').trim() : backGlassColorRaw;
    const compatibilityModels = parseCompatibilityModels(req.body.compatible_models);
    const variant = normalizeVariantInput(req.body.variant);
    const allowedVariants = getAllowedInventoryVariants({ category, brand, model });
    const requiresPartModel = String(category || '')
      .trim()
      .toUpperCase()
      .includes('BATTERY');
    const requiresBackGlassColor = phonePartCategory && isBackGlassInventoryCategory(category);
    const generatedItemName = generateInventoryItemName({
      brand,
      model,
      partModel,
      description: itemDescription,
      backGlassColor,
      variant
    });
    const itemName = generatedItemName || String(req.body.item_name || '').trim();

    if (!category || !brand || !model || !itemName) {
      throw new Error('Category, brand, and model are required.');
    }

    if (nonPhoneCategory && !toolType) {
      throw new Error('Non-phone categories require Type / Spec.');
    }

    if (requiresPartModel && !partModel) {
      throw new Error('Battery items require Part model/code (for example BN44 or BLP729).');
    }

    if (requiresBackGlassColor && !backGlassColor) {
      throw new Error('Back Glass items require a color variant.');
    }

    if (!variant || !allowedVariants.includes(variant)) {
      throw new Error(`Variant must be one of: ${allowedVariants.join(', ')}.`);
    }

    const costPrice = parseNonNegativeNumber(req.body.cost_price, 'Cost price');
    const sellingPrice = parseNonNegativeNumber(req.body.selling_price, 'Selling price');
    const initialStock = parseInteger(req.body.initial_stock, 'Initial stock');
    const lowStockThreshold = parseInteger(req.body.low_stock_threshold, 'Low-stock threshold');

    if (initialStock < 0) {
      throw new Error('Initial stock cannot be negative.');
    }

    if (lowStockThreshold < 0) {
      throw new Error('Low-stock threshold cannot be negative.');
    }

    let createdSku = '';
    const maxSkuAttempts = 12;

    for (let attempt = 0; attempt < maxSkuAttempts; attempt += 1) {
      const sku = generateInventorySku({
        category,
        brand,
        model,
        itemName,
        variant
      });

      try {
        await withTransaction(async (client) => {
          await client.query(
            `
              INSERT INTO inventory_items (
                sku,
                category,
                brand,
                model,
                compatibility_models,
                item_name,
                variant,
                cost_price,
                selling_price,
                stock_quantity,
                low_stock_threshold
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, $10)
            `,
            [sku, category, brand, model, compatibilityModels, itemName, variant, costPrice, sellingPrice, lowStockThreshold]
          );

          if (initialStock > 0) {
            await client.query('SELECT apply_stock_movement($1, $2, $3, $4, $5, $6)', [
              sku,
              'RESTOCK',
              initialStock,
              req.actor.telegramUserId,
              'Initial stock via CRM item creation',
              'CRM_INIT'
            ]);
          }
        });

        createdSku = sku;
        break;
      } catch (error) {
        if (isSkuConflict(error)) {
          continue;
        }
        throw error;
      }
    }

    if (!createdSku) {
      throw new Error('Could not generate a unique SKU. Please retry.');
    }

    setFlash(res, 'success', `Item ${createdSku} created.`);
    res.redirect(`/inventory?q=${encodeURIComponent(createdSku)}`);
  })
);

app.post(
  '/inventory/action/restock',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const sku = String(req.body.sku || '')
      .trim()
      .toUpperCase();
    const quantity = parsePositiveInteger(req.body.quantity, 'Restock quantity');
    const note = String(req.body.note || '').trim() || 'Restock via CRM';

    await query('SELECT apply_stock_movement($1, $2, $3, $4, $5, $6)', [
      sku,
      'RESTOCK',
      quantity,
      req.actor.telegramUserId,
      note,
      'CRM_STOCK'
    ]);

    setFlash(res, 'success', `Restock applied to ${sku} (+${quantity}).`);
    res.redirect(`/inventory?q=${encodeURIComponent(sku)}&sku=${encodeURIComponent(sku)}#actions`);
  })
);

app.post(
  '/inventory/action/adjust',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const sku = String(req.body.sku || '')
      .trim()
      .toUpperCase();
    const delta = parseInteger(req.body.delta, 'Adjustment delta');
    const note = String(req.body.note || '').trim() || 'Adjustment via CRM';

    if (delta === 0) {
      throw new Error('Adjustment delta cannot be zero.');
    }

    await query('SELECT apply_stock_movement($1, $2, $3, $4, $5, $6)', [
      sku,
      'ADJUSTMENT',
      delta,
      req.actor.telegramUserId,
      note,
      'CRM_STOCK'
    ]);

    setFlash(res, 'success', `Adjustment applied to ${sku} (${delta > 0 ? '+' : ''}${delta}).`);
    res.redirect(`/inventory?q=${encodeURIComponent(sku)}&sku=${encodeURIComponent(sku)}#actions`);
  })
);

app.post(
  '/inventory/action/price',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const sku = String(req.body.sku || '')
      .trim()
      .toUpperCase();
    const sellingPrice = parseNonNegativeNumber(req.body.selling_price, 'Selling price');

    const result = await query(
      `
        UPDATE inventory_items
        SET selling_price = $2
        WHERE sku = $1
          AND is_active = TRUE
        RETURNING sku
      `,
      [sku, sellingPrice]
    );

    if (result.rows.length === 0) {
      throw new Error(`Active SKU not found: ${sku}`);
    }

    setFlash(res, 'success', `Selling price updated for ${sku}.`);
    res.redirect(`/inventory?q=${encodeURIComponent(sku)}&sku=${encodeURIComponent(sku)}#actions`);
  })
);

app.post(
  '/inventory/action/cost',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const sku = String(req.body.sku || '')
      .trim()
      .toUpperCase();
    const costPrice = parseNonNegativeNumber(req.body.cost_price, 'Cost price');

    const result = await query(
      `
        UPDATE inventory_items
        SET cost_price = $2
        WHERE sku = $1
          AND is_active = TRUE
        RETURNING sku
      `,
      [sku, costPrice]
    );

    if (result.rows.length === 0) {
      throw new Error(`Active SKU not found: ${sku}`);
    }

    setFlash(res, 'success', `Cost price updated for ${sku}.`);
    res.redirect(`/inventory?q=${encodeURIComponent(sku)}&sku=${encodeURIComponent(sku)}#actions`);
  })
);

app.post(
  '/inventory/action/toggle',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const sku = String(req.body.sku || '')
      .trim()
      .toUpperCase();
    const isActive = String(req.body.is_active || '').toLowerCase() === 'true';

    const result = await query(
      `
        UPDATE inventory_items
        SET is_active = $2
        WHERE sku = $1
        RETURNING sku
      `,
      [sku, isActive]
    );

    if (result.rows.length === 0) {
      throw new Error(`SKU not found: ${sku}`);
    }

    setFlash(res, 'success', `SKU ${sku} is now ${isActive ? 'active' : 'inactive'}.`);
    res.redirect(`/inventory?q=${encodeURIComponent(sku)}&sku=${encodeURIComponent(sku)}#actions`);
  })
);

app.post(
  '/inventory/:sku/restock',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const sku = String(req.params.sku || '').trim().toUpperCase();
    const quantity = parsePositiveInteger(req.body.quantity, 'Restock quantity');
    const note = String(req.body.note || '').trim() || 'Restock via CRM';

    await query('SELECT apply_stock_movement($1, $2, $3, $4, $5, $6)', [
      sku,
      'RESTOCK',
      quantity,
      req.actor.telegramUserId,
      note,
      'CRM_STOCK'
    ]);

    setFlash(res, 'success', `Restock applied to ${sku} (+${quantity}).`);
    res.redirect(`/inventory?q=${encodeURIComponent(sku)}`);
  })
);

app.post(
  '/inventory/:sku/adjust',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const sku = String(req.params.sku || '').trim().toUpperCase();
    const delta = parseInteger(req.body.delta, 'Adjustment delta');
    if (delta === 0) {
      throw new Error('Adjustment delta cannot be zero.');
    }

    const note = String(req.body.note || '').trim() || 'Adjustment via CRM';

    await query('SELECT apply_stock_movement($1, $2, $3, $4, $5, $6)', [
      sku,
      'ADJUSTMENT',
      delta,
      req.actor.telegramUserId,
      note,
      'CRM_STOCK'
    ]);

    setFlash(res, 'success', `Adjustment applied to ${sku} (${delta > 0 ? '+' : ''}${delta}).`);
    res.redirect(`/inventory?q=${encodeURIComponent(sku)}`);
  })
);

app.post(
  '/inventory/:sku/price',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const sku = String(req.params.sku || '').trim().toUpperCase();
    const sellingPrice = parseNonNegativeNumber(req.body.selling_price, 'Selling price');

    const result = await query(
      `
        UPDATE inventory_items
        SET selling_price = $2
        WHERE sku = $1
          AND is_active = TRUE
        RETURNING sku
      `,
      [sku, sellingPrice]
    );

    if (result.rows.length === 0) {
      throw new Error(`Active SKU not found: ${sku}`);
    }

    setFlash(res, 'success', `Selling price updated for ${sku}.`);
    res.redirect(`/inventory?q=${encodeURIComponent(sku)}`);
  })
);

app.post(
  '/inventory/:sku/cost',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const sku = String(req.params.sku || '').trim().toUpperCase();
    const costPrice = parseNonNegativeNumber(req.body.cost_price, 'Cost price');

    const result = await query(
      `
        UPDATE inventory_items
        SET cost_price = $2
        WHERE sku = $1
          AND is_active = TRUE
        RETURNING sku
      `,
      [sku, costPrice]
    );

    if (result.rows.length === 0) {
      throw new Error(`Active SKU not found: ${sku}`);
    }

    setFlash(res, 'success', `Cost price updated for ${sku}.`);
    res.redirect(`/inventory?q=${encodeURIComponent(sku)}`);
  })
);

app.post(
  '/inventory/:sku/toggle',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const sku = String(req.params.sku || '').trim().toUpperCase();
    const isActive = String(req.body.is_active || '').toLowerCase() === 'true';

    const result = await query(
      `
        UPDATE inventory_items
        SET is_active = $2
        WHERE sku = $1
        RETURNING sku, is_active
      `,
      [sku, isActive]
    );

    if (result.rows.length === 0) {
      throw new Error(`SKU not found: ${sku}`);
    }

    setFlash(res, 'success', `SKU ${sku} is now ${isActive ? 'active' : 'inactive'}.`);
    res.redirect(`/inventory?q=${encodeURIComponent(sku)}`);
  })
);

function parseSalesItemsFromText(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    throw new Error('At least one sales line is required.');
  }

  return lines.map((line, index) => {
    const parts = line
      .split(',')
      .map((chunk) => chunk.trim())
      .filter(Boolean);

    if (parts.length < 2 || parts.length > 3) {
      throw new Error(`Line ${index + 1}: expected SKU,qty[,price_override].`);
    }

    const sku = parts[0].toUpperCase();
    const quantity = parsePositiveInteger(parts[1], `Line ${index + 1} quantity`);
    const priceOverride =
      parts.length === 3 ? parseNonNegativeNumber(parts[2], `Line ${index + 1} price override`) : null;

    return {
      sku,
      quantity,
      priceOverride
    };
  });
}

function toFormArray(value) {
  if (Array.isArray(value)) {
    return value;
  }
  if (value === undefined || value === null) {
    return [];
  }
  return [value];
}

function parseSalesItemsFromForm(body) {
  const skuValues = toFormArray(body.item_sku).map((value) => String(value || '').trim().toUpperCase());
  const qtyValues = toFormArray(body.item_qty);
  const priceValues = toFormArray(body.item_price);
  const maxLength = Math.max(skuValues.length, qtyValues.length, priceValues.length);

  const parsed = [];

  for (let index = 0; index < maxLength; index += 1) {
    const sku = skuValues[index] || '';
    const qtyRaw = qtyValues[index];
    const priceRaw = priceValues[index];

    const qtyText = qtyRaw === undefined || qtyRaw === null ? '' : String(qtyRaw).trim();
    const priceText = priceRaw === undefined || priceRaw === null ? '' : String(priceRaw).trim();
    const isEmptyRow = !sku && qtyText === '' && priceText === '';

    if (isEmptyRow) {
      continue;
    }

    if (!sku) {
      throw new Error(`Line ${index + 1}: select an item.`);
    }

    const quantity = parsePositiveInteger(qtyRaw, `Line ${index + 1} quantity`);
    const priceOverride = priceText === '' ? null : parseNonNegativeNumber(priceRaw, `Line ${index + 1} unit selling price`);

    parsed.push({
      sku,
      quantity,
      priceOverride
    });
  }

  if (parsed.length === 0) {
    throw new Error('Select at least one item line.');
  }

  return parsed;
}

function parseSalesItems(body) {
  const hasFormItemFields =
    body.item_sku !== undefined ||
    body.item_qty !== undefined ||
    body.item_price !== undefined;

  if (hasFormItemFields) {
    return parseSalesItemsFromForm(body);
  }

  return parseSalesItemsFromText(body.items_text);
}

app.get(
  '/sales',
  asyncRoute(async (req, res) => {
    const todayStatsResult = await query(
      `
        SELECT
          COUNT(*)::INT AS invoice_count,
          COALESCE(SUM(total), 0)::NUMERIC(12, 2) AS total_revenue,
          COALESCE(SUM(profit), 0)::NUMERIC(12, 2) AS total_profit
        FROM sales_invoices
        WHERE sold_at::DATE = CURRENT_DATE
          AND COALESCE(UPPER(sale_note), '') NOT LIKE '%[CANCELLED%'
      `
    );

    const selectableItemsResult = await query(
      `
        SELECT
          sku,
          category,
          item_name,
          brand,
          model,
          compatibility_models,
          variant,
          selling_price,
          cost_price,
          stock_quantity
        FROM inventory_items
        WHERE is_active = TRUE
          AND stock_quantity > 0
        ORDER BY brand ASC, model ASC, item_name ASC, sku ASC
      `
    );

    const recentInvoicesResult = await query(
      `
        SELECT
          invoice_number,
          customer_name_snapshot,
          customer_phone_snapshot,
          sale_note,
          sale_type,
          total,
          total_cost,
          profit,
          sold_at
        FROM sales_invoices
        WHERE COALESCE(UPPER(sale_note), '') NOT LIKE '%[CANCELLED%'
        ORDER BY sold_at DESC
        LIMIT 20
      `
    );
    const customerSuggestionResult = await query(
      `
        SELECT
          full_name,
          phone
        FROM customers
        WHERE is_active = TRUE
        ORDER BY created_at DESC
        LIMIT 500
      `
    );
    const saleNoteSuggestionResult = await query(
      `
        SELECT sale_note
        FROM sales_invoices
        WHERE sale_note IS NOT NULL
          AND BTRIM(sale_note) <> ''
          AND COALESCE(UPPER(sale_note), '') NOT LIKE '%[CANCELLED%'
        ORDER BY sold_at DESC
        LIMIT 300
      `
    );

    const rows = recentInvoicesResult.rows.length
      ? recentInvoicesResult.rows
          .map(
            (row) => {
              const isCancelledInvoice = String(row.sale_note || '')
                .toUpperCase()
                .includes('[CANCELLED');
              const printReceiptLink = `<a class="link-btn" href="/sales/${encodeURIComponent(row.invoice_number)}/receipt" target="_blank" rel="noopener">Print receipt</a>`;
              const printDebtInvoiceLink =
                row.sale_type === 'CREDIT'
                  ? `<a class="link-btn" href="/debts/${encodeURIComponent(row.invoice_number)}/invoice" target="_blank" rel="noopener">Print live debt invoice</a>`
                  : '<span class="small muted">No debt invoice</span>';
              const editSaleLink = `<a class="link-btn" href="/sales/${encodeURIComponent(row.invoice_number)}/edit">Edit / return</a>`;
              const deleteInvoiceAction =
                req.actor.role === 'ADMIN'
                  ? (isCancelledInvoice
                    ? '<span class="small muted">Already deleted</span>'
                    : `<form method="post" action="/sales/${encodeURIComponent(row.invoice_number)}/cancel" onsubmit="return confirm('Delete invoice ${escapeHtml(row.invoice_number)}? This will reverse remaining stock and set totals to zero.');"><input type="hidden" name="cancel_note" value="Deleted from sales table" /><button class="link-btn danger" type="submit">Delete invoice</button></form>`)
                  : '';
              const phoneLabel = formatPhoneDisplay(row.customer_phone_snapshot);
              return `
              <tr>
                <td>${escapeHtml(row.invoice_number)}</td>
                <td>${escapeHtml(row.customer_name_snapshot)}<br/><span class="small muted">${escapeHtml(phoneLabel)}</span>${row.sale_note ? `<br/><span class="small muted">${escapeHtml(row.sale_note)}</span>` : ''}</td>
                <td>${escapeHtml(row.sale_type)}</td>
                <td>${escapeHtml(formatCurrency(row.total))}</td>
                <td>${escapeHtml(formatCurrency(row.total_cost))}</td>
                <td>${escapeHtml(formatCurrency(row.profit))}</td>
                <td>${escapeHtml(String(row.sold_at).replace('T', ' ').slice(0, 19))}</td>
                <td>
                  <div class="table-actions">
                    ${editSaleLink}
                    ${printReceiptLink}
                    ${printDebtInvoiceLink}
                    ${deleteInvoiceAction}
                  </div>
                </td>
              </tr>`;
            }
          )
          .join('')
      : '<tr><td colspan="8" class="muted">No sales recorded yet.</td></tr>';

    const todayStats = todayStatsResult.rows[0];
    const customerNameSuggestions = [...new Set(
      customerSuggestionResult.rows
        .map((row) => String(row.full_name || '').trim())
        .filter((value) => value !== '')
    )]
      .slice(0, 300);
    const customerPhoneSuggestions = [...new Set(
      customerSuggestionResult.rows
        .map((row) => String(row.phone || '').trim())
        .filter((value) => value !== '')
    )]
      .slice(0, 300);
    const customerNameSuggestionTags = customerNameSuggestions
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join('');
    const customerPhoneSuggestionTags = customerPhoneSuggestions
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join('');
    const saleNoteSuggestions = [...new Set(
      saleNoteSuggestionResult.rows
        .map((row) => String(row.sale_note || '').trim())
        .filter((value) => value !== '')
    )]
      .slice(0, 200);
    const saleNoteSuggestionTags = saleNoteSuggestions
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join('');
    const inventoryItemsJson = JSON.stringify(
      selectableItemsResult.rows.map((row) => ({
        sku: row.sku,
        category: row.category || 'Uncategorized',
        item_name: row.item_name,
        brand: row.brand || 'Unknown',
        model: row.model || 'Unknown',
        compatibility_models: Array.isArray(row.compatibility_models) ? row.compatibility_models : [],
        variant: String(row.variant || '').toUpperCase(),
        selling_price: Number(row.selling_price || 0),
        cost_price: Number(row.cost_price || 0),
        stock_quantity: Number(row.stock_quantity || 0)
      }))
    ).replace(/</g, '\\u003c');
    const knownBrandsJson = JSON.stringify(NIGERIA_MARKET_PHONE_BRANDS).replace(/</g, '\\u003c');
    const hasActiveItems = selectableItemsResult.rows.length > 0;
    const previewInvoiceNumber = generateInvoiceNumber();
    const recentSalesCount = recentInvoicesResult.rows.length;

    const body = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Invoices Today</div>
          <div class="kpi-number">${escapeHtml(todayStats.invoice_count)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Revenue Today</div>
          <div class="kpi-number">${escapeHtml(formatCurrency(todayStats.total_revenue))}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Profit Today</div>
          <div class="kpi-number">${escapeHtml(formatCurrency(todayStats.total_profit))}</div>
        </div>
      </div>

      <details class="card fold-card" style="margin-top:14px;" id="recent-sales-fold">
        <summary>
          <div>
            <div class="fold-title">Recent Sales</div>
            <div class="fold-subtitle">Showing last ${escapeHtml(recentSalesCount)} invoice(s)</div>
          </div>
          <div class="fold-indicator" id="recent-sales-toggle-label">Expand</div>
        </summary>
        <div class="fold-body">
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Customer</th>
                  <th>Type</th>
                  <th>Total</th>
                  <th>Cost</th>
                  <th>Profit</th>
                  <th>Date</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        </div>
      </details>

      <div style="margin-top:14px;">
        <div class="card">
          <h2 class="section-title">Create Sale Invoice</h2>
          <p class="page-intro">Invoice number is auto-generated with date/time on save. Fill customer details, select items, and review cost before saving.</p>
          <form id="create-sale-form" action="/sales" method="post">
            <div class="row">
              <input value="${escapeHtml(previewInvoiceNumber)}" title="Auto-generated preview" readonly />
              <input name="customer_name" placeholder="Customer name" list="sales-customer-name-suggestions" required />
            </div>
            <div class="row">
              <input name="customer_phone" placeholder="Customer phone (optional)" list="sales-customer-phone-suggestions" />
              <select name="sale_type" required>
                <option value="CASH">CASH</option>
                <option value="CREDIT">CREDIT</option>
              </select>
              <input name="discount" type="number" step="0.01" min="0" value="0" placeholder="Discount" list="money-presets" required />
            </div>
            <label class="small" style="display:flex;align-items:center;gap:8px;padding:2px 0 0;">
              <input id="sale-apply-vat" type="checkbox" name="apply_vat" value="1" />
              Add VAT (7.5%) to this invoice
            </label>
            <input name="sale_note" placeholder="Sale note (optional)" maxlength="500" list="sales-note-suggestions" />
            <datalist id="sales-customer-name-suggestions">
              ${customerNameSuggestionTags}
            </datalist>
            <datalist id="sales-customer-phone-suggestions">
              ${customerPhoneSuggestionTags}
            </datalist>
            <datalist id="sales-note-suggestions">
              ${saleNoteSuggestionTags}
            </datalist>

            <label class="small">Invoice items</label>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Brand</th>
                    <th>Model</th>
                    <th>Item</th>
                    <th>Qty</th>
                    <th>Unit Sell</th>
                    <th>Unit Cost</th>
                  <th>Stock Left</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody id="sale-lines"></tbody>
              </table>
            </div>
            <div id="sale-validation" class="sale-validation" hidden></div>

            <div class="row">
              <button class="secondary" type="button" id="add-sale-line">Add Item Line</button>
              ${
                hasActiveItems
                  ? '<span class="small muted" style="align-self:center;">Sell price is editable. Cost is shown from inventory.</span>'
                  : '<span class="small" style="align-self:center;color:#9e1c1c;">No active inventory items available. Add/activate stock first.</span>'
              }
            </div>

            <div class="kpi-grid" style="margin-top:4px;">
              <div class="kpi-card">
                <div class="kpi-label">Goods Subtotal</div>
                <div class="kpi-number" id="sale-subtotal">₦0.00</div>
              </div>
              <div class="kpi-card">
                <div class="kpi-label">VAT (7.5%)</div>
                <div class="kpi-number" id="sale-vat">₦0.00</div>
              </div>
              <div class="kpi-card">
                <div class="kpi-label">Amount Due</div>
                <div class="kpi-number" id="sale-total">₦0.00</div>
              </div>
              <div class="kpi-card">
                <div class="kpi-label">Total Cost</div>
                <div class="kpi-number" id="sale-cost">₦0.00</div>
              </div>
              <div class="kpi-card">
                <div class="kpi-label">Estimated Profit</div>
                <div class="kpi-number" id="sale-profit">₦0.00</div>
              </div>
            </div>

            <div class="submit-actions">
              <button type="submit" name="submit_action" value="save" ${hasActiveItems ? '' : 'disabled'}>Record Sale</button>
              <button class="secondary" type="submit" name="submit_action" value="print" ${hasActiveItems ? '' : 'disabled'}>Record + Print</button>
            </div>
          </form>
        </div>

        <div class="card" style="margin-top:14px;">
          <h2 class="section-title">Entry Guide</h2>
          <ul class="tips">
            <li>Invoice numbers are generated automatically in <code>INV-YYYYMMDD-HHMMSS-XXX</code> format.</li>
            <li>Click <code>Add Item Line</code> to include multiple items in one invoice.</li>
            <li><code>Customer phone</code> is optional. If omitted, invoice stores <code>N/A</code>.</li>
            <li>For each line: select <code>Category</code> -> <code>Brand</code> -> <code>Model</code> -> <code>Item</code>.</li>
            <li>Default sell and cost populate automatically once item is selected.</li>
            <li>Use quick price chips (<code>₦500</code>, <code>₦1000</code>, etc.) to fill unit sell faster.</li>
            <li>Enable <code>VAT (7.5%)</code> when needed to add tax to the invoice total.</li>
            <li>You can edit <code>Unit Sell</code> for discounts/promotions per line.</li>
            <li>For credit sales, debt accounts are created automatically.</li>
          </ul>
        </div>
      </div>

      <script>
        (function () {
          const recentSalesFold = document.getElementById('recent-sales-fold');
          const recentSalesToggleLabel = document.getElementById('recent-sales-toggle-label');
          if (recentSalesFold && recentSalesToggleLabel) {
            const foldStateKey = 'classycrm.sales.recentSalesFoldOpen';
            const savedFoldState = window.localStorage ? window.localStorage.getItem(foldStateKey) : null;

            if (savedFoldState === null) {
              recentSalesFold.open = false;
            } else {
              recentSalesFold.open = savedFoldState === '1';
            }

            function syncRecentSalesLabel() {
              recentSalesToggleLabel.textContent = recentSalesFold.open ? 'Collapse' : 'Expand';
            }

            recentSalesFold.addEventListener('toggle', function () {
              syncRecentSalesLabel();
              if (window.localStorage) {
                window.localStorage.setItem(foldStateKey, recentSalesFold.open ? '1' : '0');
              }
            });

            syncRecentSalesLabel();
          }

          const saleForm = document.getElementById('create-sale-form');
          const lineContainer = document.getElementById('sale-lines');
          const addLineButton = document.getElementById('add-sale-line');
          const saleValidationNode = document.getElementById('sale-validation');
          const discountInput = document.querySelector('input[name="discount"]');
          const vatToggle = document.getElementById('sale-apply-vat');
          const subtotalNode = document.getElementById('sale-subtotal');
          const vatNode = document.getElementById('sale-vat');
          const totalNode = document.getElementById('sale-total');
          const costNode = document.getElementById('sale-cost');
          const profitNode = document.getElementById('sale-profit');
          const submitButtons = saleForm
            ? saleForm.querySelectorAll('button[type="submit"], input[type="submit"]')
            : [];
          const hasItems = ${hasActiveItems ? 'true' : 'false'};
          const inventoryItems = ${inventoryItemsJson};
          const stockBySku = new Map(
            inventoryItems.map(function (item) {
              return [String(item.sku || '').trim().toUpperCase(), Number(item.stock_quantity || 0)];
            })
          );
          const knownBrands = ${knownBrandsJson};

          function formatMoney(value) {
            const num = Number(value || 0);
            return '₦' + num.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
          }

          function uniqueSorted(values) {
            return [...new Set(values.filter(Boolean))].sort(function (a, b) {
              return String(a).localeCompare(String(b));
            });
          }

          function populateSelect(select, values, placeholder) {
            const previous = select.value;
            select.innerHTML = '';

            const initial = document.createElement('option');
            initial.value = '';
            initial.textContent = String(placeholder || '').toUpperCase();
            select.appendChild(initial);

            values.forEach(function (value) {
              const option = document.createElement('option');
              option.value = value;
              option.textContent = String(value || '').toUpperCase();
              select.appendChild(option);
            });

            if (previous && values.includes(previous)) {
              select.value = previous;
            }
          }

	          function createLine() {
	            const row = document.createElement('tr');
	            row.innerHTML =
	              '<td><select class="sale-category" required></select></td>' +
	              '<td><select class="sale-brand" required></select></td>' +
	              '<td><select class="sale-model" required></select></td>' +
	              '<td><select name="item_sku" class="sale-item-select" required></select></td>' +
	              '<td><input name="item_qty" type="number" min="1" step="1" value="1" required /></td>' +
	              '<td>' +
	                '<input name="item_price" type="number" min="0" step="0.01" list="money-presets" required />' +
	                '<div class="quick-amount-row">' +
	                  '<button type="button" class="quick-amount-btn" data-set-price="500">₦500</button>' +
	                  '<button type="button" class="quick-amount-btn" data-set-price="1000">₦1000</button>' +
	                  '<button type="button" class="quick-amount-btn" data-set-price="2000">₦2000</button>' +
	                '</div>' +
	              '</td>' +
		              '<td><input type="text" class="sale-item-cost" readonly /></td>' +
		              '<td><input type="text" class="sale-item-stock" readonly /></td>' +
		              '<td><div class="sale-row-actions"><button type="button" class="secondary sale-line-clear">Clear</button><button type="button" class="danger sale-line-remove">Remove</button></div></td>';

            const categorySelect = row.querySelector('.sale-category');
            const brandSelect = row.querySelector('.sale-brand');
            const modelSelect = row.querySelector('.sale-model');
            const select = row.querySelector('.sale-item-select');
	            const qtyInput = row.querySelector('input[name="item_qty"]');
	            const priceInput = row.querySelector('input[name="item_price"]');
	            const costInput = row.querySelector('.sale-item-cost');
	            const stockInput = row.querySelector('.sale-item-stock');
	            const clearButton = row.querySelector('.sale-line-clear');
	            const removeButton = row.querySelector('.sale-line-remove');
	            const quickPriceButtons = row.querySelectorAll('[data-set-price]');

            function filteredByCategory() {
              return inventoryItems.filter(function (item) {
                return !categorySelect.value || item.category === categorySelect.value;
              });
            }

            function filteredByBrand() {
              return filteredByCategory().filter(function (item) {
                return !brandSelect.value || item.brand === brandSelect.value;
              });
            }

            function filteredByModel() {
              return filteredByBrand().filter(function (item) {
                return !modelSelect.value || item.model === modelSelect.value;
              });
            }

            function repopulateBrands() {
              const brands = uniqueSorted(
                knownBrands.concat(
                  filteredByCategory().map(function (item) {
                    return item.brand;
                  })
                )
              );
              populateSelect(brandSelect, brands, 'Select brand');
            }

            function repopulateModels() {
              const models = uniqueSorted(
                filteredByBrand().map(function (item) {
                  return item.model;
                })
              );
              populateSelect(modelSelect, models, 'Select model');
            }

            function repopulateItems() {
              const itemCandidates = filteredByModel();
              const previousSku = select.value;
              select.innerHTML = '';

              const initial = document.createElement('option');
              initial.value = '';
              initial.textContent = 'Select item';
              select.appendChild(initial);

              itemCandidates.forEach(function (item) {
                const option = document.createElement('option');
                option.value = item.sku;
                const compatibilitySuffix =
                  Array.isArray(item.compatibility_models) && item.compatibility_models.length > 0
                    ? ' | COMPAT: ' + item.compatibility_models.join(', ')
                    : '';
                option.textContent = (
                  item.item_name + ' - ' + item.variant + ' (' + formatMoney(item.selling_price) + ')' + compatibilitySuffix
                ).toUpperCase();
                option.dataset.sell = String(item.selling_price);
                option.dataset.cost = String(item.cost_price);
                option.dataset.stock = String(item.stock_quantity);
                select.appendChild(option);
              });

              if (previousSku && itemCandidates.some(function (item) { return item.sku === previousSku; })) {
                select.value = previousSku;
              }
            }

            function syncHierarchy() {
              repopulateBrands();
              repopulateModels();
              repopulateItems();
              syncFromSelection();
            }

	            function syncFromSelection() {
              const option = select.options[select.selectedIndex];
              const hasChoice = option && option.value;
              qtyInput.setCustomValidity('');
              row.classList.remove('sale-row-stock-error');
              if (!hasChoice) {
                priceInput.value = '';
                costInput.value = '';
                stockInput.value = '';
                recalcTotals();
                return;
              }

              const sell = Number(option.dataset.sell || 0);
              const cost = Number(option.dataset.cost || 0);
              const stock = option.dataset.stock || '';
              priceInput.value = sell.toFixed(2);
              costInput.value = formatMoney(cost);
              stockInput.value = String(stock);
	              recalcTotals();
	            }

	            function clearLine() {
	              categorySelect.value = '';
	              brandSelect.value = '';
	              modelSelect.value = '';
	              select.value = '';
	              qtyInput.value = '1';
	              priceInput.value = '';
	              costInput.value = '';
	              stockInput.value = '';
	              syncHierarchy();
	            }

            populateSelect(
              categorySelect,
              uniqueSorted(
                inventoryItems.map(function (item) {
                  return item.category;
                })
              ),
              'Select category'
            );
            repopulateBrands();
            repopulateModels();
            repopulateItems();

            categorySelect.addEventListener('change', syncHierarchy);
            brandSelect.addEventListener('change', function () {
              repopulateModels();
              repopulateItems();
              syncFromSelection();
            });
            modelSelect.addEventListener('change', function () {
              repopulateItems();
              syncFromSelection();
            });
            select.addEventListener('change', syncFromSelection);
            qtyInput.addEventListener('input', recalcTotals);
            priceInput.addEventListener('input', recalcTotals);
	            quickPriceButtons.forEach(function (button) {
              button.addEventListener('click', function () {
                const value = Number(button.dataset.setPrice || 0);
                if (value <= 0) {
                  return;
                }
                priceInput.value = value.toFixed(2);
                recalcTotals();
                priceInput.focus();
              });
	            });
	            clearButton.addEventListener('click', clearLine);
	            removeButton.addEventListener('click', function () {
	              if (lineContainer.children.length <= 1) {
	                clearLine();
	                return;
	              }
	              row.remove();
              recalcTotals();
            });

            return row;
          }

          function recalcTotals() {
            let subtotal = 0;
            let totalCost = 0;
            let hasBlockingError = false;
            const blockingMessages = [];
            const warningMessages = [];
            const discount = Number(discountInput && discountInput.value ? discountInput.value : 0);
            const rows = lineContainer.querySelectorAll('tr');
            const selectedRowsBySku = new Map();

            rows.forEach(function (row, index) {
              const select = row.querySelector('.sale-item-select');
              const qtyInput = row.querySelector('input[name="item_qty"]');
              const option = select.options[select.selectedIndex];
              row.classList.remove('sale-row-stock-error');
              qtyInput.setCustomValidity('');

              if (!option || !option.value) {
                return;
              }

              const sku = String(option.value || '').trim().toUpperCase();
              const qty = Number(qtyInput.value || 0);
              const sell = Number(row.querySelector('input[name="item_price"]').value || 0);
              const unitCost = Number(option.dataset.cost || 0);
              const availableStock = Number(option.dataset.stock || stockBySku.get(sku) || 0);

              if (!selectedRowsBySku.has(sku)) {
                selectedRowsBySku.set(sku, []);
              }
              selectedRowsBySku.get(sku).push({ row, qtyInput, qty });

              if (qty > availableStock) {
                const rowMessage = 'Line ' + (index + 1) + ': ' + sku + ' stock is ' + availableStock + ', but qty is ' + qty + '.';
                qtyInput.setCustomValidity(rowMessage);
                row.classList.add('sale-row-stock-error');
                blockingMessages.push(rowMessage);
                hasBlockingError = true;
              }

              if (qty > 0) {
                subtotal += qty * sell;
                totalCost += qty * unitCost;
              }
            });

            selectedRowsBySku.forEach(function (entries, sku) {
              const combinedQty = entries.reduce(function (sum, entry) {
                return sum + (Number.isFinite(entry.qty) ? Math.max(0, entry.qty) : 0);
              }, 0);
              const availableStock = Number(stockBySku.get(sku) || 0);

              if (entries.length > 1) {
                warningMessages.push(sku + ' is in multiple lines. Merge lines if possible for cleaner invoices.');
              }

              if (combinedQty > availableStock) {
                const combinedMessage = sku + ' combined qty is ' + combinedQty + ', but stock is ' + availableStock + '.';
                entries.forEach(function (entry) {
                  entry.qtyInput.setCustomValidity(combinedMessage);
                  entry.row.classList.add('sale-row-stock-error');
                });
                blockingMessages.push(combinedMessage);
                hasBlockingError = true;
              }
            });

            const applyVat = Boolean(vatToggle && vatToggle.checked);
            const vatAmount = applyVat ? subtotal * 0.075 : 0;
            const amountDue = subtotal + vatAmount - discount;
            const estimatedProfit = subtotal - discount - totalCost;
            subtotalNode.textContent = formatMoney(subtotal);
            vatNode.textContent = formatMoney(vatAmount);
            totalNode.textContent = formatMoney(amountDue);
            costNode.textContent = formatMoney(totalCost);
            profitNode.textContent = formatMoney(estimatedProfit);

            if (saleValidationNode) {
              saleValidationNode.className = 'sale-validation';
              if (hasBlockingError) {
                saleValidationNode.classList.add('error');
                saleValidationNode.hidden = false;
                saleValidationNode.textContent = blockingMessages.join(' | ');
              } else if (warningMessages.length > 0) {
                saleValidationNode.classList.add('warning');
                saleValidationNode.hidden = false;
                saleValidationNode.textContent = warningMessages.slice(0, 2).join(' | ');
              } else {
                saleValidationNode.hidden = true;
                saleValidationNode.textContent = '';
              }
            }

            submitButtons.forEach(function (button) {
              if (button.dataset.submitLocked === '1') {
                return;
              }
              button.disabled = !hasItems || hasBlockingError;
            });
          }

          if (!hasItems) {
            if (addLineButton) {
              addLineButton.disabled = true;
            }
            recalcTotals();
            return;
          }

          const firstLine = createLine();
          lineContainer.appendChild(firstLine);

          addLineButton.addEventListener('click', function () {
            lineContainer.appendChild(createLine());
          });

          if (discountInput) {
            discountInput.addEventListener('input', recalcTotals);
          }
          if (vatToggle) {
            vatToggle.addEventListener('change', recalcTotals);
          }

          recalcTotals();
        })();
      </script>
    `;

    res.send(
      renderPage({
        title: 'Sales',
        actor: req.actor,
        flash: res.locals.flash,
        activeNav: 'sales',
        body
      })
    );
  })
);

app.post(
  '/sales',
  requireRoles(['ADMIN', 'STAFF']),
  asyncRoute(async (req, res) => {
    if (!req.actor.id) {
      throw new Error('Current actor is not linked to app_users.id.');
    }

    const customerName = String(req.body.customer_name || '').trim();
    const customerPhone = String(req.body.customer_phone || '').trim();
    const customerPhoneSnapshot = customerPhone || 'N/A';
    const saleNoteRaw = String(req.body.sale_note || '').trim();
    const saleType = String(req.body.sale_type || '').trim().toUpperCase();
    const submitAction = String(req.body.submit_action || 'save')
      .trim()
      .toLowerCase();
    const shouldPrint = submitAction === 'print';
    const saleNote = saleNoteRaw === '' ? null : saleNoteRaw;

    if (saleNote && saleNote.length > 500) {
      throw new Error('Sale note cannot exceed 500 characters.');
    }

    if (!customerName) {
      throw new Error('Customer name is required.');
    }

    if (!['CASH', 'CREDIT'].includes(saleType)) {
      throw new Error('sale_type must be CASH or CREDIT.');
    }

    const discount = parseNonNegativeNumber(req.body.discount, 'Discount');
    const vatFlag = String(req.body.apply_vat || '')
      .trim()
      .toLowerCase();
    const applyVat = vatFlag === '1' || vatFlag === 'true' || vatFlag === 'on';
    const parsedItems = parseSalesItems(req.body);

    const result = await withTransaction(async (client) => {
      let customerId = null;
      if (customerPhone) {
        const customerResult = await client.query(
          `
            INSERT INTO customers (full_name, phone)
            VALUES ($1, $2)
            ON CONFLICT (phone)
            DO UPDATE SET full_name = EXCLUDED.full_name
            RETURNING id
          `,
          [customerName, customerPhone]
        );
        customerId = customerResult.rows[0].id;
      }
      const requestedQtyBySku = new Map();
      parsedItems.forEach((entry) => {
        requestedQtyBySku.set(entry.sku, (requestedQtyBySku.get(entry.sku) || 0) + entry.quantity);
      });

      const inventoryBySku = new Map();
      for (const [sku, requestedQty] of requestedQtyBySku.entries()) {
        const itemResult = await client.query(
          `
            SELECT id, sku, item_name, selling_price, cost_price, stock_quantity
            FROM inventory_items
            WHERE sku = $1
              AND is_active = TRUE
            FOR UPDATE
          `,
          [sku]
        );

        if (itemResult.rows.length === 0) {
          throw new Error(`Active SKU not found: ${sku}`);
        }

        const item = itemResult.rows[0];
        const availableQty = Number(item.stock_quantity || 0);
        if (requestedQty > availableQty) {
          throw new Error(`Insufficient stock for ${sku}. Available: ${availableQty}, requested: ${requestedQty} (combined).`);
        }

        inventoryBySku.set(sku, item);
      }

      const lineItems = [];
      let goodsSubtotal = 0;
      let totalCost = 0;

      for (const entry of parsedItems) {
        const item = inventoryBySku.get(entry.sku);

        if (!item) {
          throw new Error(`Active SKU not found: ${entry.sku}`);
        }

        const unitSell = entry.priceOverride == null ? Number(item.selling_price) : entry.priceOverride;
        const unitCost = Number(item.cost_price);

        goodsSubtotal += unitSell * entry.quantity;
        totalCost += unitCost * entry.quantity;

        lineItems.push({
          itemId: item.id,
          sku: item.sku,
          itemName: item.item_name,
          quantity: entry.quantity,
          unitSell,
          unitCost
        });
      }

      if (discount > goodsSubtotal) {
        throw new Error('Discount cannot exceed goods subtotal.');
      }

      const vatRate = applyVat ? 0.075 : 0;
      const vatAmount = Number((goodsSubtotal * vatRate).toFixed(2));
      const subtotal = goodsSubtotal + vatAmount;
      const profit = goodsSubtotal - discount - totalCost;
      let invoice = null;
      let invoiceNumber = '';

      for (let attempt = 0; attempt < 6; attempt += 1) {
        invoiceNumber = generateInvoiceNumber();
        try {
          const invoiceResult = await client.query(
            `
              INSERT INTO sales_invoices (
                invoice_number,
                customer_id,
                customer_name_snapshot,
                customer_phone_snapshot,
                sale_note,
                sale_type,
                subtotal,
                discount,
                vat_rate,
                vat_amount,
                total_cost,
                profit,
                staff_user_id
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
              RETURNING id, total
            `,
            [
              invoiceNumber,
              customerId,
              customerName,
              customerPhoneSnapshot,
              saleNote,
              saleType,
              subtotal,
              discount,
              vatRate,
              vatAmount,
              totalCost,
              profit,
              req.actor.id
            ]
          );
          invoice = invoiceResult.rows[0];
          break;
        } catch (error) {
          if (isInvoiceNumberConflict(error)) {
            continue;
          }
          throw error;
        }
      }

      if (!invoice) {
        throw new Error('Unable to generate a unique invoice number. Please retry.');
      }

      for (const line of lineItems) {
        await client.query(
          `
            INSERT INTO sales_invoice_items (
              invoice_id,
              item_id,
              sku_snapshot,
              item_name_snapshot,
              quantity,
              unit_sell_price,
              unit_cost_price
            ) VALUES ($1, $2, $3, $4, $5, $6, $7)
          `,
          [invoice.id, line.itemId, line.sku, line.itemName, line.quantity, line.unitSell, line.unitCost]
        );

        await client.query('SELECT apply_stock_movement($1, $2, $3, $4, $5, $6, $7)', [
          line.sku,
          'SALE',
          -line.quantity,
          req.actor.telegramUserId,
          `Sale ${invoiceNumber} via CRM`,
          'INVOICE',
          invoice.id
        ]);
      }

      return {
        invoiceNumber,
        invoiceId: invoice.id,
        invoiceTotal: Number(invoice.total),
        lineCount: lineItems.length,
        saleType
      };
    });

    setFlash(
      res,
      'success',
      `Invoice ${result.invoiceNumber} created (${result.saleType}) with ${result.lineCount} line(s). Total ${formatCurrency(result.invoiceTotal)}.`
    );
    if (shouldPrint) {
      res.redirect(`/sales/${encodeURIComponent(result.invoiceNumber)}/receipt?autoprint=1`);
      return;
    }
    res.redirect('/sales');
  })
);

app.get(
  '/sales/:invoiceNumber/receipt',
  asyncRoute(async (req, res) => {
    const invoiceNumber = String(req.params.invoiceNumber || '')
      .trim()
      .toUpperCase();
    const autoPrint = req.query.autoprint === '1' || req.query.autoprint === 'true';
    const receiptData = await fetchInvoiceReceiptData(invoiceNumber);

    res.send(
      renderReceiptPage({
        invoice: receiptData.invoice,
        items: receiptData.items,
        actor: req.actor,
        autoPrint
      })
    );
  })
);

app.get(
  '/sales/:invoiceNumber/edit',
  requireRoles(['ADMIN', 'STAFF']),
  asyncRoute(async (req, res) => {
    const invoiceNumber = String(req.params.invoiceNumber || '')
      .trim()
      .toUpperCase();

    if (!invoiceNumber) {
      throw new Error('Invoice number is required.');
    }

    const invoiceResult = await query(
      `
        SELECT
          si.id,
          si.invoice_number,
          si.customer_name_snapshot,
          si.customer_phone_snapshot,
          si.sale_type,
          si.sale_note,
          si.discount,
          si.vat_rate,
          si.total,
          si.sold_at,
          au.full_name AS staff_name,
          da.status AS debt_status,
          da.total_owed,
          da.amount_paid,
          da.balance AS debt_balance
        FROM sales_invoices si
        LEFT JOIN app_users au ON au.id = si.staff_user_id
        LEFT JOIN debt_accounts da ON da.invoice_id = si.id
        WHERE si.invoice_number = $1
        LIMIT 1
      `,
      [invoiceNumber]
    );

    if (invoiceResult.rows.length === 0) {
      throw new Error(`Invoice not found: ${invoiceNumber}`);
    }

    const invoice = invoiceResult.rows[0];
    const itemsResult = await query(
      `
        SELECT
          sku_snapshot,
          MIN(item_name_snapshot) AS item_name_snapshot,
          COALESCE(SUM(quantity), 0)::INT AS quantity,
          CASE
            WHEN COALESCE(SUM(quantity), 0) = 0 THEN 0
            ELSE (COALESCE(SUM(line_total), 0) / SUM(quantity)::NUMERIC)::NUMERIC(12, 2)
          END AS unit_sell_price,
          COALESCE(SUM(line_total), 0)::NUMERIC(12, 2) AS line_total
        FROM sales_invoice_items
        WHERE invoice_id = $1
        GROUP BY sku_snapshot
        ORDER BY MIN(item_name_snapshot) ASC, sku_snapshot ASC
      `,
      [invoice.id]
    );
    const returnedQtyResult = await query(
      `
        SELECT
          sku_snapshot,
          COALESCE(SUM(quantity_delta), 0)::INT AS returned_qty
        FROM stock_movements
        WHERE movement_type = 'RETURN'
          AND reference_type IN ('SALE_RETURN', 'SALE_CANCEL')
          AND reference_id = $1
        GROUP BY sku_snapshot
      `,
      [invoice.id]
    );
    const returnHistoryResult = await query(
      `
        SELECT
          sm.sku_snapshot,
          sm.quantity_delta,
          sm.reference_type,
          sm.note,
          sm.created_at,
          au.full_name AS actor_name
        FROM stock_movements sm
        LEFT JOIN app_users au ON au.id = sm.actor_user_id
        WHERE sm.movement_type = 'RETURN'
          AND sm.reference_type IN ('SALE_RETURN', 'SALE_CANCEL')
          AND sm.reference_id = $1
        ORDER BY sm.created_at DESC, sm.id DESC
        LIMIT 200
      `,
      [invoice.id]
    );
    const selectableItemsResult = await query(
      `
        SELECT
          sku,
          category,
          item_name,
          brand,
          model,
          compatibility_models,
          variant,
          selling_price,
          stock_quantity
        FROM inventory_items
        WHERE is_active = TRUE
          AND stock_quantity > 0
        ORDER BY brand ASC, model ASC, item_name ASC, sku ASC
      `
    );

    const returnedBySku = new Map(
      returnedQtyResult.rows.map((row) => [String(row.sku_snapshot || '').trim().toUpperCase(), Number(row.returned_qty || 0)])
    );
    const items = itemsResult.rows.map((row) => {
      const sku = String(row.sku_snapshot || '').trim().toUpperCase();
      const soldQty = Number(row.quantity || 0);
      const returnedQty = Math.max(0, returnedBySku.get(sku) || 0);
      const returnableQty = Math.max(0, soldQty - returnedQty);
      return {
        ...row,
        returned_qty: returnedQty,
        returnable_qty: returnableQty
      };
    });

    res.send(
      renderSaleEditPage({
        invoice,
        items,
        returnHistory: returnHistoryResult.rows,
        selectableItems: selectableItemsResult.rows,
        actor: req.actor
      })
    );
  })
);

app.post(
  '/sales/:invoiceNumber/add-items',
  requireRoles(['ADMIN', 'STAFF']),
  asyncRoute(async (req, res) => {
    if (!req.actor.id) {
      throw new Error('Current actor is not linked to app_users.id.');
    }

    const invoiceNumber = String(req.params.invoiceNumber || '')
      .trim()
      .toUpperCase();
    const appendNote = String(req.body.append_note || '').trim();
    const appendPaymentTypeRaw = String(req.body.append_payment_type || 'INVOICE_DEFAULT')
      .trim()
      .toUpperCase();

    if (!invoiceNumber) {
      throw new Error('Invoice number is required.');
    }

    if (appendNote.length > 500) {
      throw new Error('Add-item note cannot exceed 500 characters.');
    }

    if (!['INVOICE_DEFAULT', 'CASH', 'CREDIT'].includes(appendPaymentTypeRaw)) {
      throw new Error('Payment type must be CASH or CREDIT.');
    }

    const parsedItems = parseSalesItems(req.body);

    const result = await withTransaction(async (client) => {
      const invoiceResult = await client.query(
        `
          SELECT id, invoice_number, sale_type, sale_note, discount, vat_rate, total
          FROM sales_invoices
          WHERE invoice_number = $1
          LIMIT 1
          FOR UPDATE
        `,
        [invoiceNumber]
      );

      if (invoiceResult.rows.length === 0) {
        throw new Error(`Invoice not found: ${invoiceNumber}`);
      }

      const invoice = invoiceResult.rows[0];
      if (String(invoice.sale_note || '').toUpperCase().includes('[CANCELLED')) {
        throw new Error(`Invoice ${invoice.invoice_number} is cancelled and cannot be edited.`);
      }

      const originalSaleType = String(invoice.sale_type || 'CASH')
        .trim()
        .toUpperCase();
      if (!['CASH', 'CREDIT'].includes(originalSaleType)) {
        throw new Error(`Unsupported invoice sale type: ${originalSaleType}`);
      }

      const appendPaymentType = appendPaymentTypeRaw === 'INVOICE_DEFAULT' ? originalSaleType : appendPaymentTypeRaw;
      const previousInvoiceTotal = Number(invoice.total || 0);
      const requestedQtyBySku = new Map();
      parsedItems.forEach((entry) => {
        requestedQtyBySku.set(entry.sku, (requestedQtyBySku.get(entry.sku) || 0) + entry.quantity);
      });

      const inventoryBySku = new Map();
      for (const [sku, requestedQty] of requestedQtyBySku.entries()) {
        const itemResult = await client.query(
          `
            SELECT id, sku, item_name, selling_price, cost_price, stock_quantity
            FROM inventory_items
            WHERE sku = $1
              AND is_active = TRUE
            FOR UPDATE
          `,
          [sku]
        );

        if (itemResult.rows.length === 0) {
          throw new Error(`Active SKU not found: ${sku}`);
        }

        const item = itemResult.rows[0];
        const availableQty = Number(item.stock_quantity || 0);
        if (requestedQty > availableQty) {
          throw new Error(`Insufficient stock for ${sku}. Available: ${availableQty}, requested: ${requestedQty} (combined).`);
        }

        inventoryBySku.set(sku, item);
      }

      const lineItems = [];
      let addedGoodsSubtotal = 0;

      for (const entry of parsedItems) {
        const item = inventoryBySku.get(entry.sku);
        if (!item) {
          throw new Error(`Active SKU not found: ${entry.sku}`);
        }

        const unitSell = entry.priceOverride == null ? Number(item.selling_price) : entry.priceOverride;
        const unitCost = Number(item.cost_price);

        addedGoodsSubtotal += unitSell * entry.quantity;
        lineItems.push({
          itemId: item.id,
          sku: item.sku,
          itemName: item.item_name,
          quantity: entry.quantity,
          unitSell,
          unitCost
        });
      }

      for (const line of lineItems) {
        await client.query(
          `
            INSERT INTO sales_invoice_items (
              invoice_id,
              item_id,
              sku_snapshot,
              item_name_snapshot,
              quantity,
              unit_sell_price,
              unit_cost_price
            ) VALUES ($1, $2, $3, $4, $5, $6, $7)
          `,
          [invoice.id, line.itemId, line.sku, line.itemName, line.quantity, line.unitSell, line.unitCost]
        );

        const movementNote = `${appendNote || 'Additional sale via Edit Invoice'} | invoice:${invoice.invoice_number} sku:${line.sku} qty:${line.quantity} unit:${line.unitSell.toFixed(2)}`;
        await client.query('SELECT apply_stock_movement($1, $2, $3, $4, $5, $6, $7)', [
          line.sku,
          'SALE',
          -line.quantity,
          req.actor.telegramUserId,
          movementNote,
          'INVOICE',
          invoice.id
        ]);
      }

      const totalsResult = await client.query(
        `
          SELECT
            COALESCE(SUM(line_total), 0)::NUMERIC(12, 2) AS goods_subtotal,
            COALESCE(SUM((quantity::NUMERIC) * unit_cost_price), 0)::NUMERIC(12, 2) AS total_cost
          FROM sales_invoice_items
          WHERE invoice_id = $1
        `,
        [invoice.id]
      );

      const goodsSubtotal = Number(totalsResult.rows[0].goods_subtotal || 0);
      const totalCost = Number(totalsResult.rows[0].total_cost || 0);
      const discount = Number(invoice.discount || 0);
      const vatRate = Number(invoice.vat_rate || 0);

      if (discount > goodsSubtotal) {
        throw new Error('Invoice discount exceeds goods subtotal. Cannot append items.');
      }

      const vatAmount = roundMoney(goodsSubtotal * vatRate);
      const subtotal = roundMoney(goodsSubtotal + vatAmount);
      const profit = roundMoney(goodsSubtotal - discount - totalCost);

      await client.query("SET LOCAL classy.sales_write_context = 'invoice_adjustment'");
      const invoiceUpdateResult = await client.query(
        `
          UPDATE sales_invoices
          SET subtotal = $2,
              vat_amount = $3,
              total_cost = $4,
              profit = $5
          WHERE id = $1
          RETURNING total
        `,
        [invoice.id, subtotal, vatAmount, totalCost, profit]
      );

      if (invoiceUpdateResult.rows.length === 0) {
        throw new Error(`Failed to update invoice totals for ${invoice.invoice_number}.`);
      }

      const updatedInvoiceTotal = Number(invoiceUpdateResult.rows[0].total || 0);
      const addedVat = roundMoney(addedGoodsSubtotal * vatRate);
      const addedAmountDue = roundMoney(addedGoodsSubtotal + addedVat);

      let finalSaleType = originalSaleType;
      let debtChangeMode = 'NONE';
      let debtBalanceAfter = null;

      if (originalSaleType === 'CREDIT') {
        const debtResult = await client.query(
          `
            SELECT id, total_owed, amount_paid
            FROM debt_accounts
            WHERE invoice_id = $1
            FOR UPDATE
          `,
          [invoice.id]
        );

        if (debtResult.rows.length === 0) {
          throw new Error(`Debt account not found for credit invoice ${invoice.invoice_number}.`);
        }

        const debt = debtResult.rows[0];
        const newTotalOwed = roundMoney(Number(debt.total_owed || 0) + addedAmountDue);
        const amountPaid = Number(debt.amount_paid || 0);

        let newStatus = 'UNPAID';
        if (Math.abs(amountPaid - newTotalOwed) < 0.005) {
          newStatus = 'SETTLED';
        } else if (amountPaid > 0) {
          newStatus = 'PART_PAID';
        }

        await client.query(
          `
            UPDATE debt_accounts
            SET total_owed = $2,
                status = $3::debt_status
            WHERE id = $1
          `,
          [debt.id, newTotalOwed, newStatus]
        );

        if (appendPaymentType === 'CASH' && addedAmountDue > 0) {
          await client.query(
            `
              INSERT INTO debt_payments (debt_id, amount, paid_at, actor_user_id, note)
              VALUES ($1, $2, NOW(), $3, $4)
            `,
            [
              debt.id,
              addedAmountDue,
              req.actor.id,
              `Cash payment while adding items on invoice ${invoice.invoice_number}`
            ]
          );
          debtChangeMode = 'CASH_APPLIED';
        } else if (addedAmountDue > 0) {
          debtChangeMode = 'CREDIT_INCREASE';
        }

        const updatedDebtResult = await client.query(
          `
            SELECT balance
            FROM debt_accounts
            WHERE id = $1
            LIMIT 1
          `,
          [debt.id]
        );
        if (updatedDebtResult.rows.length > 0) {
          debtBalanceAfter = Number(updatedDebtResult.rows[0].balance || 0);
        }
      } else if (appendPaymentType === 'CREDIT') {
        finalSaleType = 'CREDIT';
        await client.query("SET LOCAL classy.sales_write_context = 'invoice_adjustment'");
        await client.query(
          `
            UPDATE sales_invoices
            SET sale_type = 'CREDIT'::sale_type
            WHERE id = $1
          `,
          [invoice.id]
        );

        const debtResult = await client.query(
          `
            SELECT id, amount_paid
            FROM debt_accounts
            WHERE invoice_id = $1
            LIMIT 1
            FOR UPDATE
          `,
          [invoice.id]
        );

        let debtId = null;
        let existingAmountPaid = 0;
        if (debtResult.rows.length > 0) {
          debtId = debtResult.rows[0].id;
          existingAmountPaid = Number(debtResult.rows[0].amount_paid || 0);

          let updatedStatus = 'UNPAID';
          if (Math.abs(existingAmountPaid - updatedInvoiceTotal) < 0.005) {
            updatedStatus = 'SETTLED';
          } else if (existingAmountPaid > 0) {
            updatedStatus = 'PART_PAID';
          }

          await client.query(
            `
              UPDATE debt_accounts
              SET total_owed = $2,
                  status = $3::debt_status
              WHERE id = $1
            `,
            [debtId, updatedInvoiceTotal, updatedStatus]
          );
        } else {
          const insertedDebtResult = await client.query(
            `
              INSERT INTO debt_accounts (invoice_id, total_owed, status)
              VALUES ($1, $2, 'UNPAID'::debt_status)
              RETURNING id, amount_paid
            `,
            [invoice.id, updatedInvoiceTotal]
          );
          debtId = insertedDebtResult.rows[0].id;
          existingAmountPaid = Number(insertedDebtResult.rows[0].amount_paid || 0);
        }

        const carryPaidAmount = roundMoney(Math.max(0, previousInvoiceTotal - existingAmountPaid));
        if (carryPaidAmount > 0) {
          await client.query(
            `
              INSERT INTO debt_payments (debt_id, amount, paid_at, actor_user_id, note)
              VALUES ($1, $2, NOW(), $3, $4)
            `,
            [
              debtId,
              carryPaidAmount,
              req.actor.id,
              `Carry-over cash paid before credit conversion on invoice ${invoice.invoice_number}`
            ]
          );
        }

        const updatedDebtResult = await client.query(
          `
            SELECT balance
            FROM debt_accounts
            WHERE id = $1
            LIMIT 1
          `,
          [debtId]
        );
        if (updatedDebtResult.rows.length > 0) {
          debtBalanceAfter = Number(updatedDebtResult.rows[0].balance || 0);
        }

        debtChangeMode = 'CONVERTED_TO_CREDIT';
      } else {
        debtChangeMode = 'CASH_ONLY';
      }

      return {
        invoiceNumber: invoice.invoice_number,
        lineCount: lineItems.length,
        addedAmountDue,
        updatedInvoiceTotal,
        appendPaymentType,
        finalSaleType,
        debtChangeMode,
        debtBalanceAfter
      };
    });

    let paymentMessage = `Payment: ${result.appendPaymentType}.`;
    if (result.debtChangeMode === 'CREDIT_INCREASE') {
      paymentMessage += ` Debt increased by ${formatCurrency(result.addedAmountDue)}.`;
    } else if (result.debtChangeMode === 'CASH_APPLIED') {
      paymentMessage += ` Added value paid immediately; debt balance is ${formatCurrency(result.debtBalanceAfter || 0)}.`;
    } else if (result.debtChangeMode === 'CONVERTED_TO_CREDIT') {
      paymentMessage += ` Invoice converted to CREDIT; current debt balance is ${formatCurrency(result.debtBalanceAfter || 0)}.`;
    }

    setFlash(
      res,
      'success',
      `Added ${result.lineCount} item line(s) to ${result.invoiceNumber}. Increase ${formatCurrency(result.addedAmountDue)}. New total ${formatCurrency(result.updatedInvoiceTotal)}. ${paymentMessage}`
    );
    res.redirect(`/sales/${encodeURIComponent(result.invoiceNumber)}/edit`);
  })
);

app.post(
  '/sales/:invoiceNumber/cancel',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    if (!req.actor.id) {
      throw new Error('Current actor is not linked to app_users.id.');
    }

    const invoiceNumber = String(req.params.invoiceNumber || '')
      .trim()
      .toUpperCase();
    const cancelNote = String(req.body.cancel_note || '').trim();

    if (!invoiceNumber) {
      throw new Error('Invoice number is required.');
    }

    if (cancelNote.length > 500) {
      throw new Error('Cancellation note cannot exceed 500 characters.');
    }

    const result = await withTransaction(async (client) => {
      const invoiceResult = await client.query(
        `
          SELECT id, invoice_number, sale_type, sale_note
          FROM sales_invoices
          WHERE invoice_number = $1
          LIMIT 1
          FOR UPDATE
        `,
        [invoiceNumber]
      );

      if (invoiceResult.rows.length === 0) {
        throw new Error(`Invoice not found: ${invoiceNumber}`);
      }

      const invoice = invoiceResult.rows[0];
      const existingNote = String(invoice.sale_note || '');
      if (existingNote.toUpperCase().includes('[CANCELLED')) {
        throw new Error(`Invoice ${invoice.invoice_number} is already cancelled.`);
      }

      const soldBySkuResult = await client.query(
        `
          SELECT
            sku_snapshot,
            COALESCE(SUM(quantity), 0)::INT AS sold_qty,
            COALESCE(SUM(line_total), 0)::NUMERIC(12, 2) AS sold_value
          FROM sales_invoice_items
          WHERE invoice_id = $1
          GROUP BY sku_snapshot
        `,
        [invoice.id]
      );

      if (soldBySkuResult.rows.length === 0) {
        throw new Error(`Invoice ${invoice.invoice_number} has no sale items.`);
      }

      const reversedBySkuResult = await client.query(
        `
          SELECT
            sku_snapshot,
            COALESCE(SUM(quantity_delta), 0)::INT AS reversed_qty
          FROM stock_movements
          WHERE movement_type = 'RETURN'
            AND reference_type IN ('SALE_RETURN', 'SALE_CANCEL')
            AND reference_id = $1
          GROUP BY sku_snapshot
        `,
        [invoice.id]
      );

      const reversedBySku = new Map(
        reversedBySkuResult.rows.map((row) => [String(row.sku_snapshot || '').trim().toUpperCase(), Number(row.reversed_qty || 0)])
      );

      const remainingItems = [];
      let reversedGoodsValue = 0;
      let reversedQtyTotal = 0;

      for (const row of soldBySkuResult.rows) {
        const sku = String(row.sku_snapshot || '').trim().toUpperCase();
        const soldQty = Number(row.sold_qty || 0);
        const soldValue = Number(row.sold_value || 0);
        const reversedQty = Math.max(0, reversedBySku.get(sku) || 0);
        const remainingQty = Math.max(0, soldQty - reversedQty);

        if (remainingQty <= 0) {
          continue;
        }

        const averageSellPrice = soldQty > 0 ? soldValue / soldQty : 0;
        reversedQtyTotal += remainingQty;
        reversedGoodsValue += averageSellPrice * remainingQty;
        remainingItems.push({
          sku,
          remainingQty,
          averageSellPrice
        });
      }

      for (const entry of remainingItems) {
        const movementNote = `${cancelNote || 'Sale cancelled via CRM'} | invoice:${invoice.invoice_number} sku:${entry.sku} qty:${entry.remainingQty} unit:${entry.averageSellPrice.toFixed(2)}`;
        await client.query('SELECT apply_stock_movement($1, $2, $3, $4, $5, $6, $7)', [
          entry.sku,
          'RETURN',
          entry.remainingQty,
          req.actor.telegramUserId,
          movementNote,
          'SALE_CANCEL',
          invoice.id
        ]);
      }

      if (String(invoice.sale_type || '').toUpperCase() === 'CREDIT') {
        const debtResult = await client.query(
          `
            SELECT id, amount_paid
            FROM debt_accounts
            WHERE invoice_id = $1
            FOR UPDATE
          `,
          [invoice.id]
        );

        if (debtResult.rows.length === 0) {
          throw new Error(`Debt account not found for credit invoice ${invoice.invoice_number}.`);
        }

        const debt = debtResult.rows[0];
        const amountPaid = Number(debt.amount_paid || 0);
        if (amountPaid > 0) {
          throw new Error(
            'Cannot cancel this credit sale because payment already exists. Record refund separately and use return adjustments instead.'
          );
        }

        await client.query(
          `
            UPDATE debt_accounts
            SET total_owed = 0,
                status = 'SETTLED'::debt_status
            WHERE id = $1
          `,
          [debt.id]
        );
      }

      const actorName = String(req.actor.fullName || '').trim() || `TG:${req.actor.telegramUserId}`;
      const cancellationStamp = formatDateTimeLagos(new Date());
      const reasonText = cancelNote ? ` REASON:${cancelNote}` : '';
      const cancellationTag = `[CANCELLED ${cancellationStamp} BY ${actorName}]${reasonText}`;
      const updatedSaleNote = appendSaleNote(existingNote, cancellationTag, 500);

      await client.query("SET LOCAL classy.sales_write_context = 'invoice_adjustment'");
      const invoiceUpdateResult = await client.query(
        `
          UPDATE sales_invoices
          SET subtotal = 0,
              discount = 0,
              vat_amount = 0,
              total_cost = 0,
              profit = 0,
              sale_note = $2
          WHERE id = $1
          RETURNING total
        `,
        [invoice.id, updatedSaleNote]
      );

      if (invoiceUpdateResult.rows.length === 0) {
        throw new Error(`Failed to cancel invoice ${invoice.invoice_number}.`);
      }

      return {
        invoiceNumber: invoice.invoice_number,
        reversedQtyTotal,
        reversedGoodsValue: roundMoney(reversedGoodsValue)
      };
    });

    setFlash(
      res,
      'success',
      `Sale ${result.invoiceNumber} cancelled. Reversed qty ${result.reversedQtyTotal}. Stock value ${formatCurrency(result.reversedGoodsValue)} moved back.`
    );
    res.redirect(`/sales/${encodeURIComponent(result.invoiceNumber)}/edit`);
  })
);

app.post(
  '/sales/:invoiceNumber/return',
  requireRoles(['ADMIN', 'STAFF']),
  asyncRoute(async (req, res) => {
    const invoiceNumber = String(req.params.invoiceNumber || '')
      .trim()
      .toUpperCase();
    const sku = String(req.body.sku || '')
      .trim()
      .toUpperCase();
    const quantity = parsePositiveInteger(req.body.quantity, 'Return quantity');
    const note = String(req.body.note || '').trim();

    if (!invoiceNumber) {
      throw new Error('Invoice number is required.');
    }

    if (!sku) {
      throw new Error('Select an item SKU to return.');
    }

    const result = await withTransaction(async (client) => {
      const invoiceResult = await client.query(
        `
          SELECT id, invoice_number, sale_type, sale_note, discount, vat_rate
          FROM sales_invoices
          WHERE invoice_number = $1
          LIMIT 1
          FOR UPDATE
        `,
        [invoiceNumber]
      );

      if (invoiceResult.rows.length === 0) {
        throw new Error(`Invoice not found: ${invoiceNumber}`);
      }

      const invoice = invoiceResult.rows[0];
      if (String(invoice.sale_note || '').toUpperCase().includes('[CANCELLED')) {
        throw new Error(`Invoice ${invoice.invoice_number} is already cancelled.`);
      }
      const lineResult = await client.query(
        `
          SELECT quantity, unit_sell_price
          FROM sales_invoice_items
          WHERE invoice_id = $1
            AND sku_snapshot = $2
          FOR UPDATE
        `,
        [invoice.id, sku]
      );

      if (lineResult.rows.length === 0) {
        throw new Error(`SKU ${sku} is not part of invoice ${invoice.invoice_number}.`);
      }

      const soldQty = lineResult.rows.reduce((sum, row) => sum + Number(row.quantity || 0), 0);
      const soldLineTotal = lineResult.rows.reduce(
        (sum, row) => sum + Number(row.quantity || 0) * Number(row.unit_sell_price || 0),
        0
      );
      const unitSellPrice = soldQty > 0 ? soldLineTotal / soldQty : 0;
      const invoiceGoodsResult = await client.query(
        `
          SELECT COALESCE(SUM(line_total), 0)::NUMERIC(12, 2) AS goods_subtotal
          FROM sales_invoice_items
          WHERE invoice_id = $1
        `,
        [invoice.id]
      );
      const goodsSubtotal = Number(invoiceGoodsResult.rows[0].goods_subtotal || 0);
      const returnedResult = await client.query(
        `
          SELECT COALESCE(SUM(quantity_delta), 0)::INT AS returned_qty
          FROM stock_movements
          WHERE movement_type = 'RETURN'
            AND reference_type IN ('SALE_RETURN', 'SALE_CANCEL')
            AND reference_id = $1
            AND sku_snapshot = $2
        `,
        [invoice.id, sku]
      );
      const returnedQty = Number(returnedResult.rows[0].returned_qty || 0);
      const returnableQty = soldQty - returnedQty;

      if (returnableQty <= 0) {
        throw new Error(`No returnable quantity left for ${sku} on ${invoice.invoice_number}.`);
      }

      if (quantity > returnableQty) {
        throw new Error(`Return quantity exceeds remaining quantity for ${sku}. Remaining: ${returnableQty}.`);
      }

      const returnGoodsValue = roundMoney(unitSellPrice * quantity);
      const vatRate = Number(invoice.vat_rate || 0);
      const discount = Number(invoice.discount || 0);
      const returnVatValue = vatRate > 0 ? roundMoney(returnGoodsValue * vatRate) : 0;
      const discountShare = goodsSubtotal > 0 ? roundMoney((discount * returnGoodsValue) / goodsSubtotal) : 0;
      const returnTotalAdjustment = roundMoney(returnGoodsValue + returnVatValue - discountShare);

      if (returnTotalAdjustment < 0) {
        throw new Error('Return adjustment is invalid because discount allocation exceeds returned value.');
      }

      const movementNote = `${note || 'Customer return via CRM'} | invoice:${invoice.invoice_number} sku:${sku} qty:${quantity} goods:${returnGoodsValue.toFixed(2)} vat:${returnVatValue.toFixed(2)} discount_share:${discountShare.toFixed(2)} total_adjustment:${returnTotalAdjustment.toFixed(2)}`;

      await client.query('SELECT apply_stock_movement($1, $2, $3, $4, $5, $6, $7)', [
        sku,
        'RETURN',
        quantity,
        req.actor.telegramUserId,
        movementNote,
        'SALE_RETURN',
        invoice.id
      ]);

      if (String(invoice.sale_type || '').toUpperCase() === 'CREDIT') {
        const debtResult = await client.query(
          `
            SELECT id, total_owed, amount_paid
            FROM debt_accounts
            WHERE invoice_id = $1
            FOR UPDATE
          `,
          [invoice.id]
        );

        if (debtResult.rows.length === 0) {
          throw new Error(`Debt account not found for credit invoice ${invoice.invoice_number}.`);
        }

        const debt = debtResult.rows[0];
        const currentTotalOwed = Number(debt.total_owed || 0);
        const amountPaid = Number(debt.amount_paid || 0);
        let newTotalOwed = roundMoney(currentTotalOwed - returnTotalAdjustment);

        if (newTotalOwed < 0 && Math.abs(newTotalOwed) < 0.01) {
          newTotalOwed = 0;
        }

        if (newTotalOwed < 0) {
          throw new Error('Return value cannot exceed current debt total.');
        }

        if (amountPaid > newTotalOwed) {
          throw new Error(
            'Return cannot be applied because amount already paid exceeds the adjusted total. Record a separate refund first.'
          );
        }

        let newStatus = 'UNPAID';
        if (Math.abs(amountPaid - newTotalOwed) < 0.005) {
          newStatus = 'SETTLED';
        } else if (amountPaid > 0) {
          newStatus = 'PART_PAID';
        }

        await client.query(
          `
            UPDATE debt_accounts
            SET total_owed = $2,
                status = $3::debt_status
            WHERE id = $1
          `,
          [debt.id, newTotalOwed, newStatus]
        );
      }

      return {
        invoiceNumber: invoice.invoice_number,
        sku,
        quantity,
        returnGoodsValue,
        returnVatValue,
        discountShare,
        returnTotalAdjustment
      };
    });

    setFlash(
      res,
      'success',
      `Return applied on ${result.invoiceNumber}: ${result.sku} x${result.quantity}. Goods ${formatCurrency(result.returnGoodsValue)}, adjustment ${formatCurrency(result.returnTotalAdjustment)}.`
    );
    res.redirect(`/sales/${encodeURIComponent(result.invoiceNumber)}/edit`);
  })
);

app.post(
  '/sales/:invoiceNumber/send-telegram',
  requireRoles(['ADMIN', 'STAFF']),
  asyncRoute(async (req, res) => {
    try {
      const botToken = String(config.botToken || '').trim();
      if (!botToken || botToken.includes('replace_with_telegram_bot_token')) {
        res.status(400).json({
          ok: false,
          error: 'BOT_TOKEN is not configured with a real value.'
        });
        return;
      }

      const invoiceNumber = String(req.params.invoiceNumber || '')
        .trim()
        .toUpperCase();
      const format = String(req.body.format || '')
        .trim()
        .toLowerCase();
      const chatIdRaw = String(req.body.chat_id || req.actor.telegramUserId || '').trim();

      if (!['image', 'pdf'].includes(format)) {
        throw new Error('Format must be image or pdf.');
      }

      const chatId = Number(chatIdRaw);
      if (!Number.isInteger(chatId) || chatId === 0) {
        throw new Error('Telegram chat ID must be a valid integer.');
      }

      const parsedFile = parseBase64DataUrl(req.body.file_data_url);
      if (format === 'image' && !parsedFile.mimeType.startsWith('image/')) {
        throw new Error('Image format requires an image payload.');
      }
      if (format === 'pdf' && parsedFile.mimeType !== 'application/pdf') {
        throw new Error('PDF format requires an application/pdf payload.');
      }

      const maxBytes = format === 'image' ? 9 * 1024 * 1024 : 20 * 1024 * 1024;
      if (parsedFile.buffer.length > maxBytes) {
        throw new Error(`File is too large for Telegram ${format} upload.`);
      }

      const receiptData = await fetchInvoiceReceiptData(invoiceNumber);
      const saleNote = String(receiptData.invoice.sale_note || '').trim();
      const caption = `Receipt ${receiptData.invoice.invoice_number}\nCustomer: ${receiptData.invoice.customer_name_snapshot}\nTotal: ${formatCurrency(receiptData.invoice.total)}${saleNote ? `\nNote: ${saleNote}` : ''}`;
      const extension = format === 'image' ? 'png' : 'pdf';

      await sendTelegramFile({
        botToken,
        chatId,
        format,
        fileBuffer: parsedFile.buffer,
        fileName: `${receiptData.invoice.invoice_number}.${extension}`,
        mimeType: parsedFile.mimeType,
        caption
      });

      res.json({
        ok: true,
        message: `Receipt sent to Telegram chat ${chatId}.`
      });
    } catch (error) {
      res.status(400).json({
        ok: false,
        error: error && error.message ? String(error.message) : 'Failed to send receipt.'
      });
    }
  })
);

app.get(
  '/debts',
  asyncRoute(async (req, res) => {
    const selectedInvoice = String(req.query.invoice || '').trim();
    const selectedInvoiceUpper = selectedInvoice.toUpperCase();

    const debtSummaryResult = await query(
      `
        SELECT
          COUNT(*)::INT AS debtor_count,
          COALESCE(SUM(balance), 0)::NUMERIC(12, 2) AS total_balance
        FROM vw_outstanding_debtors
      `
    );

    const debtorsResult = await query(
      `
        SELECT
          invoice_number,
          customer_name,
          customer_phone,
          status,
          total_owed,
          amount_paid,
          balance,
          invoice_date,
          last_payment_at
        FROM vw_outstanding_debtors
        ORDER BY balance DESC, invoice_date ASC
        LIMIT 200
      `
    );
    const debtNoteListResult =
      req.actor.role === 'ADMIN'
        ? await query(
            `
              SELECT DISTINCT note
              FROM debt_payments
              WHERE note IS NOT NULL
                AND BTRIM(note) <> ''
              ORDER BY note ASC
              LIMIT 250
            `
          )
        : { rows: [] };

    const rows = debtorsResult.rows.length
      ? debtorsResult.rows
          .map((row) => {
            const printLink = `<a class="link-btn" href="/debts/${encodeURIComponent(row.invoice_number)}/receipt" target="_blank" rel="noopener">Print debt invoice</a>`;
            const actionCell =
              req.actor.role === 'ADMIN'
                ? `
                  <div class="table-actions">
                    <a class="link-btn" href="/debts?invoice=${encodeURIComponent(row.invoice_number)}#record-payment">Use invoice</a>
                    ${printLink}
                  </div>
                `
                : `
                  <div class="table-actions">
                    <span class="muted small">Payment: admin only</span>
                    ${printLink}
                  </div>
                `;

            let statusBadge = '<span class="badge">UNPAID</span>';
            if (row.status === 'PART_PAID') {
              statusBadge = '<span class="badge badge-warning">PART_PAID</span>';
            }
            if (row.status === 'SETTLED') {
              statusBadge = '<span class="badge badge-success">SETTLED</span>';
            }
            if (row.status === 'UNPAID') {
              statusBadge = '<span class="badge badge-danger">UNPAID</span>';
            }
            const phoneLabel = formatPhoneDisplay(row.customer_phone);

            return `
              <tr>
                <td>${escapeHtml(row.invoice_number)}</td>
                <td>${escapeHtml(row.customer_name)}<br/><span class="small muted">${escapeHtml(phoneLabel)}</span></td>
                <td>${statusBadge}</td>
                <td>${escapeHtml(formatCurrency(row.total_owed))}</td>
                <td>${escapeHtml(formatCurrency(row.amount_paid))}</td>
                <td><strong>${escapeHtml(formatCurrency(row.balance))}</strong></td>
                <td>${escapeHtml(String(row.invoice_date).slice(0, 10))}</td>
                <td>${escapeHtml(String(row.last_payment_at || '').replace('T', ' ').slice(0, 16))}</td>
                <td>${actionCell}</td>
              </tr>
            `;
          })
          .join('')
      : '<tr><td colspan="9" class="muted">No outstanding debtors.</td></tr>';

    const debtSummary = debtSummaryResult.rows[0];
    const invoiceOptionTags = debtorsResult.rows
      .map((row) => {
        const rowInvoiceNumber = String(row.invoice_number || '').trim();
        const selected = rowInvoiceNumber.toUpperCase() === selectedInvoiceUpper ? ' selected' : '';
        const label = `${row.invoice_number} - ${row.customer_name} (${formatCurrency(row.balance)} due)`;
        return `<option value="${escapeHtml(row.invoice_number)}"${selected}>${escapeHtml(String(label).toUpperCase())}</option>`;
      })
      .join('');
    const hasOutstandingDebts = debtorsResult.rows.length > 0;
    const debtNoteSuggestionTags = debtNoteListResult.rows
      .map((row) => String(row.note || '').trim())
      .filter((value) => value !== '')
      .map((value) => `<option value="${escapeHtml(value)}"></option>`)
      .join('');

    const paymentCard =
      req.actor.role === 'ADMIN'
        ? `
          <div class="card" id="record-payment">
            <h2 class="section-title">Record Payment</h2>
            <p class="page-intro">Choose invoice from dropdown and enter payment amount. Debt status updates automatically.</p>
            <form action="/debts/pay" method="post">
              <div class="row">
                <select id="debt-invoice-select" name="invoice_number" required ${hasOutstandingDebts ? '' : 'disabled'}>
                  <option value="">SELECT INVOICE</option>
                  ${invoiceOptionTags}
                </select>
                <input name="amount" type="number" step="0.01" min="0.01" placeholder="Payment amount" required ${hasOutstandingDebts ? '' : 'disabled'} />
                <input name="note" placeholder="Note (optional)" list="debt-note-suggestions" />
                <button type="submit" ${hasOutstandingDebts ? '' : 'disabled'}>Record Payment</button>
              </div>
            </form>
            <datalist id="debt-note-suggestions">
              ${debtNoteSuggestionTags}
            </datalist>
            <script>
              (function () {
                var select = document.getElementById('debt-invoice-select');
                if (!select) {
                  return;
                }

                var params = new URLSearchParams(window.location.search);
                var requestedInvoice = String(params.get('invoice') || '').trim().toUpperCase();
                if (!requestedInvoice) {
                  return;
                }

                for (var index = 0; index < select.options.length; index += 1) {
                  var option = select.options[index];
                  if (String(option.value || '').trim().toUpperCase() === requestedInvoice) {
                    select.value = option.value;
                    break;
                  }
                }
              })();
            </script>
          </div>
        `
        : '';

    const body = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Outstanding Debtors</div>
          <div class="kpi-number">${escapeHtml(debtSummary.debtor_count)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Total Outstanding Balance</div>
          <div class="kpi-number">${escapeHtml(formatCurrency(debtSummary.total_balance))}</div>
        </div>
      </div>

      ${paymentCard}

      <div class="card">
        <h2 class="section-title">Outstanding Debtors</h2>
        <p class="page-intro">Sorted by highest balance first.</p>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Customer</th>
                <th>Status</th>
                <th>Total Owed</th>
                <th>Paid</th>
                <th>Balance</th>
                <th>Invoice Date</th>
                <th>Last Payment</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;

    res.send(
      renderPage({
        title: 'Debts',
        actor: req.actor,
        flash: res.locals.flash,
        activeNav: 'debts',
        body
      })
    );
  })
);

app.get(
  ['/debts/:invoiceNumber/invoice', '/debts/:invoiceNumber/receipt'],
  asyncRoute(async (req, res) => {
    const invoiceNumber = String(req.params.invoiceNumber || '')
      .trim()
      .toUpperCase();

    if (!invoiceNumber) {
      throw new Error('Invoice number is required.');
    }

    const autoPrint = req.query.autoprint === '1' || req.query.autoprint === 'true';
    const debtData = await fetchDebtInvoiceData(invoiceNumber);

    res.send(
      renderDebtInvoicePage({
        debt: debtData.debt,
        items: debtData.items,
        payments: debtData.payments,
        autoPrint,
        generatedAt: new Date()
      })
    );
  })
);

app.post(
  '/debts/pay',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const requestedInvoiceNumber = String(req.body.invoice_number || '').trim();
    if (!requestedInvoiceNumber) {
      throw new Error('Invoice number is required.');
    }

    const invoiceLookupResult = await query(
      `
        SELECT invoice_number
        FROM sales_invoices
        WHERE UPPER(invoice_number) = UPPER($1)
        LIMIT 1
      `,
      [requestedInvoiceNumber]
    );

    if (invoiceLookupResult.rows.length === 0) {
      throw new Error(`Invoice not found: ${requestedInvoiceNumber}`);
    }

    const invoiceNumber = String(invoiceLookupResult.rows[0].invoice_number || '').trim();
    const amount = parseNonNegativeNumber(req.body.amount, 'Payment amount');
    const note = String(req.body.note || '').trim() || 'Payment via CRM';

    if (amount <= 0) {
      throw new Error('Payment amount must be greater than zero.');
    }

    await query('SELECT record_debt_payment($1, $2, $3, $4)', [
      invoiceNumber,
      amount,
      req.actor.telegramUserId,
      note
    ]);

    setFlash(res, 'success', `Payment recorded for ${invoiceNumber}.`);
    res.redirect('/debts');
  })
);

app.get(
  '/users',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const userStatsResult = await query(
      `
        SELECT
          COUNT(*)::INT AS total_users,
          COALESCE(SUM(CASE WHEN role = 'ADMIN' THEN 1 ELSE 0 END), 0)::INT AS admin_count,
          COALESCE(SUM(CASE WHEN role = 'STAFF' THEN 1 ELSE 0 END), 0)::INT AS staff_count,
          COALESCE(SUM(CASE WHEN is_active THEN 1 ELSE 0 END), 0)::INT AS active_count
        FROM app_users
      `
    );

    const usersResult = await query(
      `
        SELECT id, full_name, telegram_user_id, role, is_active, created_at
        FROM app_users
        ORDER BY role ASC, is_active DESC, full_name ASC
      `
    );

    const rows = usersResult.rows.length
      ? usersResult.rows
          .map(
            (row) => `
              <tr>
                <td>${escapeHtml(row.full_name)}</td>
                <td>${escapeHtml(row.telegram_user_id)}</td>
                <td><span class="badge ${row.role === 'ADMIN' ? 'badge-admin' : 'badge-staff'}">${escapeHtml(row.role)}</span></td>
                <td><span class="badge ${row.is_active ? 'badge-success' : 'badge-danger'}">${row.is_active ? 'ACTIVE' : 'INACTIVE'}</span></td>
                <td>${escapeHtml(String(row.created_at).replace('T', ' ').slice(0, 16))}</td>
                <td>
                  <form action="/users/${encodeURIComponent(row.id)}/toggle" method="post">
                    <input type="hidden" name="is_active" value="${row.is_active ? 'false' : 'true'}" />
                    <button class="secondary" type="submit">${row.is_active ? 'Disable' : 'Enable'}</button>
                  </form>
                </td>
              </tr>
            `
          )
          .join('')
      : '<tr><td colspan="6" class="muted">No users yet.</td></tr>';

    const userStats = userStatsResult.rows[0];

    const body = `
      <div class="kpi-grid">
        <div class="kpi-card">
          <div class="kpi-label">Total Users</div>
          <div class="kpi-number">${escapeHtml(userStats.total_users)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Admins</div>
          <div class="kpi-number">${escapeHtml(userStats.admin_count)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Staff</div>
          <div class="kpi-number">${escapeHtml(userStats.staff_count)}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Active Accounts</div>
          <div class="kpi-number">${escapeHtml(userStats.active_count)}</div>
        </div>
      </div>

      <div class="card">
        <h2 class="section-title">Create / Update User</h2>
        <p class="page-intro">If Telegram ID exists, this updates role/name and re-activates the user.</p>
        <form action="/users/new" method="post">
          <div class="row">
            <input name="full_name" placeholder="Full name" required />
            <input name="telegram_user_id" type="number" placeholder="Telegram user ID" required />
            <select name="role" required>
              <option value="STAFF">STAFF</option>
              <option value="ADMIN">ADMIN</option>
            </select>
            <button type="submit">Save User</button>
          </div>
        </form>
      </div>

      <div class="card" style="margin-top:14px;">
        <h2 class="section-title">Users</h2>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Telegram ID</th>
                <th>Role</th>
                <th>Status</th>
                <th>Created</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>
    `;

    res.send(
      renderPage({
        title: 'Users',
        actor: req.actor,
        flash: res.locals.flash,
        activeNav: 'users',
        body
      })
    );
  })
);

app.post(
  '/users/new',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const fullName = String(req.body.full_name || '').trim();
    const telegramUserId = parsePositiveInteger(req.body.telegram_user_id, 'Telegram user ID');
    const role = String(req.body.role || '').trim().toUpperCase();

    if (!fullName) {
      throw new Error('Full name is required.');
    }

    if (!['ADMIN', 'STAFF'].includes(role)) {
      throw new Error('Role must be ADMIN or STAFF.');
    }

    await query(
      `
        INSERT INTO app_users (full_name, telegram_user_id, role, is_active)
        VALUES ($1, $2, $3, TRUE)
        ON CONFLICT (telegram_user_id)
        DO UPDATE SET
          full_name = EXCLUDED.full_name,
          role = EXCLUDED.role,
          is_active = TRUE
      `,
      [fullName, telegramUserId, role]
    );

    setFlash(res, 'success', `User saved: ${fullName} (${role}).`);
    res.redirect('/users');
  })
);

app.post(
  '/users/:id/toggle',
  requireRoles(['ADMIN']),
  asyncRoute(async (req, res) => {
    const id = String(req.params.id || '').trim();
    const isActive = String(req.body.is_active || '').toLowerCase() === 'true';

    await query('UPDATE app_users SET is_active = $2 WHERE id = $1', [id, isActive]);

    setFlash(res, 'success', `User status updated (${isActive ? 'ACTIVE' : 'INACTIVE'}).`);
    res.redirect('/users');
  })
);

app.use((error, req, res, _next) => {
  console.error('crm error', error);

  const message = error && error.message ? error.message : 'Unexpected error';

  if (req.path === '/login') {
    setFlash(res, 'error', message);
    res.redirect('/login');
    return;
  }

  if (!req.actor) {
    setFlash(res, 'error', message);
    res.redirect('/login');
    return;
  }

  const body = `
    <div class="card">
      <h2 class="section-title">Request failed</h2>
      <p class="page-intro">${escapeHtml(message)}</p>
      <ul class="tips">
        <li>Double-check required fields and value formats.</li>
        <li>For stock/sales errors, confirm SKU exists and is active.</li>
        <li>For debt payment errors, check invoice number and outstanding balance.</li>
      </ul>
      <p><a href="/">Back to dashboard</a></p>
    </div>
  `;

  res.status(400).send(
    renderPage({
      title: 'Error',
      actor: req.actor,
      flash: res.locals.flash,
      activeNav: '',
      body
    })
  );
});

let server;

async function start() {
  await ensureSalesInvoiceAdjustmentSupport();
  await ensureInventoryCompatibilitySupport();
  await bootstrapUsersFromEnv();

  server = app.listen(config.port, () => {
    console.log(`crm server listening on ${config.port}`);
  });
}

start().catch(async (error) => {
  console.error('failed to start crm server', error);
  await closePool();
  process.exit(1);
});

process.once('SIGINT', async () => {
  if (server) {
    server.close();
  }
  await closePool();
  process.exit(0);
});

process.once('SIGTERM', async () => {
  if (server) {
    server.close();
  }
  await closePool();
  process.exit(0);
});
