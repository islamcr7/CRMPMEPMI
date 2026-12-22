import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';
import type { CustomEntity, CustomField, CustomValue, CustomValues } from '../types';
import { InlineField } from './record';
import { Input, Select } from './ui';

import { locale, t } from '../lib/i18n';
export function useCustomFields(entity?: CustomEntity) {
  return useQuery({
    queryKey: ['custom-fields'],
    queryFn: () => api<CustomField[]>('/custom-fields'),
    staleTime: 60_000,
    select: (l) => (entity ? l.filter((f) => f.entity === entity) : l),
  });
}

const yesNo = () => [
  { value: '', label: '—' },
  { value: 'true', label: t('Oui') },
  { value: 'false', label: t('Non') },
];
const choices = (f: CustomField) => (f.type === 'CHECKBOX' ? yesNo() : [{ value: '', label: '—' }, ...f.options.map((o) => ({ value: o, label: o }))]);

function show(f: CustomField, v: CustomValue | undefined) {
  if (v === undefined || v === null) return undefined;
  if (f.type === 'CHECKBOX') return v ? t('Oui') : t('Non');
  if (f.type === 'DATE') return formatDate(String(v));
  if (f.type === 'NUMBER') return Number(v).toLocaleString(locale(), { maximumFractionDigits: 6 });
  if (/^https?:\/\/\S+$/.test(String(v)))
    return (
      <a href={String(v)} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">
        {String(v)}
      </a>
    );
  return String(v);
}

type Saver = (field: string, transform?: (v: string) => unknown) => ((v: string) => Promise<void>) | undefined;

/** Champs personnalisés dans l'onglet « Détails », modifiables sur place comme les autres. */
export function CustomFieldRows({ entity, values, save }: { entity: CustomEntity; values?: CustomValues; save: Saver }) {
  const { data } = useCustomFields(entity);
  return (
    <>
      {data?.map((f) => {
        const v = values?.[f.id];
        return (
          <InlineField
            key={f.id}
            label={f.label}
            type={f.type === 'NUMBER' ? 'number' : f.type === 'DATE' ? 'date' : f.type === 'TEXT' ? 'text' : 'select'}
            value={v === undefined || v === null ? '' : typeof v === 'boolean' ? String(v) : v}
            display={show(f, v)}
            options={f.type === 'SELECT' || f.type === 'CHECKBOX' ? choices(f) : undefined}
            onSave={save('custom', (x) => ({ [f.id]: x === '' ? null : x }))}
          />
        );
      })}
    </>
  );
}

/** Champs personnalisés dans les formulaires de création et de modification. */
export function CustomFieldInputs({ entity, values, onChange }: { entity: CustomEntity; values: CustomValues; onChange: (v: CustomValues) => void }) {
  const { data } = useCustomFields(entity);
  return (
    <>
      {data?.map((f) => {
        const v = values[f.id];
        const set = (e: { target: { value: string } }) => onChange({ ...values, [f.id]: e.target.value === '' ? null : e.target.value });
        const value = v === undefined || v === null ? '' : String(v);
        return f.type === 'SELECT' || f.type === 'CHECKBOX' ? (
          <Select key={f.id} label={f.label} value={value} onChange={set}>
            {choices(f).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        ) : (
          <Input key={f.id} label={f.label} type={f.type === 'NUMBER' ? 'number' : f.type === 'DATE' ? 'date' : 'text'} step={f.type === 'NUMBER' ? 'any' : undefined} value={value} onChange={set} />
        );
      })}
    </>
  );
}
