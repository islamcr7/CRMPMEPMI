/* ======================================================================
 * Automatisations : règles activées par l'administrateur, exécutées toutes
 * les 10 minutes. Chaque règle agit une seule fois par fiche (AutomationRun),
 * même si deux exécutions se croisent.
 * ==================================================================== */
import { z } from 'zod';
import { Prisma, type AutomationRule, type DealStage } from '@prisma/client';
import { mailConfigured } from '../config.js';
import { prisma } from './prisma.js';
import { clip } from './http.js';
import { auditAs } from './audit.js';
import { getOrg, outputInclude, round2, signer } from './documents.js';
import { draftMail } from './documentMail.js';
import { sendDocument } from './documentSend.js';
import { notify, ownerOrAdmins } from './notify.js';
import { ROBOT, runRecurring, today } from './recurring.js';

const DAY = 86400000;
const days = z.coerce.number().int().min(0).max(365);
const subject = z.string().trim().min(1, 'Objet requis').max(200);
export const CONFIG = {
  INVOICE_OVERDUE: z.object({ days: days.min(1), mode: z.enum(['EMAIL', 'TASK']) }),
  QUOTE_PENDING: z.object({ days: days.min(1), subject }),
  DEAL_STAGE: z.object({ stage: z.enum(['NEW', 'QUALIFIED', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST']), subject, activity: z.enum(['CALL', 'MEETING', 'EMAIL', 'TASK']), dueInDays: days }),
  DEAL_STALE: z.object({ days: days.min(1), subject }),
};
type Cfg<T extends keyof typeof CONFIG> = z.infer<(typeof CONFIG)[T]>;
const cfg = <T extends keyof typeof CONFIG>(r: AutomationRule, _t: T) => CONFIG[_t].parse(r.config) as Cfg<T>;

/* ---------------- Une seule action par règle et par fiche ---------------- */

const RETRY_AFTER = 30 * 60_000;
const MAX_ATTEMPTS = 3;

/** Réserve l'action avant de l'exécuter ; null si elle est déjà faite ou en cours. */
async function claim(rule: AutomationRule, key: string, label: string, link: string) {
  try {
    return await prisma.automationRun.create({ data: { ruleId: rule.id, key, label: clip(label, 300), link } });
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError) || e.code !== 'P2002') throw e;
    const { count } = await prisma.automationRun.updateMany({
      where: { ruleId: rule.id, key, status: 'ERROR', attempts: { lt: MAX_ATTEMPTS }, at: { lt: new Date(Date.now() - RETRY_AFTER) } },
      data: { status: 'PENDING', attempts: { increment: 1 }, at: new Date() },
    });
    return count ? prisma.automationRun.findUniqueOrThrow({ where: { ruleId_key: { ruleId: rule.id, key } } }) : null;
  }
}
const finish = (id: string, status: 'OK' | 'SKIPPED' | 'ERROR', message?: string) =>
  prisma.automationRun.update({ where: { id }, data: { status, message: message ? clip(message, 500) : null } });

const BATCH = 200;
/** Fiches encore à traiter, par lots : celles déjà faites ne doivent pas occuper la place des suivantes. */
async function todo<T extends { id: string }>(rule: AutomationRule, items: T[], key = (i: T) => i.id) {
  const runs = await prisma.automationRun.findMany({
    where: { ruleId: rule.id, OR: [{ status: { not: 'ERROR' } }, { attempts: { gte: MAX_ATTEMPTS } }, { at: { gte: new Date(Date.now() - RETRY_AFTER) } }] },
    select: { key: true },
  });
  const settled = new Set(runs.map((r) => r.key));
  return { in: items.filter((i) => !settled.has(key(i))).slice(0, BATCH).map((i) => i.id) };
}

/** Action coupée par un arrêt du serveur : signalée plutôt que rejouée, l'email est peut-être parti. */
async function reportInterrupted() {
  const stuck = await prisma.automationRun.findMany({ where: { status: 'PENDING', at: { lt: new Date(Date.now() - RETRY_AFTER) } } });
  for (const run of stuck) {
    const message = 'Interrompue par un arrêt du serveur : à vérifier';
    await prisma.automationRun.update({ where: { id: run.id }, data: { status: 'ERROR', attempts: MAX_ATTEMPTS, message } });
    await notify(await ownerOrAdmins(), 'AUTOMATION_ERROR', { label: run.label, message }, run.link ?? '/automations');
  }
}

interface TaskInput {
  rule: AutomationRule;
  subject: string;
  type?: 'CALL' | 'MEETING' | 'EMAIL' | 'TASK';
  dueInDays?: number;
  ownerId: string | null;
  companyId?: string | null;
  contactId?: string | null;
  dealId?: string | null;
  link: string;
}
async function createTask(i: TaskInput) {
  const [assigneeId] = await ownerOrAdmins(i.ownerId);
  const due = new Date();
  due.setDate(due.getDate() + (i.dueInDays ?? 0));
  due.setHours(9, 0, 0, 0);
  const a = await prisma.activity.create({
    data: {
      type: i.type ?? 'TASK',
      subject: clip(i.subject, 200),
      dueDate: due,
      assigneeId: assigneeId ?? null,
      companyId: i.companyId ?? null,
      contactId: i.contactId ?? null,
      dealId: i.dealId ?? null,
      ruleId: i.rule.id,
    },
  });
  await auditAs(ROBOT, 'CREATE', 'activity', { id: a.id, label: a.subject }, [{ field: 'rule', from: null, to: i.rule.name }]);
  await notify([assigneeId], 'TASK_AUTO', { subject: a.subject, rule: i.rule.name }, i.link);
}

/** Exécute une action réservée ; une erreur est notée, notifiée, et retentée plus tard. */
async function attempt(run: { id: string; attempts: number }, label: string, link: string, owners: (string | null)[], fn: () => Promise<string | void>) {
  try {
    const skipped = await fn();
    await finish(run.id, skipped ? 'SKIPPED' : 'OK', skipped || undefined);
    return !skipped;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await finish(run.id, 'ERROR', message);
    if (run.attempts === 1) await notify(await ownerOrAdmins(...owners), 'AUTOMATION_ERROR', { label, message }, link);
    return false;
  }
}

/* ---------------- Règles ---------------- */

/** Bornes de dates : échéance atteinte depuis N jours, mais pas avant l'activation (pas de relance rétroactive en masse). */
function window(rule: AutomationRule, n: number) {
  const now = today();
  return { gte: new Date(today(rule.activatedAt).getTime() - n * DAY), lt: new Date(now.getTime() - (n - 1) * DAY) };
}

async function invoiceOverdue(rule: AutomationRule, manual: boolean) {
  const c = cfg(rule, 'INVOICE_OVERDUE');
  // Pas d'email automatique la nuit (heure du serveur)
  const hour = new Date().getHours();
  if (c.mode === 'EMAIL' && !manual && (hour < 8 || hour >= 20)) return 0;
  const due = await prisma.document.findMany({ where: { type: 'INVOICE', status: 'SENT', dueDate: window(rule, c.days) }, select: { id: true }, orderBy: { dueDate: 'asc' } });
  const invoices = await prisma.document.findMany({
    where: { id: await todo(rule, due) },
    include: { ...outputInclude, owner: { select: { name: true } } },
    orderBy: { dueDate: 'asc' },
  });
  let done = 0;
  for (const doc of invoices) {
    const remaining = round2(Number(doc.total) - Number(doc.amountPaid));
    const link = `/documents/${doc.id}`;
    const run = await claim(rule, doc.id, `${doc.number} – ${doc.company.name}`, link);
    if (!run) continue;
    const ok = await attempt(run, doc.number, link, [doc.ownerId, doc.company.ownerId], async () => {
      if (remaining <= 0) return 'Facture soldée';
      if (c.mode === 'TASK') {
        await createTask({ rule, subject: `Relancer ${doc.company.name} : facture ${doc.number} échue`, ownerId: doc.ownerId ?? doc.company.ownerId, companyId: doc.companyId, contactId: doc.contactId, dealId: doc.dealId, link });
        return;
      }
      // État relu juste avant l'envoi : elle a pu être payée ou relancée entre-temps
      const fresh = await prisma.document.findUnique({ where: { id: doc.id }, select: { status: true, lastReminderAt: true, reminderCount: true } });
      if (fresh?.status !== 'SENT') return 'Facture soldée';
      if (fresh.lastReminderAt && Date.now() - fresh.lastReminderAt.getTime() < 3 * DAY) return 'Déjà relancée il y a moins de 3 jours';
      if (!mailConfigured()) throw new Error('L’envoi d’emails n’est pas configuré');
      const org = await getOrg();
      const mail = draftMail('reminder', { ...doc, reminderCount: fresh.reminderCount }, org, signer(org, doc.owner), 'fr');
      if (!mail.to) throw new Error('Aucune adresse email pour ce client');
      const to = await sendDocument({ doc, org, kind: 'reminder', lang: 'fr', to: [mail.to], subject: mail.subject, body: mail.body, userId: null });
      await auditAs(ROBOT, 'REMIND', 'document', { id: doc.id, label: doc.number }, [{ field: 'recipients', from: null, to }]);
      await notify(await ownerOrAdmins(doc.ownerId, doc.company.ownerId), 'INVOICE_REMINDED', { number: doc.number, company: doc.company.name }, link);
    });
    if (ok) done++;
  }
  return done;
}

async function quotePending(rule: AutomationRule) {
  const c = cfg(rule, 'QUOTE_PENDING');
  const waiting = await prisma.document.findMany({ where: { type: 'QUOTE', status: 'SENT', issueDate: window(rule, c.days) }, select: { id: true }, orderBy: { issueDate: 'asc' } });
  const quotes = await prisma.document.findMany({ where: { id: await todo(rule, waiting) }, include: { company: true } });
  let done = 0;
  for (const q of quotes) {
    const link = `/documents/${q.id}`;
    const run = await claim(rule, q.id, `${q.number} – ${q.company.name}`, link);
    if (!run) continue;
    const ok = await attempt(run, q.number, link, [q.ownerId], () =>
      createTask({ rule, subject: `${c.subject} – ${q.number} (${q.company.name})`, type: 'CALL', ownerId: q.ownerId ?? q.company.ownerId, companyId: q.companyId, contactId: q.contactId, dealId: q.dealId, link }),
    );
    if (ok) done++;
  }
  return done;
}

const staleWhere = (rule: AutomationRule, n: number): Prisma.DealWhereInput => {
  const cutoff = new Date(Date.now() - n * DAY);
  return {
    stage: { notIn: ['WON', 'LOST'] },
    updatedAt: { lt: cutoff },
    activities: { none: { OR: [{ updatedAt: { gte: cutoff } }, { ruleId: rule.id, done: false }] } },
  };
};
/** Nombre d'opportunités concernées dès maintenant, affiché avant l'activation. */
export const countStale = (n: number) => prisma.deal.count({ where: staleWhere({ id: '-' } as AutomationRule, n) });

type LastTouch = { id: string; updatedAt: Date; activities: { updatedAt: Date }[] };
/** Une tâche par période d'inactivité : la clé change quand l'opportunité a bougé. */
function staleKey(d: LastTouch) {
  const touched = d.activities[0] && d.activities[0].updatedAt > d.updatedAt ? d.activities[0].updatedAt : d.updatedAt;
  return `${d.id}:${touched.toISOString().slice(0, 10)}`;
}
const lastActivity = { orderBy: { updatedAt: 'desc' }, take: 1, select: { updatedAt: true } } as const;

async function dealStale(rule: AutomationRule) {
  const c = cfg(rule, 'DEAL_STALE');
  let done = 0;
  const stale = await prisma.deal.findMany({ where: staleWhere(rule, c.days), select: { id: true, updatedAt: true, activities: lastActivity }, orderBy: { updatedAt: 'asc' } });
  for (const d of await prisma.deal.findMany({ where: { id: await todo(rule, stale, staleKey) }, include: { activities: lastActivity } })) {
    const link = `/deals/${d.id}`;
    const run = await claim(rule, staleKey(d), d.title, link);
    if (!run) continue;
    const ok = await attempt(run, d.title, link, [d.ownerId], () =>
      createTask({ rule, subject: `${c.subject} – ${d.title}`, ownerId: d.ownerId, companyId: d.companyId, contactId: d.contactId, dealId: d.id, link }),
    );
    if (ok) done++;
  }
  return done;
}

/** À appeler quand une opportunité arrive à une étape. Une erreur ici n'annule pas la modification. */
export async function onDealStage(dealId: string, stage: DealStage) {
  try {
    const rules = await prisma.automationRule.findMany({ where: { type: 'DEAL_STAGE', active: true, config: { path: ['stage'], equals: stage } } });
    if (!rules.length) return;
    const d = await prisma.deal.findUnique({ where: { id: dealId } });
    if (!d) return;
    for (const rule of rules) {
      const c = cfg(rule, 'DEAL_STAGE');
      // Aller-retour entre deux étapes : pas de seconde tâche tant que la première est ouverte
      if (await prisma.activity.count({ where: { ruleId: rule.id, dealId, done: false } })) continue;
      const link = `/deals/${d.id}`;
      const run = await claim(rule, `${d.id}:${Date.now()}`, d.title, link);
      if (!run) continue;
      await attempt(run, d.title, link, [d.ownerId], () =>
        createTask({ rule, subject: `${c.subject} – ${d.title}`, type: c.activity, dueInDays: c.dueInDays, ownerId: d.ownerId, companyId: d.companyId, contactId: d.contactId, dealId: d.id, link }),
      );
    }
  } catch (e) {
    console.error('Automatisation (étape) :', e instanceof Error ? e.message : e);
  }
}

/* ---------------- Exécution ---------------- */

let running: Promise<{ actions: number; invoices: number }> | null = null;

async function execute(manual: boolean) {
  await reportInterrupted();
  const invoices = await runRecurring();
  let actions = 0;
  const rules = await prisma.automationRule.findMany({ where: { active: true, type: { not: 'DEAL_STAGE' } } });
  // La relance la plus tardive d'abord : après un arrêt, le client ne reçoit qu'un email et non toute la série
  const delay = (r: AutomationRule) => Number((r.config as { days?: number }).days ?? 0);
  for (const rule of rules.sort((a, b) => delay(b) - delay(a))) {
    try {
      actions += rule.type === 'INVOICE_OVERDUE' ? await invoiceOverdue(rule, manual) : rule.type === 'QUOTE_PENDING' ? await quotePending(rule) : await dealStale(rule);
    } catch (e) {
      console.error(`Automatisation ${rule.id} :`, e instanceof Error ? e.message : e);
    }
  }
  return { actions, invoices };
}

export function runAutomations(manual = false) {
  running ??= execute(manual).finally(() => (running = null));
  return running;
}

async function purge() {
  const before = (n: number) => new Date(Date.now() - n * DAY);
  await prisma.notification.deleteMany({ where: { createdAt: { lt: before(90) } } });
  await prisma.passwordReset.deleteMany({ where: { expiresAt: { lt: before(1) } } });
}

export function startScheduler() {
  const tick = () => Promise.all([runAutomations(), purge()]).catch((e) => console.error('Automatisations :', e instanceof Error ? e.message : e));
  setTimeout(tick, 20_000).unref();
  setInterval(tick, 10 * 60_000).unref();
}
