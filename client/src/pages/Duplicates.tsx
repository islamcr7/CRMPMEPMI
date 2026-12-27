import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CopyCheck, Merge } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, fullName } from '../lib/format';
import type { Company, Contact, Duplicate } from '../types';
import { Badge, Button, Card, EmptyState, ErrorBox, PageHeader, Spinner } from '../components/ui';
import { Tabs } from '../components/record';
import { confirmDialog, toast } from '../components/feedback';

import { t } from '../lib/i18n';
type Entity = 'company' | 'contact';
const REASONS: Record<string, string> = { email: t('même email'), phone: t('même téléphone'), name: t('même nom'), taxId: t('même identifiant fiscal'), website: t('même site web') };
const nameOf = (r: Duplicate) => ('name' in r ? r.name : fullName(r));

function Group({ entity, items, reasons }: { entity: Entity; items: Duplicate[]; reasons: string[] }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const mod = entity === 'company' ? 'companies' : 'contacts';
  const canMerge = can(`${mod}.edit`) && can(`${mod}.delete`);
  // Proposée : la fiche la plus utilisée
  const weight = (r: Duplicate) => Object.values(r._count ?? {}).reduce((a, b) => a + b, 0);
  const [keep, setKeep] = useState(() => [...items].sort((a, b) => weight(b) - weight(a))[0].id);
  const [off, setOff] = useState<string[]>([]);
  const kept = items.find((i) => i.id === keep) ?? items[0];
  const merged = items.filter((i) => i.id !== kept.id && !off.includes(i.id));
  const merge = useMutation({
    mutationFn: () => api(`/duplicates/${entity}/merge`, 'POST', { keepId: kept.id, mergeIds: merged.map((m) => m.id) }),
    onSuccess: () => {
      qc.invalidateQueries();
      toast.success(t('Fiches fusionnées dans {name}', { name: nameOf(kept) }));
    },
    onError: (e) => toast.error(e.message),
  });
  const ask = async () =>
    (await confirmDialog({
      title: t('Fusionner {n} fiche(s) dans {name} ?', { n: merged.length, name: nameOf(kept) }),
      message: t('Leurs opportunités, activités, documents et fichiers rejoignent la fiche conservée, dont les champs vides sont complétés. Les autres fiches sont supprimées : c’est définitif. Leurs valeurs différentes restent dans le journal d’audit.'),
      confirmLabel: t('Fusionner'),
      danger: true,
    })) && merge.mutate();
  return (
    <Card
      title={reasons.map((r) => REASONS[r] ?? r).join(' · ')}
      actions={
        canMerge && (
          <Button size="sm" onClick={ask} disabled={!merged.length} loading={merge.isPending}>
            <Merge className="h-4 w-4" /> {t('Fusionner')}
          </Button>
        )
      }
    >
      <ul className="divide-y divide-slate-100">
        {items.map((r) => {
          const c = r as Partial<Company> & Partial<Contact>;
          const isKept = r.id === kept.id;
          return (
            <li key={r.id} className="flex items-start gap-3 px-4 py-3 text-sm">
              {canMerge && (
                <label className="flex w-28 shrink-0 items-center gap-1.5 text-xs text-slate-600">
                  <input type="radio" name={`keep-${items[0].id}`} checked={isKept} onChange={() => setKeep(r.id)} className="accent-indigo-600" /> {t('Conserver')}
                </label>
              )}
              <div className="min-w-0 flex-1">
                <Link to={`/${mod}/${r.id}`} className="font-medium text-slate-900 hover:text-indigo-600 hover:underline">
                  {nameOf(r)}
                </Link>
                <div className="break-words text-slate-500">{[c.company?.name, c.email, c.phone, c.taxId, c.city].filter(Boolean).join(' · ') || '—'}</div>
                <div className="text-xs text-slate-400">
                  {t('Créée le {date}', { date: formatDate(r.createdAt) })} · {t('{n} élément(s) liés', { n: weight(r) })}
                  {r.owner && ` · ${r.owner.name}`}
                </div>
              </div>
              {isKept ? (
                <Badge tone="green">{t('Conservée')}</Badge>
              ) : (
                canMerge && (
                  <label className="flex items-center gap-1.5 text-xs text-slate-600">
                    <input type="checkbox" checked={!off.includes(r.id)} onChange={() => setOff((o) => (o.includes(r.id) ? o.filter((x) => x !== r.id) : [...o, r.id]))} className="accent-indigo-600" /> {t('Fusionner')}
                  </label>
                )
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export default function DuplicatesPage() {
  const { entity } = useParams() as { entity: Entity };
  const navigate = useNavigate();
  const { can } = useAuth();
  const allowed = (entity === 'company' && can('companies.view')) || (entity === 'contact' && can('contacts.view'));
  const { data, isLoading, error } = useQuery({
    queryKey: ['duplicates', entity],
    queryFn: () => api<{ total: number; groups: { reasons: string[]; items: Duplicate[] }[] }>(`/duplicates/${entity}`),
    enabled: allowed,
  });
  if (!allowed) return <Navigate to="/" replace />;
  return (
    <>
      <PageHeader title={t('Doublons')} subtitle={t('Fiches qui se ressemblent, à vérifier puis à fusionner')} />
      <Tabs<Entity>
        value={entity}
        onChange={(v) => navigate(`/duplicates/${v}`, { replace: true })}
        tabs={[...(can('companies.view') ? [{ value: 'company' as const, label: t('Entreprises') }] : []), ...(can('contacts.view') ? [{ value: 'contact' as const, label: t('Contacts') }] : [])]}
      />
      <div className="mt-4 space-y-4">
        <ErrorBox error={error} />
        {isLoading ? (
          <Spinner />
        ) : data?.groups.length ? (
          <>
            {data.total > data.groups.length && <p className="text-sm text-slate-500">{t('{n} premiers groupes sur {total}', { n: data.groups.length, total: data.total })}</p>}
            {data.groups.map((g) => (
              <Group key={g.items.map((i) => i.id).join()} entity={entity} items={g.items} reasons={g.reasons} />
            ))}
          </>
        ) : (
          <Card>
            <EmptyState icon={CopyCheck} title={t('Aucun doublon trouvé')}>
              {t('Les fiches sont comparées par nom, email, téléphone, identifiant fiscal et site web.')}
            </EmptyState>
          </Card>
        )}
      </div>
    </>
  );
}
