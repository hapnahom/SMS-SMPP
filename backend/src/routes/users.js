const { hashPassword, generateSessionToken } = require('../utils/crypto');
const { recordAudit } = require('../services/audit');
const { requirePermission } = require('../middleware/auth');
const { readJsonBody, sendJson, HttpError } = require('../http/router');

function registerUserAndRoleRoutes(router, { db }) {
  router.get('/api/users', async (ctx) => {
    requirePermission(ctx, 'user:read');
    const sp = ctx.url.searchParams;
    const roleId = sp.get('roleId');
    const status = sp.get('status');
    const search = String(sp.get('search') || '').trim().toLowerCase();
    const where = [];
    const params = [];
    if (roleId) { where.push('u.role_id = ?'); params.push(Number(roleId)); }
    if (status) { where.push('u.status = ?'); params.push(status); }
    if (search) {
      where.push('(LOWER(u.username) LIKE ? OR LOWER(u.full_name) LIKE ? OR LOWER(u.email) LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const users = db.query(
      `SELECT u.id, u.username, u.full_name, u.email, u.role_id, u.status, u.twofa_enabled, u.last_login_at, u.created_at,
              r.slug AS role_slug, r.name AS role_name
       FROM users u JOIN roles r ON r.id = u.role_id
       ${clause}
       ORDER BY u.id ASC`,
      params
    );
    sendJson(ctx.res, 200, { users });
  });

  router.post('/api/users', async (ctx) => {
    const actor = requirePermission(ctx, 'user:write');
    const body = await readJsonBody(ctx.req);
    const username = String(body.username || '').trim();
    const fullName = String(body.fullName || '').trim();
    const email = String(body.email || '').trim();
    const roleId = Number(body.roleId);
    const password = String(body.password || 'Welcome123!');

    if (!username || !fullName || !email || !roleId) {
      throw new HttpError(400, 'username, fullName, email, and roleId are required');
    }

    const dup = db.get('SELECT id FROM users WHERE username = ? OR email = ?', [username, email]);
    if (dup) throw new HttpError(409, 'Username or email already exists');

    const now = new Date().toISOString();
    const res = db.run(
      `INSERT INTO users (username, full_name, email, role_id, status, twofa_enabled, password_hash, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      [username, fullName, email, roleId, body.twofaEnabled ? 1 : 0, hashPassword(password), now, now]
    );
    const created = db.get(
      `SELECT u.id, u.username, u.full_name, u.email, u.role_id, u.status, u.twofa_enabled, u.created_at, r.name AS role_name
       FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
      [Number(res.lastInsertRowid)]
    );

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'user',
      entityId: created.id,
      action: 'create',
      after: created
    });
    sendJson(ctx.res, 201, { user: created });
  });

  router.put('/api/users/:id', async (ctx) => {
    const actor = requirePermission(ctx, 'user:write');
    const id = Number(ctx.params.id);
    const existing = db.get('SELECT id, username, full_name, email, role_id, status, twofa_enabled FROM users WHERE id = ?', [id]);
    if (!existing) throw new HttpError(404, 'User not found');

    const body = await readJsonBody(ctx.req);
    const now = new Date().toISOString();
    db.run(
      `UPDATE users SET full_name = ?, email = ?, role_id = ?, twofa_enabled = ?, updated_at = ? WHERE id = ?`,
      [
        body.fullName ?? existing.full_name,
        body.email ?? existing.email,
        body.roleId !== undefined ? Number(body.roleId) : existing.role_id,
        body.twofaEnabled !== undefined ? (body.twofaEnabled ? 1 : 0) : existing.twofa_enabled,
        now,
        id
      ]
    );
    const updated = db.get('SELECT id, username, full_name, email, role_id, status, twofa_enabled FROM users WHERE id = ?', [id]);
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'user',
      entityId: id,
      action: 'update',
      before: existing,
      after: updated
    });
    sendJson(ctx.res, 200, { user: updated });
  });

  router.post('/api/users/:id/deactivate', async (ctx) => {
    const actor = requirePermission(ctx, 'user:write');
    const id = Number(ctx.params.id);
    const existing = db.get('SELECT id, username, status FROM users WHERE id = ?', [id]);
    if (!existing) throw new HttpError(404, 'User not found');

    const body = await readJsonBody(ctx.req);
    const nextStatus = body.status === 'active' ? 'active' : 'disabled';
    const now = new Date().toISOString();
    db.transaction(() => {
      db.run('UPDATE users SET status = ?, updated_at = ? WHERE id = ?', [nextStatus, now, id]);
      if (nextStatus === 'disabled') {
        db.run('DELETE FROM sessions WHERE user_id = ?', [id]);
      }
    });
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'user',
      entityId: id,
      action: nextStatus === 'disabled' ? 'deactivate' : 'reactivate',
      before: { status: existing.status },
      after: { status: nextStatus }
    });
    sendJson(ctx.res, 200, { success: true, status: nextStatus });
  });

  router.post('/api/users/:id/reset-password', async (ctx) => {
    const actor = requirePermission(ctx, 'user:write');
    const id = Number(ctx.params.id);
    const body = await readJsonBody(ctx.req);
    const newPassword = body.password || 'Reset123!';
    const inviteToken = generateSessionToken().slice(0, 24);
    const now = new Date().toISOString();
    const expires = new Date(Date.now() + 24 * 3600 * 1000).toISOString();

    db.run(
      'UPDATE users SET password_hash = ?, invite_token = ?, invite_expires_at = ?, updated_at = ? WHERE id = ?',
      [hashPassword(newPassword), inviteToken, expires, now, id]
    );
    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'user',
      entityId: id,
      action: 'reset_password'
    });
    sendJson(ctx.res, 200, { success: true, inviteToken });
  });

  router.get('/api/users/:id/activity', async (ctx) => {
    requirePermission(ctx, 'user:read');
    const logs = db.query('SELECT * FROM audit_log WHERE actor_id = ? ORDER BY id DESC LIMIT 50', [Number(ctx.params.id)]);
    sendJson(ctx.res, 200, { activity: logs });
  });

  // Roles & Permissions Matrix
  router.get('/api/roles', async (ctx) => {
    requirePermission(ctx, 'role:read');
    const roles = db.query('SELECT * FROM roles ORDER BY id ASC');
    const perms = db.query('SELECT * FROM role_permissions');
    const matrix = {};
    for (const r of roles) {
      matrix[r.id] = {};
    }
    for (const p of perms) {
      if (matrix[p.role_id]) {
        matrix[p.role_id][p.permission_key] = Boolean(p.allowed);
      }
    }
    sendJson(ctx.res, 200, { roles, matrix });
  });

  router.put('/api/roles/:id/permissions', async (ctx) => {
    const actor = requirePermission(ctx, 'role:write');
    const roleId = Number(ctx.params.id);
    const role = db.get('SELECT * FROM roles WHERE id = ?', [roleId]);
    if (!role) throw new HttpError(404, 'Role not found');

    const body = await readJsonBody(ctx.req);
    const permissions = body.permissions || {};

    db.transaction(() => {
      for (const [key, allowed] of Object.entries(permissions)) {
        db.run(
          `INSERT INTO role_permissions (role_id, permission_key, allowed)
           VALUES (?, ?, ?)
           ON CONFLICT(role_id, permission_key) DO UPDATE SET allowed = excluded.allowed`,
          [roleId, key, allowed ? 1 : 0]
        );
      }
    });

    recordAudit(db, {
      actorId: actor.id,
      actorUsername: actor.username,
      entityType: 'role',
      entityId: roleId,
      action: 'update_permissions',
      after: permissions
    });
    sendJson(ctx.res, 200, { success: true });
  });
}

module.exports = { registerUserAndRoleRoutes };
