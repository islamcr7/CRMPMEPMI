import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { HttpError, notFound, optId, optStr } from '../lib/http.js';
import { assertPerm, scope, type AuthUser } from '../middleware/auth.js';
import { audit, auditUpdate } from '../lib/audit.js';
import { computeTotals, lineSchema } from '../lib/documents.js';
import { assertRefs } from '../lib/scopeRefs.js';
import { nextOccurrence, today } from '../lib/recurring.js';

const router = Router();

const include = {
  company: { select: { id: true, name: true, email: true } },
  contact: { select: { id: true, firstName: true, lastName: true, email: true } },
  owner: { select: { id: true, name: true } },
  documents: { select: { id: true, number: true, status: true, total: true, issueDate: true }, orderBy: { recurringFor: 'desc' }, take: 5 },
} satisfies Prisma.RecurringInvoiceInclude;

// Même portée qu'une facture : les siennes, ou celles de ses entreprises
const where = (u: AuthUser) => scope.document(u) as Prisma.RecurringInvoiceWhereInput;

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date invalide')
  .transform((s) => new Date(`${s}T00:00:00Z`))
  .refine((d) => !Number.isNaN(d.getTime()) && d.getUTCFullYear() >= 2000 && d.getUTCFullYear() < 2100, 'Date invalide');

const schema = z.object({
  name: z.string().trim().min(1, 'Nom requis').max(200),
  companyId: z.string().min(1, 'Client requis'),
  contactId: optId,
  everyMonths: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
  nextDate: day,
  endDate: day.nullish(),
  autoIssue: z.boolean(),
  autoEmail: z.boolean(),
  active: z.boolean().optional(),
  notes: optStr(5000),
  lines: z.array(lineSchema).min(1, 'Au moins une ligne').max(200),
});

/** Émettre seul relève du même droit que cliquer sur « Émettre ». */
function check(u: AuthUser, d: { autoIssue: boolean; autoEmail: boolean; endDate?: Date | null; nextDate: Date; active?: boolean }) {
  if (d.autoIssue) assertPerm(u, 'invoices.edit');
  if (d.autoEmail && !d.autoIssue) throw new HttpError(400, 'L’envoi automatique suppose l’émission automatique');
  if (d.active !== false && d.nextDate < today()) throw new HttpError(400, 'La prochaine échéance ne peut pas être dans le passé');
  if (d.active !== false && d.endDate && d.endDate < d.nextDate) throw new HttpError(400, 'La date de fin précède la prochaine échéance');
}

async function find(id: string, u: AuthUser) {
  const r = await prisma.recurringInvoice.findFirst({ where: { id, ...where(u) }, include });
  if (!r) throw notFound('Récurrence');
  return r;
}
const ref = (r: { id: string; name: string }) => ({ id: r.id, label: r.name });

router.get('/', async (req, res) => {
  assertPerm(req.user!, 'invoices.view');
  res.json(await prisma.recurringInvoice.findMany({ where: where(req.user!), include, orderBy: [{ active: 'desc' }, { nextDate: 'asc' }] }));
});

router.get('/:id', async (req, res) => {
  assertPerm(req.user!, 'invoices.view');
  res.json(await find(String(req.params.id), req.user!));
});

router.post('/', async (req, res) => {
  const u = req.user!;
  assertPerm(u, 'invoices.view', 'invoices.create');
  const data = schema.parse(req.body);
  check(u, data);
  await assertRefs(u, data);
  const { subtotal, total } = computeTotals(data.lines);
  const r = await prisma.recurringInvoice.create({
    data: { ...data, lines: data.lines as unknown as Prisma.InputJsonValue, subtotal, total, dayOfMonth: data.nextDate.getUTCDate(), ownerId: u.id },
    include,
  });
  await audit(req, 'CREATE', 'recurring', ref(r));
  res.status(201).json(r);
});

router.patch('/:id', async (req, res) => {
  const u = req.user!;
  assertPerm(u, 'invoices.view', 'invoices.edit');
  const patch = schema.partial().parse(req.body);
  const before = await find(String(req.params.id), u);
  await assertRefs(u, patch, before);
  // Reprise après une pause : on repart à la prochaine échéance à venir, sans facturer la période d'arrêt
  if (patch.active && !before.active && !patch.nextDate) {
    let next = before.nextDate;
    while (next < today()) next = nextOccurrence(next, patch.everyMonths ?? before.everyMonths, before.dayOfMonth);
    patch.nextDate = next;
  }
  const merged = { ...before, ...patch };
  // Une échéance passée mais inchangée est celle que le prochain passage va traiter
  check(u, { ...merged, active: merged.active && (!!patch.nextDate || !!patch.active || patch.endDate !== undefined) ? true : false });
  if (patch.nextDate && patch.nextDate.getTime() !== before.nextDate.getTime() && (await prisma.document.count({ where: { recurringId: before.id, recurringFor: { gte: patch.nextDate } } }))) {
    throw new HttpError(409, 'Cette échéance est déjà facturée : choisissez une date plus lointaine');
  }
  const { lines, ...rest } = patch;
  const totals = lines && computeTotals(lines);
  const after = await prisma.recurringInvoice.update({
    where: { id: before.id },
    data: {
      ...rest,
      ...(lines && totals ? { lines: lines as unknown as Prisma.InputJsonValue, subtotal: totals.subtotal, total: totals.total } : {}),
      // Reprise calculée : le jour visé ne change pas (31 → 28 février ne devient pas « le 28 »)
      ...(req.body?.nextDate && patch.nextDate && patch.nextDate.getTime() !== before.nextDate.getTime() ? { dayOfMonth: patch.nextDate.getUTCDate() } : {}),
    },
    include,
  });
  await auditUpdate(req, 'recurring', ref(after), before, after, ['name', 'companyId', 'contactId', 'everyMonths', 'nextDate', 'endDate', 'active', 'autoIssue', 'autoEmail', 'notes', 'total']);
  res.json(after);
});

/** Les factures déjà créées sont conservées. */
router.delete('/:id', async (req, res) => {
  assertPerm(req.user!, 'invoices.view', 'invoices.delete');
  const r = await find(String(req.params.id), req.user!);
  await prisma.recurringInvoice.delete({ where: { id: r.id } });
  await audit(req, 'DELETE', 'recurring', ref(r));
  res.status(204).end();
});

export default router;
