/* ======================================================================
 * Journal d'audit : qui a fait quoi, quand, et quelles valeurs ont changé.
 * Les noms (responsable, entreprise…) sont enregistrés tels quels : le journal
 * reste lisible même si la fiche ou l'utilisateur est supprimé ensuite.
 * ==================================================================== */
import type { Request } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';
import { isAiCall } from './internal.js';
import { clip } from './http.js';

export type AuditEntity =
  | 'company' | 'contact' | 'deal' | 'activity' | 'document' | 'product'
  | 'user' | 'role' | 'settings' | 'target' | 'customField' | 'import'
  | 'recurring' | 'automation';
export type AuditAction =
  | 'CREATE' | 'UPDATE' | 'DELETE' | 'STATUS' | 'EMAIL' | 'REMIND' | 'PAYMENT' | 'PAYMENT_DELETE'
  | 'CREDIT' | 'CONVERT' | 'IMPORT' | 'ATTACH' | 'DETACH' | 'MERGE' | 'SHARE' | 'UNSHARE' | 'ACCEPT' | 'REFUSE' | 'RESET_LINK' | 'LOGIN' | 'LOGIN_FAILED';

type Value = string | number | boolean | null;
export interface Change {
  field: string;
  /** Libellé propre à l'entreprise (champ personnalisé) */
  label?: string;
  from: Value;
  to: Value;
}

export async function audit(
  req: Request,
  action: AuditAction,
  entity: AuditEntity,
  record: { id?: string | null; label: string },
  changes: Change[] = [],
) {
  await auditAs({ id: req.user!.id, name: req.user!.name, viaAi: isAiCall(req) }, action, entity, record, changes);
}

/** Acteur hors session : client en ligne, automatisation, réinitialisation du mot de passe. */
export async function auditAs(
  who: { id: string | null; name: string; viaAi?: boolean },
  action: AuditAction,
  entity: AuditEntity,
  record: { id?: string | null; label: string },
  changes: Change[] = [],
) {
  await prisma.auditLog.create({
    data: {
      userId: who.id,
      userName: clip(who.name, 200),
      viaAi: who.viaAi ?? false,
      action,
      entity,
      entityId: record.id ?? null,
      label: clip(record.label, 300),
      changes: changes as unknown as Prisma.InputJsonValue,
    },
  });
}

const MAX = 500;
function plain(v: unknown): Value {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Prisma.Decimal) return v.toNumber();
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  const s = Array.isArray(v) ? v.join(', ') : String(v);
  return s.length > MAX ? `${clip(s, MAX)}…` : s;
}

const person = (c: { firstName: string; lastName: string } | null) => (c ? `${c.firstName} ${c.lastName}` : null);
/** Champs « référence » : on enregistre le nom plutôt que l'identifiant. */
const REFS: Record<string, (id: string) => Promise<string | null>> = {
  ownerId: async (id) => (await prisma.user.findUnique({ where: { id }, select: { name: true } }))?.name ?? null,
  assigneeId: async (id) => (await prisma.user.findUnique({ where: { id }, select: { name: true } }))?.name ?? null,
  roleId: async (id) => (await prisma.appRole.findUnique({ where: { id }, select: { name: true } }))?.name ?? null,
  companyId: async (id) => (await prisma.company.findUnique({ where: { id }, select: { name: true } }))?.name ?? null,
  contactId: async (id) => person(await prisma.contact.findUnique({ where: { id }, select: { firstName: true, lastName: true } })),
  dealId: async (id) => (await prisma.deal.findUnique({ where: { id }, select: { title: true } }))?.title ?? null,
};

/** Différences entre deux états d'une fiche, limitées aux champs indiqués. */
export async function diff(before: object, after: object, fields: string[]): Promise<Change[]> {
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  const out: Change[] = [];
  for (const field of fields) {
    // Comparaison sur les valeurs complètes : un texte long modifié après 500 caractères compte aussi
    const same = (v: unknown) => (v instanceof Date ? v.toISOString() : v instanceof Prisma.Decimal ? v.toNumber() : Array.isArray(v) ? v.join('\n') : v === '' ? null : v ?? null);
    if (same(b[field]) === same(a[field])) continue;
    let from = plain(b[field]);
    let to = plain(a[field]);
    const ref = REFS[field];
    if (ref) {
      if (typeof from === 'string') from = (await ref(from)) ?? from;
      if (typeof to === 'string') to = (await ref(to)) ?? to;
    }
    out.push({ field, from, to });
  }
  return out;
}

/** Enregistre une modification, sauf si rien n'a changé. */
export async function auditUpdate(
  req: Request,
  entity: AuditEntity,
  record: { id: string; label: string },
  before: object,
  after: object,
  fields: string[],
  extra: Change[] = [],
) {
  const changes = [...(await diff(before, after, fields)), ...extra];
  if (changes.length) await audit(req, 'UPDATE', entity, record, changes);
}
