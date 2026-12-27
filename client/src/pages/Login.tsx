import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../lib/auth';
import { api, errorMessage } from '../lib/api';
import { Button, ErrorBox, Input } from '../components/ui';
import { AuthCard, authFormCls } from '../components/AuthCard';

import { t } from '../lib/i18n';
type Step = 'login' | 'code' | 'forgot' | 'sent';

export default function LoginPage() {
  const { login, verifyCode } = useAuth();
  const [step, setStep] = useState<Step>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [ticket, setTicket] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const { data: options } = useQuery({ queryKey: ['auth-options'], queryFn: () => api<{ passwordReset: boolean }>('/auth/options'), staleTime: Infinity });

  const go = (s: Step) => {
    setError(null);
    setStep(s);
  };
  const run = (fn: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };
  const submitLogin = run(async () => {
    const tk = await login(email, password);
    if (!tk) return;
    setTicket(tk);
    setPassword('');
    setCode('');
    setStep('code');
  });
  const submitCode = run(() => verifyCode(ticket, code));
  const submitForgot = run(async () => {
    await api('/auth/forgot', 'POST', { email });
    setStep('sent');
  });
  const back = (
    <button type="button" onClick={() => go('login')} className="block w-full text-center text-sm text-indigo-600 hover:underline">
      {t('Retour à la connexion')}
    </button>
  );

  if (step === 'code')
    return (
      <AuthCard subtitle={t('Vérification en deux étapes')}>
        <form onSubmit={submitCode} className={authFormCls}>
          <ErrorBox error={error} />
          <p className="text-sm text-slate-600">{t('Saisissez le code à 6 chiffres de votre application d’authentification, ou l’un de vos codes de secours.')}</p>
          <Input key="code" label={t('Code')} value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" maxLength={20} required autoFocus />
          <Button type="submit" loading={loading} className="w-full">
            {t('Vérifier')}
          </Button>
          {back}
        </form>
      </AuthCard>
    );

  if (step === 'forgot' || step === 'sent')
    return (
      <AuthCard subtitle={t('Mot de passe oublié')}>
        {step === 'sent' ? (
          <div className={authFormCls} role="status">
            <p className="text-sm text-slate-600">{t('Si un compte existe pour {email}, un email vient de partir avec un lien valable 1 heure. Pensez à vérifier les indésirables.', { email })}</p>
            {back}
          </div>
        ) : (
          <form onSubmit={submitForgot} className={authFormCls}>
            <ErrorBox error={error} />
            {options?.passwordReset === false ? (
              <p className="text-sm text-slate-600">{t('L’envoi d’emails n’est pas configuré. Demandez à votre administrateur un lien de réinitialisation : il le crée depuis la page Utilisateurs.')}</p>
            ) : (
              <>
                <Input key="forgot" label={t('Email')} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
                <Button type="submit" loading={loading} className="w-full">
                  {t('Recevoir un lien')}
                </Button>
              </>
            )}
            {back}
          </form>
        )}
      </AuthCard>
    );

  return (
    <AuthCard subtitle={t('Connectez-vous à votre espace')}>
      <form onSubmit={submitLogin} className={authFormCls}>
        <ErrorBox error={error} />
        <Input label={t('Email')} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        <Input label={t('Mot de passe')} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <Button type="submit" loading={loading} className="w-full">
          {t('Se connecter')}
        </Button>
        <button type="button" onClick={() => go('forgot')} className="block w-full text-center text-sm text-indigo-600 hover:underline">
          {t('Mot de passe oublié ?')}
        </button>
      </form>
    </AuthCard>
  );
}
