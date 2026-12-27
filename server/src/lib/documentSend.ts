import type { Organization, Prisma } from '@prisma/client';
import { prisma } from './prisma.js';
import { sendMail } from './mail.js';
import { pdfName, renderDocumentPdf, type Lang } from './documentPdf.js';
import type { MailKind } from './documentMail.js';
import { outputInclude } from './documents.js';
import { clip, HttpError } from './http.js';

export type OutputDoc = Prisma.DocumentGetPayload<{ include: typeof outputInclude }>;

/** Trace l'email dans l'historique du client (et le compteur de relances). */
export async function recordEmail(userId: string | null, doc: OutputDoc, kind: MailKind, subject: string, description: string | null) {
  await prisma.$transaction([
    ...(kind === 'reminder' ? [prisma.document.update({ where: { id: doc.id }, data: { reminderCount: { increment: 1 }, lastReminderAt: new Date() } })] : []),
    prisma.activity.create({
      data: {
        type: 'EMAIL',
        subject: clip(subject, 200),
        description,
        done: true,
        completedAt: new Date(),
        companyId: doc.companyId,
        contactId: doc.contactId,
        dealId: doc.dealId,
        assigneeId: userId ?? doc.ownerId,
        createdById: userId,
      },
    }),
  ]);
}

export interface Outgoing {
  doc: OutputDoc;
  org: Organization;
  kind: MailKind;
  lang: Lang;
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  replyTo?: string;
  userId: string | null;
  /** Le message contient le lien public du devis : il est ouvert à l'envoi */
  shared?: boolean;
}

/**
 * Un devis envoyé n'est plus un brouillon. Le statut change avant l'envoi : le devis ne peut plus être
 * modifié pendant que le PDF part. Renvoie de quoi revenir en arrière si l'envoi échoue.
 */
async function markSent({ doc, kind, shared }: Outgoing) {
  const opens = !!shared && !doc.sharedAt;
  if (kind === 'send' && doc.type === 'QUOTE' && doc.status === 'DRAFT') {
    const { count } = await prisma.document.updateMany({
      where: { id: doc.id, status: 'DRAFT', updatedAt: doc.updatedAt },
      data: { status: 'SENT', ...(opens ? { sharedAt: new Date() } : {}) },
    });
    if (!count) throw new HttpError(409, 'Ce devis vient d’être modifié : relisez-le avant de l’envoyer');
    return () => prisma.document.updateMany({ where: { id: doc.id, status: 'SENT' }, data: { status: 'DRAFT', ...(opens ? { sharedAt: null } : {}) } });
  }
  if (!opens) return async () => {};
  await prisma.document.update({ where: { id: doc.id }, data: { sharedAt: new Date() } });
  return () => prisma.document.updateMany({ where: { id: doc.id }, data: { sharedAt: null } });
}

/** Envoie le document en PDF puis le trace. Rien n'est enregistré si l'envoi échoue. */
export async function sendDocument(m: Outgoing) {
  const content = await renderDocumentPdf(m.doc, m.org, m.lang);
  const undo = await markSent(m);
  await sendMail({
    fromName: m.org.name,
    replyTo: m.replyTo,
    to: m.to,
    cc: m.cc,
    subject: m.subject,
    text: m.body,
    attachments: [{ filename: pdfName(m.doc, m.lang), content, contentType: 'application/pdf' }],
  }).catch(async (e) => {
    await undo();
    throw e;
  });
  const recipients = [...m.to, ...(m.cc ?? [])].join(', ');
  // Le lien public donne accès au devis : il n'est pas recopié dans l'historique
  const body = m.body.replace(/https?:\/\/\S+\/q\/\S+/g, '[lien du devis]');
  // L'email est parti : une erreur d'écriture ne doit pas le faire renvoyer
  await recordEmail(m.userId, m.doc, m.kind, m.subject, clip(`À : ${recipients}\n\n${body}`, 5000)).catch((e) => console.error(`Email ${m.doc.number} parti mais non tracé :`, e instanceof Error ? e.message : e));
  return recipients;
}
