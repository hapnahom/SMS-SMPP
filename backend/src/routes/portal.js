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
const { submitBulkSms, resendSmsMessage, getEffectiveRate, resolveCategory } = require('../services/sms');
const { getSetting } = require('../services/settings');
const { getTestModeConfig, buildTestMessage, getTestSummary } = require('../services/testMode');
const { analyzeMessage } = require('../utils/segmentation');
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
            COALESCE(ba.type, pba.type, c.billing_type) AS billing_type, pc.name AS parent_customer_name
     FROM portal_users pu
     JOIN customers c ON c.id = pu.customer_id
     LEFT JOIN customers pc ON pc.id = c.parent_customer_id
     LEFT JOIN billing_accounts ba ON ba.customer_id = c.id
     LEFT JOIN billing_accounts pba ON pba.customer_id = c.parent_customer_id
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

    const config = buildPortalConfig(db, user);
    const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [user.parentCustomerId]);
    const subCount = db.get('SELECT COUNT(*) AS cnt FROM customers WHERE parent_customer_id = ?', [user.customerId]).cnt;
    const senderCount = companyIds.length
      ? db.get(`SELECT COUNT(*) AS cnt FROM sender_ids WHERE company_id IN (${coPh}) AND status = 'active'`, companyIds).cnt
      : 0;
    const monthStart = `${new Date().toISOString().slice(0, 7)}-01T00:00:00.000Z`;
    const kpis30 = computeKpis(db, `customer_id IN (${cPh}) AND created_at >= ?`, [...customerIds, new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10)]);
    const kpisMonth = computeKpis(db, `customer_id IN (${cPh}) AND created_at >= ?`, [...customerIds, monthStart]);
    const smsStats = db.get(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
              SUM(CASE WHEN status IN ('failed','rejected') THEN 1 ELSE 0 END) AS failed
       FROM sms_messages WHERE customer_id IN (${cPh}) AND is_test = 0`,
      customerIds
    );
    const trend = db.query(
      `SELECT substr(created_at, 1, 10) AS day,
              SUM(CASE WHEN is_test = 0 THEN 1 ELSE 0 END) AS submitted,
              SUM(CASE WHEN is_test = 0 AND status = 'delivered' THEN 1 ELSE 0 END) AS delivered
       FROM sms_messages WHERE customer_id IN (${cPh}) AND created_at >= ?
       GROUP BY day ORDER BY day ASC`,
      [...customerIds, new Date(Date.now() - 13 * 86400000).toISOString().slice(0, 10)]
    );
    const recentMessages = db.query(
      `SELECT m.message_id, m.recipient, m.status, m.segments, m.created_at, m.is_test, m.category, s.value AS sender_value,
              COALESCE(pc.name, cu.name) AS parent_company_name
       FROM sms_messages m
       LEFT JOIN sender_ids s ON s.id = m.sender_id_id
       LEFT JOIN customers cu ON cu.id = m.customer_id
       LEFT JOIN customers pc ON pc.id = cu.parent_customer_id
       WHERE m.customer_id IN (${cPh})
       ORDER BY m.id DESC LIMIT 8`,
      customerIds
    );

    sendJson(ctx.res, 200, {
      account,
      config,
      subCount,
      senderCount,
      smsStats,
      kpis30,
      kpisMonth,
      trend,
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
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, 0, '["overview","sender_ids","test_sms","send_sms","messages"]', 0, ?, ?, ?)`,
        [ref, name, body.industry || parent.industry, user.billingType || parent.billing_type, parent.account_manager_id, parent.id, compId, tin, body.city || '', body.country || 'Ethiopia', body.notes || '', now, now]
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

  // ---------------------------------------------------------------------------
  // Portal configuration: everything the portal shows about billing, pricing, categories and test mode
  // comes from the same admin-side records (billing_accounts, customer_pricing, settings).
  // ---------------------------------------------------------------------------
  router.get('/api/portal/config', async (ctx) => {
    const user = requirePortalAuth(ctx);
    sendJson(ctx.res, 200, buildPortalConfig(db, user));
  });

  // ---------------------------------------------------------------------------
  // Test SMS (masked, labelled, never billed)
  // ---------------------------------------------------------------------------
  router.post('/api/portal/test-sms/preview', async (ctx) => {
    const user = requirePortalPerm(ctx, 'test_sms');
    const body = await readJsonBody(ctx.req);
    const cfg = getTestModeConfig(db);
    const msgSettings = getSetting(db, 'message');
    const composed = [String(msgSettings.defaultPrefix || '').trim(), String(body.text || '').trim(), String(msgSettings.defaultFooter || '').trim()]
      .filter(Boolean)
      .join(' ');
    const built = buildTestMessage(composed, cfg);
    sendJson(ctx.res, 200, {
      preview: built.text,
      maskedCount: built.maskedCount,
      analysis: analyzeMessage(built.text),
      usage: getTestSummary(db, user.parentCustomerId),
      limits: { maxRecipientsPerRequest: cfg.maxRecipientsPerRequest, dailyLimitPerCustomer: cfg.dailyLimitPerCustomer }
    });
  });

  router.post('/api/portal/test-sms/send', async (ctx) => {
    const user = requirePortalPerm(ctx, 'test_sms');
    const body = await readJsonBody(ctx.req);
    const appId = ensurePortalApplication(db, user);
    const result = await submitBulkSms(db, ctx.smppPool, {
      applicationId: appId,
      senderId: body.senderId,
      recipients: body.recipients,
      text: body.text,
      category: body.category,
      testMode: true
    });
    recordAudit(db, {
      actorUsername: `portal:${user.username}`,
      entityType: 'bulk_request',
      entityId: result.bulkId,
      action: 'portal_test_sms',
      after: { recipients: result.recipientCount, senderId: result.senderId }
    });
    sendJson(ctx.res, 200, { ...result, usage: getTestSummary(db, user.parentCustomerId) });
  });

  // ---------------------------------------------------------------------------
  // API keys: each application can hold one active TEST key (ak_test_) and one active LIVE key (ak_live_).
  // ---------------------------------------------------------------------------
  router.get('/api/portal/api-keys', async (ctx) => {
    const user = requirePortalPerm(ctx, 'api_keys');
    const { customerIds } = getScopeIds(db, user);
    const ph = customerIds.map(() => '?').join(',');
    const apps = db.query(
      `SELECT a.*, co.name AS company_name, cu.name AS customer_name,
              (SELECT c.api_key FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS active_api_key,
              (SELECT c.test_flag FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS test_flag
       FROM applications a
       LEFT JOIN companies co ON co.id = a.company_id
       LEFT JOIN customers cu ON cu.id = a.customer_id
       WHERE a.customer_id IN (${ph}) AND a.type != ?
       ORDER BY a.id DESC`,
      [...customerIds, PORTAL_APP_TYPE]
    );
    const appIds = apps.map((a) => a.id);
    const creds = appIds.length
      ? db.query(
          `SELECT id, application_id, api_key, last4, status, test_flag, generated_at, revoked_at
           FROM credentials WHERE application_id IN (${appIds.map(() => '?').join(',')}) ORDER BY id DESC`,
          appIds
        )
      : [];
    for (const a of apps) {
      const mine = creds.filter((c) => c.application_id === a.id);
      a.test_key = mine.find((c) => c.status === 'active' && c.test_flag) || null;
      a.live_key = mine.find((c) => c.status === 'active' && !c.test_flag) || null;
      a.key_history = mine.slice(0, 10);
    }
    const config = buildPortalConfig(db, user);
    sendJson(ctx.res, 200, {
      canCreateApi: user.canCreateApi,
      liveKeyEligible: config.liveKeyEligible,
      liveKeyBlockedReason: config.liveKeyBlockedReason,
      testSummary: config.testSummary,
      applications: apps
    });
  });

  router.post('/api/portal/api-keys', async (ctx) => {
    const user = requirePortalPerm(ctx, 'api_keys');
    if (!user.canCreateApi) {
      throw new HttpError(403, 'API keys are managed by Platform Admin for this company', 'API_CREATION_DISABLED');
    }
    const body = await readJsonBody(ctx.req);
    const name = String(body.name || '').trim();
    if (!name) throw new HttpError(400, 'Application name is required');
    const environment = resolveEnvironment(body);
    assertLiveKeyAllowed(db, user, environment);

    const { customerIds, companyIds } = getScopeIds(db, user);
    const targetCustomerId = body.customerId ? Number(body.customerId) : user.customerId;
    if (!customerIds.includes(targetCustomerId)) {
      throw new HttpError(403, 'Target customer is outside your portal scope');
    }
    const defaultCategory = resolveCategory(db, body.defaultCategory, 'Transactional');

    const now = new Date().toISOString();
    const isTest = environment === 'test';
    const creds = generateApiCredentials(isTest);
    const app = db.transaction(() => {
      const aRes = db.run(
        `INSERT INTO applications (customer_id, company_id, name, type, description, status, daily_limit, rate_limit_per_min, default_category, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, 'active', ?, 0, ?, ?, ?)`,
        [targetCustomerId, name, body.type || 'Notification', body.description || '', Number(body.dailyLimit || 0), defaultCategory, now, now]
      );
      const appId = Number(aRes.lastInsertRowid);
      syncAllowedSenders(db, appId, companyIds);
      db.run(
        `INSERT INTO credentials (application_id, api_key, secret_hash, last4, status, test_flag, generated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?)`,
        [appId, creds.apiKey, creds.secretHash, creds.last4, isTest ? 1 : 0, now]
      );
      return db.get('SELECT * FROM applications WHERE id = ?', [appId]);
    });

    recordAudit(db, {
      actorUsername: `portal:${user.username}`,
      entityType: 'application',
      entityId: app.id,
      action: 'portal_create_api',
      after: { name, targetCustomerId, environment }
    });

    sendJson(ctx.res, 201, {
      application: app,
      credentials: { apiKey: creds.apiKey, apiSecret: creds.apiSecret, last4: creds.last4, testFlag: isTest, environment }
    });
  });

  router.post('/api/portal/api-keys/:appId/keys', async (ctx) => {
    const user = requirePortalPerm(ctx, 'api_keys');
    if (!user.canCreateApi) {
      throw new HttpError(403, 'API keys are managed by Platform Admin for this company', 'API_CREATION_DISABLED');
    }
    const body = await readJsonBody(ctx.req);
    const environment = resolveEnvironment(body);
    assertLiveKeyAllowed(db, user, environment);
    const app = loadScopedApp(db, user, Number(ctx.params.appId));
    const isTest = environment === 'test';
    const creds = generateApiCredentials(isTest);
    const now = new Date().toISOString();
    db.transaction(() => {
      db.run(
        "UPDATE credentials SET status = 'revoked', revoked_at = ? WHERE application_id = ? AND status = 'active' AND test_flag = ?",
        [now, app.id, isTest ? 1 : 0]
      );
      db.run(
        `INSERT INTO credentials (application_id, api_key, secret_hash, last4, status, test_flag, generated_at)
         VALUES (?, ?, ?, ?, 'active', ?, ?)`,
        [app.id, creds.apiKey, creds.secretHash, creds.last4, isTest ? 1 : 0, now]
      );
    });
    recordAudit(db, {
      actorUsername: `portal:${user.username}`,
      entityType: 'application',
      entityId: app.id,
      action: 'portal_generate_key',
      after: { environment }
    });
    sendJson(ctx.res, 201, {
      credentials: { apiKey: creds.apiKey, apiSecret: creds.apiSecret, last4: creds.last4, testFlag: isTest, environment }
    });
  });

  router.post('/api/portal/api-keys/:appId/keys/:credId/revoke', async (ctx) => {
    const user = requirePortalPerm(ctx, 'api_keys');
    if (!user.canCreateApi) {
      throw new HttpError(403, 'API keys are managed by Platform Admin for this company', 'API_CREATION_DISABLED');
    }
    const app = loadScopedApp(db, user, Number(ctx.params.appId));
    const cred = db.get('SELECT * FROM credentials WHERE id = ? AND application_id = ?', [Number(ctx.params.credId), app.id]);
    if (!cred) throw new HttpError(404, 'Key not found');
    if (cred.status !== 'active') throw new HttpError(400, 'Key is already revoked');
    const now = new Date().toISOString();
    db.run("UPDATE credentials SET status = 'revoked', revoked_at = ? WHERE id = ?", [now, cred.id]);
    recordAudit(db, {
      actorUsername: `portal:${user.username}`,
      entityType: 'application',
      entityId: app.id,
      action: 'portal_revoke_key',
      after: { credentialId: cred.id, environment: cred.test_flag ? 'test' : 'live' }
    });
    sendJson(ctx.res, 200, { success: true });
  });

  // Live (billed) send from the portal web console.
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
      appId = ensurePortalApplication(db, user);
    }
    assertLiveKeyAllowed(db, user, 'live', 'sending live SMS');

    const result = await submitBulkSms(db, ctx.smppPool, {
      applicationId: appId,
      senderId: body.senderId,
      recipients: body.recipients,
      text: body.text,
      category: body.category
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
    const mode = ctx.url.searchParams.get('mode');
    if (mode === 'test') where.push('m.is_test = 1');
    else if (mode === 'live') where.push('m.is_test = 0');
    const category = ctx.url.searchParams.get('category');
    if (category) { where.push('m.category = ?'); params.push(category); }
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
       ORDER BY m.id DESC LIMIT 500`,
      params
    );

    if (ctx.url.searchParams.get('format') === 'csv') {
      const csv = toCsv(
        [
          { key: 'message_id', label: 'Message ID' },
          { key: 'parent_company_name', label: 'Parent Company' },
          { key: 'sender_value', label: 'Sender ID' },
          { key: 'recipient', label: 'Recipient' },
          { key: 'category', label: 'Category' },
          { key: 'segments', label: 'Segments' },
          { key: 'status', label: 'Status' },
          { key: 'is_test', label: 'Mode', get: (r) => (r.is_test ? 'TEST' : 'LIVE') },
          { key: 'billed_amount', label: 'Charged' },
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

  // ---------------------------------------------------------------------------
  // Billing: account, pricing, ledger, invoices and payments for the billing (parent) account.
  // ---------------------------------------------------------------------------
  router.get('/api/portal/billing', async (ctx) => {
    const user = requirePortalPerm(ctx, 'billing');
    const sp = ctx.url.searchParams;
    const config = buildPortalConfig(db, user);
    const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [user.parentCustomerId]);

    const where = ['l.customer_id = ?'];
    const params = [user.parentCustomerId];
    const type = sp.get('type');
    const dateFrom = sp.get('dateFrom');
    const dateTo = sp.get('dateTo');
    if (type) { where.push('l.type = ?'); params.push(type); }
    if (dateFrom) { where.push('l.created_at >= ?'); params.push(dateFrom); }
    if (dateTo) { where.push('l.created_at <= ?'); params.push(`${dateTo}T23:59:59.999Z`); }
    const ledger = db.query(
      `SELECT l.id, l.entry_code, l.type, l.amount, l.balance_after, l.reference_type, l.reference_id, l.reason, l.created_at
       FROM ledger_entries l
       WHERE ${where.join(' AND ')}
       ORDER BY l.id DESC LIMIT 500`,
      params
    );
    // Prepaid charges are taken when SMS are reserved; the later "delivery_deduction" entry only settles that reservation.
    // Flag entries that did not move the balance so the portal can show them as settlements, not second charges.
    const chronological = db.query(
      'SELECT id, balance_after FROM ledger_entries WHERE customer_id = ? ORDER BY id ASC',
      [user.parentCustomerId]
    );
    const movedById = new Map();
    let prevBal = null;
    for (const e of chronological) {
      movedById.set(e.id, prevBal === null || Math.abs(Number(e.balance_after) - Number(prevBal)) > 0.00001);
      prevBal = e.balance_after;
    }
    for (const l of ledger) {
      l.affects_balance = movedById.has(l.id) ? movedById.get(l.id) : true;
      delete l.id;
    }

    if (sp.get('format') === 'csv') {
      const csv = toCsv(
        [
          { key: 'created_at', label: 'Date' },
          { key: 'entry_code', label: 'Entry ID' },
          { key: 'type', label: 'Type' },
          { key: 'amount', label: `Amount (${config.currency})` },
          { key: 'balance_after', label: 'Balance After' },
          { key: 'reference_id', label: 'Reference' },
          { key: 'reason', label: 'Description' }
        ],
        ledger
      );
      sendText(ctx.res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': 'attachment; filename="billing-ledger.csv"'
      });
      return;
    }

    const invoices = db.query('SELECT * FROM invoices WHERE customer_id = ? ORDER BY id DESC LIMIT 50', [user.parentCustomerId]);
    const payments = db.query(
      `SELECT payment_no, amount, method, reference, paid_at, applied_type, status, created_at
       FROM payments WHERE customer_id = ? ORDER BY id DESC LIMIT 50`,
      [user.parentCustomerId]
    );
    const monthStart = `${new Date().toISOString().slice(0, 7)}-01`;
    const { customerIds } = getScopeIds(db, user);
    const cPh = customerIds.map(() => '?').join(',');
    const spend = db.get(
      `SELECT COALESCE(SUM(billed_amount), 0) AS month_spend,
              COALESCE(SUM(CASE WHEN status = 'delivered' AND is_test = 0 THEN segments ELSE 0 END), 0) AS month_segments,
              COALESCE(SUM(reserved_amount), 0) AS reserved_now
       FROM sms_messages WHERE customer_id IN (${cPh}) AND created_at >= ?`,
      [...customerIds, monthStart]
    );
    const reserved = db.get(
      `SELECT COALESCE(SUM(reserved_amount), 0) AS amt FROM sms_messages WHERE customer_id IN (${cPh}) AND billing_state = 'reserved'`,
      customerIds
    );
    const outstanding = invoices
      .filter((i) => ['issued', 'part_paid'].includes(i.status))
      .reduce((s, i) => s + (Number(i.total) - Number(i.paid_amount)), 0);

    sendJson(ctx.res, 200, {
      account,
      config,
      summary: {
        monthSpend: round2(spend.month_spend),
        monthSegments: Number(spend.month_segments || 0),
        reserved: round2(reserved.amt),
        outstandingInvoices: round2(outstanding)
      },
      ledger,
      invoices,
      payments
    });
  });

  // ---------------------------------------------------------------------------
  // Usage reports & KPIs (live traffic; test SMS are reported separately and never billed)
  // ---------------------------------------------------------------------------
  router.get('/api/portal/reports', async (ctx) => {
    const user = requirePortalPerm(ctx, 'reports');
    const sp = ctx.url.searchParams;
    const { customerIds } = getScopeIds(db, user);
    const cPh = customerIds.map(() => '?').join(',');
    const to = sp.get('dateTo') || new Date().toISOString().slice(0, 10);
    const from = sp.get('dateFrom') || new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
    const range = [`${from}T00:00:00.000Z`, `${to}T23:59:59.999Z`];
    const base = `customer_id IN (${cPh}) AND created_at >= ? AND created_at <= ?`;
    const baseParams = [...customerIds, ...range];

    const kpis = computeKpis(db, base, baseParams);

    const rows = db.query(
      `SELECT substr(created_at, 1, 10) AS day,
              SUM(CASE WHEN is_test = 0 THEN 1 ELSE 0 END) AS submitted,
              SUM(CASE WHEN is_test = 0 AND status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
              SUM(CASE WHEN is_test = 0 AND status IN ('failed','rejected') THEN 1 ELSE 0 END) AS failed,
              SUM(CASE WHEN is_test = 0 AND status IN ('accepted','queued','submitted','unknown') THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN is_test = 0 AND status = 'delivered' THEN segments ELSE 0 END) AS billable_segments,
              ROUND(COALESCE(SUM(billed_amount), 0), 2) AS cost,
              SUM(CASE WHEN is_test = 1 THEN 1 ELSE 0 END) AS test_messages
       FROM sms_messages
       WHERE ${base}
       GROUP BY day ORDER BY day DESC`,
      baseParams
    );
    for (const r of rows) r.delivery_rate = r.submitted ? round1((r.delivered / r.submitted) * 100) : 0;

    const byCategory = db.query(
      `SELECT category,
              COUNT(*) AS submitted,
              SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
              SUM(CASE WHEN status = 'delivered' THEN segments ELSE 0 END) AS segments,
              ROUND(COALESCE(SUM(billed_amount), 0), 2) AS cost
       FROM sms_messages WHERE ${base} AND is_test = 0
       GROUP BY category ORDER BY submitted DESC`,
      baseParams
    );
    const bySender = db.query(
      `SELECT s.value AS sender_id,
              COUNT(*) AS submitted,
              SUM(CASE WHEN m.status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
              ROUND(COALESCE(SUM(m.billed_amount), 0), 2) AS cost
       FROM sms_messages m LEFT JOIN sender_ids s ON s.id = m.sender_id_id
       WHERE m.customer_id IN (${cPh}) AND m.created_at >= ? AND m.created_at <= ? AND m.is_test = 0
       GROUP BY s.value ORDER BY submitted DESC`,
      baseParams
    );

    if (sp.get('format') === 'csv') {
      const csv = toCsv(
        [
          { key: 'day', label: 'Day' },
          { key: 'submitted', label: 'Submitted' },
          { key: 'delivered', label: 'Delivered' },
          { key: 'failed', label: 'Failed' },
          { key: 'pending', label: 'Pending' },
          { key: 'delivery_rate', label: 'Delivery Rate %' },
          { key: 'billable_segments', label: 'Billable Segments' },
          { key: 'cost', label: 'Cost' },
          { key: 'test_messages', label: 'Test SMS (not billed)' }
        ],
        rows
      );
      sendText(ctx.res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': `attachment; filename="usage-${from}-to-${to}.csv"`
      });
      return;
    }

    sendJson(ctx.res, 200, { from, to, currency: buildPortalConfig(db, user).currency, kpis, rows, byCategory, bySender });
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const PORTAL_APP_TYPE = 'Portal Console';

function round2(n) { return Math.round(Number(n || 0) * 100) / 100; }
function round1(n) { return Math.round(Number(n || 0) * 10) / 10; }

function computeKpis(db, baseWhere, baseParams) {
  const k = db.get(
    `SELECT SUM(CASE WHEN is_test = 0 THEN 1 ELSE 0 END) AS submitted,
            SUM(CASE WHEN is_test = 0 AND status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
            SUM(CASE WHEN is_test = 0 AND status IN ('failed','rejected') THEN 1 ELSE 0 END) AS failed,
            SUM(CASE WHEN is_test = 0 AND status IN ('accepted','queued','submitted','unknown') THEN 1 ELSE 0 END) AS pending,
            SUM(CASE WHEN is_test = 0 AND status = 'delivered' THEN segments ELSE 0 END) AS segments,
            COALESCE(SUM(billed_amount), 0) AS cost,
            SUM(CASE WHEN is_test = 1 THEN 1 ELSE 0 END) AS test_messages
     FROM sms_messages WHERE ${baseWhere}`,
    baseParams
  ) || {};
  const submitted = Number(k.submitted || 0);
  const delivered = Number(k.delivered || 0);
  return {
    submitted,
    delivered,
    failed: Number(k.failed || 0),
    pending: Number(k.pending || 0),
    segments: Number(k.segments || 0),
    cost: round2(k.cost),
    testMessages: Number(k.test_messages || 0),
    deliveryRate: submitted ? round1((delivered / submitted) * 100) : 0,
    avgCostPerDelivered: delivered ? Math.round((Number(k.cost || 0) / delivered) * 10000) / 10000 : 0
  };
}

function buildPortalConfig(db, user) {
  const account = db.get('SELECT * FROM billing_accounts WHERE customer_id = ?', [user.parentCustomerId]);
  const customer = db.get('SELECT id, reference, name, status, billing_type, can_create_api FROM customers WHERE id = ?', [user.customerId]);
  const currencyTax = getSetting(db, 'currency_tax');
  const msgSettings = getSetting(db, 'message');
  const testCfg = getTestModeConfig(db);
  const testSummary = getTestSummary(db, user.parentCustomerId);
  const rate = getEffectiveRate(db, user.parentCustomerId);
  const pricingRow = db.get(
    `SELECT rate_per_segment, effective_from FROM customer_pricing
     WHERE customer_id = ? AND status = 'active' ORDER BY effective_from DESC, id DESC LIMIT 1`,
    [user.parentCustomerId]
  );
  const type = account ? account.type : customer.billing_type;
  const available = account
    ? (type === 'prepaid' ? account.balance : Math.max(0, account.credit_limit - account.unbilled_amount))
    : 0;

  let liveKeyBlockedReason = '';
  if (customer.status !== 'active') liveKeyBlockedReason = `Your account is ${customer.status}. Contact your account manager to activate it.`;
  else if (testCfg.requireTestBeforeLive && testSummary.delivered < 1) {
    liveKeyBlockedReason = 'Send and receive at least one test SMS before going live.';
  }

  return {
    customer: { id: customer.id, reference: customer.reference, name: customer.name, status: customer.status },
    billingType: type,
    currency: (account && account.currency) || currencyTax.currency || 'ETB',
    taxLabel: currencyTax.taxLabel || 'VAT',
    taxRate: Number(currencyTax.taxRate || 0),
    ratePerSegment: rate,
    rateEffectiveFrom: pricingRow ? pricingRow.effective_from : null,
    account: account
      ? {
          type: account.type,
          currency: account.currency,
          balance: round2(account.balance),
          creditLimit: round2(account.credit_limit),
          unbilledAmount: round2(account.unbilled_amount),
          lowBalanceThreshold: round2(account.low_balance_threshold),
          cycleDay: account.cycle_day,
          status: account.status,
          available: round2(available),
          lowBalance: type === 'prepaid' && account.balance <= account.low_balance_threshold
        }
      : null,
    categories: Array.isArray(msgSettings.categories) && msgSettings.categories.length ? msgSettings.categories : ['Transactional'],
    maxRecipientsPerRequest: Number(msgSettings.maxRecipientsPerRequest || 1000),
    testMode: {
      enabled: testCfg.enabled,
      label: testCfg.label,
      labelPosition: testCfg.labelPosition,
      maskChar: testCfg.maskChar,
      maskStyle: testCfg.maskStyle,
      maskNumbers: testCfg.maskNumbers,
      maskCurrency: testCfg.maskCurrency,
      deliveryMode: testCfg.deliveryMode,
      maxRecipientsPerRequest: testCfg.maxRecipientsPerRequest,
      dailyLimitPerCustomer: testCfg.dailyLimitPerCustomer,
      requireTestBeforeLive: testCfg.requireTestBeforeLive
    },
    testSummary,
    canCreateApi: Boolean(customer.can_create_api),
    liveKeyEligible: !liveKeyBlockedReason,
    liveKeyBlockedReason
  };
}

function resolveEnvironment(body) {
  if (body.environment === 'live' || body.environment === 'test') return body.environment;
  if (body.testFlag !== undefined) return body.testFlag ? 'test' : 'live';
  return 'test';
}

function assertLiveKeyAllowed(db, user, environment, action = 'generating a live API key') {
  if (environment !== 'live') return;
  const cfg = buildPortalConfig(db, user);
  if (!cfg.liveKeyEligible) {
    throw new HttpError(403, `${cfg.liveKeyBlockedReason} (required before ${action})`, 'LIVE_NOT_ALLOWED_YET');
  }
}

function loadScopedApp(db, user, appId) {
  const { customerIds } = getScopeIds(db, user);
  const app = db.get('SELECT * FROM applications WHERE id = ?', [appId]);
  if (!app || !customerIds.includes(app.customer_id) || app.type === PORTAL_APP_TYPE) {
    throw new HttpError(404, 'Application not found in your portal scope');
  }
  return app;
}

function syncAllowedSenders(db, appId, companyIds) {
  if (!companyIds.length) return;
  const ph = companyIds.map(() => '?').join(',');
  const activeSenders = db.query(`SELECT id FROM sender_ids WHERE company_id IN (${ph}) AND status = 'active'`, companyIds);
  for (const s of activeSenders) {
    db.run('INSERT OR REPLACE INTO application_sender_ids (application_id, sender_id_id, allowed) VALUES (?, ?, 1)', [appId, s.id]);
  }
}

/**
 * The portal web console (Test SMS and Send SMS pages) sends through an internal application with no API keys,
 * so customers can test before any API key exists. It is hidden from the API Keys page.
 */
function ensurePortalApplication(db, user) {
  const { companyIds } = getScopeIds(db, user);
  let app = db.get('SELECT id FROM applications WHERE customer_id = ? AND type = ?', [user.customerId, PORTAL_APP_TYPE]);
  if (!app) {
    const now = new Date().toISOString();
    const res = db.run(
      `INSERT INTO applications (customer_id, company_id, name, type, description, status, daily_limit, rate_limit_per_min, default_category, created_at, updated_at)
       VALUES (?, NULL, 'Company Portal (web console)', ?, 'Internal application used by the Company Portal for web sends', 'active', 0, 0, 'Transactional', ?, ?)`,
      [user.customerId, PORTAL_APP_TYPE, now, now]
    );
    app = { id: Number(res.lastInsertRowid) };
  }
  syncAllowedSenders(db, app.id, companyIds);
  return app.id;
}

module.exports = { registerPortalRoutes, loadPortalSession, buildPortalConfig, PORTAL_APP_TYPE };
