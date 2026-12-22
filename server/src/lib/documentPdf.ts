/* ======================================================================
 * Devis, factures et avoirs en PDF (pdfkit, sans navigateur).
 * Mêmes informations que la page du document ; langue au choix (fr / en).
 * ==================================================================== */
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import type { Organization, Prisma } from '@prisma/client';

export type Lang = 'fr' | 'en';
export const toLang = (v: unknown): Lang => (v === 'en' ? 'en' : 'fr');

export type PdfDoc = Prisma.DocumentGetPayload<{
  include: { company: true; contact: true; lines: true; source: { select: { number: true } } };
}>;

const TEXT = {
  fr: {
    QUOTE: 'Devis', INVOICE: 'Facture', CREDIT_NOTE: 'Avoir', no: 'N°', draft: 'BROUILLON', date: 'Date :', onInvoice: 'Sur facture N°',
    validUntil: 'Valable jusqu’au :', due: 'Échéance :', taxId: 'Id. fiscal :', reg: 'RC / RCS :', client: 'CLIENT', attn: 'À l’attention de',
    desc: 'Désignation', qty: 'Qté', unit: 'P.U. HT', vat: 'TVA', lineTotal: 'Total HT', subtotal: 'Total HT', total: 'Total TTC', creditTotal: 'Montant de l’avoir TTC',
    paid: 'Déjà réglé', remaining: 'Reste à payer', sign: 'Bon pour accord — date et signature :', terms: (n: number) => `Paiement à ${n} jours.`, page: 'Page',
  },
  en: {
    QUOTE: 'Quote', INVOICE: 'Invoice', CREDIT_NOTE: 'Credit note', no: 'No.', draft: 'DRAFT', date: 'Date:', onInvoice: 'For invoice No.',
    validUntil: 'Valid until:', due: 'Due date:', taxId: 'Tax ID:', reg: 'Registration No.:', client: 'CUSTOMER', attn: 'Attn.',
    desc: 'Description', qty: 'Qty', unit: 'Unit price', vat: 'VAT', lineTotal: 'Net total', subtotal: 'Subtotal (excl. VAT)', total: 'Total (incl. VAT)', creditTotal: 'Credit amount (incl. VAT)',
    paid: 'Already paid', remaining: 'Balance due', sign: 'Agreed — date and signature:', terms: (n: number) => `Payment within ${n} days.`, page: 'Page',
  },
} as const;

const locale = (l: Lang) => (l === 'en' ? 'en-GB' : 'fr-FR');
export const isDraftNumber = (n: string) => n.startsWith('BROUILLON-');
export const formatMoney = (v: number, currency: string, lang: Lang) =>
  // Espaces fines et insécables d'Intl : absentes des polices PDF standard
  new Intl.NumberFormat(locale(lang), { style: 'currency', currency }).format(v).replace(/[\u202f\u00a0]/g, ' ').replace(/\u2212/g, '-');
export const formatDay = (d: Date, lang: Lang) => d.toLocaleDateString(locale(lang), { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Nom du fichier : « Facture-FAC-2026-0001.pdf ». */
export function pdfName(doc: { type: PdfDoc['type']; number: string }, lang: Lang) {
  return `${TEXT[lang][doc.type].replace(' ', '-')}-${isDraftNumber(doc.number) ? TEXT[lang].draft : doc.number}.pdf`;
}

const require = createRequire(import.meta.url);
const FALLBACK = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const FALLBACK_BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');
/** Helvetica (intégrée au PDF) couvre l'Europe de l'Ouest ; sinon DejaVu (polonais, grec, cyrillique…). */
const isLatin = (s: string) => /^[\u0000-\u00ff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]*$/.test(s);

const INK = '#0f172a';
const MUTED = '#64748b';
const LINE = '#e2e8f0';
const LEFT = 48;
const RIGHT = 595.28 - 48;
const WIDTH = RIGHT - LEFT;
const BOTTOM = 841.89 - 100; // au-dessous : pied de page

export function renderDocumentPdf(doc: PdfDoc, org: Organization, lang: Lang): Promise<Buffer> {
  const L = TEXT[lang];
  const accent = doc.type === 'CREDIT_NOTE' ? '#6d28d9' : '#4338ca';
  const money = (v: number) => formatMoney(v, org.currency, lang);
  const number = isDraftNumber(doc.number) ? L.draft : doc.number;
  const pdf = new PDFDocument({
    size: 'A4',
    margins: { top: 48, left: LEFT, right: 48, bottom: 0 },
    bufferPages: true,
    info: { Title: `${L[doc.type]} ${number}`, Author: org.name },
  });
  const done = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });

  interface Opt { width?: number; size?: number; bold?: boolean; color?: string; align?: 'left' | 'right' | 'center' }
  const setFont = (s: string, o: Opt) =>
    pdf.font(isLatin(s) ? (o.bold ? 'Helvetica-Bold' : 'Helvetica') : o.bold ? FALLBACK_BOLD : FALLBACK).fontSize(o.size ?? 9.5);
  const height = (s: string, o: Opt = {}) => {
    setFont(s, o);
    return pdf.heightOfString(s, { width: o.width ?? WIDTH, lineGap: 1.5 });
  };
  /** Écrit un texte et renvoie l'ordonnée de la ligne suivante. */
  const write = (raw: string, x: number, y: number, o: Opt = {}) => {
    const s = raw.replace(/\r\n?/g, '\n').replace(/\t/g, '  ');
    const h = height(s, o);
    pdf.fillColor(o.color ?? INK).text(s, x, y, { width: o.width ?? WIDTH, align: o.align ?? 'left', lineGap: 1.5 });
    return y + h;
  };
  const rule = (y: number, color = LINE, w = 0.75, x = LEFT) => pdf.moveTo(x, y).lineTo(RIGHT, y).lineWidth(w).strokeColor(color).stroke();

  /* En-tête : émetteur à gauche, document à droite */
  let yl = write([org.name, org.name.toLowerCase().endsWith((org.legalForm ?? '').toLowerCase()) ? '' : org.legalForm].filter(Boolean).join(' '), LEFT, 48, { size: 13, bold: true, width: 280 }) + 3;
  for (const s of [org.address, [org.city, org.country].filter(Boolean).join(', '), org.phone, org.email, org.taxId && `${L.taxId} ${org.taxId}`, org.registryNumber && `${L.reg} ${org.registryNumber}`]) {
    if (s) yl = write(s, LEFT, yl, { width: 280, color: MUTED });
  }
  const rx = RIGHT - 220;
  const right = { width: 220, align: 'right' as const };
  let yr = write(L[doc.type].toUpperCase(), rx, 46, { ...right, size: 20, bold: true, color: accent }) + 2;
  yr = write(`${L.no} ${number}`, rx, yr, { ...right, bold: true });
  yr = write(`${L.date} ${formatDay(doc.issueDate, lang)}`, rx, yr, { ...right, color: MUTED });
  if (doc.type === 'CREDIT_NOTE') {
    if (doc.source) yr = write(`${L.onInvoice} ${doc.source.number}`, rx, yr, { ...right, color: MUTED });
  } else if (doc.dueDate) {
    yr = write(`${doc.type === 'QUOTE' ? L.validUntil : L.due} ${formatDay(doc.dueDate, lang)}`, rx, yr, { ...right, color: MUTED });
  }

  /* Client */
  const client: [string, Opt][] = [[L.client, { size: 7.5, color: MUTED }], [doc.company.name, { bold: true, size: 10.5 }]];
  if (doc.contact) client.push([`${L.attn} ${doc.contact.firstName} ${doc.contact.lastName}`, {}]);
  if (doc.company.address) client.push([doc.company.address, {}]);
  const town = [doc.company.city, doc.company.country].filter(Boolean).join(', ');
  if (town) client.push([town, {}]);
  if (doc.company.taxId) client.push([`${L.taxId} ${doc.company.taxId}`, {}]);
  const boxW = 230;
  const boxX = RIGHT - boxW;
  const inner = boxW - 24;
  const boxH = client.reduce((h, [s, o]) => h + height(s, { ...o, width: inner }), 0) + 20;
  let y = Math.max(yl, yr) + 24;
  pdf.roundedRect(boxX, y, boxW, boxH, 6).fill('#f1f5f9');
  let yc = y + 10;
  for (const [s, o] of client) yc = write(s, boxX + 12, yc, { ...o, width: inner });
  y += boxH + 26;

  /* Lignes : l'en-tête du tableau est répété à chaque page */
  const cols = [
    { x: LEFT, width: 225, align: 'left' as const },
    { x: LEFT + 233, width: 45, align: 'right' as const },
    { x: LEFT + 284, width: 84, align: 'right' as const },
    { x: LEFT + 374, width: 40, align: 'right' as const },
    { x: LEFT + 418, width: WIDTH - 418, align: 'right' as const },
  ];
  const tableHead = () => {
    [L.desc, L.qty, L.unit, L.vat, L.lineTotal].forEach((s, i) => write(s, cols[i].x, y, { width: cols[i].width, align: cols[i].align, bold: true, size: 8.5, color: '#475569' }));
    y += 15;
    rule(y, INK, 1.2);
    y += 7;
  };
  const newPage = () => {
    pdf.addPage();
    y = 48;
  };
  tableHead();
  const taxes = new Map<number, number>();
  const lines = [...doc.lines].sort((a, b) => a.position - b.position);
  for (const l of lines) {
    const qty = Number(l.quantity);
    const price = Number(l.unitPrice);
    const rate = Number(l.taxRate);
    const net = Math.round((qty * price + Number.EPSILON) * 100) / 100;
    taxes.set(rate, (taxes.get(rate) ?? 0) + Math.round(((net * rate) / 100 + Number.EPSILON) * 100) / 100);
    const h = height(l.description, { width: cols[0].width });
    if (y + h > BOTTOM) {
      newPage();
      tableHead();
    }
    write(l.description, cols[0].x, y, { width: cols[0].width });
    [qty.toLocaleString(locale(lang)).replace(/[\u202f\u00a0]/g, ' '), money(price), `${String(rate).replace('.', lang === 'fr' ? ',' : '.')} %`, money(net)].forEach((s, i) =>
      write(s, cols[i + 1].x, y, { width: cols[i + 1].width, align: 'right' }),
    );
    y += h + 6;
    rule(y);
    y += 7;
  }

  /* Totaux : gardés ensemble sur une même page */
  const total = Number(doc.total);
  const paid = Number(doc.amountPaid);
  const showPaid = doc.type === 'INVOICE' && paid > 0 && doc.status !== 'CANCELLED';
  if (y + 70 + taxes.size * 16 + (showPaid ? 34 : 0) > BOTTOM) newPage();
  y += 8;
  const tx = RIGHT - 230;
  const row = (label: string, value: string, o: Opt = {}) => {
    write(label, tx, y, { ...o, width: 130, color: o.color ?? (o.bold ? INK : MUTED) });
    y = write(value, tx + 130, y, { ...o, width: 100, align: 'right', color: INK }) + 4;
  };
  row(L.subtotal, money(Number(doc.subtotal)));
  for (const [rate, amount] of [...taxes].sort((a, b) => a[0] - b[0])) row(`${L.vat} ${String(rate).replace('.', lang === 'fr' ? ',' : '.')} %`, money(amount));
  rule(y + 1, INK, 1.2, tx);
  y += 8;
  row(doc.type === 'CREDIT_NOTE' ? L.creditTotal : L.total, money(total), { bold: true, size: 11 });
  if (showPaid) {
    row(L.paid, `- ${money(paid)}`);
    row(L.remaining, money(Math.max(0, total - paid)), { bold: true });
  }

  /* Notes : peuvent continuer sur plusieurs pages, paragraphe par paragraphe */
  if (doc.notes) {
    y += 18;
    for (const p of doc.notes.replace(/\r\n?/g, '\n').split('\n')) {
      const h = p ? height(p) : 11;
      if (y + h > BOTTOM) newPage();
      if (p) write(p, LEFT, y, { color: '#475569' });
      y += h;
    }
  }
  if (doc.type === 'QUOTE') {
    if (y + 110 > BOTTOM) newPage();
    y += 24;
    pdf.roundedRect(RIGHT - 250, y, 250, 80, 6).lineWidth(0.75).dash(3, { space: 3 }).strokeColor('#94a3b8').stroke().undash();
    write(L.sign, RIGHT - 240, y + 9, { width: 230, size: 8.5, color: MUTED });
  }

  /* Pied de page et numéros, une fois le nombre de pages connu */
  const foot = [doc.type === 'INVOICE' ? L.terms(org.paymentTerms) : '', org.bankDetails, org.documentFooter].filter(Boolean).join('\n');
  const range = pdf.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    pdf.switchToPage(range.start + i);
    const top = 841.89 - 88;
    rule(top);
    if (foot) {
      // Mentions longues : taille réduite jusqu'à tenir dans l'espace réservé
      let size = 8;
      while (size > 5 && height(foot, { size }) > 58) size -= 0.5;
      write(foot, LEFT, top + 7, { size, align: 'center', color: MUTED });
    }
    if (range.count > 1) write(`${L.page} ${i + 1} / ${range.count}`, LEFT, 841.89 - 20, { size: 7.5, align: 'right', color: MUTED });
  }
  pdf.end();
  return done;
}
