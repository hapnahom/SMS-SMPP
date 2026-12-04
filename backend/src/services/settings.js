const { DEFAULT_SETTINGS } = require('../db/seed');
const { recordAudit } = require('./audit');

function getSetting(db, key) {
  const defaults = DEFAULT_SETTINGS[key] || {};
  const row = db.get('SELECT value_json FROM settings WHERE key = ?', [key]);
  if (!row) return defaults;
  try {
    return { ...defaults, ...JSON.parse(row.value_json) };
  } catch {
    return defaults;
  }
}

function getAllSettings(db) {
  const rows = db.query('SELECT key, value_json, updated_by, updated_at FROM settings');
  const result = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    result[k] = { ...DEFAULT_SETTINGS[k] };
  }
  for (const row of rows) {
    try {
      const defaults = DEFAULT_SETTINGS[row.key] || {};
      result[row.key] = { ...defaults, ...JSON.parse(row.value_json) };
    } catch {
      // keep default
    }
  }
  return result;
}

function updateSetting(db, key, value, actor, reason = '') {
  const before = getSetting(db, key);
  const merged = { ...before, ...value };
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO settings (key, value_json, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    [key, JSON.stringify(merged), actor ? actor.id : null, now]
  );
  recordAudit(db, {
    actorId: actor ? actor.id : null,
    actorUsername: actor ? actor.username : 'system',
    entityType: 'settings',
    entityId: key,
    action: 'update',
    before,
    after: merged,
    reason
  });
  return merged;
}

module.exports = { getSetting, getAllSettings, updateSetting };
