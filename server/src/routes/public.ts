/* ======================================================================
 * Devis en ligne, sans compte : le client ouvre son lien, télécharge le PDF,
 * accepte ou refuse. Seules les informations imprimées sur le devis sortent d'ici.
 * ==================================================================== */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { HttpError } from '../lib/http.js';
import { auditAs } from '../lib/audit.js';
import { onDealStage } from '../lib/automations.js';
import { pdfName, renderDocumentPdf, toLang } from '../lib/documentPdf.js';
import { getOrg, lockDocument, outputInclude, winDeal } from '../lib/documents.js';
import { notify, ownerOrAdmins } from '../lib/notify.js';
import { MINUTE, RateLimit } from '../lib/rateLimit.js';
import { checkShare, shareId } from '../lib/secrets.js';

const router = Router();
const limit = new RateLimit(120, 10 * MINUTE);

router.use((req, res, next) => {
  limit.hit(req.ip ?? 'unknown');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  next();
});

const gone = () => new HttpError(404, 'Ce lien n’est plus valable. Demandez-en un nouveau à votre interlocuteur.');

async function findShared(req: Request) {
  const token = String(req.params.token).slice(0, 200);
  const doc = await prisma.document.findFirst({
    where: { id: shareId(token), type: 'QUOTE', sharedAt: { not: null }, status: { in: ['SENT', 'ACCEPTED', 'REFUSED'] } },
    include: { ...outputInclude, owner: { select: { name: true } } },
  });
  if (!doc || !checkShare(token, doc)) throw gone();
  return doc;
}

/** Un devis « valable jusqu'au 12 » l'est encore le 12. */
const expired = (d: { dueDate: Date | null }) => !!d.dueDate && Date.now() >= new Date(d.dueDate).setHours(24, 0, 0, 0);

router.get('/quotes/:token', async (req, res) => {
  const d = await findShared(req);
  const org = await getOrg();
  res.json({
    number: d.number,
    status: d.status,
    expired: d.status === 'SENT' && expired(d),
    issueDate: d.issueDate,
    dueDate: d.dueDate,
    notes: d.notes,
    subtotal: d.subtotal,
    taxTotal: d.taxTotal,
    total: d.total,
    currency: org.currency,
    decidedAt: d.decidedAt,
    decidedBy: d.decidedBy,
    seller: { name: org.name, email: org.email, phone: org.phone, address: org.address, city: org.city, country: org.country, contact: d.owner?.name ?? null },
    customer: { name: d.company.name, contact: d.contact ? `${d.contact.firstName} ${d.contact.lastName}` : null },
    lines: [...d.lines].sort((a, b) => a.position - b.position).map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unitPrice, taxRate: l.taxRate })),
  });
});

router.get('/quotes/:token/pdf', async (req, res) => {
  const lang = toLang(req.query.lang);
  const doc = await findShared(req);
  const pdf = await renderDocumentPdf(doc, await getOrg(), lang);
  res.attachment(pdfName(doc, lang));
  res.type('application/pdf');
  res.end(pdf);
});

const decision = z.object({
  decision: z.enum(['ACCEPTED', 'REFUSED']),
  name: z.string().trim().min(2, 'Nom requis').max(120).transform((s) => s.replace(/\s+/g, ' ')),
  note: z.string().trim().max(1000).optional().transform((s) => s || null),
});

router.post('/quotes/:token/decision', async (req, res) => {
  const data = decision.parse(req.body);
  const shared = await findShared(req);
  const { quote, deal } = await prisma.$transaction(async (tx) => {
    const quote = await lockDocument(tx, shared.id);
    // Relu sous verrou : le lien a pu être fermé ou le devis traité entre-temps
    if (!quote.sharedAt || quote.shareVersion !== shared.shareVersion) throw gone();
    if (quote.status !== 'SENT') throw new HttpError(409, 'Ce devis a déjà reçu une réponse');
    if (expired(quote)) throw new HttpError(409, 'Ce devis a expiré : demandez-en un nouveau à votre interlocuteur');
    await tx.document.update({ where: { id: quote.id }, data: { status: data.decision, decidedAt: new Date(), decidedBy: data.name, decisionNote: data.note } });
    return { quote, deal: data.decision === 'ACCEPTED' ? await winDeal(tx, quote.dealId) : null };
  });
  const client = { id: null, name: `${data.name} (client, en ligne)` };
  await auditAs(client, data.decision === 'ACCEPTED' ? 'ACCEPT' : 'REFUSE', 'document', { id: quote.id, label: quote.number }, [{ field: 'status', from: 'SENT', to: data.decision }]);
  await notify(await ownerOrAdmins(quote.ownerId, shared.company.ownerId), data.decision === 'ACCEPTED' ? 'QUOTE_ACCEPTED' : 'QUOTE_REFUSED', { number: quote.number, company: shared.company.name, name: data.name }, `/documents/${quote.id}`);
  if (deal) {
    await auditAs(client, 'UPDATE', 'deal', { id: deal.id, label: deal.title }, [{ field: 'stage', from: deal.stage, to: 'WON' }]);
    await onDealStage(deal.id, 'WON');
  }
  res.json({ status: data.decision });
});

export default router;
