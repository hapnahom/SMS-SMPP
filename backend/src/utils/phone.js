/**
 * Normalize and validate phone numbers to E.164 format (+[1-9][0-9]{6,14}).
 */
function normalizePhone(raw) {
  if (raw === null || raw === undefined) return { valid: false, error: 'EMPTY_NUMBER' };
  let cleaned = String(raw).trim().replace(/[\s\-().]/g, '');
  if (cleaned.startsWith('00')) {
    cleaned = '+' + cleaned.slice(2);
  }
  if (/^[1-9]\d{6,14}$/.test(cleaned)) {
    cleaned = '+' + cleaned;
  }
  if (!/^\+[1-9]\d{6,14}$/.test(cleaned)) {
    return { valid: false, normalized: cleaned, error: 'INVALID_PHONE_FORMAT' };
  }
  return { valid: true, normalized: cleaned };
}

function validateSenderIdFormat(value, type) {
  const v = String(value || '').trim();
  if (type === 'numeric') {
    if (!/^\d{4,15}$/.test(v)) {
      return 'Numeric sender ID must be 4 to 15 digits';
    }
    return null;
  }
  if (type === 'alphanumeric') {
    if (!/^[A-Za-z0-9 ]{1,11}$/.test(v) || v.length === 0) {
      return 'Alphanumeric sender ID must be 1 to 11 characters (A-Z, a-z, 0-9, space)';
    }
    return null;
  }
  return 'Sender ID type must be numeric or alphanumeric';
}

function detectSenderIdType(value) {
  return /^\d+$/.test(String(value || '').trim()) ? 'numeric' : 'alphanumeric';
}

module.exports = {
  normalizePhone,
  validateSenderIdFormat,
  detectSenderIdType
};
