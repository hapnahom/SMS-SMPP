function createNotification(db, { userId = null, targetRole = null, type = 'info', title, message, link = '', entityType = '', entityId = '' }) {
  const now = new Date().toISOString();
  const res = db.run(
    `INSERT INTO notifications (user_id, target_role, type, title, message, link, entity_type, entity_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [userId, targetRole, type, title, message, link, entityType, String(entityId || ''), now]
  );
  return Number(res.lastInsertRowid);
}

function listNotificationsForUser(db, user) {
  return db.query(
    `SELECT * FROM notifications
     WHERE (user_id = ? OR target_role = ? OR (user_id IS NULL AND target_role IS NULL))
     ORDER BY id DESC LIMIT 50`,
    [user.id, user.roleSlug]
  );
}

function markNotificationRead(db, id, user) {
  const now = new Date().toISOString();
  db.run(
    `UPDATE notifications SET read_at = ?
     WHERE id = ? AND (user_id = ? OR target_role = ? OR (user_id IS NULL AND target_role IS NULL))`,
    [now, Number(id), user.id, user.roleSlug]
  );
}

function markAllRead(db, user) {
  const now = new Date().toISOString();
  db.run(
    `UPDATE notifications SET read_at = ?
     WHERE read_at IS NULL AND (user_id = ? OR target_role = ? OR (user_id IS NULL AND target_role IS NULL))`,
    [now, user.id, user.roleSlug]
  );
}

module.exports = {
  createNotification,
  listNotificationsForUser,
  markNotificationRead,
  markAllRead
};
