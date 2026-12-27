import type { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';

/** Le texte est composé par l'interface (client/src/lib/notifications.ts), dans la langue de chacun. */
export type NotificationKind =
  | 'QUOTE_ACCEPTED' | 'QUOTE_REFUSED' | 'TASK_ASSIGNED' | 'DEAL_ASSIGNED' | 'TASK_AUTO'
  | 'INVOICE_CREATED' | 'INVOICE_REMINDED' | 'AUTOMATION_ERROR';

export async function notify(userIds: (string | null | undefined)[], kind: NotificationKind, params: Record<string, string | number>, link?: string) {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  if (!ids.length) return;
  const active = await prisma.user.findMany({ where: { id: { in: ids }, active: true }, select: { id: true } });
  await prisma.notification.createMany({ data: active.map((u) => ({ userId: u.id, kind, params: params as Prisma.InputJsonValue, link })) });
}

/** Responsable d'une fiche ou, à défaut, les administrateurs. */
export async function ownerOrAdmins(...owners: (string | null | undefined)[]) {
  const id = owners.find(Boolean);
  if (id && (await prisma.user.count({ where: { id, active: true } }))) return [id];
  return (await prisma.user.findMany({ where: { active: true, role: { system: true } }, select: { id: true } })).map((u) => u.id);
}
