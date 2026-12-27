import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { HttpError, notFound } from '../lib/http.js';
import { canGrant, NO_GRANT, requirePerm, type AuthUser } from '../middleware/auth.js';
import { createResetLink, passwordSchema } from '../lib/passwordReset.js';
import type { Prisma } from '@prisma/client';
import { audit, auditUpdate } from '../lib/audit.js';

const router = Router();

const publicUser = {
  id: true,
  email: true,
  name: true,
  active: true,
  createdAt: true,
  roleId: true,
  role: { select: { id: true, name: true, scope: true, system: true } },
} as const;

// Liste accessible à tous (pour l'attribution des fiches) ; l'état de la 2FA est réservé à qui gère les comptes
router.get('/', async (req, res) => {
  const users = await prisma.user.findMany({ select: { ...publicUser, totpEnabledAt: true }, orderBy: { name: 'asc' } });
  const manages = req.user!.permissions.includes('admin.users');
  res.json(users.map(({ totpEnabledAt, ...u }) => (manages ? { ...u, twoFactor: !!totpEnabledAt } : u)));
});

/** Un compte ne se gère que si son rôle, actuel et futur, ne dépasse pas le nôtre : sinon, gérer les comptes suffirait à devenir administrateur. */
async function assertManages(u: AuthUser, ...roleIds: (string | undefined)[]) {
  const ids = [...new Set(roleIds.filter((x): x is string => !!x))];
  const roles = await prisma.appRole.findMany({ where: { id: { in: ids } } });
  if (roles.length < ids.length) throw notFound('Rôle');
  // Entre administrateurs, un droit retiré au rôle lui-même ne bloque pas
  if (roles.some((r) => r.id !== u.roleId && !canGrant(u, r))) throw new HttpError(403, NO_GRANT);
}

const createSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  name: z.string().trim().min(1).max(120),
  roleId: z.string().min(1, 'Rôle requis'),
  password: passwordSchema,
});

router.post('/', requirePerm('admin.users'), async (req, res) => {
  const { password, ...data } = createSchema.parse(req.body);
  await assertManages(req.user!, data.roleId);
  const user = await prisma.user.create({
    data: { ...data, passwordHash: await bcrypt.hash(password, 10) },
    select: publicUser,
  });
  await audit(req, 'CREATE', 'user', { id: user.id, label: user.name }, [{ field: 'roleId', from: null, to: user.role.name }]);
  res.status(201).json(user);
});

const updateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  roleId: z.string().min(1).optional(),
  active: z.boolean().optional(),
  password: passwordSchema.optional(),
});

/** Sur son propre compte, « Mon compte » exige le mot de passe actuel : une session volée ne suffit pas à prendre le compte. */
function assertNotSelf(u: AuthUser, id: string) {
  if (id === u.id) throw new HttpError(400, 'Pour votre propre compte, passez par « Mon compte »');
}

/** Il doit toujours rester au moins un administrateur actif. */
async function assertKeepsAnAdmin(tx: Prisma.TransactionClient, userId: string, next: { roleId?: string; active?: boolean }) {
  // Deux rétrogradations simultanées passent l'une après l'autre
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(420101)`;
  const target = await tx.user.findUniqueOrThrow({ where: { id: userId }, include: { role: true } });
  if (!target.role.system) return;
  const losesAdmin = next.active === false || (next.roleId !== undefined && next.roleId !== target.roleId);
  if (!losesAdmin) return;
  const others = await tx.user.count({ where: { id: { not: userId }, active: true, role: { system: true } } });
  if (others === 0) throw new HttpError(409, 'Il doit rester au moins un administrateur actif');
}

router.patch('/:id', requirePerm('admin.users'), async (req, res) => {
  const id = String(req.params.id);
  const { password, ...data } = updateSchema.parse(req.body);
  if (id === req.user!.id && (data.active === false || (data.roleId && data.roleId !== req.user!.roleId))) {
    throw new HttpError(400, 'Vous ne pouvez pas désactiver ou rétrograder votre propre compte');
  }
  if (password) assertNotSelf(req.user!, id);
  const before = await prisma.user.findUniqueOrThrow({ where: { id }, select: publicUser });
  await assertManages(req.user!, before.roleId, data.roleId);
  const passwordHash = password ? await bcrypt.hash(password, 10) : undefined;
  const user = await prisma.$transaction(async (tx) => {
    await assertKeepsAnAdmin(tx, id, data);
    // Un ancien lien de réinitialisation ne survit pas au changement
    if (passwordHash || data.active === false) await tx.passwordReset.deleteMany({ where: { userId: id } });
    return tx.user.update({
      where: { id },
      // Mot de passe changé ou compte désactivé : les sessions ouvertes sont fermées
      data: { ...data, passwordHash, ...(passwordHash || data.active === false ? { sessionVersion: { increment: 1 } } : {}) },
      select: publicUser,
    });
  });
  // Le changement de mot de passe est noté, jamais sa valeur
  await auditUpdate(req, 'user', { id: user.id, label: user.name }, before, user, ['name', 'roleId', 'active'], password ? [{ field: 'password', from: null, to: null }] : []);
  res.json(user);
});

/** Lien à transmettre à la personne : elle choisit elle-même son mot de passe. Valable 24 h, une fois. */
router.post('/:id/reset-link', requirePerm('admin.users'), async (req, res) => {
  assertNotSelf(req.user!, String(req.params.id));
  const user = await prisma.user.findUnique({ where: { id: String(req.params.id) } });
  if (!user) throw notFound('Utilisateur');
  if (!user.active) throw new HttpError(409, 'Ce compte est désactivé');
  await assertManages(req.user!, user.roleId);
  const { path, expiresAt } = await createResetLink(user.id, 24 * 60, true);
  await audit(req, 'RESET_LINK', 'user', { id: user.id, label: user.name });
  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json({ path, expiresAt });
});

/** Téléphone perdu : retire la double authentification ; la personne la réactivera. */
router.post('/:id/reset-2fa', requirePerm('admin.users'), async (req, res) => {
  assertNotSelf(req.user!, String(req.params.id));
  const user = await prisma.user.findUnique({ where: { id: String(req.params.id) } });
  if (!user) throw notFound('Utilisateur');
  await assertManages(req.user!, user.roleId);
  await prisma.user.update({ where: { id: user.id }, data: { totpEnabledAt: null, totpSecret: null, totpLastStep: 0, recoveryCodes: [], sessionVersion: { increment: 1 } } });
  await audit(req, 'UPDATE', 'user', { id: user.id, label: user.name }, [{ field: 'twoFactor', from: !!user.totpEnabledAt, to: false }]);
  res.json({ ok: true });
});

export default router;
