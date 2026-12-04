function recordAudit(db, { actorId = null, actorUsername = 'system', entityType, entityId, action, before = null, after = null, reason = '' }) {
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO audit_log (actor_id, actor_username, entity_type, entity_id, action, before_json, after_json, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      actorId || null,
      actorUsername || 'system',
      entityType,
      String(entityId ?? ''),
      action,
      before === null || before === undefined ? null : JSON.stringify(before),
      after === null || after === undefined ? null : JSON.stringify(after),
      reason || '',
      now
    ]
  );
}

function queryAuditLogs(db, filters = {}) {
  const where = [];
  const params = [];

  if (filters.entityType) {
    where.push('entity_type = ?');
    params.push(filters.entityType);
  }
  if (filters.entityId) {
    where.push('entity_id = ?');
    params.push(String(filters.entityId));
  }
  if (filters.actorId) {
    where.push('actor_id = ?');
    params.push(Number(filters.actorId));
  }
  if (filters.action) {
    where.push('LOWER(action) LIKE ?');
    params.push(`%${filters.action.toLowerCase()}%`);
  }
  if (filters.search) {
    const q = `%${filters.search.toLowerCase()}%`;
    where.push('(LOWER(actor_username) LIKE ? OR LOWER(entity_type) LIKE ? OR LOWER(action) LIKE ? OR LOWER(reason) LIKE ?)');
    params.push(q, q, q, q);
  }
  if (filters.from) {
    where.push('created_at >= ?');
    params.push(filters.from);
  }
  if (filters.to) {
    where.push('created_at <= ?');
    params.push(filters.to.length === 10 ? filters.to + 'T23:59:59.999Z' : filters.to);
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Number(filters.limit || 100), 1000);
  const offset = Math.max(Number(filters.offset || 0), 0);

  const total = db.get(`SELECT COUNT(*) AS cnt FROM audit_log ${clause}`, params).cnt;
  const rows = db.query(
    `SELECT * FROM audit_log ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  return { total, rows };
}

module.exports = { recordAudit, queryAuditLogs };
