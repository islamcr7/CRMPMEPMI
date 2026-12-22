import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { notFound, pagination, qs } from '../lib/http.js';
import { assertPerm, requirePerm, scope, type AuthUser } from '../middleware/auth.js';
import { documentWhere } from '../lib/visibility.js';

const router = Router();

/** Journal complet : réservé au droit « Consulter le journal d'audit ». */
router.get('/', requirePerm('admin.audit'), async (req, res) => {
  const { skip, take, page, pageSize } = pagination(req);
  const q = qs(req, 'q');
  const date = (k: string) => {
    const v = qs(req, k);
    const d = v ? new Date(`${v}T00:00:00`) : null;
    return d && !Number.isNaN(d.getTime()) ? d : undefined;
  };
  const from = date('from');
  const to = date('to');
  if (to) to.setDate(to.getDate() + 1); // jour de fin inclus
  const where: Prisma.AuditLogWhereInput = {
    ...(qs(req, 'entity') ? { entity: qs(req, 'entity') } : {}),
    ...(qs(req, 'userId') ? { userId: qs(req, 'userId') } : {}),
    ...(from || to ? { at: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
    ...(q ? { label: { contains: q, mode: 'insensitive' } } : {}),
  };
  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({ where, skip, take, orderBy: [{ at: 'desc' }, { id: 'desc' }] }),
    prisma.auditLog.count({ where }),
  ]);
  res.json({ items, total, page, pageSize });
});

async function assertVisible(u: AuthUser, entity: string, id: string) {
  let found: { id: string } | null = null;
  if (entity === 'company') {
    assertPerm(u, 'companies.view');
    found = await prisma.company.findFirst({ where: { id, ...scope.company(u) }, select: { id: true } });
  } else if (entity === 'contact') {
    assertPerm(u, 'contacts.view');
    found = await prisma.contact.findFirst({ where: { id, ...scope.contact(u) }, select: { id: true } });
  } else if (entity === 'deal') {
    assertPerm(u, 'deals.view');
    found = await prisma.deal.findFirst({ where: { id, ...scope.deal(u) }, select: { id: true } });
  } else if (entity === 'document') {
    found = await prisma.document.findFirst({ where: { id, ...documentWhere(u) }, select: { id: true } });
  }
  if (!found) throw notFound('Fiche');
}

/** Historique d'une fiche : visible par ceux qui peuvent ouvrir la fiche. */
router.get('/:entity/:id', async (req, res) => {
  const entity = String(req.params.entity);
  const id = String(req.params.id);
  await assertVisible(req.user!, entity, id);
  res.json(await prisma.auditLog.findMany({ where: { entity, entityId: id }, orderBy: [{ at: 'desc' }, { id: 'desc' }], take: 100 }));
});

export default router;
