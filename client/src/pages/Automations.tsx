import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Mail, Pencil, Play, Plus, Trash2, Zap } from 'lucide-react';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';
import { ACTIVITY_TYPES, STAGES, label, type Tone } from '../lib/labels';
import type { ActivityType, AutomationConfig, AutomationRule, AutomationRun, AutomationType, DealStage } from '../types';
import { Badge, Button, Card, EmptyState, ErrorBox, FormActions, Input, Modal, PageHeader, Select, Spinner, useDebounce } from '../components/ui';
import { confirmDialog, toast } from '../components/feedback';

import { t, tMaybe } from '../lib/i18n';
const TYPES: { value: AutomationType; label: string; name: string; config: AutomationConfig }[] = [
  { value: 'INVOICE_OVERDUE', label: t('Une facture est en retard de paiement'), name: t('Relance d’impayé'), config: { days: 7, mode: 'TASK' } },
  { value: 'QUOTE_PENDING', label: t('Un devis reste sans réponse'), name: t('Devis sans réponse'), config: { days: 7, subject: t('Rappeler le client') } },
  { value: 'DEAL_STAGE', label: t('Une opportunité arrive à une étape'), name: t('Étape suivante'), config: { stage: 'PROPOSAL', activity: 'TASK', dueInDays: 1, subject: t('Préparer le devis') } },
  { value: 'DEAL_STALE', label: t('Une opportunité n’avance plus'), name: t('Opportunité dormante'), config: { days: 21, subject: t('Relancer') } },
];

function describe({ type, config: c }: AutomationRule) {
  if (type === 'INVOICE_OVERDUE')
    return c.mode === 'EMAIL' ? t('{n} jour(s) après l’échéance d’une facture impayée, envoyer un email de relance au client', { n: c.days }) : t('{n} jour(s) après l’échéance d’une facture impayée, créer une tâche de relance', { n: c.days });
  if (type === 'QUOTE_PENDING') return t('{n} jour(s) après un devis sans réponse, créer l’appel « {subject} »', { n: c.days, subject: c.subject });
  if (type === 'DEAL_STAGE') return t('Quand une opportunité passe à « {stage} », créer « {subject} » à faire sous {n} jour(s)', { stage: label(STAGES, c.stage!), subject: c.subject, n: c.dueInDays });
  return t('Quand une opportunité reste {n} jour(s) sans activité, créer la tâche « {subject} »', { n: c.days, subject: c.subject });
}

function RuleForm({ rule, emailEnabled, onClose }: { rule?: AutomationRule; emailEnabled: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [type, setType] = useState<AutomationType>(rule?.type ?? 'INVOICE_OVERDUE');
  const preset = TYPES.find((x) => x.value === type)!;
  const [name, setName] = useState(rule?.name ?? preset.name);
  const [c, setC] = useState<AutomationConfig>(rule?.config ?? preset.config);
  const set = (p: AutomationConfig) => setC((x) => ({ ...x, ...p }));
  const days = useDebounce(c.days ?? 0);
  const stale = useQuery({ queryKey: ['stale-count', days], queryFn: () => api<{ count: number }>(`/automations/stale-count?days=${days}`), enabled: type === 'DEAL_STALE' && days > 0 && !rule });
  const save = useMutation({
    mutationFn: () => (rule ? api(`/automations/${rule.id}`, 'PATCH', { name, config: c }) : api('/automations', 'POST', { type, name, config: c })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['automations'] });
      toast.success(rule ? t('Règle modifiée') : t('Règle activée'));
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Modal open onClose={onClose} title={rule ? t('Modifier la règle') : t('Nouvelle règle')}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={save.error} />
        <Select
          label={t('Quand')}
          value={type}
          disabled={!!rule}
          onChange={(e) => {
            const p = TYPES.find((x) => x.value === e.target.value)!;
            setType(p.value);
            setName(p.name);
            setC(p.config);
          }}
        >
          {TYPES.map((x) => (
            <option key={x.value} value={x.value}>
              {x.label}
            </option>
          ))}
        </Select>
        {type === 'DEAL_STAGE' ? (
          <div className="grid gap-4 sm:grid-cols-3">
            <Select label={t('Étape')} value={c.stage} onChange={(e) => set({ stage: e.target.value as DealStage })}>
              {STAGES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
            <Select label={t('Créer')} value={c.activity} onChange={(e) => set({ activity: e.target.value as ActivityType })}>
              {ACTIVITY_TYPES.filter((a) => a.value !== 'NOTE').map((a) => (
                <option key={a.value} value={a.value}>
                  {a.label}
                </option>
              ))}
            </Select>
            <Input label={t('À faire sous (jours)')} type="number" min={0} max={365} value={c.dueInDays ?? ''} onChange={(e) => set({ dueInDays: Number(e.target.value) })} required />
          </div>
        ) : (
          <Input label={type === 'INVOICE_OVERDUE' ? t('Jours après l’échéance') : type === 'QUOTE_PENDING' ? t('Jours sans réponse') : t('Jours sans activité')} type="number" min={1} max={365} value={c.days || ''} onChange={(e) => set({ days: Number(e.target.value) })} required />
        )}
        {type === 'INVOICE_OVERDUE' ? (
          <>
            <Select label={t('Action')} value={c.mode} onChange={(e) => set({ mode: e.target.value as 'EMAIL' | 'TASK' })}>
              <option value="TASK">{t('Créer une tâche pour le responsable')}</option>
              <option value="EMAIL" disabled={!emailEnabled}>
                {emailEnabled ? t('Envoyer un email de relance au client') : t('Envoyer un email de relance (SMTP à configurer)')}
              </option>
            </Select>
            {c.mode === 'EMAIL' && <p className="text-xs text-slate-500">{t('Envoyé entre 8 h et 20 h, avec la facture en PDF, sans relecture. Le ton monte à chaque relance. Rien ne part si la facture a été relancée dans les 3 derniers jours.')}</p>}
          </>
        ) : (
          <Input label={t('Objet de la tâche')} value={c.subject ?? ''} onChange={(e) => set({ subject: e.target.value })} maxLength={200} required />
        )}
        <Input label={t('Nom de la règle')} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        <p className="text-xs text-slate-500">
          {type === 'DEAL_STALE' && stale.data
            ? t('{n} opportunité(s) concernée(s) dès maintenant.', { n: stale.data.count })
            : type === 'DEAL_STAGE'
              ? t('S’applique aux prochains changements d’étape.')
              : t('Les retards déjà dépassés à l’activation ne sont pas rattrapés.')}
        </p>
        <FormActions onCancel={onClose} loading={save.isPending} submitLabel={rule ? t('Enregistrer') : t('Activer la règle')} />
      </form>
    </Modal>
  );
}

const RUN: Record<AutomationRun['status'], { label: string; tone: Tone }> = {
  OK: { label: t('Fait'), tone: 'green' },
  PENDING: { label: t('En cours'), tone: 'blue' },
  SKIPPED: { label: t('Ignoré'), tone: 'slate' },
  ERROR: { label: t('Échec'), tone: 'red' },
};

export default function AutomationsPage() {
  const qc = useQueryClient();
  const [form, setForm] = useState<AutomationRule | 'new' | null>(null);
  const { data, isLoading, error } = useQuery({ queryKey: ['automations'], queryFn: () => api<{ rules: AutomationRule[]; runs: AutomationRun[]; emailEnabled: boolean }>('/automations') });
  const onError = (e: Error) => toast.error(e.message);
  const refresh = () => qc.invalidateQueries({ queryKey: ['automations'] });
  const toggle = useMutation({ mutationFn: (r: AutomationRule) => api(`/automations/${r.id}`, 'PATCH', { active: !r.active }), onSuccess: refresh, onError });
  const remove = useMutation({ mutationFn: (r: AutomationRule) => api(`/automations/${r.id}`, 'DELETE'), onSuccess: refresh, onError });
  const run = useMutation({
    mutationFn: () => api<{ actions: number; invoices: number }>('/automations/run', 'POST'),
    onSuccess: (r) => {
      qc.invalidateQueries();
      toast.success(t('{n} action(s) effectuée(s), {m} facture(s) récurrente(s) créée(s)', { n: r.actions, m: r.invoices }));
    },
    onError,
  });
  const runNow = async () => {
    const mails = data?.rules.some((r) => r.active && r.config.mode === 'EMAIL');
    const ok = await confirmDialog({
      title: t('Exécuter les automatisations maintenant ?'),
      message: mails ? t('Les relances dues partent par email à vos clients, et les factures récurrentes arrivées à échéance sont créées.') : t('Les tâches dues et les factures récurrentes arrivées à échéance sont créées.'),
      confirmLabel: t('Exécuter'),
    });
    if (ok) run.mutate();
  };

  return (
    <>
      <PageHeader
        title={t('Automatisations')}
        subtitle={t('Vérifiées toutes les 10 minutes, une seule action par fiche')}
        actions={
          <>
            <Button variant="secondary" onClick={runNow} loading={run.isPending}>
              <Play className="h-4 w-4" /> {t('Exécuter maintenant')}
            </Button>
            <Button onClick={() => setForm('new')}>
              <Plus className="h-4 w-4" /> {t('Nouvelle règle')}
            </Button>
          </>
        }
      />
      <ErrorBox error={error} />
      {isLoading || !data ? (
        <Spinner />
      ) : (
        <div className="space-y-6">
          {!data.emailEnabled && (
            <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <Mail className="mt-0.5 h-4 w-4 shrink-0" /> {t('L’envoi d’emails n’est pas configuré : les règles peuvent créer des tâches, mais pas écrire aux clients (voir Paramètres).')}
            </p>
          )}
          <Card title={t('Règles')}>
            {data.rules.length === 0 ? (
              <EmptyState icon={Zap} title={t('Aucune règle pour l’instant')} action={<Button onClick={() => setForm('new')}>{t('Créer une première règle')}</Button>}>
                {t('Laissez le CRM relancer les impayés et créer les tâches de suivi à votre place.')}
              </EmptyState>
            ) : (
              <ul className="divide-y divide-slate-100">
                {data.rules.map((r) => (
                  <li key={r.id} className="flex items-start gap-3 px-4 py-3">
                    <input type="checkbox" role="switch" checked={r.active} disabled={toggle.isPending} onChange={() => toggle.mutate(r)} aria-label={t('Activer la règle {name}', { name: r.name })} className="mt-1 h-4 w-4 accent-indigo-600" />
                    <div className={`min-w-0 flex-1 text-sm ${r.active ? '' : 'opacity-60'}`}>
                      <div className="font-medium text-slate-900">
                        {r.name} {!r.active && <span className="text-xs font-normal text-slate-500">({t('en pause')})</span>}
                      </div>
                      <div className="text-slate-600">{describe(r)}</div>
                      <div className="text-xs text-slate-400">{t('{n} action(s) effectuée(s)', { n: r._count.runs })}</div>
                    </div>
                    <button onClick={() => setForm(r)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={t('Modifier')}>
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      onClick={async () => (await confirmDialog({ title: t('Supprimer la règle « {name} » ?', { name: r.name }), message: t('Les tâches déjà créées sont conservées.'), confirmLabel: t('Supprimer'), danger: true })) && remove.mutate(r)}
                      className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      aria-label={t('Supprimer')}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title={t('Dernières exécutions')}>
            {data.runs.length === 0 ? (
              <p className="p-4 text-sm text-slate-500">{t('Rien n’a encore été déclenché.')}</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {data.runs.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                    <Badge tone={RUN[r.status].tone}>{RUN[r.status].label}</Badge>
                    {r.link ? (
                      <Link to={r.link} className="text-indigo-600 hover:underline">
                        {r.label}
                      </Link>
                    ) : (
                      <span>{r.label}</span>
                    )}
                    <span className="text-slate-500">{r.rule.name}</span>
                    {r.message && <span className="text-slate-500">· {tMaybe(r.message)}</span>}
                    <span className="ml-auto text-xs text-slate-400">{formatDate(r.at, true)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
      {form && <RuleForm rule={form === 'new' ? undefined : form} emailEnabled={data?.emailEnabled ?? false} onClose={() => setForm(null)} />}
    </>
  );
}
