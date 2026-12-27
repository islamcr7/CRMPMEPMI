import { Router } from 'express';
import type { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import QRCode from 'qrcode';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { User } from '@prisma/client';
import { mailConfigured } from '../config.js';
import { prisma } from '../lib/prisma.js';
import { HttpError } from '../lib/http.js';
import { MINUTE, RateLimit } from '../lib/rateLimit.js';
import { decrypt, deviceToken, encrypt, isDeviceOf, sha256, TICKET_KEY } from '../lib/secrets.js';
import { matchTotp, newTotpSecret, totpUri } from '../lib/totp.js';
import { audit, auditAs } from '../lib/audit.js';
import { createResetLink, passwordSchema } from '../lib/passwordReset.js';
import { sendMail } from '../lib/mail.js';
import { AUTH_COOKIE, cookieOptions, requireAuth, signToken, toAuthUser } from '../middleware/auth.js';

const router = Router();

/* ---------------- Connexion ---------------- */

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  password: z.string().min(1).max(200),
});

// Par adresse IP, et par compte (attaque répartie sur plusieurs adresses)
const byIp = new RateLimit(10, 15 * MINUTE);
const byAccount = new RateLimit(30, 15 * MINUTE);
const codes = new RateLimit(5, 15 * MINUTE);
/** Même durée de réponse que le compte existe ou non. */
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString('hex'), 10);

const ipOf = (req: Request) => req.ip ?? 'unknown';

const DEVICE_COOKIE = 'crm_device';

async function openSession(res: Response, userId: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { role: true } });
  await auditAs({ id: user.id, name: user.name }, 'LOGIN', 'user', { id: user.id, label: user.name });
  res.cookie(AUTH_COOKIE, signToken(user), cookieOptions);
  res.cookie(DEVICE_COOKIE, deviceToken(user.id), { ...cookieOptions, path: '/api/auth', maxAge: 365 * 24 * 60 * MINUTE });
  res.json(toAuthUser(user));
}

/** Ce que la page de connexion peut proposer. */
router.get('/options', (_req, res) => {
  res.json({ passwordReset: mailConfigured() });
});

router.post('/login', async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const ip = ipOf(req);
  const user = await prisma.user.findUnique({ where: { email } });
  // Un tiers ne peut pas fermer un compte à son titulaire : un appareil déjà connecté a son propre compteur
  const device: unknown = req.cookies?.[DEVICE_COOKIE];
  const account = user && isDeviceOf(device, user.id) ? String(device) : email;
  byIp.check(ip);
  byAccount.check(account);
  // Compté aussitôt, avant la vérification : des essais simultanés ne passent pas sous la limite
  byIp.add(ip);
  byAccount.add(account);
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (user && (!ok || !user.active)) await auditAs({ id: null, name: `Inconnu (${ip})` }, 'LOGIN_FAILED', 'user', { id: user.id, label: user.name });
  if (!user || !ok || !user.active) throw new HttpError(401, 'Email ou mot de passe incorrect');
  byIp.undo(ip);
  byAccount.undo(account);

  if (user.totpEnabledAt) {
    const ticket = jwt.sign({ sub: user.id, v: user.sessionVersion }, TICKET_KEY, { expiresIn: '5m', algorithm: 'HS256' });
    res.json({ twoFactor: true, ticket });
    return;
  }
  await openSession(res, user.id);
});

/** Code de l'application, ou code de secours (utilisable une seule fois). */
async function useCode(user: User, raw: string) {
  const code = raw.replace(/[\s-]/g, '').toUpperCase();
  if (/^\d{6}$/.test(code)) {
    const secret = user.totpSecret && decrypt(user.totpSecret);
    if (!secret) return false;
    const step = matchTotp(secret, code, user.totpLastStep);
    if (step === null) return false;
    // Condition dans la requête : deux envois simultanés du même code, un seul passe
    const { count } = await prisma.user.updateMany({ where: { id: user.id, totpLastStep: { lt: step } }, data: { totpLastStep: step } });
    return count === 1;
  }
  const hash = sha256(code);
  if (!user.recoveryCodes.includes(hash)) return false;
  const used = await prisma.$executeRaw`UPDATE "User" SET "recoveryCodes" = array_remove("recoveryCodes", ${hash}) WHERE "id" = ${user.id} AND ${hash} = ANY("recoveryCodes")`;
  return used === 1;
}

const code = z.string().trim().min(6, 'Code requis').max(20);

router.post('/login/2fa', async (req, res) => {
  const data = z.object({ ticket: z.string().max(1000), code }).parse(req.body);
  let claims: { sub: string; v: number };
  try {
    claims = jwt.verify(data.ticket, TICKET_KEY, { algorithms: ['HS256'] }) as unknown as { sub: string; v: number };
  } catch {
    throw new HttpError(401, 'Connexion expirée : saisissez de nouveau votre mot de passe');
  }
  const user = await prisma.user.findUnique({ where: { id: claims.sub } });
  if (!user?.active || !user.totpEnabledAt || user.sessionVersion !== claims.v) throw new HttpError(401, 'Connexion expirée : saisissez de nouveau votre mot de passe');
  codes.hit(user.id);
  if (!(await useCode(user, data.code))) {
    await auditAs({ id: null, name: `Inconnu (${ipOf(req)})` }, 'LOGIN_FAILED', 'user', { id: user.id, label: user.name }, [{ field: 'twoFactor', from: null, to: null }]);
    throw new HttpError(401, 'Code incorrect ou déjà utilisé');
  }
  codes.reset(user.id);
  await openSession(res, user.id);
});

router.post('/logout', (_req, res) => {
  res.clearCookie(AUTH_COOKIE, { path: '/' });
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  res.json(req.user);
});

/* ---------------- Mot de passe ---------------- */

const confirms = new RateLimit(10, 15 * MINUTE);
async function confirmPassword(req: Request, password: string) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
  confirms.hit(user.id);
  if (!(await bcrypt.compare(password, user.passwordHash))) throw new HttpError(400, 'Mot de passe actuel incorrect');
  confirms.reset(user.id);
  return user;
}

const current = z.string().min(1).max(200);

/** Changer son mot de passe ferme les autres sessions. */
router.post('/password', requireAuth, async (req, res) => {
  const data = z.object({ currentPassword: current, newPassword: passwordSchema }).parse(req.body);
  const user = await confirmPassword(req, data.currentPassword);
  const passwordHash = await bcrypt.hash(data.newPassword, 10);
  const [updated] = await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { passwordHash, sessionVersion: { increment: 1 } } }),
    prisma.passwordReset.deleteMany({ where: { userId: user.id } }),
  ]);
  await audit(req, 'UPDATE', 'user', { id: user.id, label: user.name }, [{ field: 'password', from: null, to: null }]);
  res.cookie(AUTH_COOKIE, signToken(updated), cookieOptions);
  res.json({ ok: true });
});

/** Ferme toutes les sessions ouvertes sur d'autres appareils. */
router.post('/sessions/close', requireAuth, async (req, res) => {
  const user = await prisma.user.update({ where: { id: req.user!.id }, data: { sessionVersion: { increment: 1 } } });
  res.cookie(AUTH_COOKIE, signToken(user), cookieOptions);
  res.json({ ok: true });
});

const forgotIp = new RateLimit(5, 60 * MINUTE);
const forgotAccount = new RateLimit(3, 60 * MINUTE);

/** Réponse identique que le compte existe ou non. */
router.post('/forgot', async (req, res) => {
  const { email } = z.object({ email: z.string().trim().toLowerCase().email().max(200) }).parse(req.body);
  if (!mailConfigured()) throw new HttpError(503, 'L’envoi d’emails n’est pas configuré');
  forgotIp.hit(ipOf(req));
  res.json({ ok: true });
  try {
    forgotAccount.hit(email);
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user?.active) return;
    const { url } = await createResetLink(user.id, 60);
    const org = await prisma.organization.findUnique({ where: { id: 'default' } });
    await sendMail({
      fromName: org?.name ?? 'CRM PME',
      to: [user.email],
      subject: 'Réinitialiser votre mot de passe – CRM PME',
      text: `Bonjour ${user.name},\n\nPour choisir un nouveau mot de passe, ouvrez ce lien (valable 1 heure, une seule fois) :\n${url}\n\nSi vous n’avez rien demandé, ignorez cet email : votre mot de passe reste inchangé.`,
    });
  } catch (e) {
    console.error('Mot de passe oublié :', e instanceof Error ? e.message : e);
  }
});

const resetIp = new RateLimit(20, 60 * MINUTE);
router.post('/reset', async (req, res) => {
  const data = z.object({ token: z.string().min(20).max(200), password: passwordSchema }).parse(req.body);
  resetIp.hit(ipOf(req));
  const passwordHash = await bcrypt.hash(data.password, 10);
  const user = await prisma.$transaction(async (tx) => {
    const link = await tx.passwordReset.findUnique({ where: { tokenHash: sha256(data.token) }, include: { user: true } });
    const now = new Date();
    // updateMany conditionnel : le lien ne sert qu'une fois, même en parallèle
    const { count } = link ? await tx.passwordReset.updateMany({ where: { id: link.id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } }) : { count: 0 };
    if (!link || !count || !link.user.active) throw new HttpError(400, 'Ce lien a expiré ou a déjà servi : demandez-en un nouveau');
    await tx.passwordReset.updateMany({ where: { userId: link.userId, usedAt: null }, data: { usedAt: now } });
    return tx.user.update({ where: { id: link.userId }, data: { passwordHash, sessionVersion: { increment: 1 } } });
  });
  await auditAs({ id: user.id, name: user.name }, 'UPDATE', 'user', { id: user.id, label: user.name }, [{ field: 'password', from: null, to: null }]);
  res.json({ ok: true });
});

/* ---------------- Double authentification ---------------- */

router.get('/security', requireAuth, async (req, res) => {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
  res.json({ twoFactor: !!u.totpEnabledAt, recoveryLeft: u.recoveryCodes.length, calendar: !!u.calendarHash });
});

router.post('/2fa/setup', requireAuth, async (req, res) => {
  const { password } = z.object({ password: current }).parse(req.body);
  const user = await confirmPassword(req, password);
  if (user.totpEnabledAt) throw new HttpError(409, 'La double authentification est déjà active');
  const secret = newTotpSecret();
  await prisma.user.update({ where: { id: user.id }, data: { totpSecret: encrypt(secret), totpLastStep: 0 } });
  const uri = totpUri(secret, user.email, 'CRM PME');
  res.setHeader('Cache-Control', 'no-store');
  res.json({ secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
});

const newRecoveryCodes = () => Array.from({ length: 10 }, () => randomBytes(5).toString('hex').toUpperCase());

/** Le premier code prouve que l'application est bien réglée ; les codes de secours ne sont montrés qu'ici. */
router.post('/2fa/enable', requireAuth, async (req, res) => {
  const data = z.object({ code }).parse(req.body);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
  if (user.totpEnabledAt || !user.totpSecret) throw new HttpError(409, 'Recommencez l’activation de la double authentification');
  codes.hit(user.id);
  if (!(await useCode({ ...user, recoveryCodes: [] }, data.code))) throw new HttpError(400, 'Code incorrect ou déjà utilisé');
  codes.reset(user.id);
  const recovery = newRecoveryCodes();
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { totpEnabledAt: new Date(), recoveryCodes: recovery.map(sha256), sessionVersion: { increment: 1 } },
  });
  await audit(req, 'UPDATE', 'user', { id: user.id, label: user.name }, [{ field: 'twoFactor', from: false, to: true }]);
  res.cookie(AUTH_COOKIE, signToken(updated), cookieOptions);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ recoveryCodes: recovery.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`) });
});

router.post('/2fa/disable', requireAuth, async (req, res) => {
  const data = z.object({ password: current, code }).parse(req.body);
  const user = await confirmPassword(req, data.password);
  if (!user.totpEnabledAt) throw new HttpError(409, 'La double authentification n’est pas active');
  codes.hit(user.id);
  if (!(await useCode(user, data.code))) throw new HttpError(400, 'Code incorrect ou déjà utilisé');
  codes.reset(user.id);
  await prisma.user.update({ where: { id: user.id }, data: { totpEnabledAt: null, totpSecret: null, totpLastStep: 0, recoveryCodes: [] } });
  await audit(req, 'UPDATE', 'user', { id: user.id, label: user.name }, [{ field: 'twoFactor', from: true, to: false }]);
  res.json({ ok: true });
});

export default router;
