import { Router, type Request } from 'express';
import { z } from 'zod';
import type { DocumentStatus, DocumentType, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { HttpError, notFound, num, optDate, optId, optStr, pagination, qs } from '../lib/http.js';
import { assertPerm, type AuthUser } from '../middleware/auth.js';
import { documentWhere, visibleDocTypes } from '../lib/visibility.js';
import { audit, auditUpdate, type Change } from '../lib/audit.js';
import { pdfName, renderDocumentPdf, toLang } from '../lib/documentPdf.js';
import { draftMail, type MailKind } from '../lib/documentMail.js';
import { mailRateLimit } from '../lib/mail.js';
import { recordEmail, sendDocument } from '../lib/documentSend.js';
import {
  assertDepositFits, computeTotals, deductionLines, defaultDueDate, depositLines, depositsOf, draftNumber, finalInvoiceOf, fullInclude, getOrg, isDraftNumber,
  lineSchema, linesCreate, listInclude, type Line, lockDocument, nextNumber, outputInclude, round2, winDeal,
} from '../lib/documents.js';
import { assertRefs } from '../lib/scopeRefs.js';
import { onDealStage } from '../lib/automations.js';
import { shareToken } from '../lib/secrets.js';
import { config, publicUrlConfigured } from '../config.js';

/** Module de droits d'un type de document (un avoir relève des factures). */
const mod = (type: DocumentType) => (type === 'QUOTE' ? 'quotes' : 'invoices');

const auditRef = (d: { id: string; number: string }) => ({ id: d.id, label: d.number });

/** Document visible par l'utilisateur (droits de lecture + portée), sinon 404. */
async function findVisible(id: string, u: AuthUser) {
  const doc = await prisma.document.findFirst({ where: { id, ...documentWhere(u) } });
  if (!doc) throw notFound('Document');
  return doc;
}

/** Document sans les pièces liées d'un type que l'utilisateur n'a pas le droit de voir. */
function forUser<T extends { source: { type: DocumentType } | null; derived: { type: DocumentType }[] }>(doc: T, u: AuthUser): T {
  const types = visibleDocTypes(u);
  return { ...doc, source: doc.source && types.includes(doc.source.type) ? doc.source : null, derived: doc.derived.filter((d) => types.includes(d.type)) };
}

const router = Router();

/** Types créables directement (un avoir se crée depuis une facture). */
const TYPES = ['QUOTE', 'INVOICE'] as const;
const ALL_TYPES = ['QUOTE', 'INVOICE', 'CREDIT_NOTE'] as const;
const STATUSES = ['DRAFT', 'SENT', 'ACCEPTED', 'REFUSED', 'PAID', 'CANCELLED'] as const;
/** Changements de statut possibles. Une facture payée ne se rouvre qu'en supprimant un paiement, et s'annule par un avoir. */
const TRANSITIONS: Record<DocumentType, Partial<Record<DocumentStatus, DocumentStatus[]>>> = {
  QUOTE: { DRAFT: ['SENT', 'CANCELLED'], SENT: ['ACCEPTED', 'REFUSED', 'CANCELLED'], ACCEPTED: ['CANCELLED'], REFUSED: ['SENT', 'CANCELLED'] },
  INVOICE: { DRAFT: ['SENT'], SENT: ['PAID'] },
  CREDIT_NOTE: {},
};
const METHODS = ['TRANSFER', 'CHECK', 'CASH', 'CARD', 'DIRECT_DEBIT', 'OTHER'] as const;

const baseSchema = z.object({
  companyId: z.string().min(1, 'Client requis'),
  contactId: optId,
  dealId: optId,
  issueDate: optDate,
  dueDate: optDate,
  notes: optStr(5000),
  lines: z.array(lineSchema).min(1, 'Au moins une ligne').max(200),
});

/** L'échéance ne précède pas l'émission (au jour près). */
function assertDates(issue: Date, due: Date | null | undefined) {
  if (due && new Date(due).setHours(0, 0, 0, 0) < new Date(issue).setHours(0, 0, 0, 0)) throw new HttpError(400, 'L’échéance ne peut pas précéder la date d’émission');
}

const createSchema = baseSchema.extend({ type: z.enum(TYPES) });
const updateSchema = baseSchema.partial().extend({ status: z.enum(STATUSES).optional() });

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
  res.json(forUser(doc, req.user!));
});

router.post('/', async (req, res) => {
  // Droit vérifié avant la validation du contenu
  assertPerm(req.user!, `${req.body?.type === 'INVOICE' ? 'invoices' : 'quotes'}.create`);
  const data = createSchema.parse(req.body);
  await assertRefs(req.user!, data);
  const issueDate = data.issueDate ?? new Date();
  const dueDate = data.dueDate === undefined || data.dueDate === null ? await defaultDueDate(data.type, issueDate) : data.dueDate;
  assertDates(issueDate, dueDate);
  const lineData = await linesCreate(data.lines);
  const doc = await prisma.$transaction(async (tx) =>
    tx.document.create({
      data: {
        type: data.type,
        number: data.type === 'QUOTE' ? await nextNumber(tx, 'QUOTE', issueDate) : draftNumber(),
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
  await assertRefs(req.user!, fields, current);
  // Solder une facture relève de l'encaissement ; le reste (contenu, émission, refus…) de la modification
  assertPerm(req.user!, status === 'PAID' ? 'invoices.payments' : `${mod(current.type)}.edit`);
  const editsContent = lines !== undefined || Object.values(fields).some((v) => v !== undefined);
  /** Contrôlé une première fois ici, puis de nouveau une fois le document verrouillé. */
  const assertAllowed = (c: { type: DocumentType; status: DocumentStatus }) => {
    if (editsContent && c.status !== 'DRAFT') {
      throw new HttpError(409, 'Seuls les brouillons sont modifiables. Annulez et recréez le document si nécessaire.');
    }
    if (!status || status === c.status) return;
    if (c.type === 'INVOICE' && status === 'CANCELLED') {
      throw new HttpError(409, c.status === 'DRAFT' ? 'Supprimez le brouillon au lieu de l’annuler' : 'Une facture émise s’annule par un avoir');
    }
    if (!Object.values(TRANSITIONS[c.type]).some((to) => to.includes(status)) && status !== 'DRAFT') {
      throw new HttpError(400, 'Statut non valide pour ce type de document');
    }
    if (!TRANSITIONS[c.type][c.status]?.includes(status)) throw new HttpError(409, 'Ce changement de statut n’est pas possible');
  };
  assertAllowed(current);

  const lineData = lines && (await linesCreate(lines));
  const doc = await prisma.$transaction(async (tx) => {
    const locked = await lockDocument(tx, current.id);
    assertAllowed(locked);
    if (status === 'CANCELLED' && locked.derived.some((d) => d.type === 'INVOICE' && d.status !== 'CANCELLED')) {
      throw new HttpError(409, 'Ce devis est déjà facturé : annulez ou supprimez d’abord ses factures');
    }
    // « Marquer payée » : enregistre un paiement du reste dû pour garder l'historique cohérent
    if (current.type === 'INVOICE' && status === 'PAID') {
      const remaining = round2(Number(locked.total) - Number(locked.amountPaid));
      if (remaining > 0) {
        await tx.payment.create({ data: { documentId: current.id, amount: remaining, createdById: req.user!.id, notes: 'Solde' } });
      }
      await tx.document.update({ where: { id: current.id }, data: { amountPaid: locked.total } });
    }
    const issueDate = fields.issueDate ?? locked.issueDate;
    assertDates(issueDate, fields.dueDate === undefined ? locked.dueDate : fields.dueDate);
    // Un total négatif relève d'un avoir
    if (status === 'SENT' && locked.type === 'INVOICE' && (lines ? computeTotals(lines).total : Number(locked.total)) < 0) {
      throw new HttpError(409, 'Une facture ne peut pas avoir un total négatif : utilisez un avoir');
    }
    if (locked.isDeposit && (lines || status === 'SENT')) await assertDepositFits(tx, locked, lines ? computeTotals(lines).total : Number(locked.total));
    let number: string | undefined;
    // Attribution du numéro définitif de facture à l'émission
    if (status && status !== 'DRAFT' && status !== 'CANCELLED' && isDraftNumber(locked.number)) {
      number = await nextNumber(tx, current.type, issueDate);
    }
    if (lineData) {
      await tx.documentLine.deleteMany({ where: { documentId: current.id } });
      await tx.documentLine.createMany({ data: lineData.map((l) => ({ ...l, documentId: current.id })) });
    }
    const update: Prisma.DocumentUncheckedUpdateInput = { ...fields, issueDate: fields.issueDate ?? undefined };
    if (status) update.status = status;
    // Devis refusé puis renvoyé : la réponse précédente est effacée (elle reste dans l'historique)
    if (status === 'SENT' && locked.status === 'REFUSED') Object.assign(update, { decidedAt: null, decidedBy: null, decisionNote: null });
    if (number) update.number = number;
    if (lines) Object.assign(update, computeTotals(lines));
    return tx.document.update({ where: { id: current.id }, data: update, include: fullInclude });
  });
  await auditUpdate(req, 'document', auditRef(doc), current, doc, ['status', 'number', 'companyId', 'contactId', 'dealId', 'issueDate', 'dueDate', 'notes', 'total', 'amountPaid']);
  res.json(forUser(doc, req.user!));
});

/* ---------------- Paiements ---------------- */

const paymentSchema = z.object({
  amount: num(-1e11, 1e11).transform(round2).refine((n) => n > 0, 'Le montant doit être positif'),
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
  const updated = await prisma.$transaction(async (tx) => {
    // Reste à payer relu sous verrou : deux encaissements simultanés ne dépassent pas le total
    const locked = await lockDocument(tx, doc.id);
    if (locked.status !== 'SENT') throw new HttpError(409, 'Cette facture est déjà soldée');
    const remaining = round2(Number(locked.total) - Number(locked.amountPaid));
    if (data.amount > remaining) throw new HttpError(400, `Le montant dépasse le reste à payer (${remaining.toFixed(2)})`);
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
  const updated = await prisma.$transaction(async (tx) => {
    const locked = await lockDocument(tx, payment.documentId);
    if (locked.status === 'CANCELLED') throw new HttpError(409, 'Facture annulée : paiement non modifiable');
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
  const { invoice, creditNote } = await prisma.$transaction(async (tx) => {
    const invoice = await lockDocument(tx, String(req.params.id));
    if (invoice.type !== 'INVOICE') throw new HttpError(400, 'Un avoir ne peut être créé que depuis une facture');
    if (invoice.derived.some((d) => d.type === 'CREDIT_NOTE')) throw new HttpError(409, 'Un avoir existe déjà pour cette facture');
    if (invoice.status !== 'SENT' && invoice.status !== 'PAID') throw new HttpError(409, 'Seule une facture émise peut faire l’objet d’un avoir');
    if (invoice.isDeposit && invoice.sourceId && finalInvoiceOf(await lockDocument(tx, invoice.sourceId))) {
      throw new HttpError(409, 'Cet acompte est déduit de la facture de solde : annulez ou supprimez d’abord celle-ci');
    }
    await tx.document.update({ where: { id: invoice.id }, data: { status: 'CANCELLED' } });
    const creditNote = await tx.document.create({
      data: {
        type: 'CREDIT_NOTE',
        status: 'SENT',
        number: await nextNumber(tx, 'CREDIT_NOTE', new Date()),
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
    return { invoice, creditNote };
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
    include: outputInclude,
  });
  if (!doc) throw notFound('Document');
  return { doc, org: await getOrg() };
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

const kindOf = (v: unknown): MailKind => (v === 'reminder' ? 'reminder' : 'send');

const openQuote = (d: { type: DocumentType; status: DocumentStatus }) => d.type === 'QUOTE' && (d.status === 'DRAFT' || d.status === 'SENT');
/** Lien public complet, seulement si l'adresse du CRM est connue (APP_URL) : un lien vers localhost ne servirait à rien au client. */
const shareUrl = (d: { id: string; shareVersion: number; type: DocumentType; status: DocumentStatus }) =>
  publicUrlConfigured() && openQuote(d) ? `${config.appUrl}/q/${shareToken(d)}` : undefined;

/** Email proposé (destinataire, objet, message), à relire avant l'envoi. */
router.get('/:id/email', async (req, res) => {
  const kind = kindOf(req.query.kind);
  const { doc, org } = await loadForOutput(String(req.params.id), req.user!);
  assertSendable(req.user!, doc, kind);
  const lang = toLang(req.query.lang);
  res.json({ ...draftMail(kind, doc, org, req.user!, lang, shareUrl(doc)), attachment: pdfName(doc, lang) });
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
  mailRateLimit(u.id);
  const link = shareUrl(doc);
  const recipients = await sendDocument({
    doc, org, lang, kind: data.kind, to: data.to, cc: data.cc, subject: data.subject, body: data.body, userId: u.id,
    // Les comptes de démonstration n'ont pas de vraie boîte aux lettres
    replyTo: /\.(local|test)$/i.test(u.email) ? undefined : u.email,
    shared: !!link && data.body.includes(link),
  });
  await audit(req, data.kind === 'reminder' ? 'REMIND' : 'EMAIL', 'document', auditRef(doc), [
    { field: 'recipients', from: null, to: recipients },
    ...(data.kind === 'send' && doc.type === 'QUOTE' && doc.status === 'DRAFT' ? [{ field: 'status', from: 'DRAFT', to: 'SENT' }] : []),
  ]);
  res.json(forUser(await prisma.document.findUniqueOrThrow({ where: { id: doc.id }, include: fullInclude }), u));
});

/** Sans serveur d'envoi : enregistre la relance et renvoie un email à ouvrir dans la messagerie de l'utilisateur. */
router.post('/:id/reminders', async (req, res) => {
  const u = req.user!;
  const { doc, org } = await loadForOutput(String(req.params.id), u);
  assertSendable(u, doc, 'reminder');
  const email = draftMail('reminder', doc, org, u, toLang(req.query.lang));
  const n = doc.reminderCount + 1;
  await recordEmail(u.id, doc, 'reminder', `Relance n°${n} – facture ${doc.number}`, null);
  await audit(req, 'REMIND', 'document', auditRef(doc));
  res.json({ reminderCount: n, email });
});

/* ---------------- Du devis à la facture : acomptes et solde ---------------- */

type Locked = Awaited<ReturnType<typeof lockDocument>>;

function assertBillable(quote: Locked) {
  if (quote.type !== 'QUOTE') throw new HttpError(400, 'Seul un devis peut être transformé en facture');
  if (['REFUSED', 'CANCELLED'].includes(quote.status)) throw new HttpError(409, 'Ce devis est refusé ou annulé');
  if (finalInvoiceOf(quote)) throw new HttpError(409, 'Une facture existe déjà pour ce devis');
}

/** Facture brouillon issue du devis ; le devis passe « accepté » et l'opportunité « gagnée ». */
async function invoiceFromQuote(req: Request, quoteId: string, isDeposit: boolean, makeLines: (q: Locked) => Line[]) {
  const issueDate = new Date();
  const dueDate = await defaultDueDate('INVOICE', issueDate);
  const { quote, invoice, deal } = await prisma.$transaction(async (tx) => {
    const quote = await lockDocument(tx, quoteId);
    assertBillable(quote);
    const lines = makeLines(quote);
    await tx.document.update({ where: { id: quote.id }, data: { status: 'ACCEPTED' } });
    const deal = await winDeal(tx, quote.dealId);
    const invoice = await tx.document.create({
      data: {
        type: 'INVOICE',
        number: draftNumber(),
        isDeposit,
        companyId: quote.companyId,
        contactId: quote.contactId,
        dealId: quote.dealId,
        sourceId: quote.id,
        notes: quote.notes,
        issueDate,
        dueDate,
        ownerId: req.user!.id,
        ...computeTotals(lines),
        lines: { create: lines.map((l, position) => ({ ...l, productId: l.productId ?? null, position })) },
      },
      include: fullInclude,
    });
    return { quote, invoice, deal };
  });
  await audit(req, 'CONVERT', 'document', auditRef(quote), [
    ...(quote.status !== 'ACCEPTED' ? [{ field: 'status', from: quote.status, to: 'ACCEPTED' }] : []),
    ...(isDeposit ? [{ field: 'deposit', from: null, to: Number(invoice.total) }] : []),
  ]);
  await audit(req, 'CREATE', 'document', auditRef(invoice));
  if (deal) {
    await audit(req, 'UPDATE', 'deal', { id: deal.id, label: deal.title }, [{ field: 'stage', from: deal.stage, to: 'WON' }]);
    await onDealStage(deal.id, 'WON');
  }
  return invoice;
}

/** Facture du devis entier ou, s'il y a des acomptes, facture de solde qui les déduit. */
router.post('/:id/convert', async (req, res) => {
  assertPerm(req.user!, 'quotes.edit', 'invoices.create');
  const { id } = await findVisible(String(req.params.id), req.user!);
  const invoice = await invoiceFromQuote(req, id, false, (quote) => {
    if (depositsOf(quote).some((d) => d.status === 'DRAFT')) throw new HttpError(409, 'Émettez ou supprimez d’abord la facture d’acompte en brouillon');
    return [
      ...quote.lines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice), taxRate: Number(l.taxRate), productId: l.productId })),
      ...deductionLines(quote),
    ];
  });
  res.status(201).json(invoice);
});

router.post('/:id/deposit', async (req, res) => {
  const { percent } = z.object({ percent: z.coerce.number().min(1).max(99).transform(round2) }).parse(req.body);
  assertPerm(req.user!, 'quotes.edit', 'invoices.create');
  const { id } = await findVisible(String(req.params.id), req.user!);
  const invoice = await invoiceFromQuote(req, id, true, (quote) => {
    const lines = depositLines(quote, percent);
    const already = depositsOf(quote).reduce((s, d) => s + Number(d.total), 0);
    const { total } = computeTotals(lines);
    if (total <= 0) throw new HttpError(400, 'Le montant de l’acompte doit être positif');
    if (round2(already + total) >= Number(quote.total)) throw new HttpError(409, 'Les acomptes dépassent le montant du devis');
    return lines;
  });
  res.status(201).json(invoice);
});

/* ---------------- Devis en ligne ---------------- */

/** Ouvre le lien public du devis et le renvoie (l'interface ajoute l'adresse du CRM). */
router.post('/:id/share', async (req, res) => {
  const quote = await findVisible(String(req.params.id), req.user!);
  assertPerm(req.user!, 'quotes.edit');
  if (quote.type !== 'QUOTE') throw new HttpError(400, 'Seul un devis peut être partagé');
  if (quote.status !== 'SENT' && quote.status !== 'ACCEPTED') throw new HttpError(409, 'Marquez d’abord le devis comme envoyé');
  if (!quote.sharedAt) {
    await prisma.document.update({ where: { id: quote.id }, data: { sharedAt: new Date() } });
    await audit(req, 'SHARE', 'document', auditRef(quote));
  }
  res.json({ path: `/q/${shareToken(quote)}` });
});

/** Ferme le lien ; un nouveau partage donnera une autre adresse. */
router.delete('/:id/share', async (req, res) => {
  const quote = await findVisible(String(req.params.id), req.user!);
  assertPerm(req.user!, 'quotes.edit');
  await prisma.document.update({ where: { id: quote.id }, data: { sharedAt: null, shareVersion: { increment: 1 } } });
  if (quote.sharedAt) await audit(req, 'UNSHARE', 'document', auditRef(quote));
  res.status(204).end();
});

router.delete('/:id', async (req, res) => {
  const doc = await findVisible(String(req.params.id), req.user!);
  assertPerm(req.user!, `${mod(doc.type)}.delete`);
  if (doc.status !== 'DRAFT') throw new HttpError(409, 'Seuls les brouillons peuvent être supprimés. Utilisez « Annuler ».');
  // Condition sur l'état : une facture émise entre-temps ne doit pas disparaître
  const { count } = await prisma.document.deleteMany({ where: { id: doc.id, status: 'DRAFT' } });
  if (!count) throw new HttpError(409, 'Seuls les brouillons peuvent être supprimés. Utilisez « Annuler ».');
  await audit(req, 'DELETE', 'document', auditRef(doc));
  res.status(204).end();
});

export default router;
