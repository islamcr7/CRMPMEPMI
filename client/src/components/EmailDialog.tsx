import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Paperclip } from 'lucide-react';
import { api } from '../lib/api';
import type { DocumentFull } from '../types';
import { ErrorBox, FormActions, Input, Modal, Spinner, Textarea } from './ui';
import { toast } from './feedback';

import { getLang, t } from '../lib/i18n';
export const useEmailStatus = () => useQuery({ queryKey: ['email-status'], queryFn: () => api<{ enabled: boolean; from: string | null }>('/settings/email'), staleTime: 5 * 60_000 });

interface Draft {
  to: string;
  subject: string;
  body: string;
  attachment: string;
}
const split = (s: string) => s.split(/[,;\s]+/).filter(Boolean);

/** Relecture puis envoi d'un document en PDF, ou d'une relance de facture. */
export function EmailDialog({ id, number, kind, onClose }: { id: string; number: string; kind: 'send' | 'reminder'; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState<{ to: string; cc: string; subject: string; body: string } | null>(null);
  const draft = useQuery({ queryKey: ['email-draft', id, kind], queryFn: () => api<Draft>(`/documents/${id}/email?kind=${kind}&lang=${getLang()}`), gcTime: 0, staleTime: Infinity });
  useEffect(() => {
    if (draft.data && !f) setF({ to: draft.data.to, cc: '', subject: draft.data.subject, body: draft.data.body });
  }, [draft.data, f]);

  const send = useMutation({
    mutationFn: (v: NonNullable<typeof f>) => api<DocumentFull>(`/documents/${id}/email`, 'POST', { kind, lang: getLang(), to: split(v.to), cc: split(v.cc), subject: v.subject, body: v.body }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries();
      toast.success(t('Email envoyé à {to}', { to: split(v.to).join(', ') }));
      onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (f) send.mutate(f);
  };
  const set = (k: 'to' | 'cc' | 'subject' | 'body') => (e: { target: { value: string } }) => f && setF({ ...f, [k]: e.target.value });

  return (
    <Modal open onClose={onClose} title={kind === 'reminder' ? t('Relancer – facture {number}', { number }) : t('Envoyer {number} par email', { number })} wide>
      {draft.error ? (
        <ErrorBox error={draft.error} />
      ) : !f ? (
        <Spinner rows={3} />
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <ErrorBox error={send.error} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label={t('À *')} value={f.to} onChange={set('to')} required autoFocus={!f.to} placeholder={t('client@exemple.com')} />
            <Input label={t('Copie')} value={f.cc} onChange={set('cc')} placeholder={t('Séparez les adresses par une virgule')} />
          </div>
          <Input label={t('Objet *')} value={f.subject} onChange={set('subject')} required maxLength={200} />
          <Textarea label={t('Message *')} value={f.body} onChange={set('body')} required rows={12} />
          <p className="flex items-center gap-1.5 text-xs text-slate-500">
            <Paperclip className="h-3.5 w-3.5" /> {draft.data?.attachment}
          </p>
          <FormActions onCancel={onClose} loading={send.isPending} submitLabel={kind === 'reminder' ? t('Envoyer la relance') : t('Envoyer')} />
        </form>
      )}
    </Modal>
  );
}
