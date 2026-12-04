const { toCsv } = require('../utils/crypto');
const { requirePermission } = require('../middleware/auth');
const { readJsonBody, sendJson, sendText, HttpError } = require('../http/router');
const billing = require('../services/billing');

function registerBillingRoutes(router, { db }) {
  router.get('/api/billing/dashboard', async (ctx) => {
    requirePermission(ctx, 'billing:dashboard');
    const totalPrepaidBalance = db.get("SELECT COALESCE(SUM(balance), 0) AS val FROM billing_accounts WHERE type = 'prepaid'").val;
    const totalPostpaidUnbilled = db.get("SELECT COALESCE(SUM(unbilled_amount), 0) AS val FROM billing_accounts WHERE type = 'postpaid'").val;
    const outstandingReceivables = db.get(
      "SELECT COALESCE(SUM(total - paid_amount), 0) AS val, COUNT(*) AS cnt FROM invoices WHERE status IN ('issued', 'part_paid')"
    );
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const billableToday = db.get(
      "SELECT COALESCE(SUM(segments), 0) AS segs, COALESCE(SUM(billed_amount), 0) AS rev FROM sms_messages WHERE status = 'delivered' AND created_at >= ?",
      [todayPrefix]
    );
    const unknownSegments = db.get(
      "SELECT COALESCE(SUM(segments), 0) AS segs FROM sms_messages WHERE status = 'unknown'"
    ).segs;
    const monthPrefix = new Date().toISOString().slice(0, 7);
    const paymentsThisMonth = db.get(
      "SELECT COALESCE(SUM(amount), 0) AS val FROM payments WHERE status = 'approved' AND created_at >= ?",
      [monthPrefix]
    ).val;

    const lowBalanceCustomers = db.query(
      `SELECT c.id, c.name, c.reference, ba.balance, ba.low_balance_threshold, ba.currency
       FROM billing_accounts ba JOIN customers c ON c.id = ba.customer_id
       WHERE ba.type = 'prepaid' AND ba.balance <= ba.low_balance_threshold
       ORDER BY ba.balance ASC`
    );
    const overLimitCustomers = db.query(
      `SELECT c.id, c.name, c.reference, ba.unbilled_amount, ba.credit_limit, ba.currency
       FROM billing_accounts ba JOIN customers c ON c.id = ba.customer_id
       WHERE ba.type = 'postpaid' AND ba.credit_limit > 0 AND ba.unbilled_amount >= ba.credit_limit
       ORDER BY ba.unbilled_amount DESC`
    );
    const recentPayments = db.query(
      `SELECT p.*, c.name AS customer_name
       FROM payments p JOIN customers c ON c.id = p.customer_id
       ORDER BY p.id DESC LIMIT 10`
    );
    const recentInvoices = db.query(
      `SELECT i.*, c.name AS customer_name
       FROM invoices i JOIN customers c ON c.id = i.customer_id
       ORDER BY i.id DESC LIMIT 10`
    );

    sendJson(ctx.res, 200, {
      cards: {
        totalPrepaidBalance: Number(totalPrepaidBalance.toFixed(2)),
        totalPostpaidUnbilled: Number(totalPostpaidUnbilled.toFixed(2)),
        outstandingInvoicesCount: outstandingReceivables.cnt,
        outstandingReceivables: Number(outstandingReceivables.val.toFixed(2)),
        paymentsThisMonth: Number(paymentsThisMonth.toFixed(2)),
        billableSegmentsToday: billableToday.segs,
        revenueToday: Number(billableToday.rev.toFixed(2)),
        unknownSegments
      },
      lowBalanceCustomers,
      overLimitCustomers,
      recentPayments,
      recentInvoices
    });
  });

  router.get('/api/billing/accounts', async (ctx) => {
    requirePermission(ctx, 'billing:account_read');
    const sp = ctx.url.searchParams;
    const type = sp.get('type');
    const status = sp.get('status');
    const search = String(sp.get('search') || '').trim().toLowerCase();
    const where = [];
    const params = [];
    if (type) { where.push('ba.type = ?'); params.push(type); }
    if (status) { where.push('ba.status = ?'); params.push(status); }
    if (search) {
      where.push('(LOWER(c.name) LIKE ? OR LOWER(c.reference) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const accounts = db.query(
      `SELECT ba.*, c.name AS customer_name, c.reference AS customer_reference, c.status AS customer_status
       FROM billing_accounts ba
       JOIN customers c ON c.id = ba.customer_id
       ${clause}
       ORDER BY ba.id DESC`,
      params
    );
    sendJson(ctx.res, 200, { accounts });
  });

  router.post('/api/billing/accounts/:customerId/change-type', async (ctx) => {
    const actor = requirePermission(ctx, 'billing:account_type_change');
    const body = await readJsonBody(ctx.req);
    const updated = billing.changeAccountType(db, ctx.params.customerId, body.type, body.reason, actor);
    sendJson(ctx.res, 200, { account: updated });
  });

  router.get('/api/billing/ledger', async (ctx) => {
    requirePermission(ctx, 'billing:ledger');
    const customerId = ctx.url.searchParams.get('customerId');
    const type = ctx.url.searchParams.get('type');
    const where = [];
    const params = [];
    if (customerId) {
      where.push('l.customer_id = ?');
      params.push(Number(customerId));
    }
    if (type) {
      where.push('l.type = ?');
      params.push(type);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const entries = db.query(
      `SELECT l.*, c.name AS customer_name, u.username AS created_by_username
       FROM ledger_entries l
       JOIN customers c ON c.id = l.customer_id
       LEFT JOIN users u ON u.id = l.created_by
       ${clause}
       ORDER BY l.id DESC LIMIT 300`,
      params
    );

    if (ctx.url.searchParams.get('format') === 'csv') {
      const csv = toCsv(
        [
          { key: 'entry_code', label: 'Entry ID' },
          { key: 'created_at', label: 'Date' },
          { key: 'customer_name', label: 'Customer' },
          { key: 'type', label: 'Type' },
          { key: 'amount', label: 'Amount' },
          { key: 'balance_after', label: 'Balance After' },
          { key: 'reference_id', label: 'Reference' },
          { key: 'reason', label: 'Reason' }
        ],
        entries
      );
      sendText(ctx.res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': 'attachment; filename="ledger.csv"'
      });
      return;
    }

    sendJson(ctx.res, 200, { entries });
  });

  router.get('/api/billing/invoices', async (ctx) => {
    requirePermission(ctx, 'billing:invoice_read');
    const sp = ctx.url.searchParams;
    const customerId = sp.get('customerId');
    const status = sp.get('status');
    const overdueOnly = sp.get('overdueOnly') === '1';
    const dateFrom = sp.get('dateFrom');
    const dateTo = sp.get('dateTo');
    const search = String(sp.get('search') || '').trim().toLowerCase();
    const where = [];
    const params = [];
    if (customerId) { where.push('i.customer_id = ?'); params.push(Number(customerId)); }
    if (status) { where.push('i.status = ?'); params.push(status); }
    if (overdueOnly) {
      where.push("i.status IN ('issued','part_paid') AND i.due_date < ?");
      params.push(new Date().toISOString().slice(0, 10));
    }
    if (dateFrom) { where.push('i.period_start >= ?'); params.push(dateFrom); }
    if (dateTo) { where.push('i.period_end <= ?'); params.push(dateTo); }
    if (search) {
      where.push('(LOWER(i.invoice_no) LIKE ? OR LOWER(c.name) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const invoices = db.query(
      `SELECT i.*, c.name AS customer_name, c.reference AS customer_reference
       FROM invoices i
       JOIN customers c ON c.id = i.customer_id
       ${clause}
       ORDER BY i.id DESC`,
      params
    );
    sendJson(ctx.res, 200, { invoices });
  });

  router.post('/api/billing/billing-cycle/run', async (ctx) => {
    const actor = requirePermission(ctx, 'billing:cycle_run');
    const body = await readJsonBody(ctx.req);
    const invoices = billing.runBillingCycle(db, {
      periodStart: body.periodStart,
      periodEnd: body.periodEnd,
      customerId: body.customerId || null,
      actor
    });
    sendJson(ctx.res, 201, { count: invoices.length, invoices });
  });

  router.get('/api/billing/invoices/:id', async (ctx) => {
    requirePermission(ctx, 'billing:invoice_read');
    const id = Number(ctx.params.id);
    const invoice = db.get(
      `SELECT i.*, c.name AS customer_name, c.reference AS customer_reference
       FROM invoices i JOIN customers c ON c.id = i.customer_id
       WHERE i.id = ?`,
      [id]
    );
    if (!invoice) throw new HttpError(404, 'Invoice not found');
    const lineItems = db.query(
      `SELECT li.*, co.name AS company_name, a.name AS application_name
       FROM invoice_line_items li
       LEFT JOIN companies co ON co.id = li.company_id
       LEFT JOIN applications a ON a.id = li.application_id
       WHERE li.invoice_id = ?`,
      [id]
    );
    const payments = db.query('SELECT * FROM payments WHERE applied_invoice_id = ? ORDER BY id DESC', [id]);
    sendJson(ctx.res, 200, { invoice, lineItems, payments });
  });

  router.post('/api/billing/invoices/:id/approve', async (ctx) => {
    const actor = requirePermission(ctx, 'billing:invoice_approve');
    const invoice = billing.approveInvoice(db, ctx.params.id, actor);
    sendJson(ctx.res, 200, { invoice });
  });

  router.post('/api/billing/invoices/:id/issue', async (ctx) => {
    const actor = requirePermission(ctx, 'billing:invoice_issue');
    const invoice = billing.issueInvoice(db, ctx.params.id, actor);
    sendJson(ctx.res, 200, { invoice });
  });

  router.post('/api/billing/invoices/:id/void', async (ctx) => {
    const actor = requirePermission(ctx, 'billing:invoice_void');
    const body = await readJsonBody(ctx.req);
    const invoice = billing.voidInvoice(db, ctx.params.id, actor, body.reason);
    sendJson(ctx.res, 200, { invoice });
  });

  router.get('/api/billing/payments', async (ctx) => {
    requirePermission(ctx, 'billing:account_read');
    const sp = ctx.url.searchParams;
    const customerId = sp.get('customerId');
    const status = sp.get('status');
    const method = sp.get('method');
    const appliedType = sp.get('appliedType');
    const dateFrom = sp.get('dateFrom');
    const dateTo = sp.get('dateTo');
    const search = String(sp.get('search') || '').trim().toLowerCase();
    const where = [];
    const params = [];
    if (customerId) { where.push('p.customer_id = ?'); params.push(Number(customerId)); }
    if (status) { where.push('p.status = ?'); params.push(status); }
    if (method) { where.push('p.method = ?'); params.push(method); }
    if (appliedType) { where.push('p.applied_type = ?'); params.push(appliedType); }
    if (dateFrom) { where.push('p.paid_at >= ?'); params.push(dateFrom); }
    if (dateTo) { where.push('p.paid_at <= ?'); params.push(dateTo + 'T23:59:59.999Z'); }
    if (search) {
      where.push('(LOWER(p.payment_no) LIKE ? OR LOWER(p.reference) LIKE ? OR LOWER(c.name) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const payments = db.query(
      `SELECT p.*, c.name AS customer_name, i.invoice_no, u.username AS recorded_by_username
       FROM payments p
       JOIN customers c ON c.id = p.customer_id
       LEFT JOIN invoices i ON i.id = p.applied_invoice_id
       LEFT JOIN users u ON u.id = p.recorded_by
       ${clause}
       ORDER BY p.id DESC`,
      params
    );
    sendJson(ctx.res, 200, { payments });
  });

  router.post('/api/billing/payments', async (ctx) => {
    const actor = requirePermission(ctx, 'billing:payment_record');
    const body = await readJsonBody(ctx.req);
    const payment = billing.recordPayment(db, body, actor);
    sendJson(ctx.res, 201, { payment });
  });

  router.post('/api/billing/payments/:id/approve', async (ctx) => {
    const actor = requirePermission(ctx, 'billing:payment_approve');
    const payment = billing.approvePayment(db, ctx.params.id, actor);
    sendJson(ctx.res, 200, { payment });
  });

  router.post('/api/billing/payments/:id/apply', async (ctx) => {
    const actor = requirePermission(ctx, 'billing:payment_record');
    const body = await readJsonBody(ctx.req);
    const payment = billing.applyUnappliedPayment(db, ctx.params.id, body.invoiceId, actor);
    sendJson(ctx.res, 200, { payment });
  });

  router.get('/api/billing/statements', async (ctx) => {
    requirePermission(ctx, 'billing:statement');
    const customerId = ctx.url.searchParams.get('customerId');
    const periodStart = ctx.url.searchParams.get('periodStart') || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const periodEnd = ctx.url.searchParams.get('periodEnd') || new Date().toISOString().slice(0, 10);
    if (!customerId) throw new HttpError(400, 'customerId is required');

    const statement = billing.generateStatement(db, customerId, periodStart, periodEnd);

    if (ctx.url.searchParams.get('format') === 'csv') {
      const csv = toCsv(
        [
          { key: 'entry_code', label: 'Entry ID' },
          { key: 'created_at', label: 'Date' },
          { key: 'type', label: 'Type' },
          { key: 'amount', label: 'Amount' },
          { key: 'balance_after', label: 'Balance After' },
          { key: 'reference_id', label: 'Reference' },
          { key: 'reason', label: 'Description' }
        ],
        statement.entries
      );
      sendText(ctx.res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': `attachment; filename="statement-${statement.customer.reference}.csv"`
      });
      return;
    }

    sendJson(ctx.res, 200, { statement });
  });
}

module.exports = { registerBillingRoutes };
