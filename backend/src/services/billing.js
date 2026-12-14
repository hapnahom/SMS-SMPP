const { generateId } = require('../utils/crypto');
const { recordAudit } = require('./audit');
const { createNotification } = require('./notifications');
const { getSetting } = require('./settings');
const { HttpError } = require('../http/router');

function nextInvoiceNo(db) {
  const row = db.get('SELECT MAX(id) AS maxId FROM invoices');
  const num = 1001 + Number((row && row.maxId) || 0);
  return `INV-${new Date().getFullYear()}-${num}`;
}

function nextPaymentNo(db) {
  const row = db.get('SELECT MAX(id) AS maxId FROM payments');
  const num = 1001 + Number((row && row.maxId) || 0);
  return `PAY-${new Date().getFullYear()}-${num}`;
}

function runBillingCycle(db, { periodStart, periodEnd, customerId = null, actor }) {
  if (!periodStart || !periodEnd) {
    throw new HttpError(400, 'periodStart and periodEnd are required');
  }
  const startIso = periodStart.length === 10 ? `${periodStart}T00:00:00.000Z` : periodStart;
  const endIso = periodEnd.length === 10 ? `${periodEnd}T23:59:59.999Z` : periodEnd;

  const currencyTax = getSetting(db, 'currency_tax');
  const billingCfg = getSetting(db, 'billing');
  const taxRate = Number(currencyTax.taxRate || 0);
  const dueDays = Number(billingCfg.invoiceDueDays || 30);

  const customers = customerId
    ? db.query("SELECT * FROM customers WHERE id = ? AND billing_type = 'postpaid'", [Number(customerId)])
    : db.query("SELECT * FROM customers WHERE billing_type = 'postpaid'");

  const createdInvoices = [];
  const now = new Date();
  const nowIso = now.toISOString();
  const dueDate = new Date(now.getTime() + dueDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  db.transaction(() => {
    for (const cust of customers) {
      // Gather ONLY delivered segments with billing_state = 'unbilled' in the period
      const rows = db.query(
        `SELECT m.id, m.company_id, m.application_id, m.segments, m.unit_rate, m.billed_amount
         FROM sms_messages m
         WHERE m.customer_id = ?
           AND m.status = 'delivered'
           AND m.billing_state = 'unbilled'
           AND COALESCE(m.delivered_at, m.created_at) >= ?
           AND COALESCE(m.delivered_at, m.created_at) <= ?
           AND m.invoice_id IS NULL`,
        [cust.id, startIso, endIso]
      );

      if (rows.length === 0) continue;

      // Group line items by (company_id, application_id, unit_rate)
      const groups = new Map();
      let subtotal = 0;

      for (const r of rows) {
        const rate = Number(r.unit_rate || 0);
        const key = `${r.company_id || 0}:${r.application_id || 0}:${rate}`;
        if (!groups.has(key)) {
          groups.set(key, {
            companyId: r.company_id || null,
            applicationId: r.application_id || null,
            segments: 0,
            rate,
            amount: 0
          });
        }
        const g = groups.get(key);
        const amt = Number(r.billed_amount || r.segments * rate);
        g.segments += Number(r.segments);
        g.amount = Number((g.amount + amt).toFixed(4));
        subtotal = Number((subtotal + amt).toFixed(4));
      }

      const taxAmount = Number(((subtotal * taxRate) / 100).toFixed(2));
      const total = Number((subtotal + taxAmount).toFixed(2));
      const invoiceNo = nextInvoiceNo(db);

      const invRes = db.run(
        `INSERT INTO invoices (invoice_no, customer_id, period_start, period_end, subtotal, tax_rate, tax_amount, total, paid_amount, status, due_date, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'draft', ?, ?, ?, ?)`,
        [invoiceNo, cust.id, periodStart.slice(0, 10), periodEnd.slice(0, 10), Number(subtotal.toFixed(2)), taxRate, taxAmount, total, dueDate, actor.id, nowIso, nowIso]
      );
      const invoiceId = Number(invRes.lastInsertRowid);

      for (const g of groups.values()) {
        db.run(
          `INSERT INTO invoice_line_items (invoice_id, company_id, application_id, segments, rate, amount)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [invoiceId, g.companyId, g.applicationId, g.segments, g.rate, Number(g.amount.toFixed(2))]
        );
      }

      for (const r of rows) {
        db.run('UPDATE sms_messages SET invoice_id = ?, updated_at = ? WHERE id = ?', [invoiceId, nowIso, r.id]);
      }

      const created = db.get('SELECT * FROM invoices WHERE id = ?', [invoiceId]);
      createdInvoices.push(created);

      createNotification(db, {
        targetRole: 'finance_approver',
        type: 'invoice_approval',
        title: `Draft Invoice ${invoiceNo}`,
        message: `${cust.name} — ${total.toFixed(2)} ready for approval`,
        link: `/billing/invoices/${invoiceId}`,
        entityType: 'invoice',
        entityId: invoiceId
      });

      recordAudit(db, {
        actorId: actor.id,
        actorUsername: actor.username,
        entityType: 'invoice',
        entityId: invoiceId,
        action: 'create_draft',
        after: created
      });
    }
  });

  return createdInvoices;
}

function approveInvoice(db, invoiceId, actor) {
  const inv = db.get('SELECT * FROM invoices WHERE id = ?', [Number(invoiceId)]);
  if (!inv) throw new HttpError(404, 'Invoice not found');
  if (inv.status !== 'draft') {
    throw new HttpError(400, `Only draft invoices can be approved (current: ${inv.status})`);
  }
  const now = new Date().toISOString();
  db.run("UPDATE invoices SET status = 'approved', approved_by = ?, updated_at = ? WHERE id = ?", [actor.id, now, inv.id]);
  const updated = db.get('SELECT * FROM invoices WHERE id = ?', [inv.id]);
  recordAudit(db, {
    actorId: actor.id,
    actorUsername: actor.username,
    entityType: 'invoice',
    entityId: inv.id,
    action: 'approve',
    before: { status: inv.status },
    after: { status: 'approved' }
  });
  return updated;
}

function issueInvoice(db, invoiceId, actor) {
  const inv = db.get('SELECT * FROM invoices WHERE id = ?', [Number(invoiceId)]);
  if (!inv) throw new HttpError(404, 'Invoice not found');
  if (inv.status !== 'approved') {
    throw new HttpError(400, `Only approved invoices can be issued (current: ${inv.status})`);
  }
  const now = new Date().toISOString();
  const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [inv.customer_id]);

  db.transaction(() => {
    db.run("UPDATE invoices SET status = 'issued', issued_by = ?, issued_at = ?, updated_at = ? WHERE id = ?", [
      actor.id,
      now,
      now,
      inv.id
    ]);
    db.run("UPDATE sms_messages SET billing_state = 'invoiced', updated_at = ? WHERE invoice_id = ?", [now, inv.id]);

    if (account) {
      const nextUnbilled = Math.max(0, Number((account.unbilled_amount - inv.subtotal).toFixed(4)));
      db.run('UPDATE billing_accounts SET unbilled_amount = ?, updated_at = ? WHERE id = ?', [nextUnbilled, now, account.id]);
      db.run(
        `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_by, created_at)
         VALUES (?, ?, ?, 'invoice_issue', ?, ?, 'invoice', ?, ?, ?, ?)`,
        [generateId('LED'), account.id, inv.customer_id, -inv.total, account.balance, inv.invoice_no, `Issued invoice ${inv.invoice_no}`, actor.id, now]
      );
    }
  });

  const updated = db.get('SELECT * FROM invoices WHERE id = ?', [inv.id]);
  recordAudit(db, {
    actorId: actor.id,
    actorUsername: actor.username,
    entityType: 'invoice',
    entityId: inv.id,
    action: 'issue',
    before: { status: inv.status },
    after: { status: 'issued' }
  });
  return updated;
}

function voidInvoice(db, invoiceId, actor, reason) {
  const inv = db.get('SELECT * FROM invoices WHERE id = ?', [Number(invoiceId)]);
  if (!inv) throw new HttpError(404, 'Invoice not found');
  if (inv.status === 'void' || inv.status === 'paid') {
    throw new HttpError(400, `Cannot void invoice in status "${inv.status}"`);
  }
  if (!reason || !String(reason).trim()) {
    throw new HttpError(400, 'Void reason is required');
  }

  const now = new Date().toISOString();
  const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [inv.customer_id]);

  db.transaction(() => {
    db.run("UPDATE invoices SET status = 'void', void_reason = ?, updated_at = ? WHERE id = ?", [reason, now, inv.id]);
    // Release linked messages back to unbilled so a corrected invoice can be regenerated
    db.run("UPDATE sms_messages SET billing_state = 'unbilled', invoice_id = NULL, updated_at = ? WHERE invoice_id = ?", [
      now,
      inv.id
    ]);

    if (account && inv.status === 'issued') {
      const restoredUnbilled = Number((account.unbilled_amount + inv.subtotal).toFixed(4));
      db.run('UPDATE billing_accounts SET unbilled_amount = ?, updated_at = ? WHERE id = ?', [restoredUnbilled, now, account.id]);
      db.run(
        `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_by, created_at)
         VALUES (?, ?, ?, 'adjustment', ?, ?, 'invoice_void', ?, ?, ?, ?)`,
        [generateId('LED'), account.id, inv.customer_id, inv.total, account.balance, inv.invoice_no, `Voided ${inv.invoice_no}: ${reason}`, actor.id, now]
      );
    }
  });

  const updated = db.get('SELECT * FROM invoices WHERE id = ?', [inv.id]);
  recordAudit(db, {
    actorId: actor.id,
    actorUsername: actor.username,
    entityType: 'invoice',
    entityId: inv.id,
    action: 'void',
    before: { status: inv.status },
    after: { status: 'void' },
    reason
  });
  return updated;
}

function recordPayment(db, payload, actor) {
  const customerId = Number(payload.customerId);
  const amount = Number(payload.amount);
  const method = payload.method || 'Bank transfer';
  const appliedType = payload.appliedType || (payload.appliedInvoiceId ? 'invoice_payment' : 'credit_purchase');
  const appliedInvoiceId = payload.appliedInvoiceId ? Number(payload.appliedInvoiceId) : null;

  if (!customerId || !Number.isFinite(amount) || amount <= 0) {
    throw new HttpError(400, 'Valid customer and positive amount are required');
  }
  if (!['Bank transfer', 'Cheque', 'Cash', 'Other'].includes(method)) {
    throw new HttpError(400, 'Invalid payment method');
  }
  if (!['credit_purchase', 'invoice_payment', 'unapplied'].includes(appliedType)) {
    throw new HttpError(400, 'Invalid appliedType');
  }
  if (appliedType === 'invoice_payment' && !appliedInvoiceId) {
    throw new HttpError(400, 'Invoice ID is required for invoice payment');
  }

  const customer = db.get('SELECT * FROM customers WHERE id = ?', [customerId]);
  if (!customer) throw new HttpError(404, 'Customer not found');

  const now = new Date().toISOString();
  const paymentNo = nextPaymentNo(db);

  const res = db.run(
    `INSERT INTO payments (payment_no, customer_id, amount, method, reference, paid_at, applied_invoice_id, applied_type, status, recorded_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [
      paymentNo,
      customerId,
      Number(amount.toFixed(2)),
      method,
      payload.reference || '',
      payload.paidAt || now,
      appliedInvoiceId,
      appliedType,
      actor.id,
      now
    ]
  );

  const payment = db.get('SELECT * FROM payments WHERE id = ?', [Number(res.lastInsertRowid)]);
  createNotification(db, {
    targetRole: 'finance_approver',
    type: 'payment_approval',
    title: `Payment ${paymentNo} Pending Approval`,
    message: `${customer.name} — ${amount.toFixed(2)} (${method})`,
    link: '/billing',
    entityType: 'payment',
    entityId: payment.id
  });

  recordAudit(db, {
    actorId: actor.id,
    actorUsername: actor.username,
    entityType: 'payment',
    entityId: payment.id,
    action: 'record',
    after: payment
  });

  return payment;
}

function approvePayment(db, paymentId, actor) {
  const payment = db.get('SELECT * FROM payments WHERE id = ?', [Number(paymentId)]);
  if (!payment) throw new HttpError(404, 'Payment not found');
  if (payment.status !== 'pending') {
    throw new HttpError(400, 'Payment is already approved');
  }

  const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [payment.customer_id]);
  if (!account) throw new HttpError(404, 'Billing account not found');
  const now = new Date().toISOString();

  db.transaction(() => {
    db.run("UPDATE payments SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ?", [
      actor.id,
      now,
      payment.id
    ]);

    if (payment.applied_type === 'credit_purchase') {
      const newBal = Number((account.balance + payment.amount).toFixed(4));
      db.run('UPDATE billing_accounts SET balance = ?, updated_at = ? WHERE id = ?', [newBal, now, account.id]);
      db.run(
        `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_by, created_at)
         VALUES (?, ?, ?, 'purchase', ?, ?, 'payment', ?, ?, ?, ?)`,
        [generateId('LED'), account.id, payment.customer_id, payment.amount, newBal, payment.payment_no, `Approved credit purchase (${payment.method})`, actor.id, now]
      );

      // Auto-reactivate customer if suspended due to low/zero balance and balance is now positive
      if (newBal > 0) {
        const cust = db.get('SELECT status, auto_suspend_zero_balance FROM customers WHERE id = ?', [payment.customer_id]);
        if (cust && cust.status === 'suspended' && cust.auto_suspend_zero_balance) {
          db.run("UPDATE customers SET status = 'active', updated_at = ? WHERE id = ?", [now, payment.customer_id]);
        }
      }
    } else if (payment.applied_type === 'invoice_payment' && payment.applied_invoice_id) {
      applyPaymentToInvoiceInternal(db, payment, payment.applied_invoice_id, account, actor, now);
    } else {
      // Unapplied credit stored on ledger
      const newBal = Number((account.balance + payment.amount).toFixed(4));
      db.run('UPDATE billing_accounts SET balance = ?, updated_at = ? WHERE id = ?', [newBal, now, account.id]);
      db.run(
        `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_by, created_at)
         VALUES (?, ?, ?, 'payment', ?, ?, 'payment', ?, 'Unapplied payment credit', ?, ?)`,
        [generateId('LED'), account.id, payment.customer_id, payment.amount, newBal, payment.payment_no, actor.id, now]
      );
    }
  });

  const updated = db.get('SELECT * FROM payments WHERE id = ?', [payment.id]);
  recordAudit(db, {
    actorId: actor.id,
    actorUsername: actor.username,
    entityType: 'payment',
    entityId: payment.id,
    action: 'approve',
    before: { status: 'pending' },
    after: { status: 'approved' }
  });
  return updated;
}

function applyPaymentToInvoiceInternal(db, payment, invoiceId, account, actor, now) {
  const inv = db.get('SELECT * FROM invoices WHERE id = ?', [Number(invoiceId)]);
  if (!inv) throw new HttpError(404, 'Invoice not found');
  if (!['issued', 'part_paid'].includes(inv.status)) {
    throw new HttpError(400, `Cannot apply payment to invoice in status "${inv.status}"`);
  }
  const newPaid = Number((inv.paid_amount + payment.amount).toFixed(2));
  const nextStatus = newPaid >= inv.total ? 'paid' : 'part_paid';
  db.run('UPDATE invoices SET paid_amount = ?, status = ?, updated_at = ? WHERE id = ?', [
    newPaid,
    nextStatus,
    now,
    inv.id
  ]);
  db.run(
    `INSERT INTO ledger_entries (entry_code, account_id, customer_id, type, amount, balance_after, reference_type, reference_id, reason, created_by, created_at)
     VALUES (?, ?, ?, 'payment', ?, ?, 'invoice', ?, ?, ?, ?)`,
    [generateId('LED'), account.id, payment.customer_id, payment.amount, account.balance, inv.invoice_no, `Payment ${payment.payment_no} applied to ${inv.invoice_no}`, actor.id, now]
  );
}

function applyUnappliedPayment(db, paymentId, invoiceId, actor) {
  const payment = db.get('SELECT * FROM payments WHERE id = ?', [Number(paymentId)]);
  if (!payment) throw new HttpError(404, 'Payment not found');
  if (payment.status !== 'approved' || payment.applied_type !== 'unapplied') {
    throw new HttpError(400, 'Only approved unapplied payments can be applied');
  }
  const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [payment.customer_id]);
  const now = new Date().toISOString();

  db.transaction(() => {
    const newBal = Number((account.balance - payment.amount).toFixed(4));
    db.run('UPDATE billing_accounts SET balance = ?, updated_at = ? WHERE id = ?', [newBal, now, account.id]);
    db.run("UPDATE payments SET applied_invoice_id = ?, applied_type = 'invoice_payment' WHERE id = ?", [
      Number(invoiceId),
      payment.id
    ]);
    applyPaymentToInvoiceInternal(db, payment, invoiceId, { ...account, balance: newBal }, actor, now);
  });

  return db.get('SELECT * FROM payments WHERE id = ?', [payment.id]);
}

function changeAccountType(db, customerId, newType, reason, actor) {
  if (!['prepaid', 'postpaid'].includes(newType)) {
    throw new HttpError(400, 'Account type must be prepaid or postpaid');
  }
  const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [Number(customerId)]);
  if (!account) throw new HttpError(404, 'Billing account not found');
  if (account.type === newType) return account;

  if (Math.abs(account.balance) > 0.001 || Math.abs(account.unbilled_amount) > 0.001) {
    throw new HttpError(400, 'Account balance and unbilled amount must be zero before switching billing type');
  }
  const openInv = db.get(
    "SELECT COUNT(*) AS cnt FROM invoices WHERE customer_id = ? AND status IN ('draft', 'approved', 'issued', 'part_paid')",
    [Number(customerId)]
  ).cnt;
  if (openInv > 0) {
    throw new HttpError(400, 'Cannot change account type while open invoices exist');
  }

  const now = new Date().toISOString();
  db.transaction(() => {
    db.run('UPDATE billing_accounts SET type = ?, updated_at = ? WHERE id = ?', [newType, now, account.id]);
    db.run('UPDATE customers SET billing_type = ?, updated_at = ? WHERE id = ?', [newType, now, Number(customerId)]);
    // Sub-companies bill through the parent account, so keep their billing type aligned with it.
    db.run('UPDATE customers SET billing_type = ?, updated_at = ? WHERE parent_customer_id = ?', [newType, now, Number(customerId)]);
  });

  recordAudit(db, {
    actorId: actor.id,
    actorUsername: actor.username,
    entityType: 'billing_account',
    entityId: account.id,
    action: 'change_account_type',
    before: { type: account.type },
    after: { type: newType },
    reason: reason || ''
  });

  return db.get('SELECT * FROM billing_accounts WHERE id = ?', [account.id]);
}

function generateStatement(db, customerId, periodStart, periodEnd) {
  const customer = db.get('SELECT * FROM customers WHERE id = ?', [Number(customerId)]);
  if (!customer) throw new HttpError(404, 'Customer not found');
  const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [customer.id]);

  const startIso = periodStart.length === 10 ? `${periodStart}T00:00:00.000Z` : periodStart;
  const endIso = periodEnd.length === 10 ? `${periodEnd}T23:59:59.999Z` : periodEnd;

  const entries = db.query(
    `SELECT * FROM ledger_entries
     WHERE customer_id = ? AND created_at >= ? AND created_at <= ?
     ORDER BY id ASC`,
    [customer.id, startIso, endIso]
  );

  const priorEntry = db.get(
    `SELECT balance_after FROM ledger_entries
     WHERE customer_id = ? AND created_at < ?
     ORDER BY id DESC LIMIT 1`,
    [customer.id, startIso]
  );

  const openingBalance = priorEntry ? priorEntry.balance_after : 0;
  const closingBalance = entries.length > 0 ? entries[entries.length - 1].balance_after : openingBalance;
  const totalPurchases = entries.filter((e) => e.type === 'purchase').reduce((s, e) => s + e.amount, 0);
  const totalDebits = entries.filter((e) => e.type === 'delivery_deduction').reduce((s, e) => s + Math.abs(e.amount), 0);
  const totalPayments = entries.filter((e) => e.type === 'payment').reduce((s, e) => s + e.amount, 0);

  const invoices = db.query(
    `SELECT * FROM invoices WHERE customer_id = ? AND period_start >= ? AND period_end <= ? ORDER BY id ASC`,
    [customer.id, periodStart.slice(0, 10), periodEnd.slice(0, 10)]
  );

  const deliveredSegments = db.get(
    `SELECT COALESCE(SUM(segments), 0) AS segs, COALESCE(SUM(billed_amount), 0) AS amt
     FROM sms_messages
     WHERE customer_id = ? AND status = 'delivered' AND created_at >= ? AND created_at <= ?`,
    [customer.id, startIso, endIso]
  );

  return {
    customer,
    account,
    periodStart: periodStart.slice(0, 10),
    periodEnd: periodEnd.slice(0, 10),
    openingBalance: Number(openingBalance.toFixed(2)),
    closingBalance: Number(closingBalance.toFixed(2)),
    totalPurchases: Number(totalPurchases.toFixed(2)),
    totalDebits: Number(totalDebits.toFixed(2)),
    totalPayments: Number(totalPayments.toFixed(2)),
    deliveredSegments: Number(deliveredSegments.segs),
    deliveredAmount: Number(deliveredSegments.amt.toFixed(2)),
    invoices,
    entries
  };
}

module.exports = {
  runBillingCycle,
  approveInvoice,
  issueInvoice,
  voidInvoice,
  recordPayment,
  approvePayment,
  applyUnappliedPayment,
  changeAccountType,
  generateStatement
};
