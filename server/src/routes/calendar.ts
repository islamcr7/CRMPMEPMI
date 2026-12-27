import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { HttpError, notFound } from '../lib/http.js';
import { can, requireAuth, requirePerm, scope } from '../middleware/auth.js';
import { dataFilters } from '../lib/visibility.js';
import { newToken, sha256 } from '../lib/secrets.js';
import { toIcs, type IcsEvent } from '../lib/ics.js';

const router = Router();
const DAY = 86400000;
const DEFAULT_MINUTES = 30;

const people = { company: { select: { id: true, name: true } }, contact: { select: { id: true, firstName: true, lastName: true } }, deal: { select: { id: true, title: true } }, assignee: { select: { id: true, name: true } } } as const;

/** Description utile dans un agenda externe : client, contact, notes. */
const describe = (a: { description: string | null; company: { name: string } | null; contact: { firstName: string; lastName: string } | null }) =>
  [a.company?.name, a.contact && `${a.contact.firstName} ${a.contact.lastName}`, a.description].filter(Boolean).join('\n');

const toEvent = (a: { id: string; subject: string; dueDate: Date | null; duration: number | null; done: boolean; updatedAt: Date } & Parameters<typeof describe>[0]): IcsEvent => ({
  id: a.id, title: a.subject, start: a.dueDate!, minutes: a.duration ?? DEFAULT_MINUTES, description: describe(a), done: a.done, updated: a.updatedAt,
});

/** Agenda partagé : lu par Google ou Outlook, donc sans session. Le jeton de l'adresse fait foi. */
router.get('/feed/:file', async (req, res) => {
  const token = String(req.params.file).replace(/\.ics$/, '');
  const user = token.length >= 40 ? await prisma.user.findUnique({ where: { calendarHash: sha256(token) }, include: { role: true } }) : null;
  if (!user?.active || !user.role.permissions.includes('activities.view')) throw notFound('Agenda');
  const now = Date.now();
  const items = await prisma.activity.findMany({
    where: { assigneeId: user.id, type: { not: 'NOTE' }, dueDate: { gte: new Date(now - 90 * DAY), lt: new Date(now + 366 * DAY) } },
    include: people, orderBy: { dueDate: 'asc' }, take: 2000,
  });
  res.setHeader('Cache-Control', 'private, no-store');
  res.type('text/calendar; charset=utf-8').send(toIcs(`CRM – ${user.name}`, items.map(toEvent)));
});

router.use(requireAuth);

/** Nouvelle adresse d'agenda : remplace la précédente et n'est montrée qu'une fois. */
router.post('/feed', requirePerm('activities.view'), async (req, res) => {
  const token = newToken();
  await prisma.user.update({ where: { id: req.user!.id }, data: { calendarHash: sha256(token) } });
  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json({ path: `/api/calendar/feed/${token}.ics` });
});
router.delete('/feed', async (req, res) => {
  await prisma.user.update({ where: { id: req.user!.id }, data: { calendarHash: null } });
  res.status(204).end();
});

router.get('/activities/:id/ics', requirePerm('activities.view'), async (req, res) => {
  const a = await prisma.activity.findFirst({ where: { id: String(req.params.id), ...scope.activity(req.user!) }, include: people });
  if (!a) throw notFound('Activité');
  if (!a.dueDate) throw new HttpError(409, 'Cette activité n’a pas de date');
  res.attachment('rendez-vous.ics').type('text/calendar; charset=utf-8').send(toIcs('CRM', [toEvent(a)]));
});

const when = z.coerce.date().refine((d) => d.getUTCFullYear() >= 1970 && d.getUTCFullYear() <= 2200, 'Date invalide');
const range = z.object({ from: when, to: when, assigneeId: z.string().optional() });

/** Activités datées et échéances (factures, devis, opportunités) d'une période. */
router.get('/', async (req, res) => {
  const { from, to, assigneeId } = range.parse(req.query);
  if (to <= from || to.getTime() - from.getTime() > 62 * DAY) throw new HttpError(400, 'Période invalide : 2 mois maximum');
  const u = req.user!;
  const f = dataFilters(u);
  const at = { gte: from, lt: to };
  const [activities, documents, deals] = await Promise.all([
    can(u, 'activities.view')
      ? prisma.activity.findMany({ where: { AND: [f.activity, { type: { not: 'NOTE' }, dueDate: at, ...(assigneeId ? { assigneeId } : {}) }] }, include: people, orderBy: { dueDate: 'asc' }, take: 1000 })
      : [],
    prisma.document.findMany({
      where: { AND: [{ OR: [f.invoice, f.quote] }, { status: 'SENT', dueDate: at, ...(assigneeId ? { ownerId: assigneeId } : {}) }] },
      select: { id: true, type: true, number: true, dueDate: true, total: true, amountPaid: true, company: { select: { name: true } } }, orderBy: { dueDate: 'asc' }, take: 500,
    }),
    prisma.deal.findMany({
      where: { AND: [f.deal, { stage: { notIn: ['WON', 'LOST'] }, expectedCloseDate: at, ...(assigneeId ? { ownerId: assigneeId } : {}) }] },
      select: { id: true, title: true, expectedCloseDate: true, amount: true }, orderBy: { expectedCloseDate: 'asc' }, take: 500,
    }),
  ]);
  res.json({ activities, documents, deals });
});

export default router;
