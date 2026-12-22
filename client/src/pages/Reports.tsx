import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Download, Pencil } from 'lucide-react';
import { api, toQuery } from '../lib/api';
import { useAuth } from '../lib/auth';
import { toDateInput, useMoney, useSettings } from '../lib/format';
import type { ForecastBucket, SalesReport, SalesTargets } from '../types';
import { Button, Card, EmptyState, ErrorBox, FormActions, Input, Modal, PageHeader, Spinner } from '../components/ui';
import { GroupedBarChart, Legend, Progress, Segmented, ViewToggle, type Series } from '../components/charts';
import { toast } from '../components/feedback';

import { locale, t, tMaybe } from '../lib/i18n';
type Preset = 'month' | 'quarter' | 'year' | 'last-year' | 'custom';

function range(p: Preset): { from: string; to: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = (a: Date, b: Date) => ({ from: toDateInput(a), to: toDateInput(b) });
  if (p === 'month') return d(new Date(y, m, 1), new Date(y, m + 1, 0));
  if (p === 'quarter') return d(new Date(y, m - (m % 3), 1), new Date(y, m - (m % 3) + 3, 0));
  if (p === 'last-year') return d(new Date(y - 1, 0, 1), new Date(y - 1, 11, 31));
  return d(new Date(y, 0, 1), new Date(y, 11, 31));
}

const monthName = (key: string, long = false) => {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(locale(), long ? { month: 'long', year: 'numeric' } : { month: 'short' });
};

function Stat({ label, value, sub }: { label: string; value: string; sub?: ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

/** Tableau : première colonne à gauche, les autres sont des nombres. */
function Table({ head, rows, empty }: { head: string[]; rows: { key: string; cells: ReactNode[] }[]; empty: string }) {
  if (!rows.length) return <EmptyState title={empty} />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-xs font-medium uppercase tracking-wide text-slate-500">
          <tr>
            {head.map((h, i) => (
              <th key={h} className={`px-4 py-2.5 ${i ? 'text-right' : 'text-left'}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, i) => (
                <td key={i} className={`px-4 py-2.5 ${i ? 'whitespace-nowrap text-right tabular-nums text-slate-700' : 'text-slate-800'}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExportLink({ view, query }: { view: string; query: string }) {
  const { can } = useAuth();
  if (!can('data.export')) return null;
  return (
    <a href={`/api/reports/export/${view}${query}`} className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700">
      <Download className="h-3.5 w-3.5" /> {t('CSV')}
    </a>
  );
}

/* ---------------- Objectifs ---------------- */

type TargetRow = SalesTargets['rows'][number];
const sum = (l: number[]) => l.reduce((s, v) => s + v, 0);

function TargetForm({ row, year, onClose }: { row: TargetRow; year: number; onClose: () => void }) {
  const qc = useQueryClient();
  const money = useMoney();
  const [goals, setGoals] = useState(row.goals.map((g) => (g ? String(g) : '')));
  const [all, setAll] = useState('');
  const save = useMutation({
    mutationFn: () => api('/reports/targets', 'PUT', { userId: row.user.id, year, goals: goals.map((g) => Number(g) || 0) }),
    onSuccess: () => {
      qc.invalidateQueries();
      toast.success(t('Objectifs enregistrés'));
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Modal open onClose={onClose} title={t('Objectifs {year} – {name}', { year, name: row.user.name })}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={save.error} />
        <div className="flex items-end gap-2">
          <Input label={t('Même montant chaque mois')} type="number" min="0" step="0.01" value={all} onChange={(e) => setAll(e.target.value)} className="flex-1" />
          <Button type="button" variant="secondary" disabled={all === ''} onClick={() => setGoals(Array(12).fill(all))}>
            {t('Appliquer')}
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {goals.map((g, i) => (
            <Input key={i} label={monthName(`${year}-${i + 1}`)} type="number" min="0" step="0.01" value={g} onChange={(e) => setGoals(goals.map((x, j) => (j === i ? e.target.value : x)))} />
          ))}
        </div>
        <p className="text-sm text-slate-600">
          {t('Total de l’année :')} <span className="font-semibold tabular-nums text-slate-900">{money(sum(goals.map((g) => Number(g) || 0)))}</span>
        </p>
        <FormActions onCancel={onClose} loading={save.isPending} />
      </form>
    </Modal>
  );
}

function Targets() {
  const { can } = useAuth();
  const money = useMoney();
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [edit, setEdit] = useState<TargetRow | null>(null);
  const { data, error } = useQuery({ queryKey: ['targets', year], queryFn: () => api<SalesTargets>(`/reports/targets?year=${year}`), placeholderData: keepPreviousData });
  const current = year === now.getFullYear();
  const month = now.getMonth();

  return (
    <Card
      title={t('Objectifs de vente')}
      actions={
        <div className="flex items-center gap-1 text-sm">
          <Button size="sm" variant="ghost" onClick={() => setYear(year - 1)} aria-label={t('Année précédente')}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="tabular-nums">{year}</span>
          <Button size="sm" variant="ghost" onClick={() => setYear(year + 1)} aria-label={t('Année suivante')}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      }
    >
      <ErrorBox error={error} />
      {!data ? (
        <Spinner rows={3} />
      ) : (
        <ul className="divide-y divide-slate-100">
          {data.rows.map((r) => {
            const yearGoal = sum(r.goals);
            const lines = [
              ...(current && r.goals[month] ? [{ label: t('Ce mois'), achieved: r.achieved[month], goal: r.goals[month] }] : []),
              ...(yearGoal ? [{ label: t('Année'), achieved: sum(r.achieved), goal: yearGoal }] : []),
            ];
            return (
              <li key={r.user.id} className="px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium text-slate-800">{r.user.name}</span>
                  {can('reports.targets') && (
                    <Button size="sm" variant="ghost" onClick={() => setEdit(r)} aria-label={t('Fixer les objectifs de {name}', { name: r.user.name })}>
                      <Pencil className="h-3.5 w-3.5" /> {t('Objectifs')}
                    </Button>
                  )}
                </div>
                {lines.length ? (
                  lines.map((l) => (
                    <div key={l.label} className="mt-1.5 grid grid-cols-1 items-center gap-x-3 text-xs text-slate-500 sm:grid-cols-[4rem_1fr_auto]">
                      <span>{l.label}</span>
                      <Progress achieved={l.achieved} goal={l.goal} label={`${r.user.name}, ${l.label}`} />
                      <span className="tabular-nums">{t('{a} sur {b}', { a: money(l.achieved, true), b: money(l.goal, true) })}</span>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-slate-500">{t('Aucun objectif · {amount} gagnés dans l’année', { amount: money(sum(r.achieved), true) })}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">{t('Mesurés sur les opportunités gagnées, montant HT, à leur date de clôture.')}</p>
      {edit && <TargetForm key={edit.user.id + year} row={edit} year={year} onClose={() => setEdit(null)} />}
    </Card>
  );
}

/* ---------------- Page ---------------- */

const ALL_SERIES: Series[] = [
  { key: 'revenue', label: t('Facturé HT'), color: 'var(--chart-1)' },
  { key: 'won', label: t('Opportunités gagnées HT'), color: 'var(--chart-2)' },
];

export default function ReportsPage() {
  const money = useMoney();
  const { can } = useAuth();
  const { data: settings } = useSettings();
  const [preset, setPreset] = useState<Preset>('year');
  const [custom, setCustom] = useState(range('year'));
  const [table, setTable] = useState(false);
  const period = useMemo(() => (preset === 'custom' ? custom : range(preset)), [preset, custom]);
  const query = toQuery(period);
  const valid = !!period.from && !!period.to && period.from <= period.to;
  const { data, isLoading, error, isFetching } = useQuery({
    queryKey: ['reports', period],
    queryFn: () => api<SalesReport>(`/reports${query}`),
    placeholderData: keepPreviousData,
    enabled: valid,
  });

  const currency = settings?.currency ?? 'EUR';
  const axis = (v: number) => new Intl.NumberFormat(locale(), { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(v);

  const header = (
    <PageHeader
      title={t('Rapports')}
      subtitle={t('Chiffre d’affaires, prévisions et objectifs')}
      actions={
        <>
          <Segmented
            label={t('Période')}
            value={preset}
            onChange={(p) => {
              if (p === 'custom') setCustom(period);
              setPreset(p);
            }}
            options={[
              { value: 'month', label: t('Mois') },
              { value: 'quarter', label: t('Trimestre') },
              { value: 'year', label: t('Année') },
              { value: 'last-year', label: t('Année dernière') },
              { value: 'custom', label: t('Dates') },
            ]}
          />
          {preset === 'custom' && (
            <div className="flex gap-2">
              <Input aria-label={t('Du')} type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
              <Input aria-label={t('Au')} type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
            </div>
          )}
        </>
      }
    />
  );
  if (!valid) return (
    <>
      {header}
      <ErrorBox error={new Error(t('Période invalide'))} />
    </>
  );
  if (error) return (
    <>
      {header}
      <ErrorBox error={error} />
    </>
  );
  if (isLoading || !data) return (
    <>
      {header}
      <Spinner />
    </>
  );

  const { totals, forecast } = data;
  const growth = totals.previousRevenue > 0 ? Math.round(((totals.revenue - totals.previousRevenue) / totals.previousRevenue) * 100) : null;
  const series = data.seesInvoices ? ALL_SERIES : ALL_SERIES.slice(1);
  const spansYears = period.from.slice(0, 4) !== period.to.slice(0, 4);
  const pct = (n: number | null) => (n === null ? '—' : `${n} %`);
  const share = (n: number) => (totals.revenue > 0 ? `${Math.round((n / totals.revenue) * 100)} %` : '—');
  const forecastRows: { key: string; label: string; b: ForecastBucket }[] = [
    ...(forecast.late.count ? [{ key: 'late', label: t('Date dépassée'), b: forecast.late }] : []),
    ...forecast.months.map((m) => ({ key: m.month, label: monthName(m.month, true), b: m })),
    ...(forecast.later.count ? [{ key: 'later', label: t('Plus tard'), b: forecast.later }] : []),
    ...(forecast.undated.count ? [{ key: 'undated', label: t('Sans date'), b: forecast.undated }] : []),
  ];

  return (
    <>
      {header}
      <div className={isFetching ? 'opacity-60 transition-opacity' : undefined}>
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          {data.seesInvoices && (
            <Stat
              label={t('Chiffre d’affaires facturé HT')}
              value={money(totals.revenue, true)}
              sub={growth === null ? t('{n} facture(s), avoirs déduits', { n: totals.invoiceCount }) : t('{n} % par rapport à la période précédente', { n: `${growth > 0 ? '+' : ''}${growth}` })}
            />
          )}
          {can('deals.view') && (
            <>
              <Stat label={t('Opportunités gagnées')} value={money(totals.won, true)} sub={t('{n} affaire(s)', { n: totals.wonCount })} />
              <Stat label={t('Taux de réussite')} value={pct(totals.winRate)} sub={t('{w} gagnée(s), {l} perdue(s)', { w: totals.wonCount, l: totals.lostCount })} />
              <Stat label={t('Prévu dans les 6 mois')} value={money(sum(forecast.months.map((m) => m.weighted)), true)} sub={t('Pondéré par la probabilité')} />
            </>
          )}
        </div>

        <Card
          className="mt-6"
          title={t('Évolution par mois')}
          actions={
            <>
              <ExportLink view="months" query={query} />
              <ViewToggle table={table} onChange={setTable} />
            </>
          }
        >
          {table ? (
            <Table
              head={[t('Mois'), ...series.map((s) => s.label)]}
              rows={data.months.map((m) => ({ key: m.month, cells: [monthName(m.month, true), ...series.map((s) => money(m[s.key as 'revenue' | 'won']))] }))}
              empty={t('Aucune vente sur la période')}
            />
          ) : (
            <div className="p-4">
              {series.length > 1 && <Legend series={series} />}
              <div className="mt-3">
                <GroupedBarChart
                  data={data.months}
                  series={series}
                  category={(m) => (spansYears ? `${monthName(m.month)} ${m.month.slice(2, 4)}` : monthName(m.month))}
                  categoryLong={(m) => monthName(m.month, true)}
                  value={(m, k) => m[k as 'revenue' | 'won']}
                  format={(v) => money(v)}
                  formatAxis={axis}
                  ariaLabel={t('Évolution par mois')}
                />
              </div>
            </div>
          )}
        </Card>

        <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
          <Card title={t('Par commercial')} actions={<ExportLink view="owners" query={query} />}>
            <Table
              head={[t('Commercial'), ...(data.seesInvoices ? [t('Facturé HT')] : []), t('Gagné HT'), t('Réussite')]}
              rows={data.owners.map((o) => ({ key: o.id ?? '-', cells: [tMaybe(o.name), ...(data.seesInvoices ? [money(o.revenue)] : []), money(o.won), pct(o.winRate)] }))}
              empty={t('Aucune vente sur la période')}
            />
          </Card>
          <Targets />
          {data.seesInvoices && (
            <>
              <Card title={data.customerCount > data.customers.length ? t('Meilleurs clients ({n} sur {total})', { n: data.customers.length, total: data.customerCount }) : t('Par client')} actions={<ExportLink view="customers" query={query} />}>
                <Table
                  head={[t('Client'), t('Facturé HT'), t('Part')]}
                  rows={data.customers.map((c) => ({
                    key: c.id,
                    cells: [
                      can('companies.view') ? (
                        <Link to={`/companies/${c.id}`} className="hover:text-indigo-600">
                          {c.name}
                        </Link>
                      ) : (
                        c.name
                      ),
                      money(c.revenue),
                      share(c.revenue),
                    ],
                  }))}
                  empty={t('Aucune facture sur la période')}
                />
              </Card>
              <Card title={data.productCount > data.products.length ? t('Meilleurs produits ({n} sur {total})', { n: data.products.length, total: data.productCount }) : t('Par produit ou prestation')} actions={<ExportLink view="products" query={query} />}>
                <Table
                  head={[t('Produit ou prestation'), t('Qté'), t('Facturé HT')]}
                  rows={data.products.map((p) => ({ key: p.key, cells: [p.name, p.quantity.toLocaleString(locale()), money(p.revenue)] }))}
                  empty={t('Aucune facture sur la période')}
                />
              </Card>
            </>
          )}
          {can('deals.view') && (
            <Card title={t('Prévisions (opportunités en cours)')} className="lg:col-span-2">
              <Table
                head={[t('Clôture prévue'), t('Opportunités'), t('Montant HT'), t('Pondéré')]}
                rows={forecastRows.map(({ key, label, b }) => ({ key, cells: [<span className="first-letter:uppercase">{label}</span>, b.count, money(b.amount), money(b.weighted)] }))}
                empty={t('Aucune opportunité en cours')}
              />
            </Card>
          )}
        </div>
        <p className="mt-4 text-xs text-slate-500">
          {t('Le commercial est le responsable de l’opportunité, sinon de l’entreprise, sinon l’auteur de la facture.')}
        </p>
      </div>
    </>
  );
}
