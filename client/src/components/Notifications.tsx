import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';
import type { AppNotification } from '../types';

import { t, tMaybe } from '../lib/i18n';
const TEXTS: Record<string, string> = {
  QUOTE_ACCEPTED: t('{name} a accepté le devis {number} ({company})'),
  QUOTE_REFUSED: t('{name} a refusé le devis {number} ({company})'),
  TASK_ASSIGNED: t('{by} vous a confié : {subject}'),
  DEAL_ASSIGNED: t('{by} vous a confié l’opportunité {title}'),
  TASK_AUTO: t('Nouvelle tâche : {subject} (règle « {rule} »)'),
  INVOICE_CREATED: t('Facture récurrente créée pour {company}'),
  INVOICE_REMINDED: t('Relance envoyée à {company} pour la facture {number}'),
  AUTOMATION_ERROR: t('Automatisation en échec pour {label} : {message}'),
};
const textOf = (n: AppNotification) => (TEXTS[n.kind] ?? n.kind).replace(/\{(\w+)\}/g, (_m, k) => tMaybe(String(n.params[k] ?? '')));

/** Cloche de l'en-tête : devis acceptés, tâches confiées, automatisations. */
export function Notifications() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => api<{ items: AppNotification[]; unread: number }>('/notifications'), refetchInterval: 60_000, staleTime: 20_000 });
  const read = useMutation({ mutationFn: (ids?: string[]) => api('/notifications/read', 'POST', ids ? { ids } : {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const unread = data?.unread ?? 0;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (n: AppNotification) => {
    if (!n.readAt) read.mutate([n.id]);
    setOpen(false);
    if (n.link) navigate(n.link);
  };

  return (
    <div ref={box} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={unread ? t('Notifications ({n} non lues)', { n: unread }) : t('Notifications')}
        title={t('Notifications')}
        className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
      >
        <Bell className="h-5 w-5" />
        {unread > 0 && <span className="absolute right-0.5 top-0.5 min-w-4 rounded-full bg-red-600 px-1 text-center text-[10px] font-bold leading-4 text-on-accent">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="fixed inset-x-3 top-14 z-40 rounded-xl border border-slate-200 bg-white shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
            <h2 className="text-sm font-semibold text-slate-800">{t('Notifications')}</h2>
            {unread > 0 && (
              <button onClick={() => read.mutate(undefined)} className="text-xs font-medium text-indigo-600 hover:underline">
                {t('Tout marquer comme lu')}
              </button>
            )}
          </div>
          {data?.items.length ? (
            <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
              {data.items.map((n) => (
                <li key={n.id}>
                  <button onClick={() => pick(n)} className="flex w-full gap-2.5 px-4 py-3 text-left text-sm hover:bg-slate-50">
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.readAt ? 'bg-transparent' : 'bg-indigo-600'}`} />
                    <span className="min-w-0">
                      <span className={`block break-words ${n.readAt ? 'text-slate-500' : 'text-slate-800'}`}>{textOf(n)}</span>
                      <span className="text-xs text-slate-400">{formatDate(n.createdAt, true)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-8 text-center text-sm text-slate-500">{t('Aucune notification pour l’instant')}</p>
          )}
        </div>
      )}
    </div>
  );
}
