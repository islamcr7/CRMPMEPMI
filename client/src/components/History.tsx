import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Sparkles } from 'lucide-react';
import { api } from '../lib/api';
import { formatDate, useMoney } from '../lib/format';
import { ACTIVITY_TYPES, CONTACT_STATUSES, DOC_STATUSES, STAGES } from '../lib/labels';
import type { AuditChange, AuditEntry } from '../types';
import { Avatar, EmptyState, ErrorBox, Spinner } from './ui';

import { t, tMaybe } from '../lib/i18n';
export const AUDIT_ENTITIES: Record<string, string> = {
  company: t('Entreprise'),
  contact: t('Contact'),
  deal: t('Opportunité'),
  activity: t('Activité'),
  document: t('Devis & factures'),
  product: t('Produit'),
  user: t('Utilisateur'),
  role: t('Rôle'),
  settings: t('Paramètres'),
  target: t('Objectif'),
  customField: t('Champ personnalisé'),
  import: t('Import'),
  recurring: t('Facture récurrente'),
  automation: t('Automatisation'),
};

const ACTIONS: Record<string, string> = {
  CREATE: t('a créé'),
  UPDATE: t('a modifié'),
  DELETE: t('a supprimé'),
  EMAIL: t('a envoyé par email'),
  REMIND: t('a relancé'),
  PAYMENT: t('a enregistré un paiement sur'),
  PAYMENT_DELETE: t('a supprimé un paiement sur'),
  CREDIT: t('a annulé par un avoir'),
  CONVERT: t('a transformé en facture'),
  IMPORT: t('a importé'),
  ATTACH: t('a ajouté un fichier à'),
  DETACH: t('a supprimé un fichier de'),
  MERGE: t('a fusionné des doublons dans'),
  SHARE: t('a ouvert le lien client de'),
  UNSHARE: t('a fermé le lien client de'),
  ACCEPT: t('a accepté'),
  REFUSE: t('a refusé'),
  RESET_LINK: t('a créé un lien de réinitialisation pour'),
  LOGIN: t('s’est connecté(e) :'),
  LOGIN_FAILED: t('n’a pas réussi à se connecter à'),
};

const FIELDS: Record<string, string> = {
  name: t('Nom'), title: t('Intitulé'), firstName: t('Prénom'), lastName: t('Nom'), email: t('Email'), phone: t('Téléphone'), position: t('Fonction'),
  status: t('Statut'), source: t('Source'), notes: t('Notes'), companyId: t('Entreprise'), contactId: t('Contact'), dealId: t('Opportunité'), ownerId: t('Responsable'),
  assigneeId: t('Assigné à'), taxId: t('Identifiant fiscal'), industry: t('Secteur d’activité'), size: t('Effectif'), website: t('Site web'), address: t('Adresse'),
  city: t('Ville'), country: t('Pays'), amount: t('Montant HT'), stage: t('Étape'), probability: t('Probabilité (%)'), expectedCloseDate: t('Clôture prévue'),
  type: t('Type'), subject: t('Objet'), description: t('Description'), dueDate: t('Échéance'), done: t('Terminée'), number: t('Numéro'), issueDate: t('Date d’émission'),
  total: t('Total TTC'), amountPaid: t('Encaissé'), creditNote: t('Avoir'), recipients: t('Destinataires'), attachment: t('Fichier'), sku: t('Référence'),
  unit: t('Unité'), unitPrice: t('P.U. HT'), taxRate: t('TVA %'), active: t('Actif'), roleId: t('Rôle'), password: t('Mot de passe'), permissions: t('Droits'),
  scope: t('Visibilité'), label: t('Nom'), options: t('Choix'), created: t('Lignes créées'), legalForm: t('Forme juridique'), registryNumber: t('N° registre du commerce'),
  currency: t('Devise'), duration: t('Durée'), twoFactor: t('Double authentification'), deposit: t('Facture d’acompte'), rule: t('Règle'), recurring: t('Facture récurrente'), merged: t('Fiches absorbées'),
  mergedInto: t('Fusionnée dans'), everyMonths: t('Fréquence (mois)'), nextDate: t('Prochaine facture'), endDate: t('Fin'), autoIssue: t('Émission automatique'), autoEmail: t('Envoi automatique'), defaultTaxRate: t('TVA par défaut (%)'), paymentTerms: t('Délai de paiement (jours)'), bankDetails: t('Coordonnées bancaires (RIB / IBAN)'), documentFooter: t('Mentions de pied de page'),
};
const MONEY = ['amount', 'total', 'amountPaid', 'unitPrice', 'month', 'deposit'];
const ENUMS: Record<string, string> = Object.fromEntries([
  ...STAGES.map((s) => [s.value, s.label]),
  ...CONTACT_STATUSES.map((s) => [s.value, s.label]),
  ...ACTIVITY_TYPES.map((s) => [s.value, s.label]),
  ...Object.entries(DOC_STATUSES).map(([k, s]) => [k, s.label]),
  ['OWN', t('Seulement ses fiches')],
  ['ALL', t('Toutes les fiches')],
]);

function ChangeLine({ c }: { c: AuditChange }) {
  const money = useMoney();
  const fmt = (v: AuditChange['from']) => {
    if (v === null) return <span className="text-slate-400">—</span>;
    if (typeof v === 'boolean') return v ? t('Oui') : t('Non');
    if (typeof v === 'number') return MONEY.includes(c.field) ? money(v) : String(v);
    if (/^\d{4}-\d{2}-\d{2}(T|$)/.test(v)) return formatDate(v);
    return ['status', 'stage', 'type', 'scope'].includes(c.field) ? (ENUMS[v] ?? v) : tMaybe(v);
  };
  const name = c.label ?? FIELDS[c.field] ?? c.field;
  if (c.field === 'password') return <li>{t('Mot de passe changé')}</li>;
  if (c.field === 'config') return <li>{t('Réglages modifiés')}</li>;
  if (c.field === 'twoFactor' && c.to === null) return <li>{t('Code de double authentification refusé')}</li>;
  if (c.field === 'permissions')
    return (
      <li className="break-words">
        {name} : {c.to && <span>+ {String(c.to)}</span>} {c.from && <span className="text-slate-400">− {String(c.from)}</span>}
      </li>
    );
  return (
    <li className="break-words">
      <span className="text-slate-500">{name} :</span>{' '}
      {c.from !== null && (
        <>
          <span className="text-slate-500 line-through decoration-slate-300">{fmt(c.from)}</span> <ArrowRight className="inline h-3 w-3 text-slate-400" aria-label={t('devient')} />{' '}
        </>
      )}
      <span className="text-slate-800">{fmt(c.to)}</span>
    </li>
  );
}

/** Liste d'événements du journal ; `subject` ajoute le nom de la fiche concernée. */
export function AuditList({ items, subject }: { items: AuditEntry[]; subject?: (e: AuditEntry) => React.ReactNode }) {
  return (
    <ul className="divide-y divide-slate-100">
      {items.map((e) => (
        <li key={e.id} className="flex gap-3 px-4 py-3">
          <Avatar name={e.userName} size="sm" />
          <div className="min-w-0 flex-1 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="min-w-0 break-words text-slate-600">
                <span className="font-medium text-slate-900">{e.userName}</span> {ACTIONS[e.action] ?? e.action} {subject ? subject(e) : t('cette fiche')}
                {e.viaAi && (
                  <span className="ml-1.5 inline-flex items-center gap-1 text-xs text-indigo-600">
                    <Sparkles className="h-3 w-3" /> {t('via l’assistant')}
                  </span>
                )}
              </span>
              <time dateTime={e.at} className="shrink-0 text-xs text-slate-500">
                {formatDate(e.at, true)}
              </time>
            </div>
            {e.changes.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs">
                {e.changes.map((c, i) => (
                  <ChangeLine key={i} c={c} />
                ))}
              </ul>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Onglet « Historique » d'une fiche. */
export function RecordHistory({ entity, id }: { entity: 'company' | 'contact' | 'deal' | 'document'; id: string }) {
  const { data, isLoading, error } = useQuery({ queryKey: ['audit', entity, id], queryFn: () => api<AuditEntry[]>(`/audit/${entity}/${id}`) });
  if (isLoading) return <Spinner rows={3} />;
  if (error) return <ErrorBox error={error} />;
  if (!data?.length) return <EmptyState title={t('Aucune modification enregistrée')}>{t('Les changements apportés à cette fiche apparaîtront ici.')}</EmptyState>;
  return <AuditList items={data} />;
}
