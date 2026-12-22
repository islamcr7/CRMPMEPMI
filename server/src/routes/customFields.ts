import { Router } from 'express';
import { z } from 'zod';
import type { CustomEntity } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { HttpError, notFound } from '../lib/http.js';
import { requirePerm } from '../middleware/auth.js';
import { audit, auditUpdate } from '../lib/audit.js';

const router = Router();
const ENTITIES = ['COMPANY', 'CONTACT', 'DEAL'] as const;
const TYPES = ['TEXT', 'NUMBER', 'DATE', 'SELECT', 'CHECKBOX'] as const;

const options = z.array(z.string().trim().min(1).max(120)).max(100).transform((l) => [...new Set(l)]);
const createSchema = z.object({
  entity: z.enum(ENTITIES),
  label: z.string().trim().min(1, 'Nom requis').max(80),
  type: z.enum(TYPES),
  options: options.optional(),
});
// Le type et la fiche concernée ne changent pas : les valeurs déjà saisies deviendraient incohérentes
const updateSchema = z.object({
  label: z.string().trim().min(1, 'Nom requis').max(80).optional(),
  options: options.optional(),
  position: z.number().int().min(0).max(1000).optional(),
});

/** Liste pour tous : les fiches en ont besoin pour s'afficher. */
router.get('/', async (_req, res) => {
  res.json(await prisma.customField.findMany({ orderBy: [{ entity: 'asc' }, { position: 'asc' }, { createdAt: 'asc' }] }));
});

const needOptions = () => new HttpError(400, 'Une liste de choix a besoin d’au moins une valeur');

router.post('/', requirePerm('admin.fields'), async (req, res) => {
  const data = createSchema.parse(req.body);
  if (data.type === 'SELECT' && !data.options?.length) throw needOptions();
  const count = await prisma.customField.count({ where: { entity: data.entity } });
  if (count >= 50) throw new HttpError(409, 'Maximum atteint : 50 champs personnalisés par type de fiche');
  const last = await prisma.customField.aggregate({ where: { entity: data.entity }, _max: { position: true } });
  const field = await prisma.customField.create({
    data: { ...data, options: data.type === 'SELECT' ? data.options! : [], position: (last._max.position ?? -1) + 1 },
  });
  await audit(req, 'CREATE', 'customField', { id: field.id, label: field.label });
  res.status(201).json(field);
});

const TABLE: Record<CustomEntity, 'company' | 'contact' | 'deal'> = { COMPANY: 'company', CONTACT: 'contact', DEAL: 'deal' };
async function countUsed(entity: CustomEntity, where: object) {
  const w = { where } as never;
  const t = TABLE[entity];
  return t === 'company' ? prisma.company.count(w) : t === 'contact' ? prisma.contact.count(w) : prisma.deal.count(w);
}

router.patch('/:id', requirePerm('admin.fields'), async (req, res) => {
  const data = updateSchema.parse(req.body);
  const current = await prisma.customField.findUnique({ where: { id: String(req.params.id) } });
  if (!current) throw notFound('Champ');
  if (data.options && current.type !== 'SELECT') delete data.options;
  if (data.options) {
    if (!data.options.length) throw needOptions();
    // Un choix encore utilisé ne peut pas disparaître : la fiche afficherait une valeur impossible à enregistrer
    for (const o of current.options.filter((x) => !data.options!.includes(x))) {
      const n = await countUsed(current.entity, { custom: { path: [current.id], equals: o } });
      if (n > 0) throw new HttpError(409, `« ${o} » est utilisé sur ${n} fiche(s) : modifiez-les avant de retirer ce choix`);
    }
  }
  const field = await prisma.customField.update({ where: { id: current.id }, data });
  await auditUpdate(req, 'customField', { id: field.id, label: field.label }, current, field, ['label', 'options']);
  res.json(field);
});

/** Supprime le champ et les valeurs saisies sur les fiches. */
router.delete('/:id', requirePerm('admin.fields'), async (req, res) => {
  const field = await prisma.customField.findUnique({ where: { id: String(req.params.id) } });
  if (!field) throw notFound('Champ');
  const strip =
    field.entity === 'COMPANY'
      ? prisma.$executeRaw`UPDATE "Company" SET "custom" = "custom" - ${field.id} WHERE jsonb_exists("custom", ${field.id})`
      : field.entity === 'CONTACT'
        ? prisma.$executeRaw`UPDATE "Contact" SET "custom" = "custom" - ${field.id} WHERE jsonb_exists("custom", ${field.id})`
        : prisma.$executeRaw`UPDATE "Deal" SET "custom" = "custom" - ${field.id} WHERE jsonb_exists("custom", ${field.id})`;
  await prisma.$transaction([strip, prisma.customField.delete({ where: { id: field.id } })]);
  await audit(req, 'DELETE', 'customField', { id: field.id, label: field.label });
  res.status(204).end();
});

export default router;
