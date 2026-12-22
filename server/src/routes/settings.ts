import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { optStr } from '../lib/http.js';
import { can, requirePerm } from '../middleware/auth.js';
import { config, mailConfigured } from '../config.js';
import { auditUpdate } from '../lib/audit.js';
import { mailRateLimit, sendMail } from '../lib/mail.js';

const router = Router();

const schema = z.object({
  name: z.string().trim().min(1).max(200),
  legalForm: optStr(60),
  taxId: optStr(60),
  registryNumber: optStr(60),
  email: optStr(200),
  phone: optStr(40),
  address: optStr(300),
  city: optStr(120),
  country: optStr(120),
  currency: z.string().trim().length(3).toUpperCase(),
  defaultTaxRate: z.coerce.number().min(0).max(100),
  paymentTerms: z.coerce.number().int().min(0).max(365),
  bankDetails: optStr(500),
  documentFooter: optStr(1000),
});

router.get('/', async (_req, res) => {
  const org = await prisma.organization.upsert({ where: { id: 'default' }, create: {}, update: {} });
  res.json(org);
});

router.put('/', requirePerm('admin.settings'), async (req, res) => {
  const data = schema.parse(req.body);
  const before = await prisma.organization.upsert({ where: { id: 'default' }, create: {}, update: {} });
  const org = await prisma.organization.update({ where: { id: 'default' }, data });
  await auditUpdate(req, 'settings', { id: org.id, label: org.name }, before, org, Object.keys(schema.shape));
  res.json(org);
});

/** Envoi d'emails : configuré ou non ; l'adresse d'expédition n'est montrée qu'aux administrateurs. */
router.get('/email', (req, res) => {
  res.json({ enabled: mailConfigured(), from: mailConfigured() && can(req.user, 'admin.settings') ? config.smtp.from : null });
});

/** Email de test, envoyé à l'adresse de l'utilisateur connecté. */
router.post('/email/test', requirePerm('admin.settings'), async (req, res) => {
  const org = await prisma.organization.findUnique({ where: { id: 'default' } });
  mailRateLimit(req.user!.id);
  await sendMail({
    fromName: org?.name ?? 'CRM PME',
    to: [req.user!.email],
    subject: 'Test d’envoi – CRM PME',
    text: 'Cet email confirme que l’envoi depuis le CRM fonctionne.',
  });
  res.json({ to: req.user!.email });
});

export default router;
