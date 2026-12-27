import type { Organization } from '@prisma/client';
import { formatDay, formatMoney, type Lang, type PdfDoc } from './documentPdf.js';

export type MailKind = 'send' | 'reminder';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Email proposé pour envoyer un document ou relancer une facture ; l'utilisateur peut le modifier. */
export function draftMail(kind: MailKind, doc: PdfDoc & { reminderCount: number }, org: Organization, user: { name: string }, lang: Lang, quoteUrl?: string) {
  // Envoi automatique sans responsable : l'entreprise signe seule
  const signature = user.name === org.name ? [org.name] : [user.name, org.name];
  const remaining = round2(Number(doc.total) - Number(doc.amountPaid));
  const money = (v: number) => formatMoney(v, org.currency, lang);
  const issued = formatDay(doc.issueDate, lang);
  const due = doc.dueDate ? formatDay(doc.dueDate, lang) : '—';
  const contact = doc.contact ? `${doc.contact.firstName} ${doc.contact.lastName}` : '';
  const to = doc.contact?.email ?? doc.company.email ?? '';
  const n = doc.reminderCount + 1;
  const bank = org.bankDetails ? ['', `${lang === 'en' ? 'Bank details:' : 'Coordonnées bancaires :'} ${org.bankDetails}`] : [];
  let subject: string;
  let lines: string[];

  if (lang === 'en') {
    const hello = contact ? `Hello ${contact},` : 'Hello,';
    const end = ['', 'Kind regards,', ...signature];
    if (kind === 'reminder') {
      subject = `${n > 1 ? `Reminder no. ${n}` : 'Reminder'} – invoice ${doc.number} awaiting payment`;
      lines = [
        hello, '',
        n > 1
          ? `Despite our previous reminder, invoice ${doc.number} dated ${issued}, due on ${due}, remains unpaid.`
          : `Unless we are mistaken, invoice ${doc.number} dated ${issued}, due on ${due}, has not been paid yet.`,
        `Balance due: ${money(remaining)}.`, '',
        'Please arrange payment as soon as possible. If you have already paid, please disregard this message.', ...bank, ...end,
      ];
    } else if (doc.type === 'QUOTE') {
      subject = `Quote ${doc.number} – ${org.name}`;
      lines = [hello, '', `Please find attached our quote ${doc.number} for a total of ${money(Number(doc.total))} incl. VAT, valid until ${due}.`, '', quoteUrl ? `View and accept it online: ${quoteUrl}` : 'To accept it, simply return the signed quote.', '', 'I am happy to answer any question.', ...end];
    } else if (doc.type === 'CREDIT_NOTE') {
      subject = `Credit note ${doc.number} – ${org.name}`;
      lines = [hello, '', `Please find attached credit note ${doc.number} for ${money(Number(doc.total))} incl. VAT${doc.source ? `, cancelling invoice ${doc.source.number}` : ''}.`, ...end];
    } else {
      subject = `Invoice ${doc.number} – ${org.name}`;
      lines = [hello, '', `Please find attached invoice ${doc.number} for ${money(Number(doc.total))} incl. VAT, due on ${due}.`, ...bank, '', 'Thank you for your business.', ...end];
    }
  } else {
    const hello = contact ? `Bonjour ${contact},` : 'Bonjour,';
    const end = ['', 'Cordialement,', ...signature];
    if (kind === 'reminder') {
      subject = `${n > 1 ? `Relance n°${n} – ` : 'Rappel – '}facture ${doc.number} en attente de règlement`;
      lines = [
        hello, '',
        n > 1
          ? `Malgré notre précédent rappel, nous constatons que la facture ${doc.number} du ${issued}, échue le ${due}, reste impayée.`
          : `Sauf erreur de notre part, la facture ${doc.number} du ${issued}, échue le ${due}, n’a pas encore été réglée.`,
        `Montant restant dû : ${money(remaining)}.`, '',
        'Nous vous remercions de bien vouloir procéder à son règlement dans les meilleurs délais. Si le paiement a été effectué entre-temps, merci de ne pas tenir compte de ce message.', ...bank, ...end,
      ];
    } else if (doc.type === 'QUOTE') {
      subject = `Devis ${doc.number} – ${org.name}`;
      lines = [hello, '', `Veuillez trouver ci-joint notre devis ${doc.number} d’un montant de ${money(Number(doc.total))} TTC, valable jusqu’au ${due}.`, '', quoteUrl ? `Pour le consulter et l’accepter en ligne : ${quoteUrl}` : 'Pour l’accepter, il vous suffit de nous le retourner signé.', '', 'Je reste à votre disposition pour toute question.', ...end];
    } else if (doc.type === 'CREDIT_NOTE') {
      subject = `Avoir ${doc.number} – ${org.name}`;
      lines = [hello, '', `Veuillez trouver ci-joint l’avoir ${doc.number} d’un montant de ${money(Number(doc.total))} TTC${doc.source ? `, qui annule la facture ${doc.source.number}` : ''}.`, ...end];
    } else {
      subject = `Facture ${doc.number} – ${org.name}`;
      lines = [hello, '', `Veuillez trouver ci-joint la facture ${doc.number} d’un montant de ${money(Number(doc.total))} TTC, à régler avant le ${due}.`, ...bank, '', 'Nous vous remercions de votre confiance.', ...end];
    }
  }
  return { to, subject, body: lines.join('\n') };
}
