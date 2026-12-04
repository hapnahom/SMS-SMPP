const { hasPermission, requireAuth, requirePermission } = require('../middleware/auth');
const { listNotificationsForUser, markNotificationRead, markAllRead } = require('../services/notifications');
const { getSetting } = require('../services/settings');
const { sendJson } = require('../http/router');

function registerDashboardRoutes(router, { db }) {
  router.get('/api/dashboard', async (ctx) => {
    const user = requirePermission(ctx, 'dashboard:view');
    const period = ctx.url.searchParams.get('period') || '30d';
    const days = period === 'today' ? 1 : period === '7d' ? 7 : 30;
    const sinceIso =
      period === 'today'
        ? new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z'
        : new Date(Date.now() - days * 86400 * 1000).toISOString();

    const business = {
      totalCustomers: db.get('SELECT COUNT(*) AS cnt FROM customers').cnt,
      activeCustomers: db.get("SELECT COUNT(*) AS cnt FROM customers WHERE status = 'active'").cnt,
      companies: db.get('SELECT COUNT(*) AS cnt FROM companies').cnt,
      activeApplications: db.get("SELECT COUNT(*) AS cnt FROM applications WHERE status = 'active'").cnt,
      activeSenderIds: db.get("SELECT COUNT(*) AS cnt FROM sender_ids WHERE status = 'active'").cnt
    };

    const trafficRow = db.get(
      `SELECT COUNT(*) AS submitted,
              SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
              SUM(CASE WHEN status IN ('failed', 'rejected') THEN 1 ELSE 0 END) AS failed,
              SUM(CASE WHEN status IN ('accepted', 'queued', 'submitted', 'unknown') THEN 1 ELSE 0 END) AS pending
       FROM sms_messages WHERE created_at >= ?`,
      [sinceIso]
    );
    const deliv = trafficRow.delivered || 0;
    const fail = trafficRow.failed || 0;
    const deliveryRate = deliv + fail > 0 ? Number(((deliv / (deliv + fail)) * 100).toFixed(1)) : 0;

    // 14-day trend sparkline
    const since14 = new Date(Date.now() - 13 * 86400 * 1000).toISOString().slice(0, 10);
    const sparkline = db.query(
      `SELECT substr(created_at, 1, 10) AS date,
              COUNT(*) AS submitted,
              SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered
       FROM sms_messages
       WHERE created_at >= ?
       GROUP BY date
       ORDER BY date ASC`,
      [since14]
    );

    let billable = null;
    if (hasPermission(user, 'billing:dashboard')) {
      const billableSms = db.get(
        "SELECT COALESCE(SUM(segments), 0) AS segs, COALESCE(SUM(billed_amount), 0) AS rev FROM sms_messages WHERE status = 'delivered' AND created_at >= ?",
        [sinceIso]
      );
      const prepaidTotal = db.get("SELECT COALESCE(SUM(balance), 0) AS val FROM billing_accounts WHERE type = 'prepaid'").val;
      const postpaidReceivables = db.get(
        "SELECT COALESCE(SUM(total - paid_amount), 0) AS val, COUNT(*) AS cnt FROM invoices WHERE status IN ('issued', 'part_paid')"
      );
      const paymentsCollected = db.get(
        "SELECT COALESCE(SUM(amount), 0) AS val FROM payments WHERE status = 'approved' AND created_at >= ?",
        [sinceIso]
      ).val;

      billable = {
        billableSegments: billableSms.segs,
        revenue: Number(billableSms.rev.toFixed(2)),
        prepaidBalances: Number(prepaidTotal.toFixed(2)),
        postpaidReceivables: Number(postpaidReceivables.val.toFixed(2)),
        outstandingInvoices: postpaidReceivables.cnt,
        paymentsCollected: Number(paymentsCollected.toFixed(2))
      };
    }

    const msgSettings = getSetting(db, 'message');
    const pendingUnknown = db.get("SELECT COUNT(*) AS cnt FROM sms_messages WHERE status = 'unknown'").cnt;
    const suspendedSenders = db.get("SELECT COUNT(*) AS cnt FROM sender_ids WHERE status = 'suspended'").cnt;
    const lowBalanceCustomers = db.get(
      "SELECT COUNT(*) AS cnt FROM billing_accounts WHERE type = 'prepaid' AND balance <= low_balance_threshold"
    ).cnt;

    const alerts = {
      pendingDlrs: pendingUnknown,
      pendingDlrThreshold: Number(msgSettings.pendingDlrAlertThreshold || 50),
      suspendedSenders,
      lowBalanceCustomers
    };

    let systemStatus = null;
    if (hasPermission(user, 'dashboard:system_status')) {
      const queueDepth = db.get("SELECT COUNT(*) AS cnt FROM sms_messages WHERE status IN ('accepted', 'queued')").cnt;
      const lastDlr = db.get('SELECT MAX(received_at) AS ts FROM delivery_receipts').ts;
      const jobs = db.query('SELECT * FROM job_runs ORDER BY job_name ASC');
      systemStatus = {
        smppRoutes: ctx.smppPool.getStatus(),
        queueDepth,
        lastDlrAt: lastDlr,
        jobs
      };
    }

    sendJson(ctx.res, 200, {
      period,
      business,
      traffic: {
        submitted: trafficRow.submitted || 0,
        delivered: deliv,
        failed: fail,
        pending: trafficRow.pending || 0,
        deliveryRate,
        sparkline
      },
      billable,
      alerts,
      systemStatus
    });
  });

  router.get('/api/search', async (ctx) => {
    const user = requireAuth(ctx);
    const q = String(ctx.url.searchParams.get('q') || '').trim();
    if (!q) {
      sendJson(ctx.res, 200, { results: {} });
      return;
    }
    const like = `%${q.toLowerCase()}%`;

    const results = {
      customers: db.query(
        'SELECT id, reference, name, status FROM customers WHERE LOWER(name) LIKE ? OR LOWER(reference) LIKE ? LIMIT 5',
        [like, like]
      ),
      companies: db.query(
        'SELECT id, name, tin, customer_id, status FROM companies WHERE LOWER(name) LIKE ? OR LOWER(tin) LIKE ? LIMIT 5',
        [like, like]
      ),
      senderIds: db.query(
        'SELECT id, value, type, status, company_id FROM sender_ids WHERE LOWER(value) LIKE ? LIMIT 5',
        [like]
      ),
      applications: db.query(
        'SELECT id, name, status, customer_id FROM applications WHERE LOWER(name) LIKE ? LIMIT 5',
        [like]
      ),
      messages: db.query(
        'SELECT id, message_id, recipient, status FROM sms_messages WHERE LOWER(message_id) LIKE ? OR LOWER(recipient) LIKE ? ORDER BY id DESC LIMIT 5',
        [like, like]
      ),
      invoices: hasPermission(user, 'billing:invoice_read')
        ? db.query('SELECT id, invoice_no, status, total FROM invoices WHERE LOWER(invoice_no) LIKE ? LIMIT 5', [like])
        : [],
      users: hasPermission(user, 'user:read')
        ? db.query('SELECT id, username, full_name, status FROM users WHERE LOWER(username) LIKE ? OR LOWER(full_name) LIKE ? LIMIT 5', [like, like])
        : []
    };

    sendJson(ctx.res, 200, { results });
  });

  router.get('/api/notifications', async (ctx) => {
    const user = requireAuth(ctx);
    const notifications = listNotificationsForUser(db, user);
    const unreadCount = notifications.filter((n) => !n.read_at).length;
    sendJson(ctx.res, 200, { notifications, unreadCount });
  });

  router.post('/api/notifications/:id/read', async (ctx) => {
    const user = requireAuth(ctx);
    markNotificationRead(db, ctx.params.id, user);
    sendJson(ctx.res, 200, { success: true });
  });

  router.post('/api/notifications/read-all', async (ctx) => {
    const user = requireAuth(ctx);
    markAllRead(db, user);
    sendJson(ctx.res, 200, { success: true });
  });
}

module.exports = { registerDashboardRoutes };
