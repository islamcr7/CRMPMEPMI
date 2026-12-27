import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pause, Pencil, Play, Plus, Repeat, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate, fullName, toDateInput, useMoney, useSettings } from '../lib/format';
import type { RecurringInvoice } from '../types';
import { Badge, Button, Card, EmptyState, ErrorBox, FormActions, Input, Modal, PageHeader, Select, Spinner, Textarea } from '../components/ui';
import { EntityPicker } from '../components/pickers';
import { useEmailStatus } from '../components/EmailDialog';
import { blankLine, linesPayload, LinesEditor, toLine } from '../components/LinesEditor';
import { confirmDialog, toast } from '../components/feedback';

import { t } from '../lib/i18n';
const EVERY = [
  { value: 1, label: t('Tous les mois') },
  { value: 3, label: t('Tous les 3 mois') },
  { value: 6, label: t('Tous les 6 mois') },
  { value: 12, label: t('Tous les ans') },
];
const day = (d: string) => d.slice(0, 10);

function RecurringForm({ item, onClose }: { item?: RecurringInvoice; onClose: () => void }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const { data: settings } = useSettings();
  const emailEnabled = useEmailStatus().data?.enabled ?? false;
  const tax = String(Number(settings?.defaultTaxRate ?? 20));
  const [f, setF] = useState({
    name: item?.name ?? '',
    companyId: item?.companyId ?? null,
    companyName: item?.company.name ?? null,
    contactId: item?.contactId ?? null,
    contactName: item?.contact ? fullName(item.contact) : null,
    everyMonths: item?.everyMonths ?? 1,
    nextDate: item ? day(item.nextDate) : toDateInput(new Date()),
    endDate: item?.endDate ? day(item.endDate) : '',
    mode: item?.autoEmail ? 'email' : item?.autoIssue ? 'issue' : 'draft',
    notes: item?.notes ?? '',
  });
  const patch = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const [lines, setLines] = useState(() => (item ? item.lines.map(toLine) : [blankLine(tax)]));
  const save = useMutation({
    mutationFn: () =>
      api(item ? `/recurring/${item.id}` : '/recurring', item ? 'PATCH' : 'POST', {
        name: f.name,
        companyId: f.companyId,
        contactId: f.contactId,
        everyMonths: f.everyMonths,
        // Inchangée : non renvoyée, elle peut être en cours de traitement
        ...(item && day(item.nextDate) === f.nextDate ? {} : { nextDate: f.nextDate }),
        endDate: f.endDate || null,
        autoIssue: f.mode !== 'draft',
        autoEmail: f.mode === 'email',
        notes: f.notes,
        lines: linesPayload(lines),
      }),
    onSuccess: () => {
      qc.invalidateQueries();
      toast.success(item ? t('Modifications enregistrées') : t('Facture récurrente créée'));
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!f.companyId) toast.error(t('Veuillez choisir un client'));
    else save.mutate();
  };
  return (
    <Modal open onClose={onClose} title={item ? t('Modifier la facture récurrente') : t('Nouvelle facture récurrente')} wide>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={save.error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label={t('Intitulé *')} value={f.name} onChange={(e) => patch({ name: e.target.value })} placeholder={t('Contrat de maintenance')} maxLength={200} required autoFocus className="sm:col-span-2" />
          <EntityPicker kind="company" label={t('Client')} required value={f.companyId} valueLabel={f.companyName} onChange={(companyId, companyName) => patch({ companyId, companyName, contactId: null, contactName: null })} />
          <EntityPicker kind="contact" label={t('Contact')} value={f.contactId} valueLabel={f.contactName} companyId={f.companyId} onChange={(contactId, contactName) => patch({ contactId, contactName })} />
          <Select label={t('Fréquence')} value={f.everyMonths} onChange={(e) => patch({ everyMonths: Number(e.target.value) })}>
            {EVERY.map((x) => (
              <option key={x.value} value={x.value}>
                {x.label}
              </option>
            ))}
          </Select>
          <Input label={t('Prochaine facture le')} type="date" value={f.nextDate} onChange={(e) => patch({ nextDate: e.target.value })} required />
          <Input label={t('Jusqu’au (facultatif)')} type="date" value={f.endDate} min={f.nextDate} onChange={(e) => patch({ endDate: e.target.value })} />
          <Select label={t('À chaque échéance')} value={f.mode} onChange={(e) => patch({ mode: e.target.value })}>
            <option value="draft">{t('Créer un brouillon à vérifier')}</option>
            <option value="issue" disabled={!can('invoices.edit')}>
              {t('Émettre la facture')}
            </option>
            <option value="email" disabled={!can('invoices.edit') || !emailEnabled}>
              {emailEnabled ? t('Émettre et envoyer au client') : t('Émettre et envoyer (SMTP à configurer)')}
            </option>
          </Select>
        </div>
        <LinesEditor lines={lines} setLines={setLines} defaultTax={tax} />
        <Textarea label={t('Conditions / notes (imprimées sur le document)')} value={f.notes} onChange={(e) => patch({ notes: e.target.value })} />
        <FormActions onCancel={onClose} loading={save.isPending} />
      </form>
    </Modal>
  );
}

export default function RecurringPage() {
  const qc = useQueryClient();
  const { can } = useAuth();
  const money = useMoney();
  const [form, setForm] = useState<RecurringInvoice | 'new' | null>(null);
  const { data, isLoading, error } = useQuery({ queryKey: ['recurring'], queryFn: () => api<RecurringInvoice[]>('/recurring') });
  const onError = (e: Error) => toast.error(e.message);
  const refresh = () => qc.invalidateQueries({ queryKey: ['recurring'] });
  const toggle = useMutation({ mutationFn: (r: RecurringInvoice) => api(`/recurring/${r.id}`, 'PATCH', { active: !r.active }), onSuccess: refresh, onError });
  const remove = useMutation({ mutationFn: (r: RecurringInvoice) => api(`/recurring/${r.id}`, 'DELETE'), onSuccess: refresh, onError });
  const create = can('invoices.create') && (
    <Button onClick={() => setForm('new')}>
      <Plus className="h-4 w-4" /> {t('Nouvelle facture récurrente')}
    </Button>
  );
  return (
    <>
      <PageHeader title={t('Factures récurrentes')} subtitle={t('Abonnements, contrats et loyers facturés à date fixe')} actions={create} />
      <Card>
        <ErrorBox error={error} />
        {isLoading ? (
          <Spinner />
        ) : !data?.length ? (
          <EmptyState icon={Repeat} title={t('Aucune facture récurrente')}>
            {t('Créez-en une pour qu’une facture soit préparée automatiquement chaque mois, trimestre ou année.')}
          </EmptyState>
        ) : (
          <ul className="divide-y divide-slate-100">
            {data.map((r) => (
              <li key={r.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
                <div className="min-w-0 flex-1 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-900">{r.name}</span>
                    {!r.active && <Badge>{t('En pause')}</Badge>}
                    {r.active && <Badge tone="blue">{r.autoEmail ? t('Émission et envoi automatiques') : r.autoIssue ? t('Émission automatique') : t('Brouillon à vérifier')}</Badge>}
                  </div>
                  <div className="text-slate-600">
                    <Link to={`/companies/${r.company.id}`} className="hover:text-indigo-600 hover:underline">
                      {r.company.name}
                    </Link>{' '}
                    · {EVERY.find((x) => x.value === r.everyMonths)?.label}
                    {r.active && ` · ${t('prochaine le {date}', { date: formatDate(day(r.nextDate)) })}`}
                    {r.endDate && ` · ${t('jusqu’au {date}', { date: formatDate(day(r.endDate)) })}`}
                  </div>
                  {r.documents.length > 0 && (
                    <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs">
                      {r.documents.map((d) => (
                        <Link key={d.id} to={`/documents/${d.id}`} className="text-indigo-600 hover:underline">
                          {d.number.startsWith('BROUILLON-') ? t('brouillon du {date}', { date: formatDate(d.issueDate) }) : d.number}
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
                <div className="text-sm font-semibold tabular-nums text-slate-900">
                  {money(r.total)} <span className="text-xs font-normal text-slate-500">{t('TTC')}</span>
                </div>
                <div className="flex gap-1">
                  {can('invoices.edit') && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => toggle.mutate(r)} disabled={toggle.isPending}>
                        {r.active ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />} {r.active ? t('Pause') : t('Reprendre')}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setForm(r)} aria-label={t('Modifier')}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                  {can('invoices.delete') && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t('Supprimer')}
                      onClick={async () => (await confirmDialog({ title: t('Supprimer « {name} » ?', { name: r.name }), message: t('Les factures déjà créées sont conservées.'), confirmLabel: t('Supprimer'), danger: true })) && remove.mutate(r)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {form && <RecurringForm item={form === 'new' ? undefined : form} onClose={() => setForm(null)} />}
    </>
  );
}
