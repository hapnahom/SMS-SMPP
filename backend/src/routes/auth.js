const { hashPassword, verifyPassword, generateSessionToken } = require('../utils/crypto');
const { recordAudit } = require('../services/audit');
const { getSetting } = require('../services/settings');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { HttpError, readJsonBody, sendJson } = require('../http/router');

function registerAuthRoutes(router, { db, config }) {
  router.post('/api/auth/login', async (ctx) => {
    const body = await readJsonBody(ctx.req);
    const username = String(body.username || '').trim();
    const password = String(body.password || '');

    if (!username || !password) {
      throw new HttpError(400, 'Username and password are required', 'MISSING_CREDENTIALS');
    }

    const user = db.get(
      `SELECT u.*, r.slug AS role_slug, r.name AS role_name
       FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.username = ? OR u.email = ?`,
      [username, username]
    );

    if (!user) {
      throw new HttpError(401, 'Invalid username or password', 'INVALID_LOGIN');
    }
    if (user.status !== 'active') {
      throw new HttpError(403, 'Account is disabled', 'ACCOUNT_DISABLED');
    }

    const authSettings = getSetting(db, 'users_auth');
    const maxAttempts = Number(authSettings.loginLockoutAttempts || 5);
    if (user.locked_until && Date.parse(user.locked_until) > Date.now()) {
      throw new HttpError(423, 'Account temporarily locked due to failed attempts', 'ACCOUNT_LOCKED');
    }

    if (!verifyPassword(password, user.password_hash)) {
      const attempts = (user.failed_attempts || 0) + 1;
      const lockedUntil = attempts >= maxAttempts ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      db.run('UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?', [attempts, lockedUntil, user.id]);
      throw new HttpError(401, 'Invalid username or password', 'INVALID_LOGIN');
    }

    const now = new Date();
    const token = generateSessionToken();
    const expiresAt = new Date(now.getTime() + 12 * 60 * 60 * 1000).toISOString();

    db.run('UPDATE users SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?', [
      now.toISOString(),
      user.id
    ]);
    db.run(
      'INSERT INTO sessions (token, user_id, expires_at, last_active_at, created_at) VALUES (?, ?, ?, ?, ?)',
      [token, user.id, expiresAt, now.toISOString(), now.toISOString()]
    );

    recordAudit(db, {
      actorId: user.id,
      actorUsername: user.username,
      entityType: 'user',
      entityId: user.id,
      action: 'login'
    });

    const permsRows = db.query(
      'SELECT permission_key FROM role_permissions WHERE role_id = ? AND allowed = 1',
      [user.role_id]
    );

    sendJson(
      ctx.res,
      200,
      {
        token,
        user: {
          id: user.id,
          username: user.username,
          fullName: user.full_name,
          email: user.email,
          roleSlug: user.role_slug,
          roleName: user.role_name,
          permissions: permsRows.map((p) => p.permission_key)
        }
      },
      {
        'Set-Cookie': `${config.sessionCookieName}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax`
      }
    );
  });

  router.post('/api/auth/logout', async (ctx) => {
    if (ctx.user && ctx.user.token) {
      db.run('DELETE FROM sessions WHERE token = ?', [ctx.user.token]);
      recordAudit(db, {
        actorId: ctx.user.id,
        actorUsername: ctx.user.username,
        entityType: 'user',
        entityId: ctx.user.id,
        action: 'logout'
      });
    }
    sendJson(
      ctx.res,
      200,
      { success: true },
      {
        'Set-Cookie': `${config.sessionCookieName}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`
      }
    );
  });

  router.get('/api/auth/me', async (ctx) => {
    const user = requireAuth(ctx);
    sendJson(ctx.res, 200, { user });
  });

  router.get('/api/auth/profile', async (ctx) => {
    const user = requireAuth(ctx);
    const dbUser = db.get(
      `SELECT u.id, u.username, u.full_name, u.email, u.status, u.twofa_enabled, u.last_login_at, u.created_at, u.updated_at,
              r.slug AS role_slug, r.name AS role_name, r.description AS role_description
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
      [user.id]
    );
    const sessions = db.query(
      `SELECT substr(token, 1, 12) AS token_preview, (token = ?) AS is_current, last_active_at, expires_at, created_at
       FROM sessions WHERE user_id = ? ORDER BY last_active_at DESC`,
      [user.token, user.id]
    );
    const recentActivity = db.query(
      `SELECT * FROM audit_log WHERE actor_id = ? ORDER BY id DESC LIMIT 30`,
      [user.id]
    );
    sendJson(ctx.res, 200, { profile: dbUser, sessions, recentActivity });
  });

  router.put('/api/auth/profile', async (ctx) => {
    const user = requireAuth(ctx);
    const body = await readJsonBody(ctx.req);
    const fullName = String(body.fullName || '').trim();
    const email = String(body.email || '').trim();
    const twofaEnabled = body.twofaEnabled !== undefined ? Boolean(body.twofaEnabled) : user.twofaEnabled;

    if (!fullName || !email) {
      throw new HttpError(400, 'Full name and email are required');
    }
    const dupEmail = db.get('SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ?', [email, user.id]);
    if (dupEmail) {
      throw new HttpError(409, 'Email is already in use by another user');
    }

    const before = db.get('SELECT full_name, email, twofa_enabled FROM users WHERE id = ?', [user.id]);
    const now = new Date().toISOString();
    db.run('UPDATE users SET full_name = ?, email = ?, twofa_enabled = ?, updated_at = ? WHERE id = ?', [
      fullName,
      email,
      twofaEnabled ? 1 : 0,
      now,
      user.id
    ]);

    const updated = db.get(
      `SELECT u.id, u.username, u.full_name, u.email, u.status, u.twofa_enabled, u.last_login_at, u.created_at, u.updated_at,
              r.slug AS role_slug, r.name AS role_name
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
      [user.id]
    );

    recordAudit(db, {
      actorId: user.id,
      actorUsername: user.username,
      entityType: 'user',
      entityId: user.id,
      action: 'update_profile',
      before,
      after: { full_name: fullName, email, twofa_enabled: twofaEnabled }
    });

    sendJson(ctx.res, 200, { profile: updated });
  });

  router.post('/api/auth/change-password', async (ctx) => {
    const user = requireAuth(ctx);
    const body = await readJsonBody(ctx.req);
    const currentPassword = String(body.currentPassword || '');
    const newPassword = String(body.newPassword || '');

    if (!currentPassword || !newPassword) {
      throw new HttpError(400, 'Current password and new password are required');
    }

    const row = db.get('SELECT password_hash FROM users WHERE id = ?', [user.id]);
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      throw new HttpError(401, 'Current password is incorrect', 'INVALID_PASSWORD');
    }

    const authSettings = getSetting(db, 'users_auth');
    const minLen = Number(authSettings.minPasswordLength || 8);
    if (newPassword.length < minLen) {
      throw new HttpError(400, `New password must be at least ${minLen} characters`);
    }
    if (authSettings.requireComplexity) {
      if (!/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/\d/.test(newPassword)) {
        throw new HttpError(400, 'New password must include uppercase, lowercase, and a digit');
      }
    }

    const now = new Date().toISOString();
    db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', [
      hashPassword(newPassword),
      now,
      user.id
    ]);

    recordAudit(db, {
      actorId: user.id,
      actorUsername: user.username,
      entityType: 'user',
      entityId: user.id,
      action: 'change_password'
    });

    sendJson(ctx.res, 200, { success: true });
  });

  router.post('/api/auth/sessions/revoke-others', async (ctx) => {
    const user = requireAuth(ctx);
    const res = db.run('DELETE FROM sessions WHERE user_id = ? AND token != ?', [user.id, user.token]);
    recordAudit(db, {
      actorId: user.id,
      actorUsername: user.username,
      entityType: 'user',
      entityId: user.id,
      action: 'revoke_other_sessions',
      after: { revokedCount: res.changes }
    });
    sendJson(ctx.res, 200, { revokedCount: res.changes });
  });

  router.get('/api/overview', async (ctx) => {
    requirePermission(ctx, 'dashboard:view');
    const customersCount = db.get('SELECT COUNT(*) AS cnt FROM customers WHERE parent_customer_id IS NULL').cnt;
    const subCompaniesCount = db.get('SELECT COUNT(*) AS cnt FROM customers WHERE parent_customer_id IS NOT NULL').cnt;
    const activeCustomers = db.get("SELECT COUNT(*) AS cnt FROM customers WHERE status = 'active' AND parent_customer_id IS NULL").cnt;
    const companiesCount = db.get('SELECT COUNT(*) AS cnt FROM companies').cnt;
    const activeSenderIds = db.get("SELECT COUNT(*) AS cnt FROM sender_ids WHERE status = 'active'").cnt;
    const activeApps = db.get("SELECT COUNT(*) AS cnt FROM applications WHERE status = 'active'").cnt;
    const totalSms = db.get('SELECT COUNT(*) AS cnt FROM sms_messages').cnt;
    const deliveredSms = db.get("SELECT COUNT(*) AS cnt FROM sms_messages WHERE status = 'delivered'").cnt;
    const failedSms = db.get("SELECT COUNT(*) AS cnt FROM sms_messages WHERE status IN ('failed', 'rejected')").cnt;
    const unknownSms = db.get("SELECT COUNT(*) AS cnt FROM sms_messages WHERE status = 'unknown'").cnt;
    const deliveryRate = deliveredSms + failedSms > 0 ? Number(((deliveredSms / (deliveredSms + failedSms)) * 100).toFixed(1)) : 0;

    const topCompanies = db.query(
      `SELECT COALESCE(pc.id, c.id) AS company_id,
              COALESCE(pc.name, c.name) AS company_name,
              COALESCE(pc.reference, c.reference) AS reference,
              COUNT(m.id) AS total_sms,
              SUM(CASE WHEN m.status = 'delivered' THEN 1 ELSE 0 END) AS delivered_sms,
              SUM(CASE WHEN m.status IN ('failed', 'rejected') THEN 1 ELSE 0 END) AS failed_sms,
              COALESCE(SUM(CASE WHEN m.status = 'delivered' THEN m.segments ELSE 0 END), 0) AS billable_segments,
              COALESCE(SUM(CASE WHEN m.status = 'delivered' THEN m.billed_amount ELSE 0 END), 0) AS revenue
       FROM sms_messages m
       JOIN customers c ON c.id = m.customer_id
       LEFT JOIN customers pc ON pc.id = c.parent_customer_id
       GROUP BY COALESCE(pc.id, c.id)
       ORDER BY total_sms DESC
       LIMIT 8`
    );

    const recentApis = db.query(
      `SELECT a.id, a.name, a.type, a.status, a.created_at,
              COALESCE(pc.name, c.name) AS parent_company_name,
              c.name AS customer_name,
              (SELECT cr.api_key FROM credentials cr WHERE cr.application_id = a.id AND cr.status = 'active' ORDER BY cr.id DESC LIMIT 1) AS api_key,
              (SELECT cr.test_flag FROM credentials cr WHERE cr.application_id = a.id AND cr.status = 'active' ORDER BY cr.id DESC LIMIT 1) AS test_flag
       FROM applications a
       JOIN customers c ON c.id = a.customer_id
       LEFT JOIN customers pc ON pc.id = c.parent_customer_id
       ORDER BY a.id DESC LIMIT 8`
    );

    const lowBalanceCount = db.get(
      "SELECT COUNT(*) AS cnt FROM billing_accounts WHERE type = 'prepaid' AND balance <= low_balance_threshold"
    ).cnt;
    const pendingSenderIds = db.get("SELECT COUNT(*) AS cnt FROM sender_ids WHERE status IN ('submitted', 'under_review')").cnt;

    const recentSms = db.query(
      `SELECT m.id, m.message_id, m.recipient, m.status, m.segments, m.encoding, m.created_at,
              s.value AS sender_value, s.type AS sender_type,
              COALESCE(pc.name, c.name) AS parent_company_name,
              c.name AS customer_name, co.name AS company_name
       FROM sms_messages m
       LEFT JOIN sender_ids s ON s.id = m.sender_id_id
       LEFT JOIN customers c ON c.id = m.customer_id
       LEFT JOIN customers pc ON pc.id = c.parent_customer_id
       LEFT JOIN companies co ON co.id = m.company_id
       ORDER BY m.id DESC LIMIT 10`
    );

    sendJson(ctx.res, 200, {
      metrics: {
        customersCount,
        subCompaniesCount,
        activeCustomers,
        companiesCount,
        activeSenderIds,
        activeApps,
        totalSms,
        deliveredSms,
        failedSms,
        unknownSms,
        deliveryRate,
        lowBalanceCount,
        pendingSenderIds
      },
      topCompanies,
      recentApis,
      smppRoutes: ctx.smppPool.getStatus(),
      recentSms
    });
  });

  router.get('/api/users/account-managers', async (ctx) => {
    requireAuth(ctx);
    const users = db.query(
      `SELECT u.id, u.username, u.full_name, u.email, r.name AS role_name
       FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.status = 'active'
       ORDER BY u.full_name ASC`
    );
    sendJson(ctx.res, 200, { users });
  });
}

module.exports = { registerAuthRoutes };
