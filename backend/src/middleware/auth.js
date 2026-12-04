const { getSetting } = require('../services/settings');

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    cookies[k] = v;
  }
  return cookies;
}

function loadSessionUser(db, req, config) {
  const cookies = parseCookies(req.headers.cookie);
  const authHeader = req.headers.authorization || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const token = bearer || cookies[config.sessionCookieName] || '';
  if (!token) return null;

  const session = db.get('SELECT * FROM sessions WHERE token = ?', [token]);
  if (!session) return null;

  const now = Date.now();
  const general = getSetting(db, 'general');
  const idleMin = Number(general.idleTimeoutMin || 30);
  const lastActiveMs = Date.parse(session.last_active_at || session.created_at);
  if (Date.parse(session.expires_at) < now || now - lastActiveMs > idleMin * 60 * 1000) {
    db.run('DELETE FROM sessions WHERE token = ?', [token]);
    return null;
  }

  const user = db.get(
    `SELECT u.id, u.username, u.full_name, u.email, u.role_id, u.status, u.twofa_enabled, u.last_login_at,
            r.slug AS role_slug, r.name AS role_name
     FROM users u
     JOIN roles r ON r.id = u.role_id
     WHERE u.id = ?`,
    [session.user_id]
  );

  if (!user || user.status !== 'active') {
    db.run('DELETE FROM sessions WHERE token = ?', [token]);
    return null;
  }

  db.run('UPDATE sessions SET last_active_at = ? WHERE token = ?', [new Date(now).toISOString(), token]);

  const permsRows = db.query(
    'SELECT permission_key FROM role_permissions WHERE role_id = ? AND allowed = 1',
    [user.role_id]
  );

  return {
    id: user.id,
    username: user.username,
    fullName: user.full_name,
    email: user.email,
    roleId: user.role_id,
    roleSlug: user.role_slug,
    roleName: user.role_name,
    twofaEnabled: Boolean(user.twofa_enabled),
    permissions: permsRows.map((p) => p.permission_key),
    token
  };
}

function requireAuth(ctx) {
  if (!ctx.user) {
    const err = new Error('Authentication required');
    err.statusCode = 401;
    throw err;
  }
  return ctx.user;
}

function hasPermission(user, permKey) {
  if (!user) return false;
  if (user.roleSlug === 'super_admin') return true;
  return user.permissions.includes(permKey);
}

function requirePermission(ctx, permKey) {
  const user = requireAuth(ctx);
  if (!hasPermission(user, permKey)) {
    const err = new Error(`Permission denied: ${permKey}`);
    err.statusCode = 403;
    throw err;
  }
  return user;
}

function requireAnyPermission(ctx, permKeys) {
  const user = requireAuth(ctx);
  if (user.roleSlug === 'super_admin') return user;
  for (const k of permKeys) {
    if (user.permissions.includes(k)) return user;
  }
  const err = new Error(`Permission denied: requires one of [${permKeys.join(', ')}]`);
  err.statusCode = 403;
  throw err;
}

module.exports = {
  parseCookies,
  loadSessionUser,
  requireAuth,
  hasPermission,
  requirePermission,
  requireAnyPermission
};
