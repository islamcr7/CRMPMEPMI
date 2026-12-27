import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Plus, Upload, CopyCheck } from 'lucide-react';
import { CsvImport, ExportButton } from '../components/CsvImport';
import { api, toQuery } from '../lib/api';
import { useAuth } from '../lib/auth';
import type { Company, Paginated } from '../types';
import { Button, Card, EmptyState, ErrorBox, PageHeader, Pagination, SearchInput, Select, SortHeader, Spinner, useDebounce, type SortState } from '../components/ui';
import { Owner } from '../components/OwnerCell';
import { CompanyForm } from '../components/forms';

import { t } from '../lib/i18n';
export default function CompaniesPage() {
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [mine, setMine] = useState(false);
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [sort, setSort] = useState<SortState>({ field: 'name', dir: 'asc' });
  const search = useDebounce(q);
  const onSort = (s: SortState) => (setSort(s), setPage(1));

  const { data, isLoading, error } = useQuery({
    queryKey: ['companies', search, mine, page, sort],
    queryFn: () => api<Paginated<Company>>(`/companies${toQuery({ q: search, ownerId: mine && user?.id, page, sort: sort.field, dir: sort.dir })}`),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <PageHeader
        title={t("Entreprises")}
        subtitle={data ? t('{n} entreprise(s)', { n: data.total }) : undefined}
        actions={
          <>
            {can('data.import') && can('companies.create') && (
              <Button variant="secondary" onClick={() => setImporting(true)}>
                <Upload className="h-4 w-4" /> {t("Importer")}
              </Button>
            )}
            <ExportButton entity="companies" />
            <Button variant="secondary" onClick={() => navigate('/duplicates/company')}>
              <CopyCheck className="h-4 w-4" /> {t('Doublons')}
            </Button>
            {can('companies.create') && (
            <Button onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" /> {t("Nouvelle entreprise")}
            </Button>
            )}
          </>
        }
      />
      <Card>
        <div className="flex flex-col gap-3 border-b border-slate-100 p-4 sm:flex-row">
          <SearchInput value={q} onChange={(v) => (setQ(v), setPage(1))} placeholder={t("Nom, ville, secteur…")} />
          <Select value={mine ? 'mine' : 'all'} onChange={(e) => (setMine(e.target.value === 'mine'), setPage(1))} className="sm:w-48">
            <option value="all">{t("Toutes")}</option>
            <option value="mine">{t("Mes entreprises")}</option>
          </Select>
        </div>
        <ErrorBox error={error} />
        {isLoading ? (
          <Spinner />
        ) : !data?.items.length ? (
          <EmptyState title={t("Aucune entreprise")}>{t("Créez votre première fiche entreprise.")}</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                <tr>
                  <SortHeader label={t("Entreprise")} field="name" sort={sort} onSort={onSort} />
                  <SortHeader label={t("Secteur")} field="industry" sort={sort} onSort={onSort} className="hidden md:table-cell" />
                  <SortHeader label={t("Ville")} field="city" sort={sort} onSort={onSort} className="hidden sm:table-cell" />
                  <th className="hidden px-4 py-2.5 lg:table-cell">{t("Téléphone")}</th>
                  <th className="px-4 py-2.5 text-center">{t("Contacts")}</th>
                  <th className="hidden px-4 py-2.5 text-center sm:table-cell">{t("Opport.")}</th>
                  <th className="hidden px-4 py-2.5 md:table-cell">{t("Responsable")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((c) => (
                  <tr key={c.id} className="cursor-pointer hover:bg-slate-50" onClick={() => navigate(`/companies/${c.id}`)}>
                    <td className="px-4 py-3">
                      <Link to={`/companies/${c.id}`} className="font-medium text-slate-900 hover:text-indigo-600" onClick={(e) => e.stopPropagation()}>
                        {c.name}
                      </Link>
                      {c.size && <div className="text-xs text-slate-400">{c.size} {t("salariés")}</div>}
                    </td>
                    <td className="hidden px-4 py-3 text-slate-600 md:table-cell">{c.industry ?? '—'}</td>
                    <td className="hidden px-4 py-3 text-slate-600 sm:table-cell">{c.city ?? '—'}</td>
                    <td className="hidden px-4 py-3 text-slate-600 lg:table-cell">{c.phone ?? '—'}</td>
                    <td className="px-4 py-3 text-center tabular-nums text-slate-600">{c._count?.contacts ?? 0}</td>
                    <td className="hidden px-4 py-3 text-center tabular-nums text-slate-600 sm:table-cell">{c._count?.deals ?? 0}</td>
                    <td className="hidden px-4 py-3 text-slate-600 md:table-cell"><Owner owner={c.owner} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
      </Card>
      {creating && <CompanyForm open onClose={() => setCreating(false)} onSaved={(c) => navigate(`/companies/${c.id}`)} />}
      {importing && <CsvImport entity="companies" onClose={() => setImporting(false)} />}
    </>
  );
}
