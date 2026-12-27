/* ======================================================================
 * Doublons : fiches qui partagent un email, un téléphone, un identifiant
 * fiscal, un site ou un nom, et fusion vers une fiche conservée.
 * ==================================================================== */
import { Router } from 'express';
import { z } from 'zod';
import type { Company, Contact, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { HttpError, notFound } from '../lib/http.js';
import { assertPerm, scope } from '../middleware/auth.js';
import { audit, diff, type Change } from '../lib/audit.js';

const router = Router();

const plain = (s: string | null) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const squash = (s: string | null) => plain(s).replace(/[^\p{L}\p{N}]/gu, '');
const LEGAL = /\b(sarl|sas|sasu|eurl|sa|spa|snc|sci|ei|eirl|gmbh|ltd|limited|inc|llc|ets|etablissements|societe|ste|groupe)\b/g;
const companyName = (s: string) => squash(plain(s).replace(/\./g, '').replace(LEGAL, ' ')) || squash(s);
/** 9 derniers chiffres : « 06 12… » et « +33 6 12… » se rejoignent. */
const phone = (s: string | null) => {
  const d = (s ?? '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-9) : '';
};
const site = (s: string | null) => plain(s).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');

type Reason = 'email' | 'phone' | 'name' | 'taxId' | 'website';
type Key = [Reason, string];
const companyKeys = (c: Company): Key[] => [['name', companyName(c.name)], ['taxId', squash(c.taxId)], ['email', plain(c.email)], ['phone', phone(c.phone)], ['website', site(c.website)]];
const contactKeys = (c: Contact): Key[] => {
  // Prénom et nom inversés comptent aussi
  const name = [squash(c.firstName), squash(c.lastName)].sort().join('|');
  return [['name', name.length > 1 ? name : ''], ['email', plain(c.email)], ['phone', phone(c.phone)]];
};

/** Regroupe les fiches reliées par au moins un critère commun. */
function group<T extends { id: string; createdAt: Date }>(items: T[], keys: (t: T) => Key[]) {
  const parent = new Map(items.map((i) => [i.id, i.id]));
  const root = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(id, r);
    return r;
  };
  const seen = new Map<string, string>();
  const links: [string, Reason][] = [];
  for (const it of items) {
    for (const [reason, value] of keys(it)) {
      if (!value) continue;
      const k = `${reason}:${value}`;
      const other = seen.get(k);
      if (other) {
        parent.set(root(it.id), root(other));
        links.push([it.id, reason]);
      } else seen.set(k, it.id);
    }
  }
  const groups = new Map<string, { items: T[]; reasons: Set<Reason> }>();
  for (const it of items) {
    const r = root(it.id);
    if (!groups.has(r)) groups.set(r, { items: [], reasons: new Set() });
    groups.get(r)!.items.push(it);
  }
  for (const [id, reason] of links) groups.get(root(id))!.reasons.add(reason);
  return [...groups.values()].filter((g) => g.items.length > 1).map((g) => ({ reasons: [...g.reasons], items: g.items.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()) }));
}

const entity = z.enum(['company', 'contact']);
const count = { select: { deals: true, activities: true, documents: true } } as const;

router.get('/:entity', async (req, res) => {
  const kind = entity.parse(req.params.entity);
  const u = req.user!;
  assertPerm(u, kind === 'company' ? 'companies.view' : 'contacts.view');
  const owner = { select: { id: true, name: true } } as const;
  const groups =
    kind === 'company'
      ? group(await prisma.company.findMany({ where: scope.company(u), include: { owner, _count: { select: { ...count.select, contacts: true } } }, take: 20_000 }), companyKeys)
      : group(await prisma.contact.findMany({ where: scope.contact(u), include: { owner, company: { select: { id: true, name: true } }, _count: count }, take: 20_000 }), contactKeys);
  res.json({ total: groups.length, groups: groups.slice(0, 100) });
});

const mergeSchema = z.object({ keepId: z.string().min(1), mergeIds: z.array(z.string().min(1)).min(1).max(20) });

const FIELDS = {
  company: ['taxId', 'industry', 'size', 'email', 'phone', 'website', 'address', 'city', 'country', 'ownerId'],
  contact: ['email', 'phone', 'position', 'source', 'companyId', 'ownerId'],
} as const;
const STATUS_RANK = { INACTIVE: 0, LEAD: 1, PROSPECT: 2, CUSTOMER: 3 } as const;

/** Champs vides de la fiche conservée complétés par les autres ; notes mises bout à bout. */
function fill(keep: Record<string, unknown>, others: Record<string, unknown>[], fields: readonly string[]) {
  const data: Record<string, unknown> = {};
  for (const f of fields) if (!keep[f]) data[f] = others.find((o) => o[f])?.[f] ?? null;
  const notes = [keep, ...others].map((r) => String(r.notes ?? '').trim()).filter((n, i, all) => n && all.indexOf(n) === i).join('\n\n');
  // Limite des formulaires : au-delà, la fiche ne pourrait plus être enregistrée
  if (notes.length > 5000) throw new HttpError(409, 'Les notes réunies dépassent 5000 caractères : raccourcissez-les avant de fusionner');
  data.notes = notes || null;
  data.custom = Object.assign({}, ...[...others].reverse().map((o) => o.custom), keep.custom);
  return data;
}

/** Valeurs de la fiche absorbée que la fiche conservée n'a pas reprises : elles restent lisibles dans le journal. */
async function discarded(o: Company | Contact, kept: Company | Contact, fields: readonly string[]): Promise<Change[]> {
  const out = (await diff(o, kept, ['name', 'firstName', 'lastName', 'status', ...fields])).filter((c) => c.from !== null);
  const [mine, theirs] = [o.custom, kept.custom].map((v) => (v ?? {}) as Record<string, string | number | boolean | null>);
  const lost = Object.keys(mine).filter((k) => mine[k] !== null && mine[k] !== theirs[k]);
  if (!lost.length) return out;
  const defs = await prisma.customField.findMany({ where: { id: { in: lost } } });
  return [...out, ...defs.map((f) => ({ field: 'custom', label: f.label, from: mine[f.id], to: theirs[f.id] ?? null }))];
}

router.post('/:entity/merge', async (req, res) => {
  const kind = entity.parse(req.params.entity);
  const { keepId, mergeIds } = mergeSchema.parse(req.body);
  const u = req.user!;
  const module = kind === 'company' ? 'companies' : 'contacts';
  assertPerm(u, `${module}.view`, `${module}.edit`, `${module}.delete`);
  const ids = [...new Set(mergeIds)];
  if (ids.includes(keepId)) throw new HttpError(400, 'La fiche conservée ne peut pas être fusionnée avec elle-même');
  const all = [keepId, ...ids].sort();
  const label = (r: Company | Contact) => ('name' in r ? r.name : `${r.firstName} ${r.lastName}`);

  const { keep, others, kept } = await prisma.$transaction(async (tx) => {
    if (kind === 'company') {
      await tx.$queryRaw`SELECT "id" FROM "Company" WHERE "id" = ANY(${all}) ORDER BY "id" FOR UPDATE`;
      const rows = await tx.company.findMany({ where: { id: { in: all }, ...scope.company(u) } });
      if (rows.length !== all.length) throw notFound('Entreprise');
      const keep = rows.find((r) => r.id === keepId)!;
      const others = ids.map((id) => rows.find((r) => r.id === id)!);
      const where = { companyId: { in: ids } };
      const data = { companyId: keepId };
      await tx.contact.updateMany({ where, data });
      await tx.deal.updateMany({ where, data });
      await tx.activity.updateMany({ where, data });
      await tx.document.updateMany({ where, data });
      await tx.attachment.updateMany({ where, data });
      await tx.recurringInvoice.updateMany({ where, data });
      const kept = await tx.company.update({ where: { id: keepId }, data: fill(keep as never, others as never, FIELDS.company) as Prisma.CompanyUncheckedUpdateInput });
      await tx.company.deleteMany({ where: { id: { in: ids } } });
      return { keep, others, kept };
    }
    await tx.$queryRaw`SELECT "id" FROM "Contact" WHERE "id" = ANY(${all}) ORDER BY "id" FOR UPDATE`;
    const rows = await tx.contact.findMany({ where: { id: { in: all }, ...scope.contact(u) } });
    if (rows.length !== all.length) throw notFound('Contact');
    const keep = rows.find((r) => r.id === keepId)!;
    const others = ids.map((id) => rows.find((r) => r.id === id)!);
    const where = { contactId: { in: ids } };
    const data = { contactId: keepId };
    await tx.deal.updateMany({ where, data });
    await tx.activity.updateMany({ where, data });
    await tx.document.updateMany({ where, data });
    await tx.attachment.updateMany({ where, data });
    await tx.recurringInvoice.updateMany({ where, data });
    const status = rows.map((r) => r.status).sort((a, b) => STATUS_RANK[b] - STATUS_RANK[a])[0];
    const kept = await tx.contact.update({ where: { id: keepId }, data: { ...fill(keep as never, others as never, FIELDS.contact), status } as Prisma.ContactUncheckedUpdateInput });
    await tx.contact.deleteMany({ where: { id: { in: ids } } });
    return { keep, others, kept };
  }, { timeout: 30_000 });

  await audit(req, 'MERGE', kind, { id: keepId, label: label(keep) }, [{ field: 'merged', from: null, to: others.map(label).join(', ') }]);
  // Chaque fiche absorbée garde une trace dans le journal
  for (const o of others) await audit(req, 'DELETE', kind, { id: o.id, label: label(o) }, [{ field: 'mergedInto', from: null, to: label(keep) }, ...(await discarded(o, kept, FIELDS[kind]))]);
  res.json({ id: keepId, merged: others.length });
});

export default router;
