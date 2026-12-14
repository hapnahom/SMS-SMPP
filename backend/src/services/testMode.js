const { getSetting } = require('./settings');

/**
 * Test SMS mode helpers.
 *
 * Test messages are sent before a customer receives a live API key. They are:
 *  - clearly labelled (e.g. "[TEST SMS - NOT A REAL TRANSACTION]"),
 *  - masked so money amounts, numbers and currencies read as ** or ## and cannot be mistaken for real values,
 *  - never billed (no reservation, no deduction, no unbilled accrual),
 *  - capped per request and per customer per day.
 */

const MASK_CHARS = ['*', '#', 'X'];

function getTestModeConfig(db) {
  return normalizeTestConfig(getSetting(db, 'test_mode'));
}

function normalizeTestConfig(cfg = {}) {
  const maskChar = MASK_CHARS.includes(cfg.maskChar) ? cfg.maskChar : '*';
  return {
    enabled: cfg.enabled !== false,
    label: String(cfg.label || 'TEST SMS - NOT A REAL TRANSACTION').trim(),
    labelPosition: ['prefix', 'suffix', 'both'].includes(cfg.labelPosition) ? cfg.labelPosition : 'prefix',
    maskChar,
    maskStyle: cfg.maskStyle === 'per_digit' ? 'per_digit' : 'fixed',
    fixedMaskLength: Math.min(8, Math.max(2, Number(cfg.fixedMaskLength || 2))),
    maskNumbers: cfg.maskNumbers !== false,
    maskCurrency: cfg.maskCurrency !== false,
    currencyTokens: Array.isArray(cfg.currencyTokens) && cfg.currencyTokens.length
      ? cfg.currencyTokens.map((t) => String(t).trim()).filter(Boolean)
      : ['ETB', 'Birr', 'Br', 'USD', 'EUR', 'GBP', '$', '€', '£'],
    deliveryMode: cfg.deliveryMode === 'sandbox' ? 'sandbox' : 'live_masked',
    maxRecipientsPerRequest: Math.max(1, Number(cfg.maxRecipientsPerRequest || 5)),
    dailyLimitPerCustomer: Math.max(0, Number(cfg.dailyLimitPerCustomer ?? 50)),
    requireTestBeforeLive: cfg.requireTestBeforeLive !== false
  };
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function currencyPattern(tokens) {
  // Alphabetic codes need word boundaries ("Br" must not match "Bread"); symbols do not.
  const sorted = [...tokens].sort((a, b) => b.length - a.length);
  const parts = sorted.map((t) => (/^[A-Za-z]+$/.test(t) ? `\\b${escapeRegex(t)}\\b` : escapeRegex(t)));
  return parts.join('|');
}

function maskNumberToken(token, cfg) {
  if (cfg.maskStyle === 'per_digit') return token.replace(/\d/g, cfg.maskChar);
  return cfg.maskChar.repeat(cfg.fixedMaskLength);
}

/**
 * Masks money amounts, numbers and currency tokens in a message body.
 * Returns { text, maskedCount }.
 */
function maskTestText(text, cfgInput) {
  const cfg = { ...cfgInput };
  let out = String(text || '');
  let maskedCount = 0;
  const numberRe = /\d+(?:[.,]\d+)*/g;
  const curAlt = cfg.currencyTokens && cfg.currencyTokens.length ? currencyPattern(cfg.currencyTokens) : '';
  const currencyMask = cfg.maskChar.repeat(cfg.maskStyle === 'per_digit' ? 3 : cfg.fixedMaskLength);

  if (cfg.maskCurrency && curAlt) {
    // 1) Amounts attached to a currency are always masked when currency masking is on, even if general number masking is off.
    const amountRe = new RegExp(`(?:(${curAlt})\\s?(\\d+(?:[.,]\\d+)*))|(?:(\\d+(?:[.,]\\d+)*)\\s?(${curAlt}))`, 'gi');
    out = out.replace(amountRe, (m, c1, n1, n2, c2) => {
      maskedCount += 1;
      if (c1) return `${currencyMask} ${maskNumberToken(n1, cfg)}`;
      return `${maskNumberToken(n2, cfg)} ${currencyMask}`;
    });
    // 2) Stand-alone currency words / symbols.
    out = out.replace(new RegExp(curAlt, 'gi'), () => {
      maskedCount += 1;
      return currencyMask;
    });
  }

  if (cfg.maskNumbers) {
    out = out.replace(numberRe, (m) => {
      maskedCount += 1;
      return maskNumberToken(m, cfg);
    });
  }

  return { text: out, maskedCount };
}

function applyTestLabel(text, cfg) {
  const tag = `[${cfg.label}]`;
  if (cfg.labelPosition === 'suffix') return `${text} ${tag}`;
  if (cfg.labelPosition === 'both') return `${tag} ${text} ${tag}`;
  return `${tag} ${text}`;
}

/**
 * Builds the final test SMS body: masks the text first, then adds the configured test label.
 */
function buildTestMessage(text, cfg) {
  const masked = maskTestText(text, cfg);
  return { text: applyTestLabel(masked.text, cfg), maskedCount: masked.maskedCount, originalText: String(text || '') };
}

function getTestUsageToday(db, billingCustomerId) {
  const dayStart = new Date().toISOString().slice(0, 10);
  const row = db.get(
    `SELECT COUNT(*) AS cnt FROM sms_messages m
     LEFT JOIN customers cu ON cu.id = m.customer_id
     WHERE m.is_test = 1 AND m.created_at >= ? AND m.status != 'rejected'
       AND (m.customer_id = ? OR cu.parent_customer_id = ?)`,
    [dayStart, billingCustomerId, billingCustomerId]
  );
  return Number((row && row.cnt) || 0);
}

function getTestSummary(db, billingCustomerId) {
  const row = db.get(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN m.status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
            MAX(m.created_at) AS last_test_at
     FROM sms_messages m
     LEFT JOIN customers cu ON cu.id = m.customer_id
     WHERE m.is_test = 1 AND (m.customer_id = ? OR cu.parent_customer_id = ?)`,
    [billingCustomerId, billingCustomerId]
  );
  return {
    total: Number((row && row.total) || 0),
    delivered: Number((row && row.delivered) || 0),
    lastTestAt: (row && row.last_test_at) || null,
    usedToday: getTestUsageToday(db, billingCustomerId)
  };
}

module.exports = {
  MASK_CHARS,
  getTestModeConfig,
  normalizeTestConfig,
  maskTestText,
  applyTestLabel,
  buildTestMessage,
  getTestUsageToday,
  getTestSummary
};
