import { Prisma, type RecurringInvoice } from '@prisma/client';
import { mailConfigured } from '../config.js';
import { prisma } from './prisma.js';
import { auditAs } from './audit.js';
import { computeTotals, defaultDueDate, draftNumber, getOrg, linesCreate, nextNumber, outputInclude, signer, type Line } from './documents.js';
import { draftMail } from './documentMail.js';
import { sendDocument } from './documentSend.js';
import { notify, ownerOrAdmins } from './notify.js';
import { HttpError } from './http.js';

export const ROBOT = { id: null, name: 'Automatisation' };

/** Jour calendaire du serveur, en minuit UTC (comme les colonnes « date » de la base). */
export function today(d = new Date()) {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

/** Échéance suivante, sans dérive : le 31 devient le 28 en février puis redevient le 31 en mars. */
export function nextOccurrence(from: Date, everyMonths: number, dayOfMonth: number) {
  const y = from.getUTCFullYear();
  const m = from.getUTCMonth() + everyMonths;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(dayOfMonth, last)));
}

/** Crée la facture de l'échéance en cours et avance la récurrence ; null si une autre exécution l'a déjà fait. */
async function createOccurrence(r: RecurringInvoice) {
  const lines = r.lines as unknown as Line[];
  const lineData = await linesCreate(lines);
  const totals = computeTotals(lines);
  const issueDate = new Date();
  const dueDate = await defaultDueDate('INVOICE', issueDate);
  const next = nextOccurrence(r.nextDate, r.everyMonths, r.dayOfMonth);
  const issue = r.autoIssue && totals.total > 0;
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.recurringInvoice.updateMany({
      where: { id: r.id, active: true, nextDate: r.nextDate },
      data: { nextDate: next, active: !r.endDate || next <= r.endDate },
    });
    if (!count) return null;
    return tx.document.create({
      data: {
        type: 'INVOICE',
        status: issue ? 'SENT' : 'DRAFT',
        number: issue ? await nextNumber(tx, 'INVOICE', issueDate) : draftNumber(),
        companyId: r.companyId,
        contactId: r.contactId,
        ownerId: r.ownerId,
        notes: r.notes,
        issueDate,
        dueDate,
        recurringId: r.id,
        recurringFor: r.nextDate,
        ...totals,
        lines: { create: lineData },
      },
      include: { ...outputInclude, owner: { select: { name: true } } },
    });
  });
}

/** Échéance déjà facturée : on passe à la suivante au lieu de rester bloqué dessus. */
const alreadyBilled = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && JSON.stringify(e.meta?.target ?? '').includes('recurringFor');

/** Prévient le responsable, une fois par jour au plus : le passage revient toutes les 10 minutes. */
async function alertFailure(r: RecurringInvoice, e: unknown) {
  const since = new Date(Date.now() - 86400000);
  const seen = await prisma.notification.count({ where: { kind: 'AUTOMATION_ERROR', link: '/recurring', createdAt: { gte: since }, params: { path: ['label'], equals: r.name } } });
  if (!seen) await notify(await ownerOrAdmins(r.ownerId), 'AUTOMATION_ERROR', { label: r.name, message: e instanceof HttpError ? e.message : 'La facture n’a pas pu être créée' }, '/recurring');
}

export async function runRecurring(now = today()) {
  let created = 0;
  const where: Prisma.RecurringInvoiceWhereInput = { active: true, nextDate: { lte: now } };
  for (const first of await prisma.recurringInvoice.findMany({ where })) {
    let r: RecurringInvoice | null = first;
    // Rattrapage après un arrêt du serveur, borné à un an d'échéances mensuelles par passage
    for (let i = 0; i < 12 && r?.active && r.nextDate <= now; i++) {
      try {
        const doc = await createOccurrence(r);
        if (doc) {
          created++;
          await auditAs(ROBOT, 'CREATE', 'document', { id: doc.id, label: doc.number }, [{ field: 'recurring', from: null, to: r.name }]);
          const users = await ownerOrAdmins(r.ownerId);
          await notify(users, 'INVOICE_CREATED', { name: r.name, company: doc.company.name, number: doc.number, draft: doc.status === 'DRAFT' ? 1 : 0 }, `/documents/${doc.id}`);
          if (r.autoEmail && doc.status === 'SENT') {
            try {
              const org = await getOrg();
              const mail = draftMail('send', doc, org, signer(org, doc.owner), 'fr');
              if (!mailConfigured()) throw new Error('L’envoi d’emails n’est pas configuré');
              if (!mail.to) throw new Error('Aucune adresse email pour ce client');
              const to = await sendDocument({ doc, org, kind: 'send', lang: 'fr', to: [mail.to], subject: mail.subject, body: mail.body, userId: null });
              await auditAs(ROBOT, 'EMAIL', 'document', { id: doc.id, label: doc.number }, [{ field: 'recipients', from: null, to }]);
            } catch (e) {
              await notify(users, 'AUTOMATION_ERROR', { label: doc.number, message: e instanceof Error ? e.message : String(e) }, `/documents/${doc.id}`);
            }
          }
        }
      } catch (e) {
        if (!alreadyBilled(e)) {
          console.error(`Récurrence ${r.id} :`, e instanceof Error ? e.message : e);
          await alertFailure(r, e);
          break;
        }
        const next = nextOccurrence(r.nextDate, r.everyMonths, r.dayOfMonth);
        await prisma.recurringInvoice.updateMany({ where: { id: r.id, nextDate: r.nextDate }, data: { nextDate: next, active: !r.endDate || next <= r.endDate } });
      }
      r = await prisma.recurringInvoice.findUnique({ where: { id: r.id } });
    }
  }
  return created;
}
