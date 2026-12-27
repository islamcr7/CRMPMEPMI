import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Badge, Button, Card, ErrorBox, Input, PageHeader, Spinner } from '../components/ui';
import { CopyField } from '../components/CopyField';
import { confirmDialog, toast } from '../components/feedback';

import { t, tMaybe } from '../lib/i18n';
interface Security {
  twoFactor: boolean;
  recoveryLeft: number;
  calendar: boolean;
}
const Text = ({ children }: { children: ReactNode }) => <p className="text-sm text-slate-600">{children}</p>;
const onSubmit = (fn: () => void) => (e: FormEvent) => {
  e.preventDefault();
  fn();
};

function PasswordCard() {
  const [currentPassword, setCurrent] = useState('');
  const [newPassword, setNext] = useState('');
  const save = useMutation({
    mutationFn: () => api('/auth/password', 'POST', { currentPassword, newPassword }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      toast.success(t('Mot de passe changé ; vos autres sessions sont fermées'));
    },
  });
  const close = useMutation({ mutationFn: () => api('/auth/sessions/close', 'POST'), onSuccess: () => toast.success(t('Vos autres sessions sont fermées')) });
  return (
    <Card title={t('Mot de passe et sessions')}>
      <form onSubmit={onSubmit(() => save.mutate())} className="space-y-4 p-4">
        <ErrorBox error={save.error || close.error} />
        <Input label={t('Mot de passe actuel')} type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrent(e.target.value)} required />
        <Input label={t('Nouveau mot de passe (8 caractères minimum)')} type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={(e) => setNext(e.target.value)} required />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={save.isPending}>
            {t('Changer le mot de passe')}
          </Button>
          <Button type="button" variant="secondary" loading={close.isPending} onClick={() => close.mutate()}>
            {t('Fermer mes autres sessions')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function TwoFactorCard({ security, refresh }: { security: Security; refresh: () => void }) {
  const [step, setStep] = useState<'idle' | 'password' | 'scan' | 'disable'>('idle');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const reset = () => {
    setStep('idle');
    setPassword('');
    setCode('');
    setup.reset();
    enable.reset();
    disable.reset();
  };
  const setup = useMutation({
    mutationFn: () => api<{ secret: string; qr: string }>('/auth/2fa/setup', 'POST', { password }),
    onSuccess: () => {
      setPassword('');
      setStep('scan');
    },
  });
  const enable = useMutation({
    mutationFn: () => api<{ recoveryCodes: string[] }>('/auth/2fa/enable', 'POST', { code }),
    onSuccess: (r) => {
      reset();
      setRecovery(r.recoveryCodes);
      refresh();
    },
  });
  const disable = useMutation({
    mutationFn: () => api('/auth/2fa/disable', 'POST', { password, code }),
    onSuccess: () => {
      reset();
      setRecovery(null);
      refresh();
      toast.success(t('Double authentification désactivée'));
    },
  });
  const codeInput = <Input label={t('Code à 6 chiffres')} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" maxLength={20} required />;
  const passwordInput = <Input label={t('Mot de passe actuel')} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />;
  const cancel = (
    <Button type="button" variant="secondary" onClick={reset}>
      {t('Annuler')}
    </Button>
  );
  return (
    <Card title={t('Double authentification')} actions={<Badge tone={security.twoFactor ? 'green' : 'slate'}>{security.twoFactor ? t('Active') : t('Inactive')}</Badge>}>
      <div className="space-y-4 p-4">
        <ErrorBox error={setup.error || enable.error || disable.error} />
        {recovery && (
          <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            <p className="font-medium">{t('Conservez ces codes de secours : ils ne seront plus affichés. Chacun remplace une fois votre téléphone.')}</p>
            <ul className="grid grid-cols-2 gap-1 font-mono">
              {recovery.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <CopyField label={t('Codes de secours')} value={recovery.join(' ')} />
          </div>
        )}
        {step === 'idle' && (
          <>
            <Text>
              {security.twoFactor
                ? t('Un code de votre téléphone est demandé à chaque connexion. Codes de secours restants : {n}.', { n: security.recoveryLeft })
                : t('En plus du mot de passe, un code de votre téléphone est demandé à la connexion (Google Authenticator, Microsoft Authenticator, Aegis…).')}
            </Text>
            <Button variant={security.twoFactor ? 'danger' : 'primary'} onClick={() => setStep(security.twoFactor ? 'disable' : 'password')}>
              {security.twoFactor ? t('Désactiver') : t('Activer')}
            </Button>
          </>
        )}
        {step === 'password' && (
          <form onSubmit={onSubmit(() => setup.mutate())} className="space-y-4">
            {passwordInput}
            <div className="flex gap-2">
              <Button type="submit" loading={setup.isPending}>
                {t('Continuer')}
              </Button>
              {cancel}
            </div>
          </form>
        )}
        {step === 'scan' && setup.data && (
          <form onSubmit={onSubmit(() => enable.mutate())} className="space-y-4">
            <Text>{t('1. Scannez ce code avec votre application, ou saisissez la clé à la main.')}</Text>
            <img src={setup.data.qr} alt={t('QR code à scanner')} width={180} height={180} className="rounded-lg border border-slate-200 bg-white" />
            <CopyField label={t('Clé à saisir')} value={setup.data.secret} />
            <Text>{t('2. Saisissez le code affiché par l’application.')}</Text>
            {codeInput}
            <div className="flex gap-2">
              <Button type="submit" loading={enable.isPending}>
                {t('Activer')}
              </Button>
              {cancel}
            </div>
          </form>
        )}
        {step === 'disable' && (
          <form onSubmit={onSubmit(() => disable.mutate())} className="space-y-4">
            {passwordInput}
            {codeInput}
            <div className="flex gap-2">
              <Button type="submit" variant="danger" loading={disable.isPending}>
                {t('Désactiver')}
              </Button>
              {cancel}
            </div>
          </form>
        )}
      </div>
    </Card>
  );
}

/** Adresse d'agenda à ajouter dans Google Agenda ou Outlook. */
export function CalendarFeed({ active, refresh }: { active: boolean; refresh: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const create = useMutation({
    mutationFn: () => api<{ path: string }>('/calendar/feed', 'POST'),
    onSuccess: (r) => {
      setUrl(window.location.origin + r.path);
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => api('/calendar/feed', 'DELETE'),
    onSuccess: () => {
      setUrl(null);
      refresh();
      toast.success(t('Partage de l’agenda arrêté'));
    },
  });
  const local = /^(localhost|127\.|192\.168\.|10\.)/.test(window.location.hostname);
  return (
    <div className="space-y-4">
      <ErrorBox error={create.error || remove.error} />
      <Text>{t('Vos activités apparaissent dans Google Agenda ou Outlook, en lecture seule. Ces services relisent l’adresse toutes les quelques heures.')}</Text>
      {url && (
        <>
          <CopyField label={t('Adresse de l’agenda')} value={url} />
          <Text>{t('Google Agenda : « Autres agendas » + « À partir de l’URL ». Outlook : « Ajouter un calendrier » puis « S’abonner à partir du web ». Cette adresse n’est montrée qu’une fois et donne accès à vos rendez-vous : ne la diffusez pas.')}</Text>
        </>
      )}
      {active && <Text>{t('Changer votre mot de passe ne ferme pas cette adresse. Si elle a été divulguée, arrêtez le partage ou créez-en une nouvelle.')}</Text>}
      {local && <p className="text-xs text-amber-700">{t('Le CRM tourne sur cet ordinateur : Google et Outlook en ligne ne peuvent pas lire cette adresse. Elle fonctionnera une fois le CRM hébergé.')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={active ? 'secondary' : 'primary'}
          loading={create.isPending}
          onClick={async () => (!active || (await confirmDialog({ title: t('Créer une nouvelle adresse ?'), message: t('L’adresse actuelle cessera de fonctionner.') }))) && create.mutate()}
        >
          {active ? t('Créer une nouvelle adresse') : t('Créer l’adresse')}
        </Button>
        {active && (
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            {t('Arrêter le partage')}
          </Button>
        )}
      </div>
    </div>
  );
}

export const useSecurity = () => useQuery({ queryKey: ['security'], queryFn: () => api<Security>('/auth/security') });

export default function AccountPage() {
  const { user, can } = useAuth();
  const qc = useQueryClient();
  const { data, error } = useSecurity();
  const refresh = () => void qc.invalidateQueries({ queryKey: ['security'] });
  return (
    <>
      <PageHeader title={t('Mon compte')} subtitle={user && `${user.name} · ${user.email} · ${tMaybe(user.roleName)}`} />
      <ErrorBox error={error} />
      {!data ? (
        <Spinner />
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <PasswordCard />
          <TwoFactorCard security={data} refresh={refresh} />
          {can('activities.view') && (
            <Card title={t('Agenda Google / Outlook')}>
              <div className="p-4">
                <CalendarFeed active={data.calendar} refresh={refresh} />
              </div>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
