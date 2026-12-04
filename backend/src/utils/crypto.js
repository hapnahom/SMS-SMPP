const crypto = require('crypto');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, key] = storedHash.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

function generateApiCredentials(isTest = false) {
  const prefix = isTest ? 'ak_test_' : 'ak_live_';
  const secPrefix = isTest ? 'sk_test_' : 'sk_live_';
  const apiKey = prefix + crypto.randomBytes(12).toString('hex');
  const apiSecret = secPrefix + crypto.randomBytes(24).toString('hex');
  const secretHash = hashSecret(apiSecret);
  const last4 = apiSecret.slice(-4);
  return { apiKey, apiSecret, secretHash, last4 };
}

function hashSecret(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest('hex');
}

function verifySecret(secret, expectedHash) {
  if (!secret || !expectedHash) return false;
  const actual = Buffer.from(hashSecret(secret), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function generateId(prefix = '') {
  const rand = crypto.randomBytes(6).toString('hex');
  return prefix ? `${prefix}_${rand}` : rand;
}

function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toCsv(headers, rows) {
  const headerLine = headers.map((h) => escapeCsvCell(h.label || h.key)).join(',');
  const lines = rows.map((row) =>
    headers.map((h) => escapeCsvCell(typeof h.get === 'function' ? h.get(row) : row[h.key])).join(',')
  );
  return [headerLine, ...lines].join('\r\n');
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateSessionToken,
  generateApiCredentials,
  hashSecret,
  verifySecret,
  generateId,
  escapeCsvCell,
  toCsv
};
