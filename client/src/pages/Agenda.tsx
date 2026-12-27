import { useMemo, useState, type DragEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarSync, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { api, toQuery } from '../lib/api';
import { useAuth } from '../lib/auth';
import { toDateInput, useMoney } from '../lib/format';
import type { Activity, CalendarData } from '../types';
import { Button, Card, ErrorBox, Modal, PageHeader, Select } from '../components/ui';
import { ActivityForm } from '../components/forms';
import { useUsers } from '../components/pickers';
import { Segmented } from '../components/charts';
import { toast } from '../components/feedback';
import { CalendarFeed, useSecurity } from './Account';

import { locale, t } from '../lib/i18n';
type View = 'month' | 'week';
interface Item {
  key: string;
  day: string;
  /** Minutes depuis minuit ; null pour une échéance sans heure */
  start: number | null;
  minutes: number;
  title: string;
  sub?: string;
  cls: string;
  activity?: Activity;
  link?: string;
}

const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const HOUR = 44;
const DEFAULT_MINUTES = 30;
const TONES = {
  activity: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  late: 'bg-red-50 text-red-700 ring-red-200',
  done: 'bg-slate-100 text-slate-500 ring-slate-200 line-through',
  invoice: 'bg-amber-50 text-amber-800 ring-amber-200',
  quote: 'bg-cyan-50 text-cyan-700 ring-cyan-200',
  deal: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
};

/** Rendez-vous qui se chevauchent : placés côte à côte. */
function columns(items: Item[]) {
  const out = new Map<string, { col: number; of: number }>();
  let cluster: Item[] = [];
  let end = -1;
  const flush = () => {
    const ends: number[] = [];
    const cols = cluster.map((i) => {
      let c = ends.findIndex((e) => e <= i.start!);
      if (c < 0) c = ends.length;
      ends[c] = i.start! + Math.max(i.minutes, 25);
      return c;
    });
    cluster.forEach((i, n) => out.set(i.key, { col: cols[n], of: ends.length }));
    cluster = [];
  };
  for (const i of [...items].sort((a, b) => a.start! - b.start!)) {
    if (i.start! >= end) flush();
    cluster.push(i);
    end = Math.max(cluster.length === 1 ? 0 : end, i.start! + Math.max(i.minutes, 25));
  }
  flush();
  return out;
}

export default function AgendaPage() {
  const { user, can } = useAuth();
  const { data: users } = useUsers();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const money = useMoney();
  const canEdit = can('activities.edit');
  const canCreate = can('activities.create');
  const [view, setView] = useState<View>('month');
  const [date, setDate] = useState(() => new Date());
  const [assignee, setAssignee] = useState(user?.id ?? '');
  const [form, setForm] = useState<{ activity?: Activity; dueDate?: string } | null>(null);
  const [sharing, setSharing] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const security = useSecurity();

  const start = view === 'week' ? monday(date) : monday(new Date(date.getFullYear(), date.getMonth(), 1));
  const lastOfMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0);
  const count = view === 'week' ? 7 : Math.round((monday(lastOfMonth).getTime() - start.getTime()) / 604_800_000) * 7 + 7;
  const days = Array.from({ length: count }, (_, i) => addDays(start, i));
  const from = start.toISOString();
  const to = addDays(start, count).toISOString();

  const { data, error, isFetching } = useQuery({
    queryKey: ['calendar', from, to, assignee],
    queryFn: () => api<CalendarData>(`/calendar${toQuery({ from, to, assigneeId: assignee })}`),
  });

  const move = useMutation({
    mutationFn: ({ a, due }: { a: Activity; due: Date }) => api(`/activities/${a.id}`, 'PATCH', { dueDate: due.toISOString() }),
    onSuccess: () => toast.success(t('Activité déplacée')),
    onError: (e) => toast.error(e.message),
    onSettled: () => qc.invalidateQueries(),
  });

  const byDay = useMemo(() => {
    const now = new Date();
    const items: Item[] = [];
    for (const a of data?.activities ?? []) {
      const d = new Date(a.dueDate!);
      items.push({
        key: a.id,
        day: toDateInput(d),
        start: d.getHours() * 60 + d.getMinutes(),
        minutes: a.duration ?? DEFAULT_MINUTES,
        title: a.subject,
        sub: a.company?.name,
        cls: a.done ? TONES.done : d < now ? TONES.late : TONES.activity,
        activity: a,
      });
    }
    for (const d of data?.documents ?? []) {
      const invoice = d.type === 'INVOICE';
      items.push({
        key: d.id,
        day: toDateInput(d.dueDate),
        start: null,
        minutes: 0,
        title: invoice ? t('Échéance {number}', { number: d.number }) : t('Fin de validité {number}', { number: d.number }),
        sub: `${d.company.name} · ${money(Number(d.total) - Number(d.amountPaid))}`,
        cls: invoice ? TONES.invoice : TONES.quote,
        link: `/documents/${d.id}`,
      });
    }
    for (const d of data?.deals ?? []) {
      items.push({ key: d.id, day: toDateInput(d.expectedCloseDate), start: null, minutes: 0, title: t('Clôture prévue : {title}', { title: d.title }), sub: money(d.amount), cls: TONES.deal, link: `/deals/${d.id}` });
    }
    const map = new Map<string, Item[]>();
    for (const i of items.sort((a, b) => (a.start ?? -1) - (b.start ?? -1))) map.set(i.day, [...(map.get(i.day) ?? []), i]);
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const open = (i: Item) => (i.link ? navigate(i.link) : setForm({ activity: i.activity }));
  const create = (d: Date, minutes = 9 * 60) => canCreate && setForm({ dueDate: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, minutes).toISOString() });

  /** Dépôt : change le jour, et l'heure si elle est donnée (vue semaine). */
  const drop = (d: Date, minutes?: number) => (e: DragEvent) => {
    e.preventDefault();
    setOver(null);
    const a = data?.activities.find((x) => x.id === e.dataTransfer.getData('text/plain'));
    if (!a) return;
    const old = new Date(a.dueDate!);
    const due = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, minutes ?? old.getHours() * 60 + old.getMinutes());
    if (due.getTime() !== old.getTime()) move.mutate({ a, due });
  };
  const zone = (key: string) => ({
    onDragOver: (e: DragEvent) => {
      e.preventDefault();
      setOver(key);
    },
    onDragLeave: () => setOver((o) => (o === key ? null : o)),
  });

  const chip = (i: Item, wrap = false) => (
    <button
      key={i.key}
      draggable={!!i.activity && canEdit}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', i.key);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onClick={(e) => {
        e.stopPropagation();
        open(i);
      }}
      disabled={!i.link && !canEdit}
      title={[i.start !== null && hhmm(i.start), i.title, i.sub].filter(Boolean).join(' · ')}
      className={`block w-full rounded px-1.5 py-0.5 text-left text-xs ring-1 ring-inset hover:brightness-95 ${wrap ? 'py-2 text-sm' : 'truncate'} ${i.activity && canEdit ? 'cursor-grab active:cursor-grabbing' : ''} ${i.cls}`}
    >
      {i.start !== null && <span className="mr-1 tabular-nums opacity-70">{hhmm(i.start)}</span>}
      {i.title}
      {wrap && i.sub && <span className="block text-xs opacity-70">{i.sub}</span>}
    </button>
  );

  const shift = (n: number) => setDate((d) => (view === 'week' ? addDays(d, 7 * n) : new Date(d.getFullYear(), d.getMonth() + n, 1)));
  const today = toDateInput(new Date());
  const title =
    view === 'month'
      ? date.toLocaleDateString(locale(), { month: 'long', year: 'numeric' })
      : `${start.toLocaleDateString(locale(), { day: 'numeric', month: 'short' })} – ${days[6].toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' })}`;
  const dayName = (d: Date) => d.toLocaleDateString(locale(), { weekday: 'short' });
  const mobileDays = days.filter((d) => (view === 'week' || d.getMonth() === date.getMonth()) && byDay.has(toDateInput(d)));

  return (
    <>
      <PageHeader
        title={t('Agenda')}
        subtitle={canEdit ? t('Glissez une activité pour la déplacer, cliquez dessus pour la modifier') : t('Activités et échéances')}
        actions={
          <>
            {can('activities.view') && (
              <Button variant="secondary" onClick={() => setSharing(true)}>
                <CalendarSync className="h-4 w-4" /> {t('Google / Outlook')}
              </Button>
            )}
            {canCreate && (
              <Button onClick={() => create(new Date(), (new Date().getHours() + 1) * 60)}>
                <Plus className="h-4 w-4" /> {t('Nouvelle activité')}
              </Button>
            )}
          </>
        }
      />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
          <Button variant="secondary" size="sm" onClick={() => setDate(new Date())}>
            {t('Aujourd’hui')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => shift(-1)} aria-label={t('Période précédente')}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button variant="ghost" size="sm" onClick={() => shift(1)} aria-label={t('Période suivante')}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          <h2 className="mr-auto text-base font-semibold text-slate-900 first-letter:uppercase" aria-live="polite">
            {title}
          </h2>
          <Segmented<View>
            label={t('Affichage')}
            value={view}
            onChange={setView}
            options={[
              { value: 'month', label: t('Mois') },
              { value: 'week', label: t('Semaine') },
            ]}
          />
          <Select aria-label={t('Assigné à')} value={assignee} onChange={(e) => setAssignee(e.target.value)} className="sm:!w-48">
            <option value="">{t('Toute l’équipe')}</option>
            {users?.map((u) => (
              <option key={u.id} value={u.id}>
                {u.id === user?.id ? t('Moi ({name})', { name: u.name }) : u.name}
              </option>
            ))}
          </Select>
        </div>
        <ErrorBox error={error} />

        {/* Téléphone : liste des jours occupés */}
        <div className="divide-y divide-slate-100 md:hidden">
          {mobileDays.length === 0 && !isFetching && <p className="p-8 text-center text-sm text-slate-500">{t('Rien de prévu sur cette période')}</p>}
          {mobileDays.map((d) => (
            <section key={toDateInput(d)} className="space-y-1.5 p-3">
              <h3 className={`text-xs font-semibold uppercase tracking-wide ${toDateInput(d) === today ? 'text-indigo-600' : 'text-slate-500'}`}>{d.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
              {byDay.get(toDateInput(d))!.map((i) => chip(i, true))}
            </section>
          ))}
        </div>

        {view === 'month' ? (
          <div className="hidden md:block">
            <div className="grid grid-cols-7 border-b border-slate-100 bg-slate-50 text-center text-xs font-medium uppercase tracking-wide text-slate-500">
              {days.slice(0, 7).map((d) => (
                <div key={d.getDay()} className="py-2">
                  {dayName(d)}
                </div>
              ))}
            </div>
            <div className="grid grid-cols-7">
              {days.map((d) => {
                const key = toDateInput(d);
                const items = byDay.get(key) ?? [];
                const more = items.length - 4;
                return (
                  <div
                    key={key}
                    {...zone(key)}
                    onDrop={drop(d)}
                    onClick={() => create(d)}
                    className={`min-h-28 min-w-0 space-y-1 border-b border-r border-slate-100 p-1.5 ${over === key ? 'bg-indigo-50' : d.getMonth() === date.getMonth() ? '' : 'bg-slate-50'}`}
                  >
                    <div className={`text-right text-xs ${d.getMonth() === date.getMonth() ? 'text-slate-600' : 'text-slate-400'}`}>
                      <span className={key === today ? 'inline-block min-w-5 rounded-full bg-indigo-600 px-1 text-center font-semibold leading-5 text-on-accent' : ''}>{d.getDate()}</span>
                    </div>
                    {items.slice(0, more > 0 ? 3 : 4).map((i) => chip(i))}
                    {more > 0 && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setDate(d);
                          setView('week');
                        }}
                        className="text-xs font-medium text-indigo-600 hover:underline"
                      >
                        {t('+ {n} autres', { n: more + 1 })}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="hidden md:block">
            <div className="grid grid-cols-[3.5rem_repeat(7,minmax(0,1fr))] border-b border-slate-200 bg-slate-50 pr-2">
              <div />
              {days.map((d) => {
                const key = toDateInput(d);
                return (
                  <div key={key} className="min-w-0 space-y-1 border-l border-slate-100 p-1.5">
                    <div className={`text-center text-xs font-medium uppercase ${key === today ? 'text-indigo-600' : 'text-slate-500'}`}>
                      {dayName(d)} {d.getDate()}
                    </div>
                    {(byDay.get(key) ?? []).filter((i) => i.start === null).map((i) => chip(i))}
                  </div>
                );
              })}
            </div>
            {/* Ouvert sur 7 h ; le reste de la journée se fait défiler */}
            <div className="max-h-[36rem] overflow-y-auto [scrollbar-width:thin]" ref={(el) => void (el && !el.dataset.ready && ((el.dataset.ready = '1'), (el.scrollTop = 7 * HOUR)))}>
              <div className="grid grid-cols-[3.5rem_repeat(7,minmax(0,1fr))]" style={{ height: 24 * HOUR }}>
                <div className="relative">
                  {Array.from({ length: 23 }, (_, h) => (
                    <span key={h} className="absolute right-2 -translate-y-1/2 text-xs tabular-nums text-slate-400" style={{ top: (h + 1) * HOUR }}>
                      {hhmm((h + 1) * 60)}
                    </span>
                  ))}
                </div>
                {days.map((d) => {
                  const key = toDateInput(d);
                  const timed = (byDay.get(key) ?? []).filter((i) => i.start !== null);
                  const cols = columns(timed);
                  const minutesAt = (e: { clientY: number; currentTarget: Element }) => Math.max(0, Math.min(1425, Math.floor((((e.clientY - e.currentTarget.getBoundingClientRect().top) / HOUR) * 60) / 15) * 15));
                  return (
                    <div
                      key={key}
                      {...zone(key)}
                      onDrop={(e) => drop(d, minutesAt(e))(e)}
                      onClick={(e) => create(d, minutesAt(e))}
                      className={`relative border-l border-slate-100 ${over === key ? 'bg-indigo-50' : ''}`}
                      style={{ backgroundImage: 'linear-gradient(var(--color-slate-100) 1px, transparent 1px)', backgroundSize: `100% ${HOUR}px` }}
                    >
                      {timed.map((i) => {
                        const c = cols.get(i.key)!;
                        return (
                          <div key={i.key} className="absolute overflow-hidden rounded p-px [&>button]:h-full [&>button]:whitespace-normal" style={{ top: (i.start! / 60) * HOUR, height: Math.max(20, (i.minutes / 60) * HOUR), left: `${(c.col / c.of) * 100}%`, width: `${100 / c.of}%` }}>
                            {chip(i)}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2 p-3 text-xs">
          {(
            [
              [TONES.activity, t('Activité')],
              [TONES.late, t('En retard')],
              [TONES.invoice, t('Échéance de facture')],
              [TONES.quote, t('Fin de validité d’un devis')],
              [TONES.deal, t('Clôture d’opportunité')],
            ] as const
          ).map(([cls, l]) => (
            <span key={l} className={`rounded px-1.5 py-0.5 ring-1 ring-inset ${cls}`}>
              {l}
            </span>
          ))}
        </div>
      </Card>
      {form && <ActivityForm open onClose={() => setForm(null)} activity={form.activity} defaults={{ type: 'MEETING', dueDate: form.dueDate }} />}
      {sharing && (
        <Modal open onClose={() => setSharing(false)} title={t('Afficher mes activités dans Google Agenda ou Outlook')}>
          <CalendarFeed active={security.data?.calendar ?? false} refresh={() => void security.refetch()} />
        </Modal>
      )}
    </>
  );
}
