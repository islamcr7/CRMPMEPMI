/* ======================================================================
 * Rapports de vente et objectifs.
 * - Chiffre d'affaires facturé HT = factures émises − avoirs, à leur date.
 * - Commercial = responsable de l'opportunité, sinon de l'entreprise, sinon
 *   auteur du document (une facture est souvent émise par la comptabilité).
 * - Objectifs mesurés sur les opportunités gagnées (HT).
 * ==================================================================== */
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { HttpError, notFound, qs } from '../lib/http.js';
import { requirePerm, type AuthUser } from '../middleware/auth.js';
import { dataFilters, documentWhere } from '../lib/visibility.js';
import { audit, type Change } from '../lib/audit.js';
import { sendCsv } from './csv.js';

const router = Router();
router.use(requirePerm('reports.view'));

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const monthsBetween = (from: Date, to: Date) => {
  const out: string[] = [];
  for (let d = new Date(from.getFullYear(), from.getMonth(), 1); d < to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) out.push(monthKey(d));
  return out;
};

/** ?from=AAAA-MM-JJ&to=AAAA-MM-JJ (jours inclus) ; par défaut l'année en cours. */
function period(req: Request) {
  const parse = (k: string) => {
    const v = qs(req, k);
    if (!v) return undefined;
    const d = /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00`) : new Date(NaN);
    if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Période invalide');
    return d;
  };
  const year = new Date().getFullYear();
  const from = parse('from') ?? new Date(year, 0, 1);
  const last = parse('to') ?? new Date(year, 11, 31);
  const to = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1); // borne exclue
  if (to <= from) throw new HttpError(400, 'Période invalide');
  if (monthsBetween(from, to).length > 60) throw new HttpError(400, 'Période trop longue : 5 ans maximum');
  return { from, to };
}

/** Période de comparaison : même durée juste avant, arrêtée au même avancement si la période est en cours. */
function previousPeriod(from: Date, to: Date) {
  const wholeMonths = from.getDate() === 1 && to.getDate() === 1;
  const n = monthsBetween(from, to).length;
  const back = (d: Date) => (wholeMonths ? new Date(d.getFullYear(), d.getMonth() - n, d.getDate()) : new Date(d.getTime() - (to.getTime() - from.getTime())));
  const now = new Date();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const start = back(from);
  const end = back(tomorrow > from && tomorrow < to ? tomorrow : to);
  return { from: start, to: end < from ? end : from };
}

const NO_OWNER = 'Non attribué';
const ownerSel = { select: { id: true, name: true } } as const;

async function salesReport(u: AuthUser, from: Date, to: Date) {
  const f = dataFilters(u);
  const seesInvoices = u.permissions.includes('invoices.view');
  const billed = (gte: Date, lt: Date): Prisma.DocumentWhereInput => ({
    AND: [documentWhere(u), { type: { in: ['INVOICE', 'CREDIT_NOTE'] }, status: { not: 'DRAFT' }, issueDate: { gte, lt } }],
  });
  const prev = previousPeriod(from, to);
  const [docs, previous, closed, open] = await Promise.all([
    seesInvoices
      ? prisma.document.findMany({
          where: billed(from, to),
          select: {
            type: true,
            subtotal: true,
            issueDate: true,
            company: { select: { id: true, name: true, owner: ownerSel } },
            owner: ownerSel,
            deal: { select: { owner: ownerSel } },
            // Un avoir est rattaché au commercial de la facture qu'il annule
            source: { select: { owner: ownerSel } },
            lines: { select: { description: true, quantity: true, unitPrice: true, product: { select: { id: true, name: true } } } },
          },
        })
      : [],
    seesInvoices ? prisma.document.groupBy({ by: ['type'], where: billed(prev.from, prev.to), _sum: { subtotal: true } }) : [],
    prisma.deal.findMany({
      where: { AND: [f.deal, { stage: { in: ['WON', 'LOST'] }, closedAt: { gte: from, lt: to } }] },
      select: { stage: true, amount: true, closedAt: true, owner: ownerSel },
    }),
    prisma.deal.findMany({ where: { AND: [f.deal, { stage: { notIn: ['WON', 'LOST'] } }] }, select: { amount: true, probability: true, expectedCloseDate: true } }),
  ]);

  const months = new Map(monthsBetween(from, to).map((m) => [m, { month: m, revenue: 0, won: 0 }]));
  const owners = new Map<string, { id: string | null; name: string; revenue: number; won: number; wonCount: number; lostCount: number }>();
  const customers = new Map<string, { id: string; name: string; revenue: number; invoices: number }>();
  const products = new Map<string, { key: string; productId: string | null; name: string; quantity: number; revenue: number }>();
  const ownerRow = (o: { id: string; name: string } | null | undefined) => {
    const k = o?.id ?? '';
    if (!owners.has(k)) owners.set(k, { id: o?.id ?? null, name: o?.name ?? NO_OWNER, revenue: 0, won: 0, wonCount: 0, lostCount: 0 });
    return owners.get(k)!;
  };

  // Lignes saisies avant le lien ligne ↔ produit : rapprochées par leur texte (« Nom » ou « Nom (unité) »)
  const byText = new Map<string, { id: string; name: string }>();
  for (const p of docs.length ? await prisma.product.findMany({ select: { id: true, name: true, unit: true } }) : []) {
    byText.set(p.name.toLowerCase(), p);
    if (p.unit) byText.set(`${p.name} (${p.unit})`.toLowerCase(), p);
  }

  let revenue = 0;
  let invoiceCount = 0;
  for (const d of docs) {
    const sign = d.type === 'CREDIT_NOTE' ? -1 : 1;
    const amount = sign * Number(d.subtotal);
    revenue += amount;
    if (sign > 0) invoiceCount++;
    months.get(monthKey(d.issueDate))!.revenue += amount;
    ownerRow(d.deal?.owner ?? d.company.owner ?? d.source?.owner ?? d.owner).revenue += amount;
    const c = customers.get(d.company.id) ?? { id: d.company.id, name: d.company.name, revenue: 0, invoices: 0 };
    c.revenue += amount;
    if (sign > 0) c.invoices++;
    customers.set(c.id, c);
    for (const l of d.lines) {
      // Ligne du catalogue : regroupée par produit ; ligne libre : par première ligne du texte
      const text = l.description.split('\n')[0].trim();
      const product = l.product ?? byText.get(text.toLowerCase());
      const key = product ? `p:${product.id}` : `t:${text.toLowerCase()}`;
      const p = products.get(key) ?? { key, productId: product?.id ?? null, name: product?.name ?? text, quantity: 0, revenue: 0 };
      p.quantity += sign * Number(l.quantity);
      p.revenue += sign * round2(Number(l.quantity) * Number(l.unitPrice));
      products.set(key, p);
    }
  }
  let won = 0;
  let wonCount = 0;
  let lostCount = 0;
  for (const d of closed) {
    const o = ownerRow(d.owner);
    if (d.stage === 'LOST') {
      lostCount++;
      o.lostCount++;
      continue;
    }
    won += Number(d.amount);
    wonCount++;
    o.won += Number(d.amount);
    o.wonCount++;
    months.get(monthKey(d.closedAt!))!.won += Number(d.amount);
  }

  // Prévisions : opportunités en cours, par mois de clôture prévue (indépendant de la période)
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const horizon = monthsBetween(start, new Date(now.getFullYear(), now.getMonth() + 6, 1));
  const bucket = () => ({ amount: 0, weighted: 0, count: 0 });
  const forecast = new Map(horizon.map((m) => [m, { month: m, ...bucket() }]));
  const [late, later, undated] = [bucket(), bucket(), bucket()];
  for (const d of open) {
    const b = !d.expectedCloseDate ? undated : d.expectedCloseDate < start ? late : (forecast.get(monthKey(d.expectedCloseDate)) ?? later);
    b.amount += Number(d.amount);
    b.weighted += (Number(d.amount) * d.probability) / 100;
    b.count++;
  }

  const rate = (w: number, l: number) => (w + l ? Math.round((w / (w + l)) * 100) : null);
  const clean = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? round2(v) : v])) as T;
  const prevSum = (type: string) => Number(previous.find((p) => p.type === type)?._sum.subtotal ?? 0);
  return {
    seesInvoices,
    totals: clean({ revenue, previousRevenue: prevSum('INVOICE') - prevSum('CREDIT_NOTE'), invoiceCount, won, wonCount, lostCount, winRate: rate(wonCount, lostCount) }),
    months: [...months.values()].map(clean),
    owners: [...owners.values()].map((o) => ({ ...clean(o), winRate: rate(o.wonCount, o.lostCount) })).sort((a, b) => b.revenue - a.revenue || b.won - a.won),
    customers: [...customers.values()].map(clean).sort((a, b) => b.revenue - a.revenue),
    products: [...products.values()].map(clean).sort((a, b) => b.revenue - a.revenue),
    forecast: { months: [...forecast.values()].map(clean), late: clean(late), later: clean(later), undated: clean(undated) },
  };
}

router.get('/', async (req, res) => {
  const { from, to } = period(req);
  const r = await salesReport(req.user!, from, to);
  res.json({ ...r, customers: r.customers.slice(0, 20), products: r.products.slice(0, 20), customerCount: r.customers.length, productCount: r.products.length });
});

router.get('/export/:view', requirePerm('data.export'), async (req, res) => {
  const { from, to } = period(req);
  const r = await salesReport(req.user!, from, to);
  switch (req.params.view) {
    case 'months':
      return sendCsv(res, 'ventes-par-mois', ['Mois', 'CA facturé HT', 'Opportunités gagnées HT'], r.months.map((m) => [m.month, m.revenue, m.won]));
    case 'owners':
      return sendCsv(res, 'ventes-par-commercial', ['Commercial', 'CA facturé HT', 'Gagné HT', 'Gagnées', 'Perdues', 'Taux de réussite %'], r.owners.map((o) => [o.name, o.revenue, o.won, o.wonCount, o.lostCount, o.winRate]));
    case 'customers':
      return sendCsv(res, 'ventes-par-client', ['Client', 'CA facturé HT', 'Factures'], r.customers.map((c) => [c.name, c.revenue, c.invoices]));
    case 'products':
      return sendCsv(res, 'ventes-par-produit', ['Produit ou prestation', 'Quantité', 'CA facturé HT'], r.products.map((p) => [p.name, p.quantity, p.revenue]));
    default:
      throw notFound('Rapport');
  }
});

/* ---------------- Objectifs ---------------- */

const yearSchema = z.coerce.number().int().min(2000).max(2100);

router.get('/targets', async (req, res) => {
  const u = req.user!;
  const year = yearSchema.parse(qs(req, 'year') ?? new Date().getFullYear());
  const mine = u.scope === 'OWN' ? { id: u.id } : {};
  const [users, targets, deals] = await Promise.all([
    prisma.user.findMany({ where: mine, select: { id: true, name: true, active: true }, orderBy: { name: 'asc' } }),
    prisma.salesTarget.findMany({ where: { month: { startsWith: `${year}-` }, ...(u.scope === 'OWN' ? { userId: u.id } : {}) } }),
    prisma.deal.findMany({
      where: { AND: [dataFilters(u).deal, { stage: 'WON', closedAt: { gte: new Date(year, 0, 1), lt: new Date(year + 1, 0, 1) } }] },
      select: { ownerId: true, amount: true, closedAt: true },
    }),
  ]);
  const rows = users.map((user) => {
    const goals = Array<number>(12).fill(0);
    const achieved = Array<number>(12).fill(0);
    for (const x of targets) if (x.userId === user.id) goals[Number(x.month.slice(5)) - 1] = Number(x.amount);
    for (const d of deals) if (d.ownerId === user.id) achieved[d.closedAt!.getMonth()] = round2(achieved[d.closedAt!.getMonth()] + Number(d.amount));
    return { user, goals, achieved };
  });
  // Un compte désactivé n'apparaît que s'il a un objectif ou des ventes cette année-là
  res.json({ year, rows: rows.filter((r) => r.user.active || [...r.goals, ...r.achieved].some((v) => v > 0)) });
});

const targetSchema = z.object({
  userId: z.string().min(1),
  year: yearSchema,
  goals: z.array(z.coerce.number().min(0).max(1e12)).length(12),
});

router.put('/targets', requirePerm('reports.targets'), async (req, res) => {
  const { userId, year, goals } = targetSchema.parse(req.body);
  if (req.user!.scope === 'OWN' && userId !== req.user!.id) throw notFound('Utilisateur');
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  if (!user) throw notFound('Utilisateur');
  const month = (i: number) => `${year}-${String(i + 1).padStart(2, '0')}`;
  const before = new Map((await prisma.salesTarget.findMany({ where: { userId, month: { startsWith: `${year}-` } } })).map((x) => [x.month, Number(x.amount)]));
  await prisma.$transaction([
    prisma.salesTarget.deleteMany({ where: { userId, month: { startsWith: `${year}-` } } }),
    prisma.salesTarget.createMany({ data: goals.map((amount, i) => ({ userId, month: month(i), amount: round2(amount) })).filter((x) => x.amount > 0) }),
  ]);
  const changes: Change[] = goals.map((g, i) => ({ field: 'month', label: month(i), from: before.get(month(i)) ?? 0, to: round2(g) })).filter((c) => c.from !== c.to);
  if (changes.length) await audit(req, 'UPDATE', 'target', { id: userId, label: `${user.name} – ${year}` }, changes);
  res.status(204).end();
});

export default router;
