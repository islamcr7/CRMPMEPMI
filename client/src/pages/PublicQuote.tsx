import { useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Clock, Download, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { formatDate, formatMoney } from '../lib/format';
import type { DocumentLine, Money } from '../types';
import { Button, Card, ErrorBox, FullPageSpinner, Input, Textarea } from '../components/ui';
import { LangSwitch } from '../components/LangSwitch';

import { getLang, t } from '../lib/i18n';
interface PublicQuote {
  number: string;
  status: 'SENT' | 'ACCEPTED' | 'REFUSED';
  expired: boolean;
  issueDate: string;
  dueDate: string | null;
  notes: string | null;
  subtotal: Money;
  taxTotal: Money;
  total: Money;
  currency: string;
  decidedAt: string | null;
  decidedBy: string | null;
  seller: { name: string; email: string | null; phone: string | null; address: string | null; city: string | null; country: string | null; contact: string | null };
  customer: { name: string; contact: string | null };
  lines: DocumentLine[];
}

/** Devis vu par le client, sans compte. */
export default function PublicQuotePage() {
  const { token } = useParams();
  const qc = useQueryClient();
  const key = ['public-quote', token];
  const path = `/public/quotes/${encodeURIComponent(token ?? '')}`;
  const { data: q, isLoading, error } = useQuery({ queryKey: key, queryFn: () => api<PublicQuote>(path), retry: false });
  const [choice, setChoice] = useState<'ACCEPTED' | 'REFUSED' | null>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const answer = useMutation({
    mutationFn: () => api(`${path}/decision`, 'POST', { decision: choice, name, note }),
    onSuccess: () => setChoice(null),
    // Aussi après un refus : le devis a pu être traité entre-temps
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    answer.mutate();
  };

  if (isLoading) return <FullPageSpinner />;
  if (!q)
    return (
      <div className="flex min-h-full items-center justify-center bg-slate-50 p-4">
        <Card className="max-w-md p-6 text-center">
          <h1 className="mb-2 text-lg font-semibold text-slate-900">{t('Devis indisponible')}</h1>
          <p className="text-sm text-slate-600">{error instanceof Error ? error.message : ''}</p>
        </Card>
      </div>
    );

  const money = (v: Money) => formatMoney(v, q.currency);
  const place = [q.seller.address, [q.seller.city, q.seller.country].filter(Boolean).join(', ')].filter(Boolean);
  const banner =
    q.status === 'ACCEPTED'
      ? { icon: CheckCircle2, cls: 'border-emerald-200 bg-emerald-50 text-emerald-800', text: q.decidedBy ? t('Devis accepté par {name} le {date}. Merci de votre confiance.', { name: q.decidedBy, date: formatDate(q.decidedAt) }) : t('Devis accepté. Merci de votre confiance.') }
      : q.status === 'REFUSED'
        ? { icon: XCircle, cls: 'border-slate-200 bg-slate-100 text-slate-700', text: t('Ce devis a été refusé.') }
        : q.expired
          ? { icon: Clock, cls: 'border-amber-200 bg-amber-50 text-amber-800', text: t('Ce devis a expiré le {date}. Demandez-en un nouveau à votre interlocuteur.', { date: formatDate(q.dueDate) }) }
          : null;

  return (
    <div className="min-h-full bg-slate-50 px-4 py-6 sm:py-10">
      <main className="mx-auto max-w-3xl">
        <div className="mb-4 flex items-center justify-between gap-3">
          <span className="truncate text-sm font-semibold text-slate-700">{q.seller.name}</span>
          <LangSwitch />
        </div>
        {banner && (
          <div role="status" className={`mb-4 flex items-start gap-2 rounded-lg border px-4 py-3 text-sm ${banner.cls}`}>
            <banner.icon className="mt-0.5 h-4 w-4 shrink-0" /> {banner.text}
          </div>
        )}
        <Card>
          <div className="flex flex-col gap-4 border-b border-slate-100 p-5 sm:flex-row sm:justify-between sm:p-8">
            <div>
              <h1 className="text-2xl font-semibold text-slate-900">{t('Devis {number}', { number: q.number })}</h1>
              <p className="mt-1 text-sm text-slate-500">
                {t('Du {date}', { date: formatDate(q.issueDate) })}
                {q.dueDate && ` · ${t('valable jusqu’au {date}', { date: formatDate(q.dueDate) })}`}
              </p>
              <p className="mt-3 text-sm text-slate-600">
                {t('Pour')} <span className="font-medium text-slate-900">{q.customer.name}</span>
                {q.customer.contact && ` · ${q.customer.contact}`}
              </p>
            </div>
            <div className="text-sm text-slate-600 sm:text-right">
              <div className="font-medium text-slate-900">{q.seller.contact ?? q.seller.name}</div>
              {place.map((p) => (
                <div key={p}>{p}</div>
              ))}
              {q.seller.email && (
                <a href={`mailto:${q.seller.email}`} className="block text-indigo-600 hover:underline">
                  {q.seller.email}
                </a>
              )}
              {q.seller.phone && (
                <a href={`tel:${q.seller.phone}`} className="block text-indigo-600 hover:underline">
                  {q.seller.phone}
                </a>
              )}
            </div>
          </div>
          <ul className="divide-y divide-slate-100 px-5 sm:px-8">
            {q.lines.map((l, i) => (
              <li key={i} className="flex items-start justify-between gap-4 py-3 text-sm">
                <div className="min-w-0">
                  <div className="whitespace-pre-line break-words font-medium text-slate-800">{l.description}</div>
                  <div className="text-xs text-slate-500">
                    {Number(l.quantity)} × {money(l.unitPrice)} · {t('TVA {n} %', { n: Number(l.taxRate) })}
                  </div>
                </div>
                <div className="shrink-0 tabular-nums text-slate-800">{money(Number(l.quantity) * Number(l.unitPrice))}</div>
              </li>
            ))}
          </ul>
          <dl className="ml-auto max-w-xs space-y-1 border-t border-slate-100 p-5 text-sm sm:px-8">
            <div className="flex justify-between">
              <dt className="text-slate-500">{t('Total HT')}</dt>
              <dd className="tabular-nums">{money(q.subtotal)}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-slate-500">{t('TVA')}</dt>
              <dd className="tabular-nums">{money(q.taxTotal)}</dd>
            </div>
            <div className="flex justify-between text-base font-semibold text-slate-900">
              <dt>{t('Total TTC')}</dt>
              <dd className="tabular-nums">{money(q.total)}</dd>
            </div>
          </dl>
          {q.notes && <p className="whitespace-pre-line border-t border-slate-100 p-5 text-sm text-slate-600 sm:px-8">{q.notes}</p>}
          <div className="flex flex-col gap-2 border-t border-slate-100 p-5 sm:flex-row sm:items-center sm:px-8">
            <a href={`/api${path}/pdf?lang=${getLang()}`} className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 sm:mr-auto">
              <Download className="h-4 w-4" /> {t('Télécharger le PDF')}
            </a>
            {!banner && !choice && (
              <>
                <Button variant="secondary" onClick={() => setChoice('REFUSED')}>
                  {t('Refuser')}
                </Button>
                <Button onClick={() => setChoice('ACCEPTED')}>
                  <CheckCircle2 className="h-4 w-4" /> {t('Accepter le devis')}
                </Button>
              </>
            )}
          </div>
          {!banner && choice && (
            <form onSubmit={submit} className="space-y-4 border-t border-slate-100 bg-slate-50 p-5 sm:px-8">
              <h2 className="text-sm font-semibold text-slate-900">{choice === 'ACCEPTED' ? t('Accepter ce devis de {amount}', { amount: money(q.total) }) : t('Refuser ce devis')}</h2>
              <ErrorBox error={answer.error} />
              <Input label={t('Votre nom complet *')} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" minLength={2} maxLength={120} required autoFocus />
              <Textarea label={choice === 'ACCEPTED' ? t('Commentaire (facultatif)') : t('Motif (facultatif)')} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
              <p className="text-xs text-slate-500">{t('Votre réponse est définitive. Votre nom, la date et l’heure sont enregistrés.')}</p>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setChoice(null)}>
                  {t('Annuler')}
                </Button>
                <Button type="submit" loading={answer.isPending}>
                  {choice === 'ACCEPTED' ? t('Confirmer mon accord') : t('Confirmer le refus')}
                </Button>
              </div>
            </form>
          )}
        </Card>
      </main>
    </div>
  );
}
