import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BarChart3,
  Building2,
  CalendarDays,
  CalendarPlus,
  CopyCheck,
  CheckSquare,
  FilePlus,
  FileText,
  History,
  KanbanSquare,
  Languages,
  LayoutDashboard,
  Loader2,
  Moon,
  Package,
  Receipt,
  Repeat,
  Search,
  Sparkles,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  UserPlus,
  Users,
  UserCog,
  Wallet,
  Zap,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import type { ThemePref } from '../lib/theme';
import { ActivityForm, CompanyForm, ContactForm, DealForm } from './forms';
import { useSearchGroups } from './GlobalSearch';
import { useRecent } from '../lib/recent';

import { getLang, setLang, t } from '../lib/i18n';
interface Command {
  key: string;
  icon: typeof Search;
  title: string;
  sub?: string;
  hint?: string;
  keywords?: string;
  /** Droit requis pour proposer cette commande */
  perm?: string;
  run: () => void;
}

const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/** Palette de commandes (Ctrl+K / ⌘K) : actions rapides, navigation et recherche. */
export function CommandPalette({ open, onClose, setTheme }: { open: boolean; onClose: () => void; setTheme: (t: ThemePref) => void }) {
  const navigate = useNavigate();
  const { user, can } = useAuth();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [form, setForm] = useState<'contact' | 'company' | 'deal' | 'activity' | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const { groups: searchGroups, isFetching, enabled } = useSearchGroups(q);
  const recent = useRecent();

  useEffect(() => {
    if (open) {
      setQ('');
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const go = (to: string) => () => navigate(to);

  const actions: Command[] = useMemo(
    () => [
      { key: 'a-contact', icon: UserPlus, title: t('Nouveau contact'), keywords: t('creer ajouter personne'), run: () => setForm('contact'), perm: 'contacts.create' },
      { key: 'a-company', icon: Building2, title: t('Nouvelle entreprise'), keywords: t('creer ajouter societe client'), run: () => setForm('company'), perm: 'companies.create' },
      { key: 'a-deal', icon: KanbanSquare, title: t('Nouvelle opportunité'), keywords: t('creer affaire vente deal'), run: () => setForm('deal'), perm: 'deals.create' },
      { key: 'a-activity', icon: CalendarPlus, title: t('Nouvelle activité'), keywords: t('creer tache appel rendez-vous rdv relance'), run: () => setForm('activity'), perm: 'activities.create' },
      { key: 'a-quote', icon: FilePlus, title: t('Nouveau devis'), keywords: t('creer proposition'), run: go('/documents/new/QUOTE'), perm: 'quotes.create' },
      { key: 'a-invoice', icon: Receipt, title: t('Nouvelle facture'), keywords: t('creer facturer'), run: go('/documents/new/INVOICE'), perm: 'invoices.create' },
    ].filter((c) => !c.perm || can(c.perm)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user?.permissions],
  );

  const pages: Command[] = useMemo(
    () => [
      { key: 'p-home', icon: LayoutDashboard, title: t('Tableau de bord'), keywords: t('accueil dashboard'), run: go('/') },
      { key: 'p-companies', icon: Building2, title: t('Entreprises'), run: go('/companies'), perm: 'companies.view' },
      { key: 'p-contacts', icon: Users, title: t('Contacts'), run: go('/contacts'), perm: 'contacts.view' },
      { key: 'p-pipeline', icon: KanbanSquare, title: t('Pipeline'), keywords: t('opportunites kanban'), run: go('/pipeline'), perm: 'deals.view' },
      { key: 'p-activities', icon: CheckSquare, title: t('Activités'), keywords: t('taches agenda'), run: go('/activities'), perm: 'activities.view' },
      { key: 'p-agenda', icon: CalendarDays, title: t('Agenda'), keywords: t('calendrier semaine mois rendez-vous google outlook'), run: go('/agenda'), perm: 'activities.view' },
      { key: 'p-recurring', icon: Repeat, title: t('Factures récurrentes'), keywords: t('abonnement contrat mensuel'), run: go('/recurring'), perm: 'invoices.view' },
      { key: 'p-dup-companies', icon: CopyCheck, title: t('Doublons d’entreprises'), keywords: t('fusionner nettoyer'), run: go('/duplicates/company'), perm: 'companies.view' },
      { key: 'p-dup-contacts', icon: CopyCheck, title: t('Doublons de contacts'), keywords: t('fusionner nettoyer'), run: go('/duplicates/contact'), perm: 'contacts.view' },
      { key: 'p-automations', icon: Zap, title: t('Automatisations'), keywords: t('regles relance automatique'), run: go('/automations'), perm: 'admin.automations' },
      { key: 'p-account', icon: UserCog, title: t('Mon compte'), keywords: t('mot de passe double authentification securite profil'), run: go('/account') },
      { key: 'p-quotes', icon: FileText, title: t('Devis'), run: go('/documents/quotes'), perm: 'quotes.view' },
      { key: 'p-invoices', icon: Receipt, title: t('Factures & avoirs'), run: go('/documents/invoices'), perm: 'invoices.view' },
      { key: 'p-collections', icon: Wallet, title: t('Recouvrement'), keywords: t('impayes relances retard'), run: go('/collections'), perm: 'invoices.view' },
      { key: 'p-products', icon: Package, title: t('Produits & services'), keywords: t('catalogue'), run: go('/products'), perm: 'products.view' },
      { key: 'p-reports', icon: BarChart3, title: t('Rapports'), keywords: t('chiffre affaires objectifs statistiques previsions'), run: go('/reports'), perm: 'reports.view' },
      { key: 'p-users', icon: Users, title: t('Utilisateurs'), keywords: t('equipe admin'), run: go('/users'), perm: 'admin.users' },
      { key: 'p-roles', icon: ShieldCheck, title: t('Rôles & droits'), keywords: t('permissions acces securite'), run: go('/roles'), perm: 'admin.roles' },
      { key: 'p-fields', icon: SlidersHorizontal, title: t('Champs personnalisés'), keywords: t('ajouter champ fiche'), run: go('/custom-fields'), perm: 'admin.fields' },
      { key: 'p-audit', icon: History, title: t('Journal d’audit'), keywords: t('historique modifications qui quand'), run: go('/audit'), perm: 'admin.audit' },
      { key: 'p-settings', icon: Settings, title: t('Paramètres'), keywords: t('entreprise tva devise'), run: go('/settings'), perm: 'admin.settings' },
      { key: 'a-assistant', icon: Sparkles, title: t('Ouvrir l’assistant IA'), keywords: t('ia ai chat question aide copilote'), run: () => window.dispatchEvent(new Event('crm:assistant-open')), perm: 'ai.use' },
      { key: 't-dark', icon: Moon, title: t('Passer en thème sombre'), keywords: t('mode nuit dark'), run: () => setTheme('dark') },
      { key: 't-light', icon: Sun, title: t('Passer en thème clair'), keywords: t('mode jour light'), run: () => setTheme('light') },
      getLang() === 'fr'
        ? { key: 'l-en', icon: Languages, title: 'Switch to English', keywords: 'langue language anglais english', run: () => setLang('en') }
        : { key: 'l-fr', icon: Languages, title: 'Passer en français', keywords: 'langue language french francais', run: () => setLang('fr') },
    ].filter((c: Command) => !c.perm || can(c.perm)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [user?.permissions],
  );

  const sections = useMemo(() => {
    const nq = norm(q.trim());
    // Chaque mot saisi doit apparaître (« nouv con » trouve « Nouveau contact »)
    const tokens = nq.split(/\s+/).filter(Boolean);
    const match = (c: Command) => {
      const hay = norm(`${c.title} ${c.keywords ?? ''}`);
      return tokens.every((t) => hay.includes(t));
    };
    const result: { title: string; items: Command[] }[] = [];
    const a = actions.filter(match);
    const p = pages.filter(match);
    if (!nq && recent.length) {
      result.push({
        title: t('Récemment consultés'),
        items: recent.slice(0, 5).map((r) => ({ key: `r-${r.kind}-${r.id}`, icon: History, title: r.title, sub: r.sub, run: go(r.to) })),
      });
    }
    if (a.length) result.push({ title: t('Actions rapides'), items: a });
    for (const g of searchGroups) {
      result.push({ title: g.title, items: g.items.map((i) => ({ key: i.key, icon: i.icon, title: i.title, sub: i.sub, run: go(i.to) })) });
    }
    if (p.length) result.push({ title: nq ? t('Pages') : t('Aller à'), items: p });
    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, actions, pages, searchGroups, recent]);

  const flat = sections.flatMap((s) => s.items);
  useEffect(() => setActive(0), [q, searchGroups.length]);

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const run = (c: Command) => {
    onClose();
    c.run();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, flat.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter' && flat[active]) {
      e.preventDefault();
      run(flat[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  };

  let index = -1;

  return (
    <>
      {open && (
        <div className="no-print fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[12vh]" onMouseDown={onClose}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t("Palette de commandes")}
            className="dialog-in flex max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b border-slate-100 px-4">
              <Search className="h-5 w-5 shrink-0 text-slate-400" />
              <input
                ref={inputRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={t("Rechercher ou lancer une action…")}
                aria-label={t("Commande ou recherche")}
                role="combobox"
                aria-expanded="true"
                aria-controls="palette-list"
                autoComplete="off"
                className="h-14 flex-1 bg-transparent text-base text-slate-900 placeholder:text-slate-400 focus:outline-none"
              />
              {isFetching && <Loader2 className="h-4 w-4 animate-spin text-slate-400" />}
              <kbd className="rounded border border-slate-200 px-1.5 py-0.5 text-xs text-slate-400">{t("Échap")}</kbd>
            </div>
            <div ref={listRef} id="palette-list" role="listbox" className="overflow-y-auto py-2">
              {flat.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-slate-500">{enabled && isFetching ? t('Recherche…') : t('Aucun résultat pour « {q} »', { q })}</p>
              ) : (
                sections.map((s) => (
                  <div key={s.title} className="py-1">
                    <div className="px-4 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-slate-400">{s.title}</div>
                    {s.items.map((c) => {
                      index++;
                      const i = index;
                      const Icon = c.icon;
                      return (
                        <button
                          key={c.key}
                          role="option"
                          aria-selected={i === active}
                          onMouseMove={() => active !== i && setActive(i)}
                          onClick={() => run(c)}
                          className={`flex w-full items-center gap-3 px-4 py-2 text-left ${i === active ? 'bg-indigo-50' : ''}`}
                        >
                          <Icon className={`h-4 w-4 shrink-0 ${i === active ? 'text-indigo-600' : 'text-slate-400'}`} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm text-slate-800">{c.title}</span>
                            {c.sub && <span className="block truncate text-xs text-slate-500">{c.sub}</span>}
                          </span>
                          {i === active && <ArrowRight className="h-4 w-4 shrink-0 text-indigo-500" />}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
            <div className="flex items-center gap-4 border-t border-slate-100 px-4 py-2 text-xs text-slate-400">
              <span>
                <kbd className="font-sans">↑↓</kbd> {t("naviguer")}
              </span>
              <span>
                <kbd className="font-sans">↵</kbd> {t("ouvrir")}
              </span>
              <span className="ml-auto">
                <kbd className="font-sans">{t("Ctrl K")}</kbd> {t("pour rouvrir")}
              </span>
            </div>
          </div>
        </div>
      )}

      {form === 'contact' && <ContactForm open onClose={() => setForm(null)} onSaved={(c) => navigate(`/contacts/${c.id}`)} />}
      {form === 'company' && <CompanyForm open onClose={() => setForm(null)} onSaved={(c) => navigate(`/companies/${c.id}`)} />}
      {form === 'deal' && <DealForm open onClose={() => setForm(null)} onSaved={(d) => navigate(`/deals/${d.id}`)} />}
      {form === 'activity' && <ActivityForm open onClose={() => setForm(null)} />}
    </>
  );
}
