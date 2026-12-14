const fs = require('fs');
const path = require('path');
const { generateApiCredentials, toCsv } = require('../utils/crypto');
const { analyzeMessage } = require('../utils/segmentation');
const { recordAudit, queryAuditLogs } = require('../services/audit');
const { getAllSettings, updateSetting } = require('../services/settings');
const { DEFAULT_SETTINGS } = require('../db/seed');
const { buildTestMessage, getTestModeConfig, normalizeTestConfig } = require('../services/testMode');
const { submitBulkSms, resolveCategory } = require('../services/sms');
const { requirePermission } = require('../middleware/auth');
const { HttpError, readJsonBody, sendJson, sendText } = require('../http/router');

function registerSmsAndConfigRoutes(router, { db, config }) {
  // --- Applications & API Credentials ---
  router.get('/api/applications', async (ctx) => {
    requirePermission(ctx, 'application:read');
    const sp = ctx.url.searchParams;
    const customerId = sp.get('customerId');
    const companyId = sp.get('companyId');
    const status = sp.get('status');
    const type = sp.get('type');
    const category = sp.get('category');
    const mode = sp.get('mode');
    const search = String(sp.get('search') || '').trim().toLowerCase();

    const where = [];
    const params = [];
    if (customerId) {
      where.push('(a.customer_id = ? OR cu.parent_customer_id = ?)');
      params.push(Number(customerId), Number(customerId));
    }
    if (companyId) { where.push('a.company_id = ?'); params.push(Number(companyId)); }
    if (status) { where.push('a.status = ?'); params.push(status); }
    if (type) { where.push('a.type = ?'); params.push(type); }
    if (category) { where.push('a.default_category = ?'); params.push(category); }
    if (mode === 'sandbox') {
      where.push("EXISTS (SELECT 1 FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' AND c.test_flag = 1)");
    } else if (mode === 'live') {
      where.push("EXISTS (SELECT 1 FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' AND c.test_flag = 0)");
    }
    if (search) {
      where.push('(LOWER(a.name) LIKE ? OR LOWER(cu.name) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const applications = db.query(
      `SELECT a.*, cu.name AS customer_name, COALESCE(pc.name, cu.name) AS parent_company_name, co.name AS company_name,
              (SELECT COUNT(*) FROM application_sender_ids asi WHERE asi.application_id = a.id AND asi.allowed = 1) AS sender_ids_count,
              (SELECT c.api_key FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS active_api_key,
              (SELECT c.last4 FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS active_key_last4,
              (SELECT c.test_flag FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' ORDER BY c.id DESC LIMIT 1) AS test_flag,
              (SELECT c.api_key FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' AND c.test_flag = 1 ORDER BY c.id DESC LIMIT 1) AS test_api_key,
              (SELECT c.api_key FROM credentials c WHERE c.application_id = a.id AND c.status = 'active' AND c.test_flag = 0 ORDER BY c.id DESC LIMIT 1) AS live_api_key
       FROM applications a
       JOIN customers cu ON cu.id = a.customer_id
       LEFT JOIN customers pc ON pc.id = cu.parent_customer_id
       LEFT JOIN companies co ON co.id = a.company_id
       ${clause}
       ORDER BY a.id DESC`,
      params
    );
    sendJson(ctx.res, 200, { applications });
  });

  router.post('/api/applications', async (ctx) => {
    const actor = requirePermission(ctx, 'application:write');
    const body = await readJsonBody(ctx.req);

    const customerId = Number(body.customerId);
    const companyId = body.companyId ? Number(body.companyId) : null;
    const name = String(body.name || '').trim();
    if (!customerId || !name) {
      throw new HttpError(400, 'Customer and application name are required');
    }

    if (companyId) {
      const comp = db.get('SELECT id, customer_id FROM companies WHERE id = ?', [companyId]);
      if (!comp || comp.customer_id !== customerId) {
        throw new HttpError(400, 'Selected company does not belong to the customer');
      }
    }

    const now = new Date().toISOString();
    let createdCreds = null;
    const app = db.transaction(() => {
      const status = body.activateNow ? 'active' : 'draft';
      const res = db.run(
        `INSERT INTO applications (customer_id, company_id, name, type, description, status, daily_limit, rate_limit_per_min, default_category, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          customerId,
          companyId,
          name,
          body.type || 'Notification',
          body.description || '',
          status,
          Number(body.dailyLimit || 0),
          Number(body.rateLimitPerMin || 0),
          resolveCategory(db, body.defaultCategory, 'Transactional'),
          now,
          now
        ]
      );
      const appId = Number(res.lastInsertRowid);

      const senderIds = Array.isArray(body.allowedSenderIds) ? body.allowedSenderIds : [];
      for (const sid of senderIds) {
        db.run('INSERT OR REPLACE INTO application_sender_ids (application_id, sender_id_id, allowed) VALUES (?, ?, 1)', [
          appId,
          Number(sid)
        ]);
      }

      if (status === 'active') {
        const creds = generateApiCredentials(Boolean(body.testFlag));
        db.run(
          `INSERT INTO credentials (application_id, api_key, secret_hash, last4, status, test_flag, generated_at, generated_by)
           VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
          [appId, creds.apiKey, creds.secretHash, creds.last4, body.testFlag ? 1 : 0, now, actor.id]
        );
        createdCreds = { apiKey: creds.apiKey, apiSecret: creds.apiSecret, last4: creds.last4, testFlag: Boolean(body.testFlag) };
      }

      const created = db.get('SELECT * FROM applications WHERE id = ?', [appId]);
      recordAudit(db, {
        actorId: actor.id,
        actorUsername: actor.username,
        entityType: 'application',
        entityId: appId,
        action: 'create',
        after: created
      });
      return created;
    });

    sendJson(ctx.res, 201, { application: app, credentials: createdCreds });
  });

  router.get('/api/applications/:id', async (ctx) => {
    requirePermission(ctx, 'application:read');
    const id = Number(ctx.params.id);
    const application = db.get(
      `SELECT a.*, cu.name AS customer_name, co.name AS company_name
       FROM applications a
       JOIN customers cu ON cu.id = a.customer_id
       LEFT JOIN companies co ON co.id = a.company_id
       WHERE a.id = ?`,
      [id]
    );
    if (!application) throw new HttpError(404, 'Application not found');

    const credentials = db.query(
      'SELECT id, application_id, api_key, last4, status, test_flag, generated_at, revoked_at FROM credentials WHERE application_id = ? ORDER BY id DESC',
      [id]
    );
    const availableSenders = db.query(
      `SELECT s.*, co.name AS company_name,
              COALESCE((SELECT asi.allowed FROM application_sender_ids asi WHERE asi.application_id = ? AND asi.sender_id_id = s.id), 0) AS allowed
       FROM sender_ids s
       JOIN companies co ON co.id = s.company_id
       WHERE co.customer_id = ?
       ORDER BY s.value ASC`,
      [id, application.customer_id]
    );
    const activity = db.query('SELECT * FROM api_activity WHERE application_id = ? ORDER BY id DESC LIMIT 50', [id]);

    sendJson(ctx.res, 200, { application, credentials, availableSenders, activity });
  });

  router.post('/api/applications/:id/activate', async (ctx) => {
    const actor = requirePermission(ctx, 'application:activate');
    const id = Number(ctx.params.id);
    const app = db.get('SELECT * FROM applications WHERE id = ?', [id]);
    if (!app) throw new HttpError(404, 'Application not found');

    const allowedCount = db.get(
      'SELECT COUNT(*) AS cnt FROM application_sender_ids WHERE application_id = ? AND allowed = 1',
      [id]
    ).cnt;
    if (allowedCount === 0) {
      throw new HttpError(400, 'At least one allowed Sender ID is required before activation');
    }

    const body = await readJsonBody(ctx.req);
    const now = new Date().toISOString();
    let issuedCreds = null;

    db.transaction(() => {
      db.run("UPDATE applications SET status = 'active', updated_at = ? WHERE id = ?", [now, id]);
      const existingCred = db.get("SELECT id FROM credentials WHERE application_id = ? AND status = 'active'", [id]);
      if (!existingCred) {
        const creds = generateApiCredentials(Boolean(body.testFlag));
        db.run(
          `INSERT INTO credentials (application_id, api_key, secret_hash, last4, status, test_flag, generated_at, generated_by)
           VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
          [id, creds.apiKey, creds.secretHash, creds.last4, body.testFlag ? 1 : 0, now, actor.id]
        );
        issuedCreds = { apiKey: creds.apiKey, apiSecret: creds.apiSecret, last4: creds.last4, testFlag: Boolean(body.testFlag) };
      }
    });

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'application',
      entityId: id,
      action: 'activate'
    });

    sendJson(ctx.res, 200, { application: db.get('SELECT * FROM applications WHERE id = ?', [id]), credentials: issuedCreds });
  });

  router.post('/api/applications/:id/credentials/regenerate', async (ctx) => {
    const actor = requirePermission(ctx, 'application:credentials');
    const id = Number(ctx.params.id);
    const app = db.get('SELECT * FROM applications WHERE id = ?', [id]);
    if (!app) throw new HttpError(404, 'Application not found');

    const body = await readJsonBody(ctx.req);
    const now = new Date().toISOString();
    const creds = generateApiCredentials(Boolean(body.testFlag));

    db.transaction(() => {
      // Test and live keys are independent: regenerating one environment never revokes the other.
      db.run("UPDATE credentials SET status = 'revoked', revoked_at = ? WHERE application_id = ? AND status = 'active' AND test_flag = ?", [now, id, body.testFlag ? 1 : 0]);
      db.run(
        `INSERT INTO credentials (application_id, api_key, secret_hash, last4, status, test_flag, generated_at, generated_by)
         VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
        [id, creds.apiKey, creds.secretHash, creds.last4, body.testFlag ? 1 : 0, now, actor.id]
      );
    });

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'application',
      entityId: id,
      action: 'regenerate_credentials',
      after: { environment: body.testFlag ? 'test' : 'live' }
    });

    sendJson(ctx.res, 200, {
      credentials: { apiKey: creds.apiKey, apiSecret: creds.apiSecret, last4: creds.last4, testFlag: Boolean(body.testFlag) }
    });
  });

  router.put('/api/applications/:id/sender-ids', async (ctx) => {
    const actor = requirePermission(ctx, 'application:write');
    const id = Number(ctx.params.id);
    const body = await readJsonBody(ctx.req);
    const allowedIds = Array.isArray(body.senderIdIds) ? body.senderIdIds.map(Number) : [];

    db.transaction(() => {
      db.run('DELETE FROM application_sender_ids WHERE application_id = ?', [id]);
      for (const sid of allowedIds) {
        db.run('INSERT INTO application_sender_ids (application_id, sender_id_id, allowed) VALUES (?, ?, 1)', [id, sid]);
      }
    });

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'application',
      entityId: id,
      action: 'update_sender_permissions',
      after: { allowedIds }
    });
    sendJson(ctx.res, 200, { allowedIds });
  });

  // --- SMPP Routes & SMS Configuration ---
  router.get('/api/smpp-routes', async (ctx) => {
    requirePermission(ctx, 'settings:read');
    sendJson(ctx.res, 200, { routes: ctx.smppPool.getStatus() });
  });

  router.post('/api/smpp-routes', async (ctx) => {
    const actor = requirePermission(ctx, 'settings:integration');
    const body = await readJsonBody(ctx.req);
    const name = String(body.name || '').trim();
    const host = String(body.host || '').trim();
    const port = Number(body.port || 2775);
    if (!name || !host) throw new HttpError(400, 'Route name and SMPP host are required');

    const now = new Date().toISOString();
    const res = db.run(
      `INSERT INTO smpp_routes (name, host, port, system_id, password, bind_type, throughput, allow_alphanumeric, enabled, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'disconnected', ?, ?)`,
      [
        name,
        host,
        port,
        body.systemId || '',
        body.password || '',
        body.bindType === 'transmitter' ? 'transmitter' : 'transceiver',
        Number(body.throughput || 50),
        body.allowAlphanumeric === false ? 0 : 1,
        body.enabled === false ? 0 : 1,
        now,
        now
      ]
    );

    const route = db.get('SELECT * FROM smpp_routes WHERE id = ?', [Number(res.lastInsertRowid)]);
    ctx.smppPool.syncRoutes();
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'smpp_route',
      entityId: route.id,
      action: 'create',
      after: { ...route, password: '***' }
    });
    sendJson(ctx.res, 201, { route });
  });

  router.put('/api/smpp-routes/:id', async (ctx) => {
    const actor = requirePermission(ctx, 'settings:integration');
    const id = Number(ctx.params.id);
    const existing = db.get('SELECT * FROM smpp_routes WHERE id = ?', [id]);
    if (!existing) throw new HttpError(404, 'SMPP route not found');

    const body = await readJsonBody(ctx.req);
    const now = new Date().toISOString();
    db.run(
      `UPDATE smpp_routes
       SET name = ?, host = ?, port = ?, system_id = ?, password = ?, bind_type = ?, throughput = ?, allow_alphanumeric = ?, enabled = ?, updated_at = ?
       WHERE id = ?`,
      [
        body.name ?? existing.name,
        body.host ?? existing.host,
        Number(body.port ?? existing.port),
        body.systemId ?? existing.system_id,
        body.password !== undefined && body.password !== '' ? body.password : existing.password,
        body.bindType ?? existing.bind_type,
        Number(body.throughput ?? existing.throughput),
        body.allowAlphanumeric !== undefined ? (body.allowAlphanumeric ? 1 : 0) : existing.allow_alphanumeric,
        body.enabled !== undefined ? (body.enabled ? 1 : 0) : existing.enabled,
        now,
        id
      ]
    );
    ctx.smppPool.syncRoutes();
    const updated = db.get('SELECT * FROM smpp_routes WHERE id = ?', [id]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'smpp_route',
      entityId: id,
      action: 'update',
      after: { ...updated, password: '***' }
    });
    sendJson(ctx.res, 200, { route: updated });
  });

  router.delete('/api/smpp-routes/:id', async (ctx) => {
    const actor = requirePermission(ctx, 'settings:integration');
    const id = Number(ctx.params.id);
    ctx.smppPool.disconnectRoute(id);
    db.run('DELETE FROM smpp_routes WHERE id = ?', [id]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'smpp_route',
      entityId: id,
      action: 'delete'
    });
    sendJson(ctx.res, 200, { success: true });
  });

  // --- Settings & Audit Log ---
  router.get('/api/settings', async (ctx) => {
    requirePermission(ctx, 'settings:read');
    sendJson(ctx.res, 200, { settings: getAllSettings(db) });
  });

  router.put('/api/settings/:key', async (ctx) => {
    const key = ctx.params.key;
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, key)) {
      throw new HttpError(404, `Unknown settings group "${key}"`, 'UNKNOWN_SETTING');
    }
    let perm = 'settings:message';
    if (['pricing', 'billing', 'currency_tax'].includes(key)) perm = 'settings:pricing';
    else if (key === 'test_mode') perm = 'settings:message';
    else if (key === 'integrations') perm = 'settings:integration';
    else if (key === 'users_auth') perm = 'settings:user_auth';
    const actor = requirePermission(ctx, perm);
    const body = await readJsonBody(ctx.req);
    const updated = updateSetting(db, key, body.value || body, actor, body.reason || '');
    sendJson(ctx.res, 200, { key, value: updated });
  });

  // Live preview of how a message looks in test mode with the current (or proposed) test settings.
  router.post('/api/test-mode/preview', async (ctx) => {
    requirePermission(ctx, 'settings:read');
    const body = await readJsonBody(ctx.req);
    const cfg = { ...getTestModeConfig(db), ...(body.config || {}) };
    const built = buildTestMessage(String(body.text || ''), normalizeTestConfig(cfg));
    sendJson(ctx.res, 200, { preview: built.text, maskedCount: built.maskedCount, segments: analyzeMessage(built.text) });
  });

  router.get('/api/audit-log', async (ctx) => {
    requirePermission(ctx, 'audit:read');
    const sp = ctx.url.searchParams;
    const result = queryAuditLogs(db, {
      entityType: sp.get('entityType') || '',
      entityId: sp.get('entityId') || '',
      actorId: sp.get('actorId') || '',
      action: sp.get('action') || '',
      search: sp.get('search') || '',
      from: sp.get('dateFrom') || '',
      to: sp.get('dateTo') || '',
      limit: sp.get('limit') || 200
    });
    sendJson(ctx.res, 200, result);
  });

  // --- Customer-facing Bulk SMS API v1 ---
  router.post('/v1/sms/bulk', async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const apiKey = body.apiKey || ctx.req.headers['x-api-key'];
    const apiSecret = body.apiSecret || ctx.req.headers['x-api-secret'];
    const result = await submitBulkSms(db, ctx.smppPool, {
      apiKey,
      apiSecret,
      senderId: body.senderId,
      recipients: body.recipients,
      text: body.text,
      category: body.category,
      externalRef: body.externalRef || ''
    });
    sendJson(ctx.res, 200, result);
  });

  router.get('/v1/sms/:id/status', async (ctx) => {
    const msg = db.get(
      `SELECT m.message_id, m.recipient, m.status, m.segments, m.encoding, m.category, m.error_code, m.error_text,
              m.submitted_at, m.delivered_at, m.created_at, s.value AS sender_id
       FROM sms_messages m
       LEFT JOIN sender_ids s ON s.id = m.sender_id_id
       WHERE m.message_id = ?`,
      [ctx.params.id]
    );
    if (!msg) throw new HttpError(404, 'Message not found');
    sendJson(ctx.res, 200, { message: msg });
  });

  // --- Admin Internal SMS Test Send & Message Logs ---
  router.post('/api/sms/send', async (ctx) => {
    requirePermission(ctx, 'sms:read');
    const body = await readJsonBody(ctx.req);
    const result = await submitBulkSms(db, ctx.smppPool, {
      applicationId: body.applicationId,
      senderId: body.senderId,
      recipients: body.recipients,
      text: body.text,
      category: body.category,
      simulateSandbox: Boolean(body.simulateSandbox),
      testMode: Boolean(body.testMode)
    });
    sendJson(ctx.res, 200, result);
  });

  router.post('/api/sms/preview-segments', async (ctx) => {
    const body = await readJsonBody(ctx.req);
    sendJson(ctx.res, 200, analyzeMessage(body.text || ''));
  });

  router.get('/api/sms/messages', async (ctx) => {
    requirePermission(ctx, 'sms:read');
    const sp = ctx.url.searchParams;
    const status = sp.get('status');
    const customerId = sp.get('customerId');
    const senderId = sp.get('senderId');
    const applicationId = sp.get('applicationId');
    const category = sp.get('category');
    const encoding = sp.get('encoding');
    const billingState = sp.get('billingState');
    const dateFrom = String(sp.get('dateFrom') || '').trim();
    const dateTo = String(sp.get('dateTo') || '').trim();
    const search = String(sp.get('search') || '').trim().toLowerCase();

    const where = [];
    const params = [];
    if (status) { where.push('m.status = ?'); params.push(status); }
    if (customerId) {
      where.push('(m.customer_id = ? OR c.parent_customer_id = ?)');
      params.push(Number(customerId), Number(customerId));
    }
    if (senderId) { where.push('m.sender_id_id = ?'); params.push(Number(senderId)); }
    if (applicationId) { where.push('m.application_id = ?'); params.push(Number(applicationId)); }
    if (category) { where.push('m.category = ?'); params.push(category); }
    if (encoding) { where.push('m.encoding = ?'); params.push(encoding); }
    if (billingState) { where.push('m.billing_state = ?'); params.push(billingState); }
    if (dateFrom) { where.push('m.created_at >= ?'); params.push(dateFrom); }
    if (dateTo) { where.push('m.created_at <= ?'); params.push(dateTo + 'T23:59:59.999Z'); }
    if (search) {
      where.push('(LOWER(m.recipient) LIKE ? OR LOWER(m.message_id) LIKE ? OR LOWER(s.value) LIKE ? OR LOWER(c.name) LIKE ? OR LOWER(pc.name) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const messages = db.query(
      `SELECT m.*, b.bulk_code, c.name AS customer_name,
              COALESCE(pc.id, c.id) AS parent_company_id,
              COALESCE(pc.name, c.name) AS parent_company_name,
              co.name AS company_name,
              a.name AS application_name, s.value AS sender_value, s.type AS sender_type
       FROM sms_messages m
       LEFT JOIN bulk_requests b ON b.id = m.bulk_request_id
       LEFT JOIN customers c ON c.id = m.customer_id
       LEFT JOIN customers pc ON pc.id = c.parent_customer_id
       LEFT JOIN companies co ON co.id = m.company_id
       LEFT JOIN applications a ON a.id = m.application_id
       LEFT JOIN sender_ids s ON s.id = m.sender_id_id
       ${clause}
       ORDER BY m.id DESC LIMIT 300`,
      params
    );

    if (sp.get('format') === 'csv') {
      const csv = toCsv(
        [
          { key: 'message_id', label: 'Message ID' },
          { key: 'bulk_code', label: 'Bulk ID' },
          { key: 'parent_company_name', label: 'Parent Company' },
          { key: 'customer_name', label: 'Customer / Sub-Company' },
          { key: 'sender_value', label: 'Sender ID' },
          { key: 'recipient', label: 'Recipient' },
          { key: 'category', label: 'Category' },
          { key: 'segments', label: 'Segments' },
          { key: 'encoding', label: 'Encoding' },
          { key: 'status', label: 'Status' },
          { key: 'billing_state', label: 'Billing State' },
          { key: 'billed_amount', label: 'Charged' },
          { key: 'created_at', label: 'Created At' }
        ],
        messages
      );
      sendText(ctx.res, 200, csv, 'text/csv; charset=utf-8', {
        'Content-Disposition': 'attachment; filename="sms-messages.csv"'
      });
      return;
    }

    sendJson(ctx.res, 200, { messages });
  });

  router.get('/api/sms/messages/:id', async (ctx) => {
    requirePermission(ctx, 'sms:read');
    const id = Number(ctx.params.id);
    const message = db.get(
      `SELECT m.*, b.bulk_code, c.name AS customer_name,
              COALESCE(pc.name, c.name) AS parent_company_name,
              co.name AS company_name,
              a.name AS application_name, s.value AS sender_value, s.type AS sender_type
       FROM sms_messages m
       LEFT JOIN bulk_requests b ON b.id = m.bulk_request_id
       LEFT JOIN customers c ON c.id = m.customer_id
       LEFT JOIN customers pc ON pc.id = c.parent_customer_id
       LEFT JOIN companies co ON co.id = m.company_id
       LEFT JOIN applications a ON a.id = m.application_id
       LEFT JOIN sender_ids s ON s.id = m.sender_id_id
       WHERE m.id = ?`,
      [id]
    );
    if (!message) throw new HttpError(404, 'Message not found');
    const history = db.query('SELECT * FROM sms_status_history WHERE sms_message_id = ? ORDER BY id ASC', [id]);
    const dlrs = db.query('SELECT * FROM delivery_receipts WHERE sms_message_id = ? ORDER BY id ASC', [id]);
    sendJson(ctx.res, 200, { message, history, dlrs });
  });

  // --- Health & Legacy smpp-middleware routes ---
  for (const healthPath of ['/health', '/healthz']) {
    router.get(healthPath, async (ctx) => {
      const dbOk = Boolean(db.get('SELECT 1 AS ok'));
      sendJson(ctx.res, 200, {
        status: 'ok',
        db: dbOk ? 'ok' : 'error',
        smppRoutes: ctx.smppPool.getStatus()
      });
    });
  }

  router.get('/playground', async (ctx) => {
    const htmlPath = path.join(config.rootDir, 'index.html');
    const html = fs.readFileSync(htmlPath, 'utf8');
    sendText(ctx.res, 200, html, 'text/html; charset=utf-8');
  });

  const legacySendHandler = async (ctx) => {
    if (
      ctx.req.method === 'GET' &&
      ctx.url.pathname.replace(/\/+$/, '') === '/sms' &&
      !ctx.url.searchParams.has('destinationAddr') &&
      !ctx.url.searchParams.has('shortMessage') &&
      !ctx.url.searchParams.has('apiKey') &&
      String(ctx.req.headers.accept || '').includes('text/html')
    ) {
      const spaPath = path.join(config.frontendDir, 'index.html');
      sendText(ctx.res, 200, fs.readFileSync(spaPath, 'utf8'), 'text/html; charset=utf-8');
      return;
    }

    let payload;
    if (ctx.req.method === 'GET') {
      payload = {
        destinationAddr: ctx.url.searchParams.get('destinationAddr') || undefined,
        shortMessage: ctx.url.searchParams.get('shortMessage') || undefined,
        sourceAddr: ctx.url.searchParams.get('sourceAddr') || undefined,
        host: ctx.url.searchParams.get('host') || undefined,
        port: ctx.url.searchParams.get('port') || undefined,
        systemId: ctx.url.searchParams.get('systemId') || undefined,
        password: ctx.url.searchParams.get('password') || undefined
      };
    } else {
      payload = await readJsonBody(ctx.req);
    }

    // If API credentials are provided, route through the new authenticated bulk pipeline
    if (payload.apiKey && payload.apiSecret) {
      const result = await submitBulkSms(db, ctx.smppPool, {
        apiKey: payload.apiKey,
        apiSecret: payload.apiSecret,
        senderId: payload.senderId || payload.sourceAddr,
        recipients: payload.recipients || [payload.destinationAddr],
        text: payload.text || payload.shortMessage,
        category: payload.category
      });
      sendJson(ctx.res, 200, result);
      return;
    }

    // Back-compat ad-hoc SMPP send
    if (payload.host || payload.systemId || !ctx.smppPool.getBoundEntry()) {
      const result = await ctx.smppPool.sendAdhoc(payload);
      sendJson(ctx.res, 200, result);
      return;
    }

    const result = await ctx.smppPool.submitViaPool({
      sourceAddr: payload.sourceAddr || config.smppDefaults.sourceAddr,
      destinationAddr: payload.destinationAddr,
      shortMessage: payload.shortMessage,
      sandbox: false
    });
    sendJson(ctx.res, 200, result);
  };

  for (const route of ['/send-sms', '/sendSMS', '/sms', '/api/send-sms', '/api/sendSMS', '/api/sms', '/api/send']) {
    router.get(route, legacySendHandler);
    router.post(route, legacySendHandler);
  }
}

module.exports = { registerSmsAndConfigRoutes };
