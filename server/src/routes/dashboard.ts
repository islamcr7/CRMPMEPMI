import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { dataFilters } from '../lib/visibility.js';

const router = Router();

const STAGES = ['NEW', 'QUALIFIED', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST'] as const;

router.get('/', async (req, res) => {
  const now = new Date();
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today.getTime() + 86400000);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  // Période des graphiques : 6 ou 12 mois (paramètre ?months=)
  const monthsCount = Number(req.query.months) === 12 ? 12 : 6;
  const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - (monthsCount - 1), 1);
  const yearStart = new Date(now.getFullYear(), 0, 1);
  const userId = req.user!.id;
  // Chiffres limités à ce que le rôle peut voir (droits de lecture + portée)
  const f = dataFilters(req.user!);

  const [
    contactsTotal,
    contactsNew,
    companiesTotal,
    byStage,
    wonRecent,
    overdueCount,
    myTasks,
    unpaid,
    overdueInvoices,
    paidThisYear,
    recentActivities,
  ] = await Promise.all([
    prisma.contact.count({ where: f.contact }),
    prisma.contact.count({ where: { AND: [f.contact, { createdAt: { gte: monthStart } }] } }),
    prisma.company.count({ where: f.company }),
    prisma.deal.groupBy({ by: ['stage'], where: f.deal, _count: { _all: true }, _sum: { amount: true } }),
    prisma.deal.findMany({
      where: { AND: [f.deal, { stage: 'WON', closedAt: { gte: sixMonthsAgo } }] },
      select: { amount: true, closedAt: true },
    }),
    prisma.activity.count({ where: { AND: [f.activity, { done: false, dueDate: { lt: today } }] } }),
    prisma.activity.findMany({
      where: { AND: [f.activity, { assigneeId: userId, done: false, dueDate: { lt: tomorrow } }] },
      orderBy: { dueDate: 'asc' },
      take: 10,
      include: {
        company: { select: { id: true, name: true } },
        contact: { select: { id: true, firstName: true, lastName: true } },
        deal: { select: { id: true, title: true } },
      },
    }),
    prisma.document.aggregate({ where: { AND: [f.invoice, { status: 'SENT' }] }, _sum: { total: true, amountPaid: true }, _count: true }),
    prisma.document.aggregate({
      where: { AND: [f.invoice, { status: 'SENT', dueDate: { lt: now } }] },
      _sum: { total: true, amountPaid: true },
      _count: true,
    }),
    // Encaissements réels de l'année (paiements, y compris partiels)
    prisma.payment.aggregate({ where: { date: { gte: yearStart }, document: { AND: [f.invoice, { status: { not: 'CANCELLED' } }] } }, _sum: { amount: true } }),
    prisma.activity.findMany({
      where: { AND: [f.activity, { done: true }] },
      orderBy: { completedAt: 'desc' },
      take: 8,
      include: {
        assignee: { select: { id: true, name: true } },
        company: { select: { id: true, name: true } },
        contact: { select: { id: true, firstName: true, lastName: true } },
      },
    }),
  ]);

  const stages = STAGES.map((stage) => {
    const row = byStage.find((r) => r.stage === stage);
    return { stage, count: row?._count._all ?? 0, amount: Number(row?._sum.amount ?? 0) };
  });

  const openDeals = await prisma.deal.findMany({
    where: { AND: [f.deal, { stage: { notIn: ['WON', 'LOST'] } }] },
    select: { amount: true, probability: true },
  });
  const pipelineValue = openDeals.reduce((s, d) => s + Number(d.amount), 0);
  const weightedValue = openDeals.reduce((s, d) => s + (Number(d.amount) * d.probability) / 100, 0);

  // Séries mensuelles : opportunités gagnées (HT) et encaissements (TTC)
  const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const months: { month: string; amount: number; collected: number; wonCount: number }[] = [];
  for (let i = monthsCount - 1; i >= 0; i--) {
    months.push({ month: monthKey(new Date(now.getFullYear(), now.getMonth() - i, 1)), amount: 0, collected: 0, wonCount: 0 });
  }
  for (const d of wonRecent) {
    const m = d.closedAt && months.find((x) => x.month === monthKey(d.closedAt!));
    if (m) {
      m.amount += Number(d.amount);
      m.wonCount++;
    }
  }
  const payments = await prisma.payment.findMany({
    where: { date: { gte: sixMonthsAgo }, document: { AND: [f.invoice, { status: { not: 'CANCELLED' } }] } },
    select: { amount: true, date: true },
  });
  for (const p of payments) {
    const m = months.find((x) => x.month === monthKey(p.date));
    if (m) m.collected += Number(p.amount);
  }

  // Progression de la prise en main (guide « Premiers pas »)
  const [org, productsCount, quotesCount, usersCount, dealsCount] = await Promise.all([
    prisma.organization.findUnique({ where: { id: 'default' } }),
    prisma.product.count(),
    prisma.document.count({ where: { type: 'QUOTE' } }),
    prisma.user.count({ where: { active: true } }),
    prisma.deal.count(),
  ]);
  const setup = {
    orgConfigured: !!org && org.name !== 'Mon entreprise' && !!org.address,
    contacts: contactsTotal > 0,
    deals: dealsCount > 0,
    products: productsCount > 0,
    quotes: quotesCount > 0,
    team: usersCount > 1,
  };

  // Objectif personnel du mois (opportunités gagnées, HT)
  const goal = await prisma.salesTarget.findUnique({ where: { userId_month: { userId, month: monthKey(now) } } });
  const mine = goal && (await prisma.deal.aggregate({ where: { ownerId: userId, stage: 'WON', closedAt: { gte: monthStart } }, _sum: { amount: true } }));
  const target = goal && mine ? { goal: Number(goal.amount), achieved: Number(mine._sum.amount ?? 0) } : null;

  const won = stages.find((s) => s.stage === 'WON')!;
  const lost = stages.find((s) => s.stage === 'LOST')!;
  const winRate = won.count + lost.count > 0 ? Math.round((won.count / (won.count + lost.count)) * 100) : null;

  res.json({
    contacts: { total: contactsTotal, newThisMonth: contactsNew },
    companiesTotal,
    target,
    setup,
    pipeline: { openCount: openDeals.length, value: pipelineValue, weighted: Math.round(weightedValue), winRate },
    stages,
    wonByMonth: months,
    wonThisMonth: months[months.length - 1].amount,
    activities: { overdue: overdueCount, myTasks, recent: recentActivities },
    invoices: {
      unpaidCount: unpaid._count,
      unpaidTotal: Number(unpaid._sum.total ?? 0) - Number(unpaid._sum.amountPaid ?? 0),
      overdueCount: overdueInvoices._count,
      overdueTotal: Number(overdueInvoices._sum.total ?? 0) - Number(overdueInvoices._sum.amountPaid ?? 0),
      paidThisYear: Number(paidThisYear._sum.amount ?? 0),
    },
  });
});

export default router;
