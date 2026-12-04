const { toCsv } = require('../utils/crypto');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { readJsonBody, sendJson, sendText, HttpError } = require('../http/router');

function registerReportRoutes(router, { db }) {
  router.get('/api/reports/saved-views', async (ctx) => {
    const user = requireAuth(ctx);
    const views = db.query('SELECT * FROM saved_views WHERE user_id = ? ORDER BY id DESC', [user.id]);
    sendJson(ctx.res, 200, { views });
  });

  router.post('/api/reports/saved-views', async (ctx) => {
    const user = requireAuth(ctx);
    const body = await readJsonBody(ctx.req);
    if (!body.reportType || !body.name) throw new HttpError(400, 'reportType and name are required');
    const res = db.run(
      'INSERT INTO saved_views (user_id, report_type, name, params_json, created_at) VALUES (?, ?, ?, ?, ?)',
      [user.id, body.reportType, body.name, JSON.stringify(body.params || {}), new Date().toISOString()]
    );
    const view = db.get('SELECT * FROM saved_views WHERE id = ?', [Number(res.lastInsertRowid)]);
    sendJson(ctx.res, 201, { view });
  });

  router.delete('/api/reports/saved-views/:id', async (ctx) => {
    const user = requireAuth(ctx);
    db.run('DELETE FROM saved_views WHERE id = ? AND user_id = ?', [Number(ctx.params.id), user.id]);
    sendJson(ctx.res, 200, { success: true });
  });

  router.get('/api/reports/:type', async (ctx) => {
    const reportType = ctx.params.type;
    if (reportType === 'finance' || reportType === 'balances') {
      requirePermission(ctx, 'report:financial');
    } else {
      requirePermission(ctx, 'report:sms');
    }

    const sp = ctx.url.searchParams;
    const from = sp.get('from') || '2000-01-01';
    const to = sp.get('to') || '2999-12-31';
    const customerId = sp.get('customerId');
    const senderId = sp.get('senderId');
    const applicationId = sp.get('applicationId');
    const category = sp.get('category');
    const status = sp.get('status');
    const type = sp.get('type');
    const fromIso = from.length === 10 ? `${from}T00:00:00.000Z` : from;
    const toIso = to.length === 10 ? `${to}T23:59:59.999Z` : to;
    const format = sp.get('format');

    const msgWhere = ['m.created_at >= ?', 'm.created_at <= ?'];
    const msgParams = [fromIso, toIso];
    if (customerId) {
      msgWhere.push('(m.customer_id = ? OR c.parent_customer_id = ?)');
      msgParams.push(Number(customerId), Number(customerId));
    }
    if (senderId) { msgWhere.push('m.sender_id_id = ?'); msgParams.push(Number(senderId)); }
    if (applicationId) { msgWhere.push('m.application_id = ?'); msgParams.push(Number(applicationId)); }
    if (category) { msgWhere.push('m.category = ?'); msgParams.push(category); }
    if (status) { msgWhere.push('m.status = ?'); msgParams.push(status); }

    let rows = [];
    let headers = [];

    if (reportType === 'sms') {
      rows = db.query(
        `SELECT COALESCE(pc.name, c.name) AS parent_company_name, c.name AS customer_name, co.name AS company_name,
                COUNT(*) AS submitted,
                SUM(CASE WHEN m.status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
                SUM(CASE WHEN m.status IN ('failed', 'rejected') THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN m.status = 'unknown' THEN 1 ELSE 0 END) AS unknown,
                SUM(CASE WHEN m.status = 'delivered' THEN m.segments ELSE 0 END) AS billable_segments
         FROM sms_messages m
         JOIN customers c ON c.id = m.customer_id
         LEFT JOIN customers pc ON pc.id = c.parent_customer_id
         LEFT JOIN companies co ON co.id = m.company_id
         WHERE ${msgWhere.join(' AND ')}
         GROUP BY COALESCE(pc.id, c.id), m.customer_id, m.company_id
         ORDER BY submitted DESC`,
        msgParams
      ).map((r) => ({
        ...r,
        delivery_rate: r.delivered + r.failed > 0 ? Number(((r.delivered / (r.delivered + r.failed)) * 100).toFixed(1)) : 0
      }));
      headers = [
        { key: 'parent_company_name', label: 'Parent Company' },
        { key: 'customer_name', label: 'Customer / Sub-Company' },
        { key: 'submitted', label: 'Submitted' },
        { key: 'delivered', label: 'Delivered' },
        { key: 'failed', label: 'Failed' },
        { key: 'unknown', label: 'Unknown' },
        { key: 'billable_segments', label: 'Billable Segments' },
        { key: 'delivery_rate', label: 'Delivery Rate %' }
      ];
    } else if (reportType === 'applications') {
      const appWhere = [];
      const appParams = [fromIso, toIso];
      if (customerId) { appWhere.push('(a.customer_id = ? OR c.parent_customer_id = ?)'); appParams.push(Number(customerId), Number(customerId)); }
      if (applicationId) { appWhere.push('a.id = ?'); appParams.push(Number(applicationId)); }
      if (category) { appWhere.push('a.default_category = ?'); appParams.push(category); }
      const appClause = appWhere.length ? `WHERE ${appWhere.join(' AND ')}` : '';
      rows = db.query(
        `SELECT a.name AS application_name, COALESCE(pc.name, c.name) AS customer_name,
                COUNT(m.id) AS sent,
                SUM(CASE WHEN m.status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
                COALESCE(SUM(CASE WHEN m.status = 'delivered' THEN m.segments ELSE 0 END), 0) AS segments
         FROM applications a
         JOIN customers c ON c.id = a.customer_id
         LEFT JOIN customers pc ON pc.id = c.parent_customer_id
         LEFT JOIN sms_messages m ON m.application_id = a.id AND m.created_at >= ? AND m.created_at <= ?
         ${appClause}
         GROUP BY a.id
         ORDER BY sent DESC`,
        appParams
      ).map((r) => ({
        ...r,
        delivery_pct: r.sent > 0 ? Number(((r.delivered / r.sent) * 100).toFixed(1)) : 0
      }));
      headers = [
        { key: 'application_name', label: 'Application' },
        { key: 'customer_name', label: 'Parent Company' },
        { key: 'sent', label: 'Sent' },
        { key: 'delivered', label: 'Delivered' },
        { key: 'delivery_pct', label: 'Delivery %' },
        { key: 'segments', label: 'Billable Segments' }
      ];
    } else if (reportType === 'sender-ids') {
      const sWhere = [];
      const sParams = [fromIso, toIso];
      if (customerId) { sWhere.push('(co.customer_id = ? OR cu.parent_customer_id = ?)'); sParams.push(Number(customerId), Number(customerId)); }
      if (senderId) { sWhere.push('s.id = ?'); sParams.push(Number(senderId)); }
      if (type) { sWhere.push('s.type = ?'); sParams.push(type); }
      if (status) { sWhere.push('s.status = ?'); sParams.push(status); }
      const sClause = sWhere.length ? `WHERE ${sWhere.join(' AND ')}` : '';
      rows = db.query(
        `SELECT s.value AS sender_id, s.type, co.name AS company_name, COALESCE(pc.name, cu.name) AS parent_company_name,
                COUNT(m.id) AS sent,
                SUM(CASE WHEN m.status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
                SUM(CASE WHEN m.status IN ('failed', 'rejected') THEN 1 ELSE 0 END) AS failed
         FROM sender_ids s
         JOIN companies co ON co.id = s.company_id
         JOIN customers cu ON cu.id = co.customer_id
         LEFT JOIN customers pc ON pc.id = cu.parent_customer_id
         LEFT JOIN sms_messages m ON m.sender_id_id = s.id AND m.created_at >= ? AND m.created_at <= ?
         ${sClause}
         GROUP BY s.id
         ORDER BY sent DESC`,
        sParams
      ).map((r) => ({
        ...r,
        delivery_pct: r.delivered + r.failed > 0 ? Number(((r.delivered / (r.delivered + r.failed)) * 100).toFixed(1)) : 0
      }));
      headers = [
        { key: 'sender_id', label: 'Sender ID' },
        { key: 'type', label: 'Type' },
        { key: 'parent_company_name', label: 'Parent Company' },
        { key: 'company_name', label: 'Sub-Company' },
        { key: 'sent', label: 'Sent' },
        { key: 'delivered', label: 'Delivered' },
        { key: 'failed', label: 'Failed' },
        { key: 'delivery_pct', label: 'Delivery %' }
      ];
    } else if (reportType === 'delivery') {
      rows = db.query(
        `SELECT substr(m.created_at, 1, 10) AS day,
                COUNT(*) AS submitted,
                SUM(CASE WHEN m.status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
                SUM(CASE WHEN m.status IN ('failed', 'rejected') THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN m.status = 'unknown' THEN 1 ELSE 0 END) AS unknown
         FROM sms_messages m
         JOIN customers c ON c.id = m.customer_id
         WHERE ${msgWhere.join(' AND ')}
         GROUP BY day
         ORDER BY day DESC`,
        msgParams
      );
      headers = [
        { key: 'day', label: 'Day' },
        { key: 'submitted', label: 'Submitted' },
        { key: 'delivered', label: 'Delivered' },
        { key: 'failed', label: 'Failed' },
        { key: 'unknown', label: 'Unknown' }
      ];
    } else if (reportType === 'finance') {
      rows = db.query(
        `SELECT substr(m.created_at, 1, 7) AS month,
                COALESCE(SUM(CASE WHEN m.status = 'delivered' THEN m.billed_amount ELSE 0 END), 0) AS sms_revenue,
                COALESCE(SUM(CASE WHEN m.status = 'delivered' THEN m.segments ELSE 0 END), 0) AS billable_segments
         FROM sms_messages m
         JOIN customers c ON c.id = m.customer_id
         WHERE ${msgWhere.join(' AND ')}
         GROUP BY month
         ORDER BY month DESC`,
        msgParams
      );
      headers = [
        { key: 'month', label: 'Month' },
        { key: 'billable_segments', label: 'Billable Segments' },
        { key: 'sms_revenue', label: 'SMS Revenue' }
      ];
    } else if (reportType === 'balances') {
      const bWhere = [];
      const bParams = [];
      if (customerId) { bWhere.push('c.id = ?'); bParams.push(Number(customerId)); }
      if (type) { bWhere.push('ba.type = ?'); bParams.push(type); }
      const bClause = bWhere.length ? `WHERE ${bWhere.join(' AND ')}` : '';
      rows = db.query(
        `SELECT c.name AS customer_name, c.reference, ba.type, ba.currency, ba.balance, ba.credit_limit, ba.unbilled_amount,
                CASE WHEN ba.type = 'prepaid' AND ba.balance <= ba.low_balance_threshold THEN 1 ELSE 0 END AS low_balance
         FROM billing_accounts ba
         JOIN customers c ON c.id = ba.customer_id
         ${bClause}
         ORDER BY c.name ASC`,
        bParams
      );
      headers = [
        { key: 'customer_name', label: 'Customer' },
        { key: 'reference', label: 'Reference' },
        { key: 'type', label: 'Type' },
        { key: 'currency', label: 'Currency' },
        { key: 'balance', label: 'Prepaid Balance' },
        { key: 'unbilled_amount', label: 'Postpaid Unbilled' },
        { key: 'credit_limit', label: 'Credit Limit' },
        { key: 'low_balance', label: 'Low Balance Flag' }
      ];
    } else {
      throw new HttpError(404, `Unknown report type: ${reportType}`);
    }

    if (format === 'csv') {
      const csv = toCsv(headers, rows);
      sendText(ctx.res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': `attachment; filename="report-${reportType}.csv"`
      });
      return;
    }

    sendJson(ctx.res, 200, { reportType, headers, rows });
  });
}

module.exports = { registerReportRoutes };
