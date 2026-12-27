import { useRef } from 'react';
import { Copy } from 'lucide-react';
import { Button } from './ui';
import { toast } from './feedback';

import { t } from '../lib/i18n';
/** Adresse ou texte à copier. Sans accès au presse-papiers (http hors localhost), le texte est sélectionné. */
export function CopyField({ value, label }: { value: string; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t('Copié'));
    } catch {
      ref.current?.select();
      toast.info(t('Texte sélectionné : copiez-le avec Ctrl+C'));
    }
  };
  return (
    <div className="flex gap-2">
      <input ref={ref} readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-700" />
      <Button type="button" variant="secondary" onClick={copy}>
        <Copy className="h-4 w-4" /> {t('Copier')}
      </Button>
    </div>
  );
}
