import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import type { CustomEntity, CustomField, CustomFieldType } from '../types';
import { Badge, Button, Card, ErrorBox, FormActions, Input, Modal, PageHeader, Select, Spinner, Textarea } from '../components/ui';
import { useCustomFields } from '../components/customFields';
import { confirmDialog, toast } from '../components/feedback';

import { t } from '../lib/i18n';
const ENTITIES: { value: CustomEntity; label: string }[] = [
  { value: 'COMPANY', label: t('Entreprises') },
  { value: 'CONTACT', label: t('Contacts') },
  { value: 'DEAL', label: t('Opportunités') },
];
const TYPES: { value: CustomFieldType; label: string }[] = [
  { value: 'TEXT', label: t('Texte') },
  { value: 'NUMBER', label: t('Nombre') },
  { value: 'DATE', label: t('Date') },
  { value: 'SELECT', label: t('Liste de choix') },
  { value: 'CHECKBOX', label: t('Oui / non') },
];

function FieldForm({ entity, field, onClose }: { entity: CustomEntity; field?: CustomField; onClose: () => void }) {
  const qc = useQueryClient();
  const [label, setLabel] = useState(field?.label ?? '');
  const [type, setType] = useState<CustomFieldType>(field?.type ?? 'TEXT');
  const [options, setOptions] = useState(field?.options.join('\n') ?? '');
  const save = useMutation({
    mutationFn: () => {
      const list = type === 'SELECT' ? { options: options.split('\n').map((s) => s.trim()).filter(Boolean) } : {};
      return field ? api(`/custom-fields/${field.id}`, 'PATCH', { label, ...list }) : api('/custom-fields', 'POST', { entity, label, type, ...list });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['custom-fields'] });
      toast.success(field ? t('Champ modifié') : t('Champ ajouté'));
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Modal open onClose={onClose} title={field ? t('Modifier le champ') : t('Nouveau champ – {entity}', { entity: ENTITIES.find((x) => x.value === entity)?.label })}>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBox error={save.error} />
        <Input label={t('Nom du champ *')} value={label} onChange={(e) => setLabel(e.target.value)} required maxLength={80} autoFocus placeholder={t('Ex. : numéro de contrat')} />
        <Select label={t('Type')} value={type} onChange={(e) => setType(e.target.value as CustomFieldType)} disabled={!!field}>
          {TYPES.map((x) => (
            <option key={x.value} value={x.value}>
              {x.label}
            </option>
          ))}
        </Select>
        {type === 'SELECT' && <Textarea label={t('Choix proposés, un par ligne *')} value={options} onChange={(e) => setOptions(e.target.value)} required rows={5} />}
        <FormActions onCancel={onClose} loading={save.isPending} />
      </form>
    </Modal>
  );
}

export default function CustomFieldsPage() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useCustomFields();
  const [form, setForm] = useState<{ entity: CustomEntity; field?: CustomField } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['custom-fields'] });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/custom-fields/${id}`, 'DELETE'),
    onSuccess: () => {
      qc.invalidateQueries();
      toast.success(t('Champ supprimé'));
    },
    onError: (e) => toast.error(e.message),
  });
  const move = useMutation({
    // Réenregistre l'ordre complet : reste correct même si deux champs avaient la même position
    mutationFn: async (ids: string[]) => {
      for (const [position, id] of ids.entries()) await api(`/custom-fields/${id}`, 'PATCH', { position });
    },
    onError: (e) => toast.error(e.message),
    onSettled: refresh,
  });

  if (isLoading) return <Spinner />;
  if (error || !data) return <ErrorBox error={error} />;

  return (
    <>
      <PageHeader title={t('Champs personnalisés')} subtitle={t('Ajoutez vos propres informations aux fiches ; elles figurent aussi dans les exports CSV')} />
      <div className="grid gap-6 lg:grid-cols-3">
        {ENTITIES.map((en) => {
          const fields = data.filter((f) => f.entity === en.value);
          const swap = (i: number, j: number) => {
            const ids = fields.map((f) => f.id);
            [ids[i], ids[j]] = [ids[j], ids[i]];
            move.mutate(ids);
          };
          return (
            <Card
              key={en.value}
              title={en.label}
              actions={
                <Button size="sm" variant="ghost" onClick={() => setForm({ entity: en.value })}>
                  <Plus className="h-4 w-4" /> {t('Ajouter')}
                </Button>
              }
            >
              {fields.length === 0 ? (
                <p className="px-4 py-4 text-sm text-slate-500">{t('Aucun champ personnalisé.')}</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {fields.map((f, i) => (
                    <li key={f.id} className="flex items-center gap-2 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-slate-800">{f.label}</div>
                        <Badge>{TYPES.find((x) => x.value === f.type)?.label}</Badge>
                        {f.type === 'SELECT' && <div className="mt-1 truncate text-xs text-slate-500">{f.options.join(', ')}</div>}
                      </div>
                      {[
                        { icon: ArrowUp, label: t('Monter {name}', { name: f.label }), run: () => swap(i, i - 1), off: i === 0 || move.isPending },
                        { icon: ArrowDown, label: t('Descendre {name}', { name: f.label }), run: () => swap(i, i + 1), off: i === fields.length - 1 || move.isPending },
                        { icon: Pencil, label: t('Modifier {field}', { field: f.label }), run: () => setForm({ entity: en.value, field: f }), off: false },
                      ].map((b) => (
                        <button key={b.label} onClick={b.run} disabled={b.off} aria-label={b.label} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30">
                          <b.icon className="h-4 w-4" />
                        </button>
                      ))}
                      <button
                        onClick={async () =>
                          (await confirmDialog({
                            title: t('Supprimer le champ « {name} » ?', { name: f.label }),
                            message: t('Les valeurs déjà saisies dans ce champ seront effacées de toutes les fiches. Cette action est définitive.'),
                            confirmLabel: t('Supprimer'),
                            danger: true,
                          })) && remove.mutate(f.id)
                        }
                        aria-label={t('Supprimer {name}', { name: f.label })}
                        className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          );
        })}
      </div>
      {form && <FieldForm {...form} onClose={() => setForm(null)} />}
    </>
  );
}
