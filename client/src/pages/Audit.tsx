import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, toQuery } from '../lib/api';
import type { AuditEntry, Paginated } from '../types';
import { Card, EmptyState, ErrorBox, Input, PageHeader, Pagination, SearchInput, Select, Spinner, useDebounce } from '../components/ui';
import { AUDIT_ENTITIES, AuditList } from '../components/History';
import { useUsers } from '../components/pickers';

import { t, tMaybe } from '../lib/i18n';
const LINKS: Record<string, string> = { company: '/companies/', contact: '/contacts/', deal: '/deals/', document: '/documents/' };

function Subject({ e }: { e: AuditEntry }) {
  const label = tMaybe(e.label);
  const base = LINKS[e.entity];
  return (
    <>
      {base && e.entityId && e.action !== 'DELETE' ? (
        <Link to={base + e.entityId} className="font-medium text-indigo-600 hover:underline">
          {label}
        </Link>
      ) : (
        <span className="font-medium text-slate-800">{label}</span>
      )}{' '}
      <span className="text-xs text-slate-500">({AUDIT_ENTITIES[e.entity] ?? e.entity})</span>
    </>
  );
}

export default function AuditPage() {
  const { data: users } = useUsers();
  const [q, setQ] = useState('');
  const [f, setF] = useState({ entity: '', userId: '', from: '', to: '' });
  const [page, setPage] = useState(1);
  const search = useDebounce(q);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => {
    setF({ ...f, [k]: e.target.value });
    setPage(1);
  };
  const { data, isLoading, error } = useQuery({
    queryKey: ['audit', 'all', search, f, page],
    queryFn: () => api<Paginated<AuditEntry>>(`/audit${toQuery({ q: search, ...f, page, pageSize: 50 })}`),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader title={t('Journal d’audit')} subtitle={t('Qui a modifié quoi, et quand')} />
      <Card>
        <div className="flex flex-wrap items-end gap-3 border-b border-slate-100 p-4">
          <SearchInput
            value={q}
            onChange={(v) => {
              setQ(v);
              setPage(1);
            }}
            placeholder={t('Nom de la fiche…')}
          />
          <Select aria-label={t('Type de fiche')} value={f.entity} onChange={set('entity')} className="sm:!w-48">
            <option value="">{t('Tous les types')}</option>
            {Object.entries(AUDIT_ENTITIES).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <Select aria-label={t('Utilisateur')} value={f.userId} onChange={set('userId')} className="sm:!w-48">
            <option value="">{t('Tous les utilisateurs')}</option>
            {users?.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
          <Input label={t('Du')} type="date" value={f.from} onChange={set('from')} />
          <Input label={t('Au')} type="date" value={f.to} onChange={set('to')} />
        </div>
        {error ? (
          <ErrorBox error={error} />
        ) : isLoading || !data ? (
          <Spinner />
        ) : data.items.length ? (
          <>
            <AuditList items={data.items} subject={(e) => <Subject e={e} />} />
            <Pagination page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </>
        ) : (
          <EmptyState title={t('Aucun événement')}>{t('Le journal commence à la mise en service de cette fonction.')}</EmptyState>
        )}
      </Card>
    </>
  );
}
