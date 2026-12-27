/* ======================================================================
 * Règles communes aux devis et factures : totaux, numérotation, acomptes,
 * émission et envoi. Utilisées par les routes, les récurrences et les
 * automatisations.
 * ==================================================================== */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { DocumentStatus, DocumentType, Organization, Prisma } from '@prisma/client';
import { prisma } from './prisma.js';
import { HttpError, notFound, num, optId } from './http.js';

export const PREFIX: Record<DocumentType, string> = { QUOTE: 'DEV', INVOICE: 'FAC', CREDIT_NOTE: 'AV' };
/** Demi-centimes arrondis de la même façon en plus et en moins : une déduction annule exactement son acompte. */
export const round2 = (n: number) => (Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * 100)) / 100 || 0;

export const listInclude = {
  company: { select: { id: true, name: true } },
  contact: { select: { id: true, firstName: true, lastName: true } },
  owner: { select: { id: true, name: true } },
} as const;

export const fullInclude = {
  ...listInclude,
  // Ce que le document imprime, sans les notes internes ni les champs personnalisés
  company: { select: { id: true, name: true, taxId: true, email: true, phone: true, address: true, city: true, country: true } },
  contact: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } },
  deal: { select: { id: true, title: true } },
  source: { select: { id: true, number: true, type: true } },
  derived: { select: { id: true, number: true, type: true, status: true, isDeposit: true, subtotal: true, total: true }, orderBy: { createdAt: 'asc' } },
  recurring: { select: { id: true, name: true } },
  lines: { orderBy: { position: 'asc' } },
  payments: { orderBy: { date: 'asc' }, include: { createdBy: { select: { id: true, name: true } } } },
} satisfies Prisma.DocumentInclude;

/** Ce qu'il faut pour un PDF ou un email. */
export const outputInclude = { company: true, contact: true, lines: true, source: { select: { number: true } } } satisfies Prisma.DocumentInclude;

/** Même précision que la base : au-delà, le total calculé ne correspondrait plus aux lignes enregistrées. */
const cents = (min: number, max: number) => num(min, max).refine((n) => Number(n.toFixed(2)) === n, '2 décimales au maximum');

export const lineSchema = z.object({
  description: z.string().trim().min(1, 'Description requise').max(1000),
  quantity: cents(0, 1e9),
  unitPrice: cents(-1e11, 1e11),
  taxRate: cents(0, 100),
  productId: optId,
});
export type Line = z.infer<typeof lineSchema>;

export function computeTotals(lines: Pick<Line, 'quantity' | 'unitPrice' | 'taxRate'>[]) {
  let subtotal = 0;
  let taxTotal = 0;
  for (const l of lines) {
    const ht = round2(l.quantity * l.unitPrice);
    subtotal += ht;
    taxTotal += round2((ht * l.taxRate) / 100);
  }
  subtotal = round2(subtotal);
  taxTotal = round2(taxTotal);
  const total = round2(subtotal + taxTotal);
  // Limite des colonnes de la base (12 chiffres avant la virgule)
  if (Math.abs(total) >= 1e12 || Math.abs(subtotal) >= 1e12) throw new HttpError(400, 'Montant trop élevé');
  return { subtotal, taxTotal, total };
}

/** Lignes à enregistrer ; un produit supprimé entre-temps est simplement détaché. */
export async function linesCreate(lines: Line[]) {
  const ids = [...new Set(lines.flatMap((l) => l.productId ?? []))];
  const known = new Set(ids.length ? (await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((p) => p.id) : []);
  return lines.map((l, position) => ({ ...l, productId: l.productId && known.has(l.productId) ? l.productId : null, position }));
}

/** Numéro définitif, séquentiel par type et par année : DEV-2026-0001, FAC-2026-0001, AV-2026-0001. */
export async function nextNumber(tx: Prisma.TransactionClient, type: DocumentType, date: Date) {
  // L'année du numéro est celle de la date imprimée sur le document
  const key = `${PREFIX[type]}-${date.getFullYear()}`;
  const counter = await tx.counter.upsert({
    where: { key },
    create: { key, value: 1 },
    update: { value: { increment: 1 } },
  });
  return `${key}-${String(counter.value).padStart(4, '0')}`;
}

/** Les factures en brouillon reçoivent un numéro provisoire : la numérotation définitive reste continue. */
export const draftNumber = () => `BROUILLON-${randomBytes(4).toString('hex').toUpperCase()}`;
export const isDraftNumber = (n: string) => n.startsWith('BROUILLON-');

export const getOrg = () => prisma.organization.upsert({ where: { id: 'default' }, create: {}, update: {} });

export async function defaultDueDate(type: DocumentType, issueDate: Date) {
  const days = type === 'QUOTE' ? 30 : (await getOrg()).paymentTerms;
  return new Date(issueDate.getTime() + days * 86400000);
}

/**
 * Verrouille un document le temps d'une transaction et relit son état : deux
 * demandes simultanées (paiement, conversion, avoir…) passent l'une après l'autre.
 */
export async function lockDocument(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT "id" FROM "Document" WHERE "id" = ${id} FOR UPDATE`;
  const doc = await tx.document.findUnique({ where: { id }, include: { lines: { orderBy: { position: 'asc' } }, derived: { include: { lines: true } } } });
  if (!doc) throw notFound('Document');
  return doc;
}

/** Montants HT par taux de TVA. */
function netByRate(lines: { quantity: Prisma.Decimal; unitPrice: Prisma.Decimal; taxRate: Prisma.Decimal }[]) {
  const m = new Map<number, number>();
  for (const l of lines) m.set(Number(l.taxRate), round2((m.get(Number(l.taxRate)) ?? 0) + round2(Number(l.quantity) * Number(l.unitPrice))));
  return m;
}

type LockedQuote = Awaited<ReturnType<typeof lockDocument>>;
const alive = (d: { status: DocumentStatus }) => d.status !== 'CANCELLED';
export const finalInvoiceOf = (q: LockedQuote) => q.derived.find((d) => d.type === 'INVOICE' && !d.isDeposit && alive(d));
export const depositsOf = (q: LockedQuote) => q.derived.filter((d) => d.type === 'INVOICE' && d.isDeposit && alive(d));

/** Lignes d'une facture d'acompte : une par taux de TVA du devis. */
export function depositLines(quote: LockedQuote, percent: number): Line[] {
  const label = `Acompte de ${String(percent).replace('.', ',')} % sur le devis ${quote.number}`;
  return [...netByRate(quote.lines)]
    .map(([taxRate, net]) => ({ description: label, quantity: 1, unitPrice: round2((net * percent) / 100), taxRate, productId: null }))
    .filter((l) => l.unitPrice !== 0);
}

/** Une facture d'acompte modifiée ou émise reste, avec les autres acomptes, sous le montant du devis. */
export async function assertDepositFits(tx: Prisma.TransactionClient, invoice: { id: string; sourceId: string | null }, total: number) {
  if (!invoice.sourceId) return;
  const quote = await lockDocument(tx, invoice.sourceId);
  const others = depositsOf(quote).filter((d) => d.id !== invoice.id).reduce((s, d) => s + Number(d.total), 0);
  if (round2(others + total) >= Number(quote.total)) throw new HttpError(409, 'Les acomptes dépassent le montant du devis');
}

/** Lignes négatives qui déduisent les acomptes émis de la facture de solde. */
export function deductionLines(quote: LockedQuote): Line[] {
  return depositsOf(quote).flatMap((d) =>
    [...netByRate(d.lines)].map(([taxRate, net]) => ({ description: `Déduction de l’acompte ${d.number}`, quantity: 1, unitPrice: -net, taxRate, productId: null })),
  );
}

/** Opportunité gagnée quand son devis est accepté. Renvoie son étape précédente si elle a changé. */
export async function winDeal(tx: Prisma.TransactionClient, dealId: string | null) {
  if (!dealId) return null;
  await tx.$queryRaw`SELECT "id" FROM "Deal" WHERE "id" = ${dealId} FOR UPDATE`;
  const deal = await tx.deal.findUnique({ where: { id: dealId } });
  if (!deal || deal.stage === 'WON' || deal.stage === 'LOST') return null;
  await tx.deal.update({ where: { id: deal.id }, data: { stage: 'WON', probability: 100, closedAt: new Date() } });
  return deal;
}

/** Signature des emails envoyés sans utilisateur connecté. */
export const signer = (org: Organization, owner?: { name: string } | null) => ({ name: owner?.name ?? org.name });
