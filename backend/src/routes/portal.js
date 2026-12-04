const fs = require('fs');
const path = require('path');
const {
  verifyPassword,
  hashPassword,
  generateSessionToken,
  generateApiCredentials,
  toCsv
} = require('../utils/crypto');
const { validateSenderIdFormat, detectSenderIdType } = require('../utils/phone');
const { parseCookies } = require('../middleware/auth');
const { recordAudit } = require('../services/audit');
const { createNotification } = require('../services/notifications');
const { submitBulkSms, resendSmsMessage } = require('../services/sms');
const { HttpError, readJsonBody, sendJson, sendText } = require('../http/router');

const PORTAL_COOKIE = 'smpp_portal_session';

function getEffectivePortalPermissions(portalUser, customer) {
  let companyPerms = [];
  try {
    companyPerms = JSON.parse(customer.portal_permissions_json || '[]');
  } catch {
    companyPerms = [];
  }
  if (portalUser.permissions_json) {
    try {
      const userPerms = JSON.parse(portalUser.permissions_json);
      if (Array.isArray(userPerms) && userPerms.length > 0) {
        return companyPerms.filter((p) => userPerms.includes(p));
      }
    } catch {}
  }
  return companyPerms;
}

function loadPortalSession(db, req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[PORTAL_COOKIE] || '';
  if (!token) return null;

  const sess = db.get('SELECT * FROM portal_sessions WHERE token = ?', [token]);
  if (!sess || Date.parse(sess.expires_at) < Date.now()) {
    if (sess) db.run('DELETE FROM portal_sessions WHERE token = ?', [token]);
    return null;
  }

  const pu = db.get(
    `SELECT pu.*, c.name AS customer_name, c.reference AS customer_reference, c.status AS customer_status,
            c.parent_customer_id, c.linked_company_id, c.portal_enabled, c.portal_permissions_json, c.can_create_api,
            c.billing_type, pc.name AS parent_customer_name
     FROM portal_users pu
     JOIN customers c ON c.id = pu.customer_id
     LEFT JOIN customers pc ON pc.id = c.parent_customer_id
     WHERE pu.id = ?`,
    [sess.portal_user_id]
  );

  if (!pu || pu.status !== 'active' || !pu.portal_enabled || pu.customer_status === 'terminated') {
    db.run('DELETE FROM portal_sessions WHERE token = ?', [token]);
    return null;
  }

  db.run('UPDATE portal_sessions SET last_active_at = ? WHERE token = ?', [new Date().toISOString(), token]);
  const permissions = getEffectivePortalPermissions(pu, pu);

  return {
    id: pu.id,
    username: pu.username,
    fullName: pu.full_name,
    email: pu.email,
    customerId: pu.customer_id,
    customerName: pu.customer_name,
    customerReference: pu.customer_reference,
    parentCustomerId: pu.parent_customer_id || pu.customer_id,
    parentCompanyName: pu.parent_customer_name || pu.customer_name,
    linkedCompanyId: pu.linked_company_id,
    billingType: pu.billing_type,
    canCreateApi: Boolean(pu.can_create_api),
    permissions,
    token
  };
}

function requirePortalAuth(ctx) {
  const user = loadPortalSession(ctx.db, ctx.req);
  if (!user) throw new HttpError(401, 'Portal authentication required', 'PORTAL_AUTH_REQUIRED');
  return user;
}

function requirePortalPerm(ctx, perm) {
  const user = requirePortalAuth(ctx);
  if (!user.permissions.includes(perm)) {
    throw new HttpError(403, `Portal permission denied: ${perm}`, 'PORTAL_FORBIDDEN');
  }
  return user;
}

function getScopeIds(db, portalUser) {
  const rootId = portalUser.customerId;
  const children = db.query('SELECT id, linked_company_id FROM customers WHERE parent_customer_id = ?', [rootId]);
  const customerIds = [rootId, ...children.map((c) => c.id)];
  const companyRows = db.query('SELECT id FROM companies WHERE customer_id IN (' + customerIds.map(() => '?').join(',') + ')', customerIds);
  const companyIds = [...new Set([portalUser.linkedCompanyId, ...children.map((c) => c.linked_company_id), ...companyRows.map((r) => r.id)].filter(Boolean))];
  return { customerIds, companyIds };
}

function registerPortalRoutes(router, { db, config }) {
  router.get('/portal', async (ctx) => {
    const htmlPath = path.join(config.frontendDir, 'portal.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    sendText(ctx.res, 200, html, 'text/html; charset=utf-8');
  });

  router.post('/api/portal/login', async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (!username || !password) throw new HttpError(400, 'Username and password are required');

    const pu = db.get(
      `SELECT pu.*, c.name AS customer_name, c.reference AS customer_reference, c.status AS customer_status,
              c.parent_customer_id, c.linked_company_id, c.portal_enabled, c.portal_permissions_json, c.can_create_api,
              c.billing_type, pc.name AS parent_customer_name
       FROM portal_users pu
       JOIN customers c ON c.id = pu.customer_id
       LEFT JOIN customers pc ON pc.id = c.parent_customer_id
       WHERE pu.username = ? OR pu.email = ?`,
      [username, username]
    );

    if (!pu || !verifyPassword(password, pu.password_hash)) {
      throw new HttpError(401, 'Invalid portal credentials');
    }
    if (pu.status !== 'active') throw new HttpError(403, 'Portal user is disabled');
    if (!pu.portal_enabled) throw new HttpError(403, 'Portal access is disabled for this company');

    const now = new Date();
    const token = generateSessionToken();
    const expiresAt = new Date(now.getTime() + 12 * 3600 * 1000).toISOString();

    db.run('UPDATE portal_users SET last_login_at = ? WHERE id = ?', [now.toISOString(), pu.id]);
    db.run(
      'INSERT INTO portal_sessions (token, portal_user_id, expires_at, last_active_at, created_at) VALUES (?, ?, ?, ?, ?)',
      [token, pu.id, expiresAt, now.toISOString(), now.toISOString()]
    );

    const permissions = getEffectivePortalPermissions(pu, pu);
    sendJson(
      ctx.res,
      200,
      {
        user: {
          id: pu.id,
          username: pu.username,
          fullName: pu.full_name,
          email: pu.email,
          customerId: pu.customer_id,
          customerName: pu.customer_name,
          parentCompanyName: pu.parent_customer_name || pu.customer_name,
          canCreateApi: Boolean(pu.can_create_api),
          permissions
        }
      },
      { 'Set-Cookie': `${PORTAL_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax` }
    );
  });

  router.post('/api/portal/logout', async (ctx) => {
    const cookies = parseCookies(ctx.req.headers.cookie);
    const token = cookies[PORTAL_COOKIE];
    if (token) db.run('DELETE FROM portal_sessions WHERE token = ?', [token]);
    sendJson(
      ctx.res,
      200,
      { success: true },
      { 'Set-Cookie': `${PORTAL_COOKIE}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax` }
    );
  });

  router.get('/api/portal/me', async (ctx) => {
    const user = requirePortalAuth(ctx);
    sendJson(ctx.res, 200, { user });
  });

  router.get('/api/portal/overview', async (ctx) => {
    const user = requirePortalPerm(ctx, 'overview');
    const { customerIds, companyIds } = getScopeIds(db, user);
    const cPh = customerIds.map(() => '?').join(',');
    const coPh = companyIds.length ? companyIds.map(() => '?').join(',') : 'NULL';

    const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [user.parentCustomerId]);
    const subCount = db.get('SELECT COUNT(*) AS cnt FROM customers WHERE parent_customer_id = ?', [user.customerId]).cnt;
    const senderCount = companyIds.length
      ? db.get(`SELECT COUNT(*) AS cnt FROM sender_ids WHERE company_id IN (${coPh}) AND status = 'active'`, companyIds).cnt
      : 0;
    const smsStats = db.get(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
              SUM(CASE WHEN status IN ('failed','rejected') THEN 1 ELSE 0 END) AS failed
       FROM sms_messages WHERE customer_id IN (${cPh})`,
      customerIds
    );
    const recentMessages = db.query(
      `SELECT m.message_id, m.recipient, m.status, m.segments, m.created_at, s.value AS sender_value,
              COALESCE(pc.name, cu.name) AS parent_company_name
       FROM sms_messages m
       LEFT JOIN sender_ids s ON s.id = m.sender_id_id
       LEFT JOIN customers cu ON cu.id = m.customer_id
       LEFT JOIN customers pc ON pc.id = cu.parent_customer_id
       WHERE m.customer_id IN (${cPh})
       ORDER BY m.id DESC LIMIT 10`,
      customerIds
    );

    sendJson(ctx.res, 200, {
      account,
      subCount,
      senderCount,
      smsStats,
      recentMessages
    });
  });

  router.get('/api/portal/sub-customers', async (ctx) => {
    const user = requirePortalPerm(ctx, 'sub_customers');
    const subs = db.query(
      `SELECT c.*,
              (SELECT COUNT(*) FROM sender_ids s WHERE s.company_id = c.linked_company_id) AS sender_ids_count
       FROM customers c
       WHERE c.parent_customer_id = ?
       ORDER BY c.id DESC`,
      [user.customerId]
    );
    sendJson(ctx.res, 200, { subCustomers: subs });
  });

  router.post('/api/portal/sub-customers', async (ctx) => {
    const user = requirePortalPerm(ctx, 'sub_customers');
    const body = await readJsonBody(ctx.req);
    const name = String(body.name || '').trim();
    const tin = String(body.tin || '').trim();
    if (!name || !tin) throw new HttpError(400, 'Sub-company name and TIN are required');

    const parent = db.get('SELECT * FROM customers WHERE id = ?', [user.customerId]);
    const dup = db.get('SELECT id FROM customers WHERE LOWER(name) = LOWER(?)', [name]);
    if (dup) throw new HttpError(409, 'A customer/company with this name already exists');
    const dupTin = db.get('SELECT id FROM companies WHERE LOWER(tin) = LOWER(?)', [tin]);
    if (dupTin) throw new HttpError(409, 'TIN already exists');

    const now = new Date().toISOString();
    const ref = `${parent.reference}-${Date.now().toString().slice(-4)}`;
    const created = db.transaction(() => {
      const compRes = db.run(
        `INSERT INTO companies (customer_id, name, tin, city, country, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
        [parent.id, name, tin, body.city || '', body.country || 'Ethiopia', now, now]
      );
      const compId = Number(compRes.lastInsertRowid);
      const cRes = db.run(
        `INSERT INTO customers (reference, name, industry, billing_type, account_manager_id, status, parent_customer_id, linked_company_id, tin, city, country, portal_enabled, portal_permissions_json, can_create_api, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, 0, '["overview","sender_ids","send_sms","messages"]', 0, ?, ?, ?)`,
        [ref, name, body.industry || parent.industry, parent.billing_type, parent.account_manager_id, parent.id, compId, tin, body.city || '', body.country || 'Ethiopia', body.notes || '', now, now]
      );
      return db.get('SELECT * FROM customers WHERE id = ?', [Number(cRes.lastInsertRowid)]);
    });

    recordAudit(db, {
      actorUsername: `portal:${user.username}`,
      entityType: 'customer',
      entityId: created.id,
      action: 'portal_create_sub_customer',
      after: created
    });
    sendJson(ctx.res, 201, { subCustomer: created });
  });

  router.get('/api/portal/sender-ids', async (ctx) => {
    const user = requirePortalPerm(ctx, 'sender_ids');
    const { companyIds } = getScopeIds(db, user);
    if (companyIds.length === 0) {
      sendJson(ctx.res, 200, { senderIds: [] });
      return;
    }
    const ph = companyIds.map(() => '?').join(',');
    const senderIds = db.query(
      `SELECT s.*, co.name AS company_name
       FROM sender_ids s JOIN companies co ON co.id = s.company_id
       WHERE s.company_id IN (${ph})
       ORDER BY s.id DESC`,
      companyIds
    );
    sendJson(ctx.res, 200, { senderIds });
  });

  router.post('/api/portal/sender-ids', async (ctx) => {
    const user = requirePortalPerm(ctx, 'sender_ids');
    const body = await readJsonBody(ctx.req);
    const value = String(body.value || '').trim();
    const type = body.type || detectSenderIdType(value);
    const { companyIds } = getScopeIds(db, user);
    const targetCompanyId = body.companyId ? Number(body.companyId) : user.linkedCompanyId || companyIds[0];

    if (!targetCompanyId || !companyIds.includes(targetCompanyId)) {
      throw new HttpError(403, 'Target company is outside your portal scope');
    }
    const formatErr = validateSenderIdFormat(value, type);
    if (formatErr) throw new HttpError(400, formatErr);

    const dup = db.get('SELECT id FROM sender_ids WHERE company_id = ? AND LOWER(value) = LOWER(?)', [targetCompanyId, value]);
    if (dup) throw new HttpError(409, `Sender ID "${value}" already exists`);

    const now = new Date().toISOString();
    const res = db.run(
      `INSERT INTO sender_ids (company_id, value, type, status, operators_json, requested_at, notes, created_at, updated_at)
       VALUES (?, ?, ?, 'submitted', '["Ethio Telecom"]', ?, ?, ?, ?)`,
      [targetCompanyId, value, type, now, body.notes || 'Requested via Company Portal', now, now]
    );
    const sid = db.get('SELECT * FROM sender_ids WHERE id = ?', [Number(res.lastInsertRowid)]);
    createNotification(db, {
      targetRole: 'tech_ops',
      type: 'sender_id_review',
      title: `Portal Sender ID Request: ${value}`,
      message: `${user.customerName} requested Sender ID "${value}" (${type})`,
      link: `/sender-ids/${sid.id}`,
      entityType: 'sender_id',
      entityId: sid.id
    });
    sendJson(ctx.res, 201, { senderId: sid });
  });

  router.get('/api/portal/api-keys', async (ctx) => {
    const user = requirePortalPerm(ctx, 'api_keys');
    const { customerIds } = getScopeIds(db, user);
    const ph = customerIds.map(() => '?').join(',');
    const apps = db.query(
      `SELECT a.*, co.name AS company_name,
              (SELECT c.api_key FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS active_api_key,
              (SELECT c.last4 FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS active_key_last4,
              (SELECT c.test_flag FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS test_flag
       FROM applications a
       LEFT JOIN companies co ON co.id = a.company_id
       WHERE a.customer_id IN (${ph})
       ORDER BY a.id DESC`,
      customerIds
    );
    sendJson(ctx.res, 200, { canCreateApi: user.canCreateApi, applications: apps });
  });

  router.post('/api/portal/api-keys', async (ctx) => {
    const user = requirePortalPerm(ctx, 'api_keys');
    if (!user.canCreateApi) {
      throw new HttpError(403, 'API keys are managed by Platform Admin for this company', 'API_CREATION_DISABLED');
    }
    const body = await readJsonBody(ctx.req);
    const name = String(body.name || '').trim();
    if (!name) throw new HttpError(400, 'Application name is required');

    const { customerIds, companyIds } = getScopeIds(db, user);
    const targetCustomerId = body.customerId ? Number(body.customerId) : user.customerId;
    if (!customerIds.includes(targetCustomerId)) {
      throw new HttpError(403, 'Target customer is outside your portal scope');
    }

    const now = new Date().toISOString();
    const creds = generateApiCredentials(Boolean(body.testFlag));
    const app = db.transaction(() => {
      const aRes = db.run(
        `INSERT INTO applications (customer_id, company_id, name, type, description, status, daily_limit, rate_limit_per_min, default_category, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, 'active', ?, 0, ?, ?, ?)`,
        [targetCustomerId, name, body.type || 'Notification', body.description || '', Number(body.dailyLimit || 0), body.defaultCategory || 'Transactional', now, now]
      );
      const appId = Number(aRes.lastInsertRowid);
      if (companyIds.length > 0) {
        const ph = companyIds.map(() => '?').join(',');
        const activeSenders = db.query(`SELECT id FROM sender_ids WHERE company_id IN (${ph}) AND status = 'active'`, companyIds);
        for (const s of activeSenders) {
          db.run('INSERT OR REPLACE INTO application_sender_ids (application_id, sender_id_id, allowed) VALUES (?, ?, 1)', [appId, s.id]);
        }
      }
      db.run(
        `INSERT INTO credentials (application_id, api_key, secret_hash, last4, status, test_flag, generated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?)`,
        [appId, creds.apiKey, creds.secretHash, creds.last4, body.testFlag ? 1 : 0, now]
      );
      return db.get('SELECT * FROM applications WHERE id = ?', [appId]);
    });

    recordAudit(db, {
      actorUsername: `portal:${user.username}`,
      entityType: 'application',
      entityId: app.id,
      action: 'portal_create_api',
      after: { name, targetCustomerId }
    });

    sendJson(ctx.res, 201, {
      application: app,
      credentials: { apiKey: creds.apiKey, apiSecret: creds.apiSecret, last4: creds.last4, testFlag: Boolean(body.testFlag) }
    });
  });

  router.post('/api/portal/sms/send', async (ctx) => {
    const user = requirePortalPerm(ctx, 'send_sms');
    const body = await readJsonBody(ctx.req);
    const { customerIds } = getScopeIds(db, user);

    let appId = body.applicationId ? Number(body.applicationId) : null;
    if (appId) {
      const app = db.get('SELECT id, customer_id FROM applications WHERE id = ?', [appId]);
      if (!app || !customerIds.includes(app.customer_id)) {
        throw new HttpError(403, 'Application is outside your portal scope');
      }
    } else {
      const ph = customerIds.map(() => '?').join(',');
      const firstApp = db.get(`SELECT id FROM applications WHERE customer_id IN (${ph}) AND status = 'active' ORDER BY id ASC LIMIT 1`, customerIds);
      if (!firstApp) throw new HttpError(400, 'No active API application available for this company');
      appId = firstApp.id;
    }

    const result = await submitBulkSms(db, ctx.smppPool, {
      applicationId: appId,
      senderId: body.senderId,
      recipients: body.recipients,
      text: body.text,
      category: body.category,
      simulateSandbox: true
    });
    sendJson(ctx.res, 200, result);
  });

  router.get('/api/portal/messages', async (ctx) => {
    const user = requirePortalPerm(ctx, 'messages');
    const { customerIds } = getScopeIds(db, user);
    const ph = customerIds.map(() => '?').join(',');
    const where = [`m.customer_id IN (${ph})`];
    const params = [...customerIds];

    const status = ctx.url.searchParams.get('status');
    const search = String(ctx.url.searchParams.get('search') || '').trim().toLowerCase();
    const dateFrom = ctx.url.searchParams.get('dateFrom');
    const dateTo = ctx.url.searchParams.get('dateTo');
    if (status) { where.push('m.status = ?'); params.push(status); }
    if (search) {
      where.push('(LOWER(m.recipient) LIKE ? OR LOWER(m.message_id) LIKE ? OR LOWER(s.value) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    if (dateFrom) { where.push('m.created_at >= ?'); params.push(dateFrom); }
    if (dateTo) { where.push('m.created_at <= ?'); params.push(dateTo + 'T23:59:59.999Z'); }

    const messages = db.query(
      `SELECT m.*, s.value AS sender_value, s.type AS sender_type,
              COALESCE(pc.name, cu.name) AS parent_company_name,
              co.name AS company_name
       FROM sms_messages m
       LEFT JOIN sender_ids s ON s.id = m.sender_id_id
       LEFT JOIN customers cu ON cu.id = m.customer_id
       LEFT JOIN customers pc ON pc.id = cu.parent_customer_id
       LEFT JOIN companies co ON co.id = m.company_id
       WHERE ${where.join(' AND ')}
       ORDER BY m.id DESC LIMIT 200`,
      params
    );

    if (ctx.url.searchParams.get('format') === 'csv') {
      const csv = toCsv(
        [
          { key: 'message_id', label: 'Message ID' },
          { key: 'parent_company_name', label: 'Parent Company' },
          { key: 'sender_value', label: 'Sender ID' },
          { key: 'recipient', label: 'Recipient' },
          { key: 'segments', label: 'Segments' },
          { key: 'status', label: 'Status' },
          { key: 'created_at', label: 'Created At' }
        ],
        messages
      );
      sendText(ctx.res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': 'attachment; filename="portal-messages.csv"'
      });
      return;
    }

    sendJson(ctx.res, 200, { messages });
  });

  router.post('/api/portal/messages/:id/retry', async (ctx) => {
    const user = requirePortalPerm(ctx, 'messages');
    const id = Number(ctx.params.id);
    const { customerIds } = getScopeIds(db, user);
    const msg = db.get('SELECT id, customer_id FROM sms_messages WHERE id = ?', [id]);
    if (!msg) throw new HttpError(404, 'Message not found');
    if (!customerIds.includes(msg.customer_id)) {
      throw new HttpError(403, 'Message is outside your portal scope');
    }

    const result = await resendSmsMessage(db, ctx.smppPool, id, {
      actor: { id: null, username: `portal:${user.username}` },
      reason: 'Resent from Company Portal',
      source: 'portal'
    });

    recordAudit(db, {
      actorUsername: `portal:${user.username}`,
      entityType: 'sms_message',
      entityId: result.originalId,
      action: 'portal_resend',
      after: { retryMessageId: result.message.message_id, previousStatus: result.previousStatus }
    });

    sendJson(ctx.res, 200, { message: result.message, originalMessageId: result.originalMessageId });
  });

  router.get('/api/portal/billing', async (ctx) => {
    const user = requirePortalPerm(ctx, 'billing');
    const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [user.parentCustomerId]);
    const invoices = db.query('SELECT * FROM invoices WHERE customer_id = ? ORDER BY id DESC LIMIT 50', [user.parentCustomerId]);
    sendJson(ctx.res, 200, { account, invoices });
  });

  router.get('/api/portal/reports', async (ctx) => {
    const user = requirePortalPerm(ctx, 'reports');
    const { customerIds } = getScopeIds(db, user);
    const ph = customerIds.map(() => '?').join(',');
    const rows = db.query(
      `SELECT substr(created_at, 1, 10) AS day,
              COUNT(*) AS submitted,
              SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
              SUM(CASE WHEN status IN ('failed','rejected') THEN 1 ELSE 0 END) AS failed,
              SUM(CASE WHEN status = 'delivered' THEN segments ELSE 0 END) AS billable_segments
       FROM sms_messages
       WHERE customer_id IN (${ph})
       GROUP BY day ORDER BY day DESC LIMIT 30`,
      customerIds
    );
    sendJson(ctx.res, 200, { rows });
  });
}

module.exports = { registerPortalRoutes, loadPortalSession };
