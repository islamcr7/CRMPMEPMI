import { z } from 'zod';
import { config } from '../config.js';
import { prisma } from './prisma.js';
import { newToken, sha256 } from './secrets.js';

/** bcrypt ignore ce qui dépasse 72 octets : on refuse plutôt que de tronquer en silence. */
export const passwordSchema = z
  .string()
  .min(8, 'Au moins 8 caractères')
  .refine((p) => Buffer.byteLength(p) <= 72, 'Mot de passe trop long (72 caractères maximum)');

/**
 * Nouveau lien à usage unique. Le jeton est après « # » : il n'atteint aucun journal.
 * Les liens précédents ne sont annulés que sur demande : « mot de passe oublié » est ouvert à tous
 * et ne doit pas pouvoir annuler le lien donné par un administrateur.
 */
export async function createResetLink(userId: string, minutes: number, replace = false) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + minutes * 60_000);
  await prisma.$transaction([
    ...(replace ? [prisma.passwordReset.deleteMany({ where: { userId } })] : []),
    prisma.passwordReset.create({ data: { userId, tokenHash: sha256(token), expiresAt } }),
  ]);
  return { path: `/reset#${token}`, url: `${config.appUrl}/reset#${token}`, expiresAt };
}
