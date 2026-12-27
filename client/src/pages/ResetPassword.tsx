import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Button, ErrorBox, Input } from '../components/ui';
import { AuthCard, authFormCls } from '../components/AuthCard';

import { t } from '../lib/i18n';
/** Le jeton est après le « # » : il n'est jamais envoyé au serveur avec l'adresse, ni journalisé. */
export default function ResetPasswordPage() {
  const [token] = useState(() => window.location.hash.slice(1));
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  useEffect(() => window.history.replaceState(null, '', '/reset'), []);
  const save = useMutation({ mutationFn: () => api('/auth/reset', 'POST', { token, password }) });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (password === again) save.mutate();
  };
  // Rechargement complet : la page de connexion repart sans l'ancienne session
  const home = (
    <a href="/" className="block text-center text-sm text-indigo-600 hover:underline">
      {t('Aller à la connexion')}
    </a>
  );
  return (
    <AuthCard subtitle={t('Choisissez un nouveau mot de passe')}>
      {save.isSuccess ? (
        <div className={authFormCls} role="status">
          <p className="text-sm text-slate-600">{t('Mot de passe enregistré. Les sessions ouvertes sur vos appareils ont été fermées.')}</p>
          {home}
        </div>
      ) : !token ? (
        <div className={authFormCls}>
          <p className="text-sm text-slate-600">{t('Ce lien est incomplet. Ouvrez-le de nouveau depuis l’email reçu.')}</p>
          {home}
        </div>
      ) : (
        <form onSubmit={submit} className={authFormCls}>
          <ErrorBox error={save.error} />
          <Input label={t('Nouveau mot de passe (8 caractères minimum)')} type="password" autoComplete="new-password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus />
          <Input label={t('Confirmez le mot de passe')} type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
          {again && password !== again && <p className="text-xs text-red-600">{t('Les deux mots de passe sont différents')}</p>}
          <Button type="submit" loading={save.isPending} disabled={password !== again} className="w-full">
            {t('Enregistrer')}
          </Button>
        </form>
      )}
    </AuthCard>
  );
}
