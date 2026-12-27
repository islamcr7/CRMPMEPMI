/** Codes à 6 chiffres des applications d'authentification (RFC 6238 : SHA-1, 30 s). */
import { createHmac, randomBytes } from 'node:crypto';
import { safeEqual } from './secrets.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

export function newTotpSecret() {
  // 32 caractères base32 = 160 bits
  return [...randomBytes(32)].map((b) => ALPHABET[b & 31]).join('');
}

function base32(s: string) {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 255);
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(out);
}

export function totpAt(secret: string, step: number) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32(secret)).update(msg).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Pas de temps du code s'il est valable (±30 s) et postérieur au dernier utilisé, sinon null. */
export function matchTotp(secret: string, code: string, lastStep: number, now = Date.now()) {
  const current = Math.floor(now / 1000 / STEP);
  for (const step of [current, current - 1, current + 1]) {
    if (step > lastStep && safeEqual(totpAt(secret, step), code)) return step;
  }
  return null;
}

export const totpUri = (secret: string, account: string, issuer: string) =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;
