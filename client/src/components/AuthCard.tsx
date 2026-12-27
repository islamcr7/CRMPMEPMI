import type { ReactNode } from 'react';
import { LangSwitch } from './LangSwitch';

import { t } from '../lib/i18n';
/** Cadre des pages sans session : connexion, nouveau mot de passe. */
export function AuthCard({ subtitle, children }: { subtitle: string; children: ReactNode }) {
  return (
    <div className="relative flex min-h-full items-center justify-center bg-gradient-to-br from-indigo-50 via-white to-slate-100 px-4 py-16">
      <div className="absolute right-4 top-4">
        <LangSwitch />
      </div>
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-600 text-xl font-bold text-on-accent shadow-lg shadow-indigo-600/20">{t('C')}</div>
          <h1 className="text-2xl font-semibold text-slate-900">{t('CRM PME')}</h1>
          <p className="mt-1 text-sm text-slate-500">{subtitle}</p>
        </div>
        {children}
      </div>
    </div>
  );
}
export const authFormCls = 'space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm';
