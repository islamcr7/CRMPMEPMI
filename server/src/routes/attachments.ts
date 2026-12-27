import express, { Router, type Request } from 'express';
import path from 'node:path';
import { prisma } from '../lib/prisma.js';
import { HttpError, notFound, qs } from '../lib/http.js';
import { assertPerm, scope, type AuthUser } from '../middleware/auth.js';
import { documentWhere } from '../lib/visibility.js';
import { audit, type AuditEntity } from '../lib/audit.js';

const router = Router();
const MAX_SIZE = '5mb';
const MAX_FILES = 50;

/** Types reconnus par l'extension ; le reste est servi comme fichier binaire. */
const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.zip': 'application/zip',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
/** Affichables dans le navigateur sans risque ; tout le reste est téléchargé. */
const INLINE = ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'];

const PARENTS = ['companyId', 'contactId', 'dealId', 'documentId'] as const;
type ParentKey = (typeof PARENTS)[number];
interface Parent {
  key: ParentKey;
  id: string;
  entity: AuditEntity;
  label: string;
}

/** Fiche de rattachement : les droits de la pièce jointe sont ceux de la fiche. */
async function findParent(u: AuthUser, key: ParentKey, id: string, action: 'view' | 'edit'): Promise<Parent> {
  if (key === 'companyId') {
    assertPerm(u, `companies.${action}`);
    const c = await prisma.company.findFirst({ where: { id, ...scope.company(u) } });
    if (!c) throw notFound('Entreprise');
    return { key, id, entity: 'company', label: c.name };
  }
  if (key === 'contactId') {
    assertPerm(u, `contacts.${action}`);
    const c = await prisma.contact.findFirst({ where: { id, ...scope.contact(u) } });
    if (!c) throw notFound('Contact');
    return { key, id, entity: 'contact', label: `${c.firstName} ${c.lastName}` };
  }
  if (key === 'dealId') {
    assertPerm(u, `deals.${action}`);
    const d = await prisma.deal.findFirst({ where: { id, ...scope.deal(u) } });
    if (!d) throw notFound('Opportunité');
    return { key, id, entity: 'deal', label: d.title };
  }
  const d = await prisma.document.findFirst({ where: { id, ...documentWhere(u) } });
  if (!d) throw notFound('Document');
  if (action === 'edit') assertPerm(u, d.type === 'QUOTE' ? 'quotes.edit' : 'invoices.edit');
  return { key, id, entity: 'document', label: d.number };
}

function parentFromQuery(req: Request) {
  for (const key of PARENTS) {
    const id = qs(req, key);
    if (id) return { key, id };
  }
  throw new HttpError(400, 'Fiche de rattachement manquante');
}

const meta = { id: true, name: true, mime: true, size: true, createdAt: true, uploadedBy: { select: { id: true, name: true } } } as const;

router.get('/', async (req, res) => {
  const { key, id } = parentFromQuery(req);
  await findParent(req.user!, key, id, 'view');
  res.json(await prisma.attachment.findMany({ where: { [key]: id }, select: meta, orderBy: { createdAt: 'desc' } }));
});

function fileName(req: Request) {
  let name = '';
  try {
    name = decodeURIComponent(String(req.headers['x-file-name'] ?? ''));
  } catch {
    /* nom illisible : refusé ci-dessous */
  }
  // Nom seul (sans chemin) et sans caractère de contrôle
  name = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!name) throw new HttpError(400, 'Nom de fichier manquant');
  if (name.length <= 200) return name;
  const ext = path.extname(name).slice(0, 20);
  return name.slice(0, 200 - ext.length) + ext;
}

/** Envoi : corps binaire (application/octet-stream), nom dans l'en-tête X-File-Name. */
router.post(
  '/',
  // Droits vérifiés avant de lire le fichier
  async (req, _res, next) => {
    const { key, id } = parentFromQuery(req);
    req.res!.locals.parent = await findParent(req.user!, key, id, 'edit');
    next();
  },
  express.raw({ type: 'application/octet-stream', limit: MAX_SIZE }),
  async (req, res) => {
    const parent = res.locals.parent as Parent;
    const name = fileName(req);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Fichier vide');
    const file = await prisma.$transaction(async (tx) => {
    // Envois simultanés sur une même fiche : l'un après l'autre, pour respecter la limite
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${parent.id}))`;
    if ((await tx.attachment.count({ where: { [parent.key]: parent.id } })) >= MAX_FILES) {
      throw new HttpError(409, 'Maximum atteint : 50 pièces jointes par fiche');
    }
    return tx.attachment.create({
      data: {
        name,
        mime: MIME[path.extname(name).toLowerCase()] ?? 'application/octet-stream',
        size: req.body.length,
        data: new Uint8Array(req.body),
        [parent.key]: parent.id,
        uploadedById: req.user!.id,
      },
      select: meta,
    });
    }, { timeout: 20_000 });
    await audit(req, 'ATTACH', parent.entity, parent, [{ field: 'attachment', from: null, to: name }]);
    res.status(201).json(file);
  },
);

async function findFile(req: Request, action: 'view' | 'edit') {
  const file = await prisma.attachment.findUnique({
    where: { id: String(req.params.id) },
    select: { id: true, name: true, companyId: true, contactId: true, dealId: true, documentId: true },
  });
  const key = file && PARENTS.find((k) => file[k]);
  if (!file || !key) throw notFound('Pièce jointe');
  const parent = await findParent(req.user!, key, file[key]!, action);
  return { file, parent };
}

router.get('/:id', async (req, res) => {
  const { file } = await findFile(req, 'view');
  const full = await prisma.attachment.findUniqueOrThrow({ where: { id: file.id } });
  const inline = req.query.inline === '1' && INLINE.includes(full.mime);
  res.attachment(full.name);
  if (inline) res.setHeader('Content-Disposition', String(res.getHeader('Content-Disposition')).replace(/^attachment/, 'inline'));
  res.setHeader('Content-Type', full.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(Buffer.from(full.data));
});

router.delete('/:id', async (req, res) => {
  const { file, parent } = await findFile(req, 'edit');
  await prisma.attachment.delete({ where: { id: file.id } });
  await audit(req, 'DETACH', parent.entity, parent, [{ field: 'attachment', from: file.name, to: null }]);
  res.status(204).end();
});

export default router;
