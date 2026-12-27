import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { mailConfigured } from '../config.js';
import { prisma } from '../lib/prisma.js';
import { notFound } from '../lib/http.js';
import { audit, auditUpdate } from '../lib/audit.js';
import { CONFIG, countStale, runAutomations } from '../lib/automations.js';

// Droit admin.automations contrôlé au montage
const router = Router();

const TYPES = ['INVOICE_OVERDUE', 'QUOTE_PENDING', 'DEAL_STAGE', 'DEAL_STALE'] as const;
const name = z.string().trim().min(1, 'Nom requis').max(120);
const createSchema = z.object({ type: z.enum(TYPES), name, active: z.boolean().default(true), config: z.unknown() });
const updateSchema = z.object({ name: name.optional(), active: z.boolean().optional(), config: z.unknown() });
const ref = (r: { id: string; name: string }) => ({ id: r.id, label: r.name });

router.get('/', async (_req, res) => {
  const [rules, runs] = await Promise.all([
    prisma.automationRule.findMany({ orderBy: { createdAt: 'asc' }, include: { _count: { select: { runs: { where: { status: 'OK' } } } } } }),
    prisma.automationRun.findMany({ orderBy: { at: 'desc' }, take: 50, include: { rule: { select: { name: true } } } }),
  ]);
  res.json({ rules, runs, emailEnabled: mailConfigured() });
});

/** Opportunités qu'une règle « sans activité » toucherait dès son activation. */
router.get('/stale-count', async (req, res) => {
  const { days } = z.object({ days: z.coerce.number().int().min(1).max(365) }).parse(req.query);
  res.json({ count: await countStale(days) });
});

router.post('/', async (req, res) => {
  const data = createSchema.parse(req.body);
  const config = CONFIG[data.type].parse(data.config) as Prisma.InputJsonValue;
  const rule = await prisma.automationRule.create({ data: { ...data, config } });
  await audit(req, 'CREATE', 'automation', ref(rule));
  res.status(201).json(rule);
});

router.patch('/:id', async (req, res) => {
  const data = updateSchema.parse(req.body);
  const before = await prisma.automationRule.findUnique({ where: { id: String(req.params.id) } });
  if (!before) throw notFound('Automatisation');
  const config = data.config === undefined ? undefined : (CONFIG[before.type].parse(data.config) as Prisma.InputJsonValue);
  const days = (c: unknown) => (c as { days?: number } | undefined)?.days;
  const rule = await prisma.automationRule.update({
    where: { id: before.id },
    data: {
      name: data.name,
      active: data.active,
      config,
      // Réactivée ou délai changé : la période écoulée n'est pas rattrapée
      ...((data.active && !before.active) || (config !== undefined && days(config) !== days(before.config)) ? { activatedAt: new Date() } : {}),
    },
  });
  await auditUpdate(req, 'automation', ref(rule), { ...before, config: JSON.stringify(before.config) }, { ...rule, config: JSON.stringify(rule.config) }, ['name', 'active', 'config']);
  res.json(rule);
});

router.delete('/:id', async (req, res) => {
  const rule = await prisma.automationRule.findUnique({ where: { id: String(req.params.id) } });
  if (!rule) throw notFound('Automatisation');
  await prisma.automationRule.delete({ where: { id: rule.id } });
  await audit(req, 'DELETE', 'automation', ref(rule));
  res.status(204).end();
});

router.post('/run', async (_req, res) => {
  res.json(await runAutomations(true));
});

export default router;
