import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { api } from '../lib/api';
import { fullName, toDateInput, useSettings } from '../lib/format';
import { DOC_TYPES } from '../lib/labels';
import type { Company, Deal, DocumentFull, DocumentType } from '../types';
import { Button, Card, ErrorBox, Input, PageHeader, Spinner, Textarea } from '../components/ui';
import { EntityPicker } from '../components/pickers';
import { blankLine, linesPayload, LinesEditor, toLine, type LineState } from '../components/LinesEditor';
import { toast } from '../components/feedback';

import { t } from '../lib/i18n';
export default function DocumentEditorPage() {
  const { id, type: typeParam } = useParams();
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: settings } = useSettings();
  const isEdit = Boolean(id);

  const existing = useQuery({ queryKey: ['document', id], queryFn: () => api<DocumentFull>(`/documents/${id}`), enabled: isEdit });
  const prefillCompanyId = search.get('companyId');
  const prefillDealId = search.get('dealId');
  const prefillCompany = useQuery({
    queryKey: ['company', prefillCompanyId],
    queryFn: () => api<Company>(`/companies/${prefillCompanyId}`),
    enabled: !isEdit && !!prefillCompanyId,
  });
  const prefillDeal = useQuery({ queryKey: ['deal', prefillDealId], queryFn: () => api<Deal>(`/deals/${prefillDealId}`), enabled: !isEdit && !!prefillDealId });

  const type = (existing.data?.type ?? typeParam ?? 'QUOTE') as DocumentType;
  const defaultTax = String(Number(settings?.defaultTaxRate ?? 20));

  const [company, setCompany] = useState<{ id: string | null; name: string | null }>({ id: null, name: null });
  const [contact, setContact] = useState<{ id: string | null; name: string | null }>({ id: null, name: null });
  const [deal, setDeal] = useState<{ id: string | null; name: string | null }>({ id: null, name: null });
  const [issueDate, setIssueDate] = useState(toDateInput(new Date()));
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<LineState[]>([]);
  const [initialized, setInitialized] = useState(false);

  // Initialisation du formulaire (édition ou pré-remplissage)
  useEffect(() => {
    if (initialized) return;
    if (isEdit) {
      const d = existing.data;
      if (!d) return;
      setCompany({ id: d.company.id, name: d.company.name });
      setContact({ id: d.contactId, name: d.contact ? fullName(d.contact) : null });
      setDeal({ id: d.dealId, name: d.deal?.title ?? null });
      setIssueDate(toDateInput(d.issueDate));
      setDueDate(toDateInput(d.dueDate));
      setNotes(d.notes ?? '');
      setLines(d.lines.map(toLine));
      setInitialized(true);
      return;
    }
    if (!settings) return;
    if (prefillCompanyId && !prefillCompany.data) return;
    if (prefillDealId && !prefillDeal.data) return;
    const dl = prefillDeal.data;
    const co = prefillCompany.data ?? dl?.company;
    if (co) setCompany({ id: co.id, name: co.name });
    if (dl) {
      setDeal({ id: dl.id, name: dl.title });
      if (dl.contact) setContact({ id: dl.contact.id, name: fullName(dl.contact) });
    }
    setLines([{ ...blankLine(defaultTax), description: dl?.title ?? '', unitPrice: dl ? String(Number(dl.amount)) : '' }]);
    setInitialized(true);
  }, [initialized, isEdit, existing.data, settings, prefillCompanyId, prefillCompany.data, prefillDealId, prefillDeal.data, defaultTax]);

  const save = useMutation({
    mutationFn: (body: unknown) => (isEdit ? api<DocumentFull>(`/documents/${id}`, 'PATCH', body) : api<DocumentFull>('/documents', 'POST', body)),
    onSuccess: (doc) => {
      qc.invalidateQueries();
      toast.success(t('Brouillon enregistré'));
      navigate(`/documents/${doc.id}`, { replace: true });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!company.id) {
      toast.error(t('Veuillez choisir un client'));
      return;
    }
    save.mutate({
      ...(isEdit ? {} : { type }),
      companyId: company.id,
      contactId: contact.id,
      dealId: deal.id,
      issueDate: issueDate || null,
      dueDate: dueDate || null,
      notes,
      lines: linesPayload(lines),
    });
  };

  if ((isEdit && existing.isLoading) || !initialized) return <Spinner />;
  if (existing.data && existing.data.status !== 'DRAFT') {
    return <ErrorBox error={new Error(t('Ce document a été émis et ne peut plus être modifié.'))} />;
  }

  const title = isEdit
    ? t('Modifier {doc} {number}', { doc: DOC_TYPES[type].label.toLowerCase(), number: existing.data?.number })
    : type === 'QUOTE'
      ? t('Nouveau devis')
      : t('Nouvelle facture');

  return (
    <form onSubmit={submit}>
      <Link to={type === 'QUOTE' ? '/documents/quotes' : '/documents/invoices'} className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700">
        <ArrowLeft className="h-4 w-4" /> {DOC_TYPES[type].plural}
      </Link>
      <PageHeader
        title={title}
        actions={
          <>
            <Button type="button" variant="secondary" onClick={() => navigate(-1)}>
              {t("Annuler")}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {t("Enregistrer le brouillon")}
            </Button>
          </>
        }
      />
      <div className="mb-4">
        <ErrorBox error={save.error} />
      </div>

      <Card className="mb-6">
        <div className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3">
          <EntityPicker kind="company" label={t("Client")} required value={company.id} valueLabel={company.name} onChange={(id, name) => setCompany({ id, name })} />
          <EntityPicker kind="contact" label={t("Contact")} value={contact.id} valueLabel={contact.name} companyId={company.id} onChange={(id, name) => setContact({ id, name })} />
          <EntityPicker kind="deal" label={t("Opportunité liée")} value={deal.id} valueLabel={deal.name} companyId={company.id} onChange={(id, name) => setDeal({ id, name })} />
          <Input label={t("Date d’émission")} type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
          <Input
            label={type === 'QUOTE' ? t('Valable jusqu’au') : t('Date d’échéance')}
            type="date"
            value={dueDate}
            onChange={(e) => setDueDate(e.target.value)}
            placeholder={t("Auto")}
          />
        </div>
        {type === 'INVOICE' && !isEdit && (
          <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">
            {t("La facture reçoit un numéro provisoire ; son numéro définitif (séquentiel) est attribué lors de l’émission.")}
          </p>
        )}
      </Card>

      <LinesEditor lines={lines} setLines={setLines} defaultTax={defaultTax} />

      <Card className="mt-6">
        <div className="p-4">
          <Textarea label={t("Conditions / notes (imprimées sur le document)")} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </Card>
    </form>
  );
}
