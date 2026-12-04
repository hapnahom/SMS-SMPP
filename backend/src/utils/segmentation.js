// GSM 03.38 7-bit basic and extended character sets
const GSM7_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\x1BÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
    .split('')
);
const GSM7_EXTENDED = new Set('^{}\\[~]|€'.split(''));

/**
 * Inspect SMS text encoding and compute segment counts per GSM-7 / UCS-2 rules.
 * GSM-7: 160 septets single, 153 septets per concatenated part.
 * UCS-2: 70 code units single, 67 code units per concatenated part.
 */
function analyzeMessage(text) {
  const str = String(text ?? '');
  if (str.length === 0) {
    return { encoding: 'gsm7', units: 0, segments: 1, parts: [''] };
  }

  let isGsm7 = true;
  let septets = 0;

  for (const ch of str) {
    if (GSM7_BASIC.has(ch)) {
      septets += 1;
    } else if (GSM7_EXTENDED.has(ch)) {
      septets += 2;
    } else {
      isGsm7 = false;
      break;
    }
  }

  if (isGsm7) {
    const segments = septets <= 160 ? 1 : Math.ceil(septets / 153);
    const parts = splitGsm7(str, segments === 1 ? 160 : 153);
    return { encoding: 'gsm7', units: septets, segments, parts };
  }

  const units = str.length; // UTF-16 code units for UCS-2
  const segments = units <= 70 ? 1 : Math.ceil(units / 67);
  const parts = splitUcs2(str, segments === 1 ? 70 : 67);
  return { encoding: 'ucs2', units, segments, parts };
}

function splitGsm7(str, maxSeptets) {
  const parts = [];
  let current = '';
  let count = 0;
  for (const ch of str) {
    const cost = GSM7_EXTENDED.has(ch) ? 2 : 1;
    if (count + cost > maxSeptets && current.length > 0) {
      parts.push(current);
      current = ch;
      count = cost;
    } else {
      current += ch;
      count += cost;
    }
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

function splitUcs2(str, maxUnits) {
  const parts = [];
  for (let i = 0; i < str.length; i += maxUnits) {
    parts.push(str.slice(i, i + maxUnits));
  }
  return parts;
}

module.exports = { analyzeMessage };
