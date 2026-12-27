/* ======================================================================
 * Jetons, empreintes et chiffrement. Chaque usage a sa propre clé, dérivée
 * de JWT_SECRET : un jeton prévu pour un usage ne vaut rien pour un autre.
 * ==================================================================== */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

const key = (purpose: string) => Buffer.from(hkdfSync('sha256', config.jwtSecret, 'crm-pme', purpose, 32));
const KEYS = { totp: key('totp'), share: key('quote-share'), device: key('known-device') };
/** Clé de signature du ticket « mot de passe accepté, code attendu ». */
export const TICKET_KEY = key('login-ticket').toString('hex');

export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function encrypt(text: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', KEYS.totp, iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}

/** null si le secret ne se déchiffre pas (JWT_SECRET changé depuis). */
export function decrypt(box: string) {
  try {
    const b = Buffer.from(box, 'base64');
    const d = createDecipheriv('aes-256-gcm', KEYS.totp, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** Appareil déjà connecté à ce compte : garde ses propres essais quand un tiers épuise ceux du compte. */
const deviceSig = (userId: string, nonce: string) => createHmac('sha256', KEYS.device).update(`${userId}:${nonce}`).digest('base64url');
export const deviceToken = (userId: string, nonce = randomBytes(12).toString('base64url')) => `${userId}.${nonce}.${deviceSig(userId, nonce)}`;
export const isDeviceOf = (token: unknown, userId: string) => typeof token === 'string' && token.length < 200 && safeEqual(token, deviceToken(userId, token.split('.')[1] ?? ''));

/** Lien public d'un devis : recalculable, donc rien à stocker ; changer de version invalide l'ancien. */
const shareSig = (id: string, version: number) => createHmac('sha256', KEYS.share).update(`${id}:${version}`).digest('base64url');
export const shareToken = (d: { id: string; shareVersion: number }) => `${d.id}.${shareSig(d.id, d.shareVersion)}`;
export const shareId = (token: string) => token.split('.')[0] ?? '';
export const checkShare = (token: string, d: { id: string; shareVersion: number }) => safeEqual(token, shareToken(d));
