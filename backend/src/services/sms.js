const { generateId, verifySecret } = require('../utils/crypto');
const { analyzeMessage } = require('../utils/segmentation');
const { normalizePhone } = require('../utils/phone');
const { getSetting } = require('./settings');
const { HttpError } = require('../http/router');
const { getTestModeConfig, buildTestMessage, getTestUsageToday } = require('./testMode');

/**
 * Resolves a requested category against the admin-configured category list (Settings → Message → categories).
 * Matching is case-insensitive and returns the admin's spelling so reports group consistently.
 */
function resolveCategory(db, requested, fallback = 'Transactional') {
  const msgSettings = getSetting(db, 'message');
  const configured = Array.isArray(msgSettings.categories) && msgSettings.categories.length
    ? msgSettings.categories.map((c) => String(c).trim()).filter(Boolean)
    : ['OTP', 'Transactional', 'Alert', 'Marketing'];
  const wanted = String(requested || fallback || '').trim();
  const match = configured.find((c) => c.toLowerCase() === wanted.toLowerCase());
  if (match) return match;
  if (!requested) {
    const fb = configured.find((c) => c.toLowerCase() === String(fallback || '').toLowerCase());
    return fb || configured[0];
  }
  throw new HttpError(400, `Category "${wanted}" is not configured. Allowed: ${configured.join(', ')}`, 'INVALID_CATEGORY');
}

function addMessageHistory(db, smsMessageId, fromStatus, toStatus, source = 'system', note = '') {
  db.run(
    `INSERT INTO sms_status_history (sms_message_id, from_status, to_status, source, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [smsMessageId, fromStatus || null, toStatus, source, note || '', new Date().toISOString()]
  );
}

function getEffectiveRate(db, customerId) {
  const custom = db.get(
    `SELECT rate_per_segment FROM customer_pricing
     WHERE customer_id = ? AND status = 'active'
     ORDER BY effective_from DESC, id DESC LIMIT 1`,
    [customerId]
  );
  if (custom) return Number(custom.rate_per_segment);
  const pricing = getSetting(db, 'pricing');
  return Number(pricing.defaultRatePerSegment || 0.45);
}

function resolveSenderForApp(db, application, senderValue) {
  const rootCustId = application.parent_customer_id || application.customer_id;
  const sender = db.get(
    `SELECT s.*, c.customer_id, c.name AS company_name, c.status AS company_status
     FROM sender_ids s
     JOIN companies c ON c.id = s.company_id
     WHERE (c.customer_id = ? OR c.customer_id = ?) AND s.value = ?`,
    [application.customer_id, rootCustId, String(senderValue || '').trim()]
  );
  if (!sender) {
    throw new HttpError(400, `Sender ID "${senderValue}" not found for this customer`, 'SENDER_NOT_FOUND');
  }
  if (application.company_id && sender.company_id !== application.company_id) {
    throw new HttpError(403, `Sender ID "${senderValue}" belongs to a different company`, 'SENDER_WRONG_COMPANY');
  }
  if (sender.company_status !== 'active') {
    throw new HttpError(403, `Company "${sender.company_name}" is suspended`, 'COMPANY_SUSPENDED');
  }
  if (sender.status === 'suspended') {
    throw new HttpError(403, `Sender ID "${senderValue}" is suspended`, 'SENDER_SUSPENDED');
  }
  if (sender.status !== 'active') {
    throw new HttpError(403, `Sender ID "${senderValue}" is not active (status: ${sender.status})`, 'SENDER_NOT_ACTIVE');
  }
  const perm = db.get(
    `SELECT allowed FROM application_sender_ids WHERE application_id = ? AND sender_id_id = ?`,
    [application.id, sender.id]
  );
  if (!perm || !perm.allowed) {
    throw new HttpError(403, `Application is not permitted to use Sender ID "${senderValue}"`, 'SENDER_NOT_PERMITTED');
  }
  return sender;
}

function recordApiActivity(db, applicationId, route, method, statusCode, latencyMs, errorCode = '') {
  try {
    db.run(
      `INSERT INTO api_activity (application_id, route, method, status_code, latency_ms, error_code, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [applicationId || null, route, method, statusCode, latencyMs, errorCode, new Date().toISOString()]
    );
  } catch (_) {}
}

function authenticateApplication(db, apiKey, apiSecret) {
  const cred = db.get(
    `SELECT c.*, a.id AS app_id, a.customer_id, a.company_id, a.name AS app_name, a.status AS app_status,
            a.daily_limit, a.rate_limit_per_min, a.default_category,
            cu.status AS customer_status, cu.billing_type, cu.name AS customer_name,
            cu.parent_customer_id, pc.name AS parent_customer_name
     FROM credentials c
     JOIN applications a ON a.id = c.application_id
     JOIN customers cu ON cu.id = a.customer_id
     LEFT JOIN customers pc ON pc.id = cu.parent_customer_id
     WHERE c.api_key = ?`,
    [String(apiKey || '').trim()]
  );

  if (!cred || cred.status !== 'active' || !verifySecret(apiSecret, cred.secret_hash)) {
    throw new HttpError(401, 'Invalid API credentials', 'INVALID_CREDENTIALS');
  }
  // Key prefix must match its environment so a test key can never be used as a live key (or vice versa).
  const keyIsTest = String(cred.api_key).startsWith('ak_test_');
  const keyIsLive = String(cred.api_key).startsWith('ak_live_');
  if ((keyIsTest && !cred.test_flag) || (keyIsLive && cred.test_flag)) {
    throw new HttpError(401, 'API key environment mismatch', 'KEY_ENVIRONMENT_MISMATCH');
  }
  if (cred.customer_status !== 'active') {
    throw new HttpError(403, `Customer "${cred.customer_name}" is ${cred.customer_status}`, 'CUSTOMER_NOT_ACTIVE');
  }
  if (cred.app_status !== 'active') {
    throw new HttpError(403, `Application "${cred.app_name}" is ${cred.app_status}`, 'APPLICATION_NOT_ACTIVE');
  }

  return cred;
}

async function submitBulkSms(db, smppPool, { apiKey, apiSecret, applicationId = null, senderId, recipients, text, category, externalRef = '', simulateSandbox = false, testMode = false }) {
  const startedAt = Date.now();
  let appCred = null;

  try {
    if (apiKey && apiSecret) {
      appCred = authenticateApplication(db, apiKey, apiSecret);
    } else if (applicationId) {
      // Internal admin test-send path (when authenticated as internal user)
      const app = db.get(
        `SELECT a.*, a.id AS app_id, a.name AS app_name, a.status AS app_status,
                cu.status AS customer_status, cu.billing_type, cu.name AS customer_name,
                cu.parent_customer_id, pc.name AS parent_customer_name
         FROM applications a
         JOIN customers cu ON cu.id = a.customer_id
         LEFT JOIN customers pc ON pc.id = cu.parent_customer_id
         WHERE a.id = ?`,
        [Number(applicationId)]
      );
      if (!app) throw new HttpError(404, 'Application not found', 'APPLICATION_NOT_FOUND');
      if (app.customer_status !== 'active') {
        throw new HttpError(403, `Customer "${app.customer_name}" is ${app.customer_status}`, 'CUSTOMER_NOT_ACTIVE');
      }
      if (app.app_status !== 'active') {
        throw new HttpError(403, `Application "${app.app_name}" is ${app.app_status}`, 'APPLICATION_NOT_ACTIVE');
      }
      // simulateSandbox only controls delivery (no real SMSC); it does not make the message a test message.
      appCred = { ...app, test_flag: 0 };
    } else {
      throw new HttpError(401, 'API key and secret are required', 'MISSING_CREDENTIALS');
    }

    // Test mode: test API keys (ak_test_...) or explicit portal test sends.
    const isTest = Boolean(testMode) || Boolean(appCred.test_flag);
    const testCfg = isTest ? getTestModeConfig(db) : null;
    if (isTest && !testCfg.enabled) {
      throw new HttpError(403, 'Test SMS mode is disabled by the platform administrator', 'TEST_MODE_DISABLED');
    }

    const recipientList = Array.isArray(recipients) ? recipients : [recipients];
    if (recipientList.length === 0) {
      throw new HttpError(400, 'At least one recipient is required', 'EMPTY_RECIPIENTS');
    }

    const msgSettings = getSetting(db, 'message');
    const maxRecipients = Number(msgSettings.maxRecipientsPerRequest || 1000);
    if (recipientList.length > maxRecipients) {
      throw new HttpError(400, `Recipient count exceeds maximum (${maxRecipients})`, 'MAX_RECIPIENTS_EXCEEDED');
    }
    if (isTest && recipientList.length > testCfg.maxRecipientsPerRequest) {
      throw new HttpError(400, `Test SMS allows at most ${testCfg.maxRecipientsPerRequest} recipient(s) per request`, 'TEST_MAX_RECIPIENTS_EXCEEDED');
    }

    if (!text || String(text).trim().length === 0) {
      throw new HttpError(400, 'Message text is required', 'EMPTY_TEXT');
    }

    const prefix = String(msgSettings.defaultPrefix || '').trim();
    const footer = String(msgSettings.defaultFooter || '').trim();
    const composedText = [prefix, String(text).trim(), footer].filter(Boolean).join(' ');
    const testBuild = isTest ? buildTestMessage(composedText, testCfg) : null;
    const finalText = isTest ? testBuild.text : composedText;

    const sender = resolveSenderForApp(db, appCred, senderId);
    const analysis = analyzeMessage(finalText);
    const effectiveCategory = resolveCategory(db, category, appCred.default_category || 'Transactional');

    // Check daily limit
    if (appCred.daily_limit > 0) {
      const todayPrefix = new Date().toISOString().slice(0, 10);
      const sentToday = db.get(
        `SELECT COUNT(*) AS cnt FROM sms_messages
         WHERE application_id = ? AND created_at >= ? AND status != 'rejected'`,
        [appCred.app_id, todayPrefix]
      ).cnt;
      if (sentToday + recipientList.length > appCred.daily_limit) {
        throw new HttpError(429, `Daily limit (${appCred.daily_limit}) exceeded`, 'DAILY_LIMIT_EXCEEDED');
      }
    }

    // Validate recipients (duplicates & E.164)
    const seen = new Set();
    const validated = recipientList.map((raw) => {
      const norm = normalizePhone(raw);
      if (!norm.valid) {
        return { raw: String(raw || ''), normalized: norm.normalized || String(raw || ''), valid: false, errorCode: norm.error, errorText: 'Invalid phone format' };
      }
      if (seen.has(norm.normalized)) {
        return { raw: String(raw), normalized: norm.normalized, valid: false, errorCode: 'DUPLICATE_RECIPIENT', errorText: 'Duplicate recipient in batch' };
      }
      seen.add(norm.normalized);
      return { raw: String(raw), normalized: norm.normalized, valid: true };
    });

    const billingCustomerId = appCred.parent_customer_id || appCred.customer_id;
    const parentCompanyName = appCred.parent_customer_name || appCred.customer_name;
    const validCount = validated.filter((v) => v.valid).length;
    if (isTest && testCfg.dailyLimitPerCustomer > 0) {
      const usedToday = getTestUsageToday(db, billingCustomerId);
      if (usedToday + validCount > testCfg.dailyLimitPerCustomer) {
        throw new HttpError(429, `Daily test SMS limit reached (${usedToday}/${testCfg.dailyLimitPerCustomer})`, 'TEST_DAILY_LIMIT_EXCEEDED');
      }
    }
    // Test messages are never billed: no rate, no reservation, no balance / credit-limit checks.
    const rate = isTest ? 0 : getEffectiveRate(db, billingCustomerId);
    const totalReserve = Number((validCount * analysis.segments * rate).toFixed(4));
    const account = isTest ? null : db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [billingCustomerId]);

    // Check prepaid balance / postpaid credit limit
    if (account && account.type === 'prepaid' && totalReserve > 0) {
      if (account.balance < totalReserve) {
        throw new HttpError(402, `Insufficient prepaid balance (required ${totalReserve.toFixed(2)}, available ${account.balance.toFixed(2)})`, 'INSUFFICIENT_BALANCE');
      }
    } else if (account && account.type === 'postpaid' && totalReserve > 0) {
      const billingCfg = getSetting(db, 'billing');
      if (billingCfg.postpaidLimitBehavior !== 'warn' && account.credit_limit > 0) {
        if (account.unbilled_amount + totalReserve > account.credit_limit) {
          throw new HttpError(402, 'Postpaid credit limit exceeded', 'CREDIT_LIMIT_EXCEEDED');
        }
      }
    }

    const now = new Date().toISOString();
    const bulkCode = generateId('BLK');
    let bulkId;
    const createdMessages = [];

    db.transaction(() => {
      const bulkRes = db.run(
        `INSERT INTO bulk_requests (bulk_code, external_ref, customer_id, application_id, sender_id_id, category, text, encoding, segments_per_recipient, segment_count_total, recipient_count, status, received_at, is_test)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?)`,
        [
          bulkCode,
          externalRef,
          appCred.customer_id,
          appCred.app_id,
          sender.id,
          effectiveCategory,
          String(finalText),
          analysis.encoding,
          analysis.segments,
          validCount * analysis.segments,
          validated.length,
          now,
          isTest ? 1 : 0
        ]
      );
      bulkId = Number(bulkRes.lastInsertRowid);

      // Reserve prepaid balance if applicable
      if (account && account.type === 'prepaid' && totalReserve > 0) {
        const newBal = Number((account.balance - totalReserve).toFixed(4));
        db.run('UPDATE billing_accounts SET balance = ?, updated_at = ? WHERE id = ?', [newBal, now, account.id]);
        db.run(
          `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_at)
           VALUES (?, ?, ?, 'reservation', ?, ?, 'bulk_request', ?, ?, ?)`,
          [generateId('LED'), account.id, account.customer_id, -totalReserve, newBal, bulkCode, `Prepaid reservation for ${bulkCode}`, now]
        );
      }

      for (const item of validated) {
        const msgId = generateId('MSG');
        const initialStatus = item.valid ? 'queued' : 'rejected';
        const billingState = item.valid && account && account.type === 'prepaid' ? 'reserved' : 'none';
        const reservedAmt = item.valid && account && account.type === 'prepaid' ? Number((analysis.segments * rate).toFixed(4)) : 0;

        const recipientDisplay = item.valid ? item.normalized : item.raw;
        const mRes = db.run(
          `INSERT INTO sms_messages (bulk_request_id, message_id, customer_id, application_id, sender_id_id, company_id, recipient, text, encoding, segments, category, status, billing_state, unit_rate, reserved_amount, error_code, error_text, created_at, updated_at, is_test, original_text)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            bulkId,
            msgId,
            appCred.customer_id,
            appCred.app_id,
            sender.id,
            sender.company_id,
            recipientDisplay,
            String(finalText),
            analysis.encoding,
            analysis.segments,
            effectiveCategory,
            initialStatus,
            billingState,
            rate,
            reservedAmt,
            item.errorCode || '',
            item.errorText || '',
            now,
            now,
            isTest ? 1 : 0,
            isTest ? testBuild.originalText : ''
          ]
        );
        const smsRowId = Number(mRes.lastInsertRowid);
        addMessageHistory(db, smsRowId, 'accepted', initialStatus, 'api', item.errorText || 'Queued for submission');
        createdMessages.push({ id: smsRowId, messageId: msgId, recipient: recipientDisplay, valid: item.valid, status: initialStatus, errorCode: item.errorCode || '' });
      }
    });

    // Dispatch queued messages through SMPP pool (or sandbox)
    // Live messages go to the bound SMSC (sandbox fallback when none is bound).
    // Test messages follow the admin's test delivery mode: 'live_masked' delivers the masked, labelled text to the handset;
    // 'sandbox' simulates delivery only.
    const hasBound = Boolean(smppPool.getBoundEntry());
    const useSandbox = simulateSandbox || !hasBound || (isTest && testCfg.deliveryMode === 'sandbox');
    const sandboxReason = isTest ? 'test_sandbox' : (!simulateSandbox && !hasBound ? 'sandbox_fallback_no_bound_route' : 'sandbox');

    for (const msg of createdMessages) {
      if (!msg.valid) continue;
      try {
        const res = await smppPool.submitViaPool({
          sourceAddr: sender.value,
          destinationAddr: msg.recipient,
          shortMessage: finalText,
          sandbox: useSandbox
        });

        const ts = new Date().toISOString();
        db.run(
          `UPDATE sms_messages SET status = 'submitted', smsc_message_id = ?, smpp_route_id = ?, submitted_at = ?, updated_at = ? WHERE id = ?`,
          [res.messageId, res.routeId || null, ts, ts, msg.id]
        );
        addMessageHistory(db, msg.id, 'queued', 'submitted', res.sandbox ? sandboxReason : 'smpp', `SMSC ID: ${res.messageId}`);
        msg.status = 'submitted';
        msg.smscMessageId = res.messageId;
        msg.sandbox = res.sandbox;

        // If sandbox mode, simulate immediate delivery receipt so tests/demo show real end-to-end status
        if (res.sandbox) {
          processDlr(db, {
            smscMessageId: res.messageId,
            segmentNo: 1,
            receiptCode: 'DELIVRD',
            receiptText: `id:${res.messageId} stat:DELIVRD err:000`,
            operatorTimestamp: ts,
            mappedStatus: 'delivered',
            rawPduRef: 'sandbox-auto'
          });
          msg.status = 'delivered';
        }
      } catch (submitErr) {
        const ts = new Date().toISOString();
        db.run(
          `UPDATE sms_messages SET status = 'failed', error_code = ?, error_text = ?, updated_at = ? WHERE id = ?`,
          [submitErr.code || 'SUBMIT_FAILED', submitErr.message, ts, msg.id]
        );
        addMessageHistory(db, msg.id, 'queued', 'failed', 'smpp', submitErr.message);
        releaseReservationForMessage(db, msg.id, 'Submission failed');
        msg.status = 'failed';
        msg.errorCode = submitErr.code || 'SUBMIT_FAILED';
      }
    }

    updateBulkRequestStatus(db, bulkId);
    recordApiActivity(db, appCred.app_id, '/v1/sms/bulk', 'POST', 200, Date.now() - startedAt);

    return {
      success: true,
      mode: isTest ? 'test' : 'live',
      isTest,
      billed: !isTest,
      finalText: isTest ? finalText : undefined,
      maskedTokens: isTest ? testBuild.maskedCount : undefined,
      category: effectiveCategory,
      bulkId: bulkCode,
      senderId: sender.value,
      senderType: sender.type,
      parentCompanyName,
      companyName: sender.company_name,
      encoding: analysis.encoding,
      segmentsPerRecipient: analysis.segments,
      recipientCount: createdMessages.length,
      messages: createdMessages
    };
  } catch (err) {
    recordApiActivity(db, appCred ? appCred.app_id : null, '/v1/sms/bulk', 'POST', err.statusCode || 500, Date.now() - startedAt, err.code || '');
    throw err;
  }
}

function resolveBillingAccountForCustomer(db, customerId) {
  let account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [customerId]);
  if (!account) {
    const cust = db.get('SELECT parent_customer_id FROM customers WHERE id = ?', [customerId]);
    if (cust && cust.parent_customer_id) {
      account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [cust.parent_customer_id]);
    }
  }
  return account;
}

function releaseReservationForMessage(db, smsRowId, reason = 'Message failed') {
  const msg = db.get('SELECT * FROM sms_messages WHERE id = ?', [smsRowId]);
  if (!msg || msg.billing_state !== 'reserved' || msg.reserved_amount <= 0) return;

  const account = resolveBillingAccountForCustomer(db, msg.customer_id);
  if (!account) return;
  const now = new Date().toISOString();

  db.transaction(() => {
    const newBal = Number((account.balance + msg.reserved_amount).toFixed(4));
    db.run('UPDATE billing_accounts SET balance = ?, updated_at = ? WHERE id = ?', [newBal, now, account.id]);
    db.run(
      `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_at)
       VALUES (?, ?, ?, 'release', ?, ?, 'sms_message', ?, ?, ?)`,
      [generateId('LED'), account.id, account.customer_id, msg.reserved_amount, newBal, msg.message_id, reason, now]
    );
    db.run(`UPDATE sms_messages SET billing_state = 'released', reserved_amount = 0, updated_at = ? WHERE id = ?`, [now, msg.id]);
  });
}

function commitBillingForMessage(db, smsRowId) {
  const msg = db.get('SELECT * FROM sms_messages WHERE id = ?', [smsRowId]);
  if (!msg) return;
  if (msg.is_test) return; // Test SMS are never billed
  if (msg.billing_state === 'billable' || msg.billing_state === 'unbilled' || msg.billing_state === 'invoiced') return;

  const account = resolveBillingAccountForCustomer(db, msg.customer_id);
  if (!account) return;
  const now = new Date().toISOString();
  const charge = Number((msg.segments * (msg.unit_rate || getEffectiveRate(db, account.customer_id))).toFixed(4));

  db.transaction(() => {
    if (account.type === 'prepaid') {
      // If reservation already held the funds, record delivery_deduction for auditability (net balance unchanged, or deduct delta if not reserved)
      let newBal = account.balance;
      if (msg.billing_state !== 'reserved') {
        newBal = Number((account.balance - charge).toFixed(4));
        db.run('UPDATE billing_accounts SET balance = ?, updated_at = ? WHERE id = ?', [newBal, now, account.id]);
      }
      db.run(
        `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_at)
         VALUES (?, ?, ?, 'delivery_deduction', ?, ?, 'sms_message', ?, ?, ?)`,
        [generateId('LED'), account.id, account.customer_id, -charge, newBal, msg.message_id, `Delivered ${msg.segments} segment(s)`, now]
      );
      db.run(
        `UPDATE sms_messages SET billing_state = 'billable', billed_amount = ?, updated_at = ? WHERE id = ?`,
        [charge, now, msg.id]
      );
    } else {
      const newUnbilled = Number((account.unbilled_amount + charge).toFixed(4));
      db.run('UPDATE billing_accounts SET unbilled_amount = ?, updated_at = ? WHERE id = ?', [newUnbilled, now, account.id]);
      db.run(
        `UPDATE sms_messages SET billing_state = 'unbilled', billed_amount = ?, updated_at = ? WHERE id = ?`,
        [charge, now, msg.id]
      );
    }
  });
}

function processDlr(db, { smscMessageId, segmentNo = 1, receiptCode, receiptText, operatorTimestamp = null, mappedStatus, rawPduRef = '' }) {
  const msg = db.get('SELECT * FROM sms_messages WHERE smsc_message_id = ?', [smscMessageId]);
  if (!msg) return null;

  const now = new Date().toISOString();
  db.run(
    `INSERT OR IGNORE INTO delivery_receipts (sms_message_id, segment_no, smsc_message_id, receipt_code, receipt_text, operator_timestamp, received_at, raw_pdu_ref)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [msg.id, segmentNo, smscMessageId, receiptCode || '', receiptText || '', operatorTimestamp, now, rawPduRef]
  );

  if (mappedStatus === 'delivered' && msg.status !== 'delivered') {
    db.run(
      `UPDATE sms_messages SET status = 'delivered', delivered_at = ?, updated_at = ? WHERE id = ?`,
      [now, now, msg.id]
    );
    addMessageHistory(db, msg.id, msg.status, 'delivered', 'dlr', receiptText || receiptCode);
    commitBillingForMessage(db, msg.id);
  } else if (mappedStatus === 'failed' && msg.status !== 'failed') {
    db.run(
      `UPDATE sms_messages SET status = 'failed', error_code = ?, error_text = ?, updated_at = ? WHERE id = ?`,
      [receiptCode || 'DLR_FAILED', receiptText || 'Delivery failed', now, msg.id]
    );
    addMessageHistory(db, msg.id, msg.status, 'failed', 'dlr', receiptText || receiptCode);
    releaseReservationForMessage(db, msg.id, 'Delivery failed via DLR');
  }

  if (msg.bulk_request_id) {
    updateBulkRequestStatus(db, msg.bulk_request_id);
  }

  const updated = db.get('SELECT * FROM sms_messages WHERE id = ?', [msg.id]);
  if (updated && updated.dlr_callback_url) {
    fetch(updated.dlr_callback_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messageId: updated.message_id,
        recipient: updated.recipient,
        status: updated.status,
        receiptCode: receiptCode || '',
        receiptText: receiptText || '',
        timestamp: now
      })
    }).catch(() => {});
  }

  return updated;
}

function updateBulkRequestStatus(db, bulkRequestId) {
  const rows = db.query('SELECT status FROM sms_messages WHERE bulk_request_id = ?', [bulkRequestId]);
  if (rows.length === 0) return;

  const pending = rows.some((r) => ['accepted', 'queued', 'submitted', 'unknown'].includes(r.status));
  const delivered = rows.filter((r) => r.status === 'delivered').length;
  const failedOrRejected = rows.filter((r) => r.status === 'failed' || r.status === 'rejected').length;

  let status = 'processing';
  let completedAt = null;
  if (!pending) {
    completedAt = new Date().toISOString();
    status = delivered > 0 && failedOrRejected > 0 ? 'partial' : 'completed';
  }
  db.run('UPDATE bulk_requests SET status = ?, completed_at = ? WHERE id = ?', [status, completedAt, bulkRequestId]);
}

const RESENDABLE_STATUSES = ['accepted', 'queued', 'submitted', 'unknown', 'failed'];
const PENDING_STATUSES = ['accepted', 'queued', 'submitted', 'unknown'];

/**
 * Resends a single pending or failed (not-delivered) SMS message, creating a linked retry attempt
 * while safely releasing any held reservation on superseded pending attempts.
 */
async function resendSmsMessage(db, smppPool, messageId, { actor = null, reason = '', source = 'manual', simulateSandbox = null } = {}) {
  const orig = db.get(
    `SELECT m.*, s.value AS sender_value, s.status AS sender_status,
            cu.status AS customer_status, a.status AS app_status
     FROM sms_messages m
     LEFT JOIN sender_ids s ON s.id = m.sender_id_id
     LEFT JOIN customers cu ON cu.id = m.customer_id
     LEFT JOIN applications a ON a.id = m.application_id
     WHERE m.id = ?`,
    [Number(messageId)]
  );
  if (!orig) throw new HttpError(404, 'Message not found', 'MESSAGE_NOT_FOUND');
  if (!RESENDABLE_STATUSES.includes(orig.status)) {
    throw new HttpError(400, `Cannot resend message with status "${orig.status}". Only pending or failed messages can be resent.`, 'INVALID_RESEND_STATUS');
  }

  const alreadyResent = db.get('SELECT id, message_id FROM sms_messages WHERE retry_of = ? LIMIT 1', [orig.id]);
  if (alreadyResent) {
    throw new HttpError(409, `Message was already resent as ${alreadyResent.message_id}`, 'ALREADY_RESENT');
  }

  const msgSettings = getSetting(db, 'message');
  const retryLimit = Number(msgSettings.retryLimit ?? 2);
  if (orig.retry_count >= retryLimit) {
    throw new HttpError(400, `Retry limit (${retryLimit}) exhausted`, 'RETRY_LIMIT_EXCEEDED');
  }

  if (orig.customer_status && orig.customer_status !== 'active') {
    throw new HttpError(403, `Customer account is ${orig.customer_status}`, 'CUSTOMER_NOT_ACTIVE');
  }
  if (orig.app_status && orig.app_status !== 'active') {
    throw new HttpError(403, `Application is ${orig.app_status}`, 'APPLICATION_NOT_ACTIVE');
  }
  if (orig.sender_status && orig.sender_status !== 'active') {
    throw new HttpError(403, `Sender ID "${orig.sender_value}" is ${orig.sender_status}`, 'SENDER_NOT_ACTIVE');
  }

  const isPendingOrig = PENDING_STATUSES.includes(orig.status);
  const effectiveReason = reason || (isPendingOrig ? 'Resent while pending after standard timeout' : 'Resent after delivery failure');
  const actorUsername = actor ? actor.username : `system:${source}`;

  if (isPendingOrig) {
    // Release any held prepaid funds and close the superseded pending record so billing and counts stay accurate.
    releaseReservationForMessage(db, orig.id, effectiveReason);
  }

  const now = new Date().toISOString();
  const newMsgId = generateId('MSG');
  const isTest = Boolean(orig.is_test);
  const account = isTest ? null : resolveBillingAccountForCustomer(db, orig.customer_id);
  const reserveAmt = account && account.type === 'prepaid' ? Number((orig.segments * orig.unit_rate).toFixed(4)) : 0;

  if (account && account.type === 'prepaid' && reserveAmt > 0 && account.balance < reserveAmt) {
    throw new HttpError(402, 'Insufficient prepaid balance for resend', 'INSUFFICIENT_BALANCE');
  }

  let retryRowId;
  db.transaction(() => {
    if (isPendingOrig) {
      db.run(
        `UPDATE sms_messages
         SET retry_count = retry_count + 1, status = 'failed', error_code = 'RESEND_SUPERSEDED', error_text = ?, updated_at = ?
         WHERE id = ?`,
        [effectiveReason, now, orig.id]
      );
      addMessageHistory(db, orig.id, orig.status, 'failed', source, `${effectiveReason} -> ${newMsgId}`);
    } else {
      db.run('UPDATE sms_messages SET retry_count = retry_count + 1, updated_at = ? WHERE id = ?', [now, orig.id]);
    }

    if (account && account.type === 'prepaid' && reserveAmt > 0) {
      const freshBal = Number((account.balance - reserveAmt).toFixed(4));
      db.run('UPDATE billing_accounts SET balance = ?, updated_at = ? WHERE id = ?', [freshBal, now, account.id]);
      db.run(
        `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_by, created_at)
         VALUES (?, ?, ?, 'reservation', ?, ?, 'sms_retry', ?, ?, ?, ?)`,
        [generateId('LED'), account.id, account.customer_id, -reserveAmt, freshBal, newMsgId, `Prepaid reservation for resend (${orig.message_id})`, actor ? actor.id : null, now]
      );
    }

    const res = db.run(
      `INSERT INTO sms_messages (bulk_request_id, message_id, customer_id, application_id, sender_id_id, company_id, recipient, text, encoding, segments, category, status, billing_state, unit_rate, reserved_amount, retry_count, retry_of, created_at, updated_at, is_test, original_text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        orig.bulk_request_id,
        newMsgId,
        orig.customer_id,
        orig.application_id,
        orig.sender_id_id,
        orig.company_id,
        orig.recipient,
        orig.text,
        orig.encoding,
        orig.segments,
        orig.category,
        reserveAmt > 0 ? 'reserved' : 'none',
        orig.unit_rate,
        reserveAmt,
        orig.retry_count + 1,
        orig.id,
        now,
        now,
        isTest ? 1 : 0,
        orig.original_text || ''
      ]
    );
    retryRowId = Number(res.lastInsertRowid);
    addMessageHistory(db, retryRowId, 'accepted', 'queued', `${source}:${actorUsername}`, `Resend #${orig.retry_count + 1} of ${orig.message_id} (${effectiveReason})`);
  });

  const testSandbox = isTest && getTestModeConfig(db).deliveryMode === 'sandbox';
  const useSandbox = simulateSandbox !== null ? Boolean(simulateSandbox) : (testSandbox || !smppPool.getBoundEntry());
  try {
    const smppRes = await smppPool.submitViaPool({
      sourceAddr: orig.sender_value,
      destinationAddr: orig.recipient,
      shortMessage: orig.text,
      sandbox: useSandbox
    });

    const ts = new Date().toISOString();
    db.run(
      `UPDATE sms_messages SET status = 'submitted', smsc_message_id = ?, smpp_route_id = ?, submitted_at = ?, updated_at = ? WHERE id = ?`,
      [smppRes.messageId, smppRes.routeId || null, ts, ts, retryRowId]
    );
    addMessageHistory(db, retryRowId, 'queued', 'submitted', smppRes.sandbox ? 'sandbox' : 'smpp', `SMSC ID: ${smppRes.messageId}`);

    if (smppRes.sandbox) {
      processDlr(db, {
        smscMessageId: smppRes.messageId,
        segmentNo: 1,
        receiptCode: 'DELIVRD',
        receiptText: `id:${smppRes.messageId} stat:DELIVRD err:000`,
        operatorTimestamp: ts,
        mappedStatus: 'delivered',
        rawPduRef: `${source}-sandbox`
      });
    }
  } catch (submitErr) {
    const ts = new Date().toISOString();
    db.run(
      `UPDATE sms_messages SET status = 'failed', error_code = ?, error_text = ?, updated_at = ? WHERE id = ?`,
      [submitErr.code || 'SUBMIT_FAILED', submitErr.message, ts, retryRowId]
    );
    addMessageHistory(db, retryRowId, 'queued', 'failed', 'smpp', submitErr.message);
    releaseReservationForMessage(db, retryRowId, 'Resend submission failed');
  }

  if (orig.bulk_request_id) {
    updateBulkRequestStatus(db, orig.bulk_request_id);
  }

  return {
    originalId: orig.id,
    originalMessageId: orig.message_id,
    previousStatus: orig.status,
    message: db.get('SELECT * FROM sms_messages WHERE id = ?', [retryRowId])
  };
}

module.exports = {
  submitBulkSms,
  processDlr,
  releaseReservationForMessage,
  commitBillingForMessage,
  getEffectiveRate,
  resolveCategory,
  addMessageHistory,
  updateBulkRequestStatus,
  resendSmsMessage,
  RESENDABLE_STATUSES,
  PENDING_STATUSES
};
