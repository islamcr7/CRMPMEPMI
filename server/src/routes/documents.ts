import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { DocumentStatus, DocumentType, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { HttpError, notFound, optDate, optId, optStr, pagination, qs } from '../lib/http.js';
import { assertPerm, type AuthUser } from '../middleware/auth.js';
import { documentWhere } from '../lib/visibility.js';
import { audit, auditUpdate, type Change } from '../lib/audit.js';
import { pdfName, renderDocumentPdf, toLang, type PdfDoc } from '../lib/documentPdf.js';
import { draftMail, type MailKind } from '../lib/documentMail.js';
import { mailRateLimit, sendMail } from '../lib/mail.js';

/** Module de droits d'un type de document (un avoir relève des factures). */
const mod = (type: DocumentType) => (type === 'QUOTE' ? 'quotes' : 'invoices');

const auditRef = (d: { id: string; number: string }) => ({ id: d.id, label: d.number });

/** Document visible par l'utilisateur (droits de lecture + portée), sinon 404. */
async function findVisible(id: string, u: AuthUser) {
  const doc = await prisma.document.findFirst({ where: { id, ...documentWhere(u) } });
  if (!doc) throw notFound('Document');
  return doc;
}

const router = Router();

/** Types créables directement (un avoir se crée depuis une facture). */
const TYPES = ['QUOTE', 'INVOICE'] as const;
const ALL_TYPES = ['QUOTE', 'INVOICE', 'CREDIT_NOTE'] as const;
const STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'REFUSED', 'PAID', 'CANCELLED'] as const;
const ALLOWED_STATUS: Record<DocumentType, DocumentStatus[]> = {
  QUOTE: ['DRAFT', 'SENT', 'ACCEPTED', 'REFUSED', 'CANCELLED'],
  INVOICE: ['DRAFT', 'SENT', 'PAID'],
  CREDIT_NOTE: ['SENT'],
};
const PREFIX: Record<DocumentType, string> = { QUOTE: 'DEV', INVOICE: 'FAC', CREDIT_NOTE: 'AV' };
const METHODS = ['TRANSFER', 'CHECK', 'CASH', 'CARD', 'DIRECT_DEBIT', 'OTHER'] as const;

const listInclude = {
  company: { select: { id: true, name: true } },
  contact: { select: { id: true, firstName: true, lastName: true } },
  owner: { select: { id: true, name: true } },
} as const;

const fullInclude = {
  ...listInclude,
  company: true,
  contact: true,
  deal: { select: { id: true, title: true } },
  source: { select: { id: true, number: true, type: true } },
  derived: { select: { id: true, number: true, type: true } },
  lines: { orderBy: { position: 'asc' } },
  payments: { orderBy: { date: 'asc' }, include: { createdBy: { select: { id: true, name: true } } } },
} satisfies Prisma.DocumentInclude;

const lineSchema = z.object({
  description: z.string().trim().min(1, 'Description requise').max(1000),
  quantity: z.coerce.number().min(0).max(1e9),
  unitPrice: z.coerce.number().min(-1e12).max(1e12),
  taxRate: z.coerce.number().min(0).max(100),
  productId: optId,
});

const baseSchema = z.object({
  companyId: z.string().min(1, 'Client requis'),
  contactId: optId,
  dealId: optId,
  issueDate: optDate,
  dueDate: optDate,
  notes: optStr(5000),
  lines: z.array(lineSchema).min(1, 'Au moins une ligne').max(200),
});

const createSchema = baseSchema.extend({ type: z.enum(TYPES) });
const updateSchema = baseSchema.partial().extend({ status: z.enum(STATUSES).optional() });

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

function computeTotals(lines: z.infer<typeof lineSchema>[]) {
  let subtotal = 0;
  let taxTotal = 0;
  for (const l of lines) {
    const ht = round2(l.quantity * l.unitPrice);
    subtotal += ht;
    taxTotal += round2((ht * l.taxRate) / 100);
  }
  subtotal = round2(subtotal);
  taxTotal = round2(taxTotal);
  return { subtotal, taxTotal, total: round2(subtotal + taxTotal) };
}

/** Lignes à enregistrer ; un produit supprimé entre-temps est simplement détaché. */
async function linesCreate(lines: z.infer<typeof lineSchema>[]) {
  const ids = [...new Set(lines.flatMap((l) => l.productId ?? []))];
  const known = new Set(ids.length ? (await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((p) => p.id) : []);
  return lines.map((l, position) => ({ ...l, productId: l.productId && known.has(l.productId) ? l.productId : null, position }));
}

/** Numéro définitif, séquentiel par type et par année : DEV-2026-0001, FAC-2026-0001, AV-2026-0001. */
async function nextNumber(tx: Prisma.TransactionClient, type: DocumentType) {
  const key = `${PREFIX[type]}-${new Date().getFullYear()}`;
  const counter = await tx.counter.upsert({
    where: { key },
    create: { key, value: 1 },
    update: { value: { increment: 1 } },
  });
  return `${key}-${String(counter.value).padStart(4, '0')}`;
}

/** Les factures en brouillon reçoivent un numéro provisoire : la numérotation définitive reste continue. */
const draftNumber = () => `BROUILLON-${randomBytes(4).toString('hex').toUpperCase()}`;
const isDraftNumber = (n: string) => n.startsWith('BROUILLON-');

async function defaultDueDate(type: DocumentType, issueDate: Date) {
  const org = await prisma.organization.findUnique({ where: { id: 'default' } });
  const days = type === 'QUOTE' ? 30 : org?.paymentTerms ?? 30;
  return new Date(issueDate.getTime() + days * 86400000);
}

router.get('/', async (req, res) => {
  const { skip, take, page, pageSize } = pagination(req);
  // type=INVOICE ou type=INVOICE,CREDIT_NOTE
  const types = (qs(req, 'type') ?? '').split(',').filter((t): t is DocumentType => (ALL_TYPES as readonly string[]).includes(t));
  const status = qs(req, 'status');
  const q = qs(req, 'q');
  const where: Prisma.DocumentWhereInput = {
    AND: [documentWhere(req.user!)],
    ...(types.length ? { type: { in: types } } : {}),
    ...(status === 'OVERDUE'
      ? { type: 'INVOICE', status: 'SENT', dueDate: { lt: new Date() } }
      : status && (STATUSES as readonly string[]).includes(status)
        ? { status: status as DocumentStatus }
        : {}),
    ...(qs(req, 'companyId') ? { companyId: qs(req, 'companyId') } : {}),
    ...(q
      ? {
          OR: [
            { number: { contains: q, mode: 'insensitive' } },
            { company: { name: { contains: q, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };
  const [items, total] = await Promise.all([
    prisma.document.findMany({ where, skip, take, include: listInclude, orderBy: [{ issueDate: 'desc' }, { createdAt: 'desc' }] }),
    prisma.document.count({ where }),
  ]);
  res.json({ items, total, page, pageSize });
});

router.get('/:id', async (req, res) => {
  const doc = await prisma.document.findFirst({ where: { id: String(req.params.id), ...documentWhere(req.user!) }, include: fullInclude });
  if (!doc) throw notFound('Document');
  res.json(doc);
});

router.post('/', async (req, res) => {
  const data = createSchema.parse(req.body);
  assertPerm(req.user!, `${mod(data.type)}.create`);
  const issueDate = data.issueDate ?? new Date();
  const dueDate = data.dueDate === undefined || data.dueDate === null ? await defaultDueDate(data.type, issueDate) : data.dueDate;
  const lineData = await linesCreate(data.lines);
  const doc = await prisma.$transaction(async (tx) =>
    tx.document.create({
      data: {
        type: data.type,
        number: data.type === 'QUOTE' ? await nextNumber(tx, 'QUOTE') : draftNumber(),
        companyId: data.companyId,
        contactId: data.contactId ?? null,
        dealId: data.dealId ?? null,
        notes: data.notes ?? null,
        issueDate,
        dueDate,
        ownerId: req.user!.id,
        ...computeTotals(data.lines),
        lines: { create: lineData },
      },
      include: fullInclude,
    }),
  );
  await audit(req, 'CREATE', 'document', auditRef(doc));
  res.status(201).json(doc);
});

router.patch('/:id', async (req, res) => {
  const data = updateSchema.parse(req.body);
  const current = await findVisible(String(req.params.id), req.user!);

  const { status, lines, ...fields } = data;
  // Solder une facture relève de l'encaissement ; le reste (contenu, émission, refus…) de la modification
  assertPerm(req.user!, status === 'PAID' ? 'invoices.payments' : `${mod(current.type)}.edit`);
  const editsContent = lines !== undefined || Object.values(fields).some((v) => v !== undefined);
  if (editsContent && current.status !== 'DRAFT') {
    throw new HttpError(409, 'Seuls les brouillons sont modifiables. Annulez et recréez le document si nécessaire.');
  }
  if (current.type === 'INVOICE' && status === 'CANCELLED') {
    throw new HttpError(409, current.status === 'DRAFT' ? 'Supprimez le brouillon au lieu de l’annuler' : 'Une facture émise s’annule par un avoir');
  }
  if (status && !ALLOWED_STATUS[current.type].includes(status)) {
    throw new HttpError(400, `Statut non valide pour ce type de document`);
  }
  if (status === 'DRAFT' && current.status !== 'DRAFT') {
    throw new HttpError(409, 'Un document émis ne peut pas repasser en brouillon');
  }
  if (current.type === 'INVOICE' && status === 'PAID' && current.status !== 'SENT') {
    throw new HttpError(409, 'Seule une facture émise peut être marquée payée');
  }

  const lineData = lines && (await linesCreate(lines));
  const doc = await prisma.$transaction(async (tx) => {
    // « Marquer payée » : enregistre un paiement du reste dû pour garder l'historique cohérent
    if (current.type === 'INVOICE' && status === 'PAID') {
      const remaining = round2(Number(current.total) - Number(current.amountPaid));
      if (remaining > 0) {
        await tx.payment.create({ data: { documentId: current.id, amount: remaining, createdById: req.user!.id, notes: 'Solde' } });
      }
      await tx.document.update({ where: { id: current.id }, data: { amountPaid: current.total } });
    }
    let number: string | undefined;
    // Attribution du numéro définitif de facture à l'émission
    if (status && status !== 'DRAFT' && status !== 'CANCELLED' && isDraftNumber(current.number)) {
      number = await nextNumber(tx, current.type);
    }
    if (lineData) {
      await tx.documentLine.deleteMany({ where: { documentId: current.id } });
      await tx.documentLine.createMany({ data: lineData.map((l) => ({ ...l, documentId: current.id })) });
    }
    const update: Prisma.DocumentUncheckedUpdateInput = { ...fields, issueDate: fields.issueDate ?? undefined };
    if (status) update.status = status;
    if (number) update.number = number;
    if (lines) Object.assign(update, computeTotals(lines));
    return tx.document.update({ where: { id: current.id }, data: update, include: fullInclude });
  });
  await auditUpdate(req, 'document', auditRef(doc), current, doc, ['status', 'number', 'companyId', 'contactId', 'dealId', 'issueDate', 'dueDate', 'notes', 'total', 'amountPaid']);
  res.json(doc);
});

/* ---------------- Paiements ---------------- */

const paymentSchema = z.object({
  amount: z.coerce.number().positive('Le montant doit être positif').max(1e12),
  date: optDate,
  method: z.enum(METHODS).optional(),
  reference: optStr(120),
  notes: optStr(500),
});

const paymentChanges = (before: { amountPaid: Prisma.Decimal; status: DocumentStatus }, after: { amountPaid: Prisma.Decimal; status: DocumentStatus }): Change[] => [
  { field: 'amountPaid', from: Number(before.amountPaid), to: Number(after.amountPaid) },
  ...(before.status !== after.status ? [{ field: 'status', from: before.status, to: after.status }] : []),
];

/** Recalcule le montant encaissé et le statut payé / émis. */
async function syncPaid(tx: Prisma.TransactionClient, documentId: string) {
  const doc = await tx.document.findUniqueOrThrow({ where: { id: documentId } });
  const agg = await tx.payment.aggregate({ where: { documentId }, _sum: { amount: true } });
  const paid = round2(Number(agg._sum.amount ?? 0));
  const fullyPaid = paid >= Number(doc.total) - 0.005;
  let status = doc.status;
  if (doc.status === 'SENT' && fullyPaid) status = 'PAID';
  if (doc.status === 'PAID' && !fullyPaid) status = 'SENT';
  return tx.document.update({ where: { id: documentId }, data: { amountPaid: paid, status }, include: fullInclude });
}

router.post('/:id/payments', async (req, res) => {
  const data = paymentSchema.parse(req.body);
  assertPerm(req.user!, 'invoices.payments');
  const doc = await findVisible(String(req.params.id), req.user!);
  if (doc.type !== 'INVOICE') throw new HttpError(400, 'Les paiements ne concernent que les factures');
  if (doc.status !== 'SENT') throw new HttpError(409, doc.status === 'PAID' ? 'Cette facture est déjà soldée' : 'La facture doit être émise pour recevoir un paiement');
  const remaining = round2(Number(doc.total) - Number(doc.amountPaid));
  if (data.amount > remaining + 0.005) {
    throw new HttpError(400, `Le montant dépasse le reste à payer (${remaining.toFixed(2)})`);
  }
  const updated = await prisma.$transaction(async (tx) => {
    await tx.payment.create({
      data: {
        documentId: doc.id,
        amount: data.amount,
        date: data.date ?? new Date(),
        method: data.method ?? 'TRANSFER',
        reference: data.reference ?? null,
        notes: data.notes ?? null,
        createdById: req.user!.id,
      },
    });
    return syncPaid(tx, doc.id);
  });
  await audit(req, 'PAYMENT', 'document', auditRef(doc), paymentChanges(doc, updated));
  res.status(201).json(updated);
});

router.delete('/:id/payments/:paymentId', async (req, res) => {
  const payment = await prisma.payment.findUnique({ where: { id: String(req.params.paymentId) }, include: { document: true } });
  assertPerm(req.user!, 'invoices.payments');
  await findVisible(String(req.params.id), req.user!);
  if (!payment || payment.documentId !== req.params.id) throw notFound('Paiement');
  if (payment.document.status === 'CANCELLED') throw new HttpError(409, 'Facture annulée : paiement non modifiable');
  const updated = await prisma.$transaction(async (tx) => {
    await tx.payment.delete({ where: { id: payment.id } });
    return syncPaid(tx, payment.documentId);
  });
  await audit(req, 'PAYMENT_DELETE', 'document', auditRef(updated), paymentChanges(payment.document, updated));
  res.json(updated);
});

/* ---------------- Avoir ---------------- */

/** Annule une facture émise par un avoir du même montant (AV-AAAA-NNNN). */
router.post('/:id/credit-note', async (req, res) => {
  assertPerm(req.user!, 'invoices.credit');
  await findVisible(String(req.params.id), req.user!);
  const invoice = await prisma.document.findUnique({ where: { id: String(req.params.id) }, include: { lines: true, derived: true } });
  if (!invoice) throw notFound('Facture');
  if (invoice.type !== 'INVOICE') throw new HttpError(400, 'Un avoir ne peut être créé que depuis une facture');
  if (invoice.status !== 'SENT' && invoice.status !== 'PAID') throw new HttpError(409, 'Seule une facture émise peut faire l’objet d’un avoir');
  if (invoice.derived.some((d) => d.type === 'CREDIT_NOTE')) throw new HttpError(409, 'Un avoir existe déjà pour cette facture');

  const creditNote = await prisma.$transaction(async (tx) => {
    await tx.document.update({ where: { id: invoice.id }, data: { status: 'CANCELLED' } });
    return tx.document.create({
      data: {
        type: 'CREDIT_NOTE',
        status: 'SENT',
        number: await nextNumber(tx, 'CREDIT_NOTE'),
        companyId: invoice.companyId,
        contactId: invoice.contactId,
        dealId: invoice.dealId,
        sourceId: invoice.id,
        issueDate: new Date(),
        notes: `Avoir annulant la facture ${invoice.number}.`,
        ownerId: req.user!.id,
        subtotal: invoice.subtotal,
        taxTotal: invoice.taxTotal,
        total: invoice.total,
        lines: {
          create: invoice.lines.map(({ description, quantity, unitPrice, taxRate, productId, position }) => ({ description, quantity, unitPrice, taxRate, productId, position })),
        },
      },
      include: fullInclude,
    });
  });
  await audit(req, 'CREDIT', 'document', auditRef(invoice), [{ field: 'status', from: invoice.status, to: 'CANCELLED' }, { field: 'creditNote', from: null, to: creditNote.number }]);
  await audit(req, 'CREATE', 'document', auditRef(creditNote));
  res.status(201).json(creditNote);
});

/* ---------------- PDF, envoi par email et relances ---------------- */

/** Document complet et organisation, pour le PDF et les emails. */
async function loadForOutput(id: string, u: AuthUser) {
  const doc = await prisma.document.findFirst({
    where: { id, ...documentWhere(u) },
    include: { company: true, contact: true, lines: true, source: { select: { number: true } } },
  });
  if (!doc) throw notFound('Document');
  const org = await prisma.organization.upsert({ where: { id: 'default' }, create: {}, update: {} });
  return { doc, org };
}

router.get('/:id/pdf', async (req, res) => {
  const lang = toLang(req.query.lang);
  const { doc, org } = await loadForOutput(String(req.params.id), req.user!);
  const pdf = await renderDocumentPdf(doc, org, lang);
  res.attachment(pdfName(doc, lang));
  res.type('application/pdf');
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(pdf);
});

const REMINDER_ONLY = 'Seule une facture émise non soldée peut être relancée';
/** Droits et état requis pour envoyer (send) ou relancer (reminder). */
function assertSendable(u: AuthUser, doc: { type: DocumentType; status: DocumentStatus }, kind: MailKind) {
  if (kind === 'reminder') {
    assertPerm(u, 'invoices.payments');
    if (doc.type !== 'INVOICE' || doc.status !== 'SENT') throw new HttpError(409, REMINDER_ONLY);
    return;
  }
  assertPerm(u, `${mod(doc.type)}.edit`);
  if (doc.type === 'INVOICE' && doc.status === 'DRAFT') throw new HttpError(409, 'Émettez la facture avant de l’envoyer');
  if (doc.status === 'CANCELLED') throw new HttpError(409, 'Un document annulé ne peut pas être envoyé');
}

/** Trace l'email dans l'historique du client (et le compteur de relances). */
async function recordEmail(u: AuthUser, doc: PdfDoc, kind: MailKind, subject: string, description: string | null) {
  await prisma.$transaction([
    ...(kind === 'reminder' ? [prisma.document.update({ where: { id: doc.id }, data: { reminderCount: { increment: 1 }, lastReminderAt: new Date() } })] : []),
    // Un devis envoyé au client n'est plus un brouillon
    ...(kind === 'send' && doc.type === 'QUOTE' && doc.status === 'DRAFT' ? [prisma.document.update({ where: { id: doc.id }, data: { status: 'SENT' } })] : []),
    prisma.activity.create({
      data: {
        type: 'EMAIL',
        subject: subject.slice(0, 200),
        description,
        done: true,
        completedAt: new Date(),
        companyId: doc.companyId,
        contactId: doc.contactId,
        dealId: doc.dealId,
        assigneeId: u.id,
        createdById: u.id,
      },
    }),
  ]);
}

const kindOf = (v: unknown): MailKind => (v === 'reminder' ? 'reminder' : 'send');

/** Email proposé (destinataire, objet, message), à relire avant l'envoi. */
router.get('/:id/email', async (req, res) => {
  const kind = kindOf(req.query.kind);
  const { doc, org } = await loadForOutput(String(req.params.id), req.user!);
  assertSendable(req.user!, doc, kind);
  const lang = toLang(req.query.lang);
  res.json({ ...draftMail(kind, doc, org, req.user!, lang), attachment: pdfName(doc, lang) });
});

const address = z.string().trim().email('Adresse email invalide').max(200);
const emailSchema = z.object({
  kind: z.enum(['send', 'reminder']),
  lang: z.enum(['fr', 'en']).optional(),
  to: z.array(address).min(1, 'Destinataire requis').max(5),
  cc: z.array(address).max(5).optional(),
  subject: z.string().trim().min(1, 'Objet requis').max(200).transform((s) => s.replace(/[\r\n]+/g, ' ')),
  body: z.string().trim().min(1, 'Message requis').max(10_000),
});

/** Envoie le document en PDF. Rien n'est enregistré si l'envoi échoue. */
router.post('/:id/email', async (req, res) => {
  const data = emailSchema.parse(req.body);
  const u = req.user!;
  const { doc, org } = await loadForOutput(String(req.params.id), u);
  assertSendable(u, doc, data.kind);
  const lang = toLang(data.lang);
  const content = await renderDocumentPdf(doc, org, lang);
  mailRateLimit(u.id);
  await sendMail({
    fromName: org.name,
    // Les comptes de démonstration n'ont pas de vraie boîte aux lettres
    replyTo: /\.(local|test)$/i.test(u.email) ? undefined : u.email,
    to: data.to,
    cc: data.cc,
    subject: data.subject,
    text: data.body,
    attachments: [{ filename: pdfName(doc, lang), content, contentType: 'application/pdf' }],
  });
  const recipients = [...data.to, ...(data.cc ?? [])].join(', ');
  await recordEmail(u, doc, data.kind, data.subject, `À : ${recipients}\n\n${data.body}`.slice(0, 5000));
  await audit(req, data.kind === 'reminder' ? 'REMIND' : 'EMAIL', 'document', auditRef(doc), [
    { field: 'recipients', from: null, to: recipients },
    ...(data.kind === 'send' && doc.type === 'QUOTE' && doc.status === 'DRAFT' ? [{ field: 'status', from: 'DRAFT', to: 'SENT' }] : []),
  ]);
  res.json(await prisma.document.findUniqueOrThrow({ where: { id: doc.id }, include: fullInclude }));
});

/** Sans serveur d'envoi : enregistre la relance et renvoie un email à ouvrir dans la messagerie de l'utilisateur. */
router.post('/:id/reminders', async (req, res) => {
  const u = req.user!;
  const { doc, org } = await loadForOutput(String(req.params.id), u);
  assertSendable(u, doc, 'reminder');
  const email = draftMail('reminder', doc, org, u, toLang(req.query.lang));
  const n = doc.reminderCount + 1;
  await recordEmail(u, doc, 'reminder', `Relance n°${n} – facture ${doc.number}`, null);
  await audit(req, 'REMIND', 'document', auditRef(doc));
  res.json({ reminderCount: n, email });
});

/** Transforme un devis en facture (brouillon) et marque le devis comme accepté. */
router.post('/:id/convert', async (req, res) => {
  assertPerm(req.user!, 'quotes.edit', 'invoices.create');
  await findVisible(String(req.params.id), req.user!);
  const quote = await prisma.document.findUnique({ where: { id: String(req.params.id) }, include: { lines: true, derived: true } });
  if (!quote) throw notFound('Devis');
  if (quote.type !== 'QUOTE') throw new HttpError(400, 'Seul un devis peut être transformé en facture');
  if (['REFUSED', 'CANCELLED'].includes(quote.status)) throw new HttpError(409, 'Ce devis est refusé ou annulé');
  if (quote.derived.some((d) => d.type === 'INVOICE')) throw new HttpError(409, 'Une facture existe déjà pour ce devis');

  const issueDate = new Date();
  const dueDate = await defaultDueDate('INVOICE', issueDate);
  const deal = quote.dealId ? await prisma.deal.findUnique({ where: { id: quote.dealId } }) : null;
  const invoice = await prisma.$transaction(async (tx) => {
    await tx.document.update({ where: { id: quote.id }, data: { status: 'ACCEPTED' } });
    if (quote.dealId) {
      await tx.deal.updateMany({
        where: { id: quote.dealId, stage: { notIn: ['WON', 'LOST'] } },
        data: { stage: 'WON', probability: 100, closedAt: new Date() },
      });
    }
    return tx.document.create({
      data: {
        type: 'INVOICE',
        number: draftNumber(),
        companyId: quote.companyId,
        contactId: quote.contactId,
        dealId: quote.dealId,
        sourceId: quote.id,
        notes: quote.notes,
        issueDate,
        dueDate,
        ownerId: req.user!.id,
        subtotal: quote.subtotal,
        taxTotal: quote.taxTotal,
        total: quote.total,
        lines: {
          create: quote.lines.map(({ description, quantity, unitPrice, taxRate, productId, position }) => ({
            description,
            quantity,
            unitPrice,
            taxRate,
            productId,
            position,
          })),
        },
      },
      include: fullInclude,
    });
  });
  await audit(req, 'CONVERT', 'document', auditRef(quote), quote.status !== 'ACCEPTED' ? [{ field: 'status', from: quote.status, to: 'ACCEPTED' }] : []);
  await audit(req, 'CREATE', 'document', auditRef(invoice));
  if (deal && deal.stage !== 'WON' && deal.stage !== 'LOST') {
    await audit(req, 'UPDATE', 'deal', { id: deal.id, label: deal.title }, [{ field: 'stage', from: deal.stage, to: 'WON' }]);
  }
  res.status(201).json(invoice);
});

router.delete('/:id', async (req, res) => {
  const doc = await findVisible(String(req.params.id), req.user!);
  assertPerm(req.user!, `${mod(doc.type)}.delete`);
  if (doc.status !== 'DRAFT') throw new HttpError(409, 'Seuls les brouillons peuvent être supprimés. Utilisez « Annuler ».');
  await prisma.document.delete({ where: { id: doc.id } });
  await audit(req, 'DELETE', 'document', auditRef(doc));
  res.status(204).end();
});

export default router;
