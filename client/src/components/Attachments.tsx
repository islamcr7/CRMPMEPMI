import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, File, FileText, Image, Loader2, Trash2, Upload } from 'lucide-react';
import { api, uploadFile } from '../lib/api';
import { formatDate } from '../lib/format';
import type { Attachment } from '../types';
import { Card, ErrorBox } from './ui';
import { confirmDialog, toast } from './feedback';

import { locale, t } from '../lib/i18n';
const MAX = 5 * 1024 * 1024;
const PREVIEW = ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'];

function formatSize(n: number) {
  const nf = (v: number) => v.toLocaleString(locale(), { maximumFractionDigits: 1 });
  return n < 1024 * 1024 ? t('{n} Ko', { n: nf(Math.max(1, Math.round(n / 1024))) }) : t('{n} Mo', { n: nf(n / 1024 / 1024) });
}

/** Pièces jointes d'une fiche : ajout par bouton ou glisser-déposer. */
export function Attachments({ parent, canEdit, className }: { parent: { key: 'companyId' | 'contactId' | 'dealId' | 'documentId'; id: string }; canEdit: boolean; className?: string }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const query = `?${parent.key}=${parent.id}`;
  const key = ['attachments', parent.key, parent.id];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => api<Attachment[]>(`/attachments${query}`) });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: ['audit'] });
  };

  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      const tooBig = files.find((f) => f.size > MAX);
      if (tooBig) throw new Error(t('« {name} » dépasse 5 Mo', { name: tooBig.name }));
      for (const f of files) await uploadFile<Attachment>(`/attachments${query}`, f);
      return files.length;
    },
    onSuccess: (n) => toast.success(n > 1 ? t('{n} fichiers ajoutés', { n }) : t('Fichier ajouté')),
    onError: (e) => toast.error(e.message),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/attachments/${id}`, 'DELETE'),
    onSuccess: () => toast.success(t('Fichier supprimé')),
    onError: (e) => toast.error(e.message),
    onSettled: refresh,
  });
  const send = (list: FileList | null) => list?.length && upload.mutate([...list]);

  return (
    <Card
      className={className}
      title={t('Pièces jointes ({n})', { n: data?.length ?? 0 })}
      actions={
        canEdit && (
          <button
            type="button"
            onClick={() => input.current?.click()}
            disabled={upload.isPending}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50"
          >
            {upload.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} {t('Ajouter')}
          </button>
        )
      }
    >
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label={t('Ajouter une pièce jointe')}
        onChange={(e) => {
          send(e.target.files);
          e.target.value = '';
        }}
      />
      <div
        onDragOver={(e) => {
          if (!canEdit) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          if (!canEdit) return;
          e.preventDefault();
          setOver(false);
          send(e.dataTransfer.files);
        }}
        className={over ? 'rounded-b-xl bg-indigo-50 ring-2 ring-inset ring-indigo-400' : undefined}
      >
        {error && <ErrorBox error={error} />}
        {data?.length ? (
          <ul className="divide-y divide-slate-100">
            {data.map((f) => {
              const Icon = f.mime.startsWith('image/') ? Image : f.mime === 'application/pdf' ? FileText : File;
              const preview = PREVIEW.includes(f.mime);
              return (
                <li key={f.id} className="flex items-center gap-3 px-4 py-2.5">
                  <Icon className="h-4 w-4 shrink-0 text-slate-400" />
                  <div className="min-w-0 flex-1">
                    <a
                      href={`/api/attachments/${f.id}${preview ? '?inline=1' : ''}`}
                      {...(preview ? { target: '_blank', rel: 'noreferrer' } : {})}
                      className="block truncate text-sm font-medium text-slate-800 hover:text-indigo-600"
                      title={f.name}
                    >
                      {f.name}
                    </a>
                    <div className="truncate text-xs text-slate-500">
                      {[formatSize(f.size), formatDate(f.createdAt), f.uploadedBy?.name].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <a href={`/api/attachments/${f.id}`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={t('Télécharger {name}', { name: f.name })}>
                    <Download className="h-4 w-4" />
                  </a>
                  {canEdit && (
                    <button
                      onClick={async () => (await confirmDialog({ title: t('Supprimer « {name} » ?', { name: f.name }), confirmLabel: t('Supprimer'), danger: true })) && remove.mutate(f.id)}
                      className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                      aria-label={t('Supprimer {name}', { name: f.name })}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="px-4 py-4 text-sm text-slate-500">{canEdit ? t('Déposez un fichier ici ou cliquez sur Ajouter (5 Mo maximum).') : t('Aucune pièce jointe')}</p>
        )}
      </div>
    </Card>
  );
}
