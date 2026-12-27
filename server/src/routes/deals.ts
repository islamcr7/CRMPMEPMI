import { Router } from 'express';
import { z } from 'zod';
import type { DealStage, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { notFound, num, optDate, optId, optStr, qs } from '../lib/http.js';
import { assertAssignable, scope, type AuthUser } from '../middleware/auth.js';
import { relatedIncludes } from '../lib/visibility.js';
import { audit, auditUpdate } from '../lib/audit.js';
import { assertRefs } from '../lib/scopeRefs.js';
import { onDealStage } from '../lib/automations.js';
import { notify } from '../lib/notify.js';
import { customSchema, mergeCustom } from '../lib/customFields.js';

const router = Router();

const STAGES = ['NEW', 'QUALIFIED', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST'] as const;
const DEFAULT_PROBABILITY: Record<DealStage, number> = {
  NEW: 10,
  QUALIFIED: 25,
  PROPOSAL: 50,
  NEGOTIATION: 75,
  WON: 100,
  LOST: 0,
};

const include = {
  owner: { select: { id: true, name: true } },
  company: { select: { id: true, name: true } },
  contact: { select: { id: true, firstName: true, lastName: true } },
} as const;

const schema = z.object({
  title: z.string().trim().min(1, 'Titre requis').max(200),
  amount: num(0, 999_999_999_999).optional(),
  stage: z.enum(STAGES).optional(),
  probability: z.coerce.number().int().min(0).max(100).optional(),
  expectedCloseDate: optDate,
  notes: optStr(5000),
  companyId: optId,
  contactId: optId,
  ownerId: optId,
  custom: customSchema,
});

const AUDITED = ['title', 'amount', 'stage', 'probability', 'expectedCloseDate', 'notes', 'companyId', 'contactId', 'ownerId'];
const auditRef = (r: { id: string; title: string }) => ({ id: r.id, label: r.title });

router.get('/', async (req, res) => {
  const q = qs(req, 'q');
  const ownerId = qs(req, 'ownerId');
  const stage = qs(req, 'stage');
  const where: Prisma.DealWhereInput = {
    AND: [
      scope.deal(req.user!),
      ownerId ? { ownerId } : {},
      stage && (STAGES as readonly string[]).includes(stage) ? { stage: stage as DealStage } : {},
      q
        ? {
            OR: [
              { title: { contains: q, mode: 'insensitive' } },
              { company: { name: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {},
    ],
  };
  const deals = await prisma.deal.findMany({ where, include, orderBy: { updatedAt: 'desc' }, take: 1000 });
  res.json(deals);
});

router.get('/:id', async (req, res) => {
  const u = req.user!;
  const { activities, documents } = relatedIncludes(u);
  const deal = await prisma.deal.findFirst({
    where: { id: String(req.params.id), ...scope.deal(u) },
    include: { ...include, activities: { ...activities, take: undefined }, documents },
  });
  if (!deal) throw notFound('Opportunité');
  res.json(deal);
});

async function findScoped(id: string, u: AuthUser) {
  const deal = await prisma.deal.findFirst({ where: { id, ...scope.deal(u) } });
  if (!deal) throw notFound('Opportunité');
  return deal;
}

/** Ajuste probabilité et date de clôture quand l'étape change. */
function stageSideEffects(stage: DealStage | undefined, probability: number | undefined) {
  if (!stage) return {};
  return {
    probability: stage === 'WON' || stage === 'LOST' ? DEFAULT_PROBABILITY[stage] : probability ?? DEFAULT_PROBABILITY[stage],
    closedAt: stage === 'WON' || stage === 'LOST' ? new Date() : null,
  };
}

/** Prévient le nouveau responsable, sauf s'il s'attribue la fiche lui-même. */
const notifyOwner = (u: AuthUser, d: { id: string; title: string; ownerId: string | null }) =>
  d.ownerId && d.ownerId !== u.id ? notify([d.ownerId], 'DEAL_ASSIGNED', { title: d.title, by: u.name }, `/deals/${d.id}`) : undefined;

router.post('/', async (req, res) => {
  const { custom: customPatch, ...data } = schema.parse(req.body);
  assertAssignable(req.user!, data.ownerId);
  const stage = data.stage ?? 'NEW';
  await assertRefs(req.user!, data);
  const custom = await mergeCustom('DEAL', {}, customPatch);
  const deal = await prisma.deal.create({
    data: {
      ...data,
      custom: custom.data,
      stage,
      ...stageSideEffects(stage, data.probability),
      ownerId: data.ownerId === undefined ? req.user!.id : data.ownerId,
    },
    include,
  });
  await audit(req, 'CREATE', 'deal', auditRef(deal), custom.changes);
  await notifyOwner(req.user!, deal);
  await onDealStage(deal.id, deal.stage);
  res.status(201).json(deal);
});

router.patch('/:id', async (req, res) => {
  const { custom: customPatch, ...data } = schema.partial().parse(req.body);
  assertAssignable(req.user!, data.ownerId);
  const found = await findScoped(String(req.params.id), req.user!);
  await assertRefs(req.user!, data, found);
  const { current, custom, stageChanged, deal } = await prisma.$transaction(async (tx) => {
    // Relue sous verrou : deux demandes simultanées ne franchissent pas deux fois la même étape
    await tx.$queryRaw`SELECT "id" FROM "Deal" WHERE "id" = ${found.id} FOR UPDATE`;
    const current = await tx.deal.findUniqueOrThrow({ where: { id: found.id } });
    const stageChanged = !!data.stage && data.stage !== current.stage;
    const custom = await mergeCustom('DEAL', current.custom, customPatch);
    const deal = await tx.deal.update({
      where: { id: current.id },
      data: { ...data, custom: custom.data, ...(stageChanged ? stageSideEffects(data.stage, data.probability) : {}) },
      include,
    });
    return { current, custom, stageChanged, deal };
  });
  await auditUpdate(req, 'deal', auditRef(deal), current, deal, AUDITED, custom.changes);
  if (deal.ownerId !== current.ownerId) await notifyOwner(req.user!, deal);
  if (stageChanged) await onDealStage(deal.id, deal.stage);
  res.json(deal);
});

router.delete('/:id', async (req, res) => {
  const deal = await findScoped(String(req.params.id), req.user!);
  await prisma.deal.delete({ where: { id: deal.id } });
  await audit(req, 'DELETE', 'deal', auditRef(deal));
  res.status(204).end();
});

export default router;
