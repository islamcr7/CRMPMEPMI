import { prisma } from './prisma.js';
import { notFound } from './http.js';
import { can, scope, type AuthUser } from '../middleware/auth.js';

interface Refs {
  companyId?: string | null;
  contactId?: string | null;
  dealId?: string | null;
  assigneeId?: string | null;
  ownerId?: string | null;
}

/**
 * Fiches citées dans une demande : elles doivent exister et être visibles par
 * l'utilisateur, sinon il pourrait lire leur nom ou s'y rattacher. `before`
 * évite de refuser un lien déjà présent que l'utilisateur ne modifie pas.
 */
export async function assertRefs(u: AuthUser, refs: Refs, before: Refs = {}) {
  const changed = (k: keyof Refs) => (refs[k] && refs[k] !== before[k] ? refs[k] : null);
  const companyId = changed('companyId');
  const contactId = changed('contactId');
  const dealId = changed('dealId');
  const users = [changed('assigneeId'), changed('ownerId')].filter((x): x is string => !!x);
  const [company, contact, deal, found] = await Promise.all([
    companyId ? (can(u, 'companies.view') ? prisma.company.count({ where: { id: companyId, ...scope.company(u) } }) : 0) : 1,
    contactId ? (can(u, 'contacts.view') ? prisma.contact.count({ where: { id: contactId, ...scope.contact(u) } }) : 0) : 1,
    dealId ? (can(u, 'deals.view') ? prisma.deal.count({ where: { id: dealId, ...scope.deal(u) } }) : 0) : 1,
    users.length ? prisma.user.count({ where: { id: { in: users }, active: true } }) : 0,
  ]);
  if (!company) throw notFound('Entreprise');
  if (!contact) throw notFound('Contact');
  if (!deal) throw notFound('Opportunité');
  if (found < new Set(users).size) throw notFound('Utilisateur');
}
