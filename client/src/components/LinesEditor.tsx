import type { Dispatch, SetStateAction } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useMoney } from '../lib/format';
import type { DocumentLine } from '../types';
import { Button, Card, Input } from './ui';
import { ProductPicker } from './ProductPicker';

import { t } from '../lib/i18n';
export interface LineState {
  key: number;
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  /** Produit du catalogue à l'origine de la ligne (rapports par produit) */
  productId?: string | null;
}

let lineKey = 0;
const round2 = (n: number) => (Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * 100)) / 100 || 0;

export const blankLine = (taxRate: string): LineState => ({ key: lineKey++, description: '', quantity: '1', unitPrice: '', taxRate });
export const toLine = (l: DocumentLine): LineState => ({
  key: lineKey++,
  description: l.description,
  quantity: String(Number(l.quantity)),
  unitPrice: String(Number(l.unitPrice)),
  taxRate: String(Number(l.taxRate)),
  productId: l.productId,
});
export const linesPayload = (lines: LineState[]) =>
  lines.map(({ description, quantity, unitPrice, taxRate, productId }) => ({
    description,
    quantity: Number(quantity) || 0,
    unitPrice: Number(unitPrice) || 0,
    taxRate: Number(taxRate) || 0,
    productId: productId ?? null,
  }));

function totalsOf(lines: LineState[]) {
  let subtotal = 0;
  let tax = 0;
  for (const l of lines) {
    const ht = round2((Number(l.quantity) || 0) * (Number(l.unitPrice) || 0));
    subtotal += ht;
    tax += round2((ht * (Number(l.taxRate) || 0)) / 100);
  }
  return { subtotal: round2(subtotal), tax: round2(tax), total: round2(subtotal + tax) };
}

/** Lignes d'un devis, d'une facture ou d'une facture récurrente, avec totaux. */
export function LinesEditor({ lines, setLines, defaultTax }: { lines: LineState[]; setLines: Dispatch<SetStateAction<LineState[]>>; defaultTax: string }) {
  const money = useMoney();
  const totals = totalsOf(lines);
  const updateLine = (key: number, patch: Partial<LineState>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
      <Card title={t("Lignes")}>
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
          <tr>
            <th className="px-3 py-2">{t("Désignation")}</th>
            <th className="w-24 px-3 py-2">{t("Qté")}</th>
            <th className="w-32 px-3 py-2">{t("P.U. HT")}</th>
            <th className="w-24 px-3 py-2">{t("TVA %")}</th>
            <th className="w-32 px-3 py-2 text-right">{t("Total HT")}</th>
            <th className="w-10" />
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {lines.map((l) => (
            <tr key={l.key}>
              <td className="px-3 py-2">
                <Input value={l.description} onChange={(e) => updateLine(l.key, { description: e.target.value })} required placeholder={t("Produit ou prestation")} />
              </td>
              <td className="px-3 py-2">
                <Input type="number" step="0.01" min="0" value={l.quantity} onChange={(e) => updateLine(l.key, { quantity: e.target.value })} required />
              </td>
              <td className="px-3 py-2">
                <Input type="number" step="0.01" value={l.unitPrice} onChange={(e) => updateLine(l.key, { unitPrice: e.target.value })} required />
              </td>
              <td className="px-3 py-2">
                <Input type="number" step="0.01" min="0" max="100" value={l.taxRate} onChange={(e) => updateLine(l.key, { taxRate: e.target.value })} required />
              </td>
              <td className="px-3 py-2 text-right tabular-nums text-slate-700">{money(round2((Number(l.quantity) || 0) * (Number(l.unitPrice) || 0)))}</td>
              <td className="px-2 py-2">
                <button
                  type="button"
                  onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                  disabled={lines.length === 1}
                  className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
                  aria-label={t("Supprimer la ligne")}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <div className="flex flex-col gap-4 border-t border-slate-100 p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Button type="button" variant="secondary" size="sm" onClick={() => setLines((ls) => [...ls, blankLine(defaultTax)])}>
          <Plus className="h-4 w-4" /> {t("Ajouter une ligne")}
        </Button>
        <ProductPicker
          onPick={(p) =>
            setLines((ls) => {
              const line = { key: lineKey++, description: p.unit ? `${p.name} (${p.unit})` : p.name, quantity: '1', unitPrice: String(Number(p.unitPrice)), taxRate: String(Number(p.taxRate)), productId: p.id };
              // Remplace la dernière ligne si elle est encore vide
              const last = ls[ls.length - 1];
              return last && !last.description.trim() && !last.unitPrice ? [...ls.slice(0, -1), line] : [...ls, line];
            })
          }
        />
      </div>
      <dl className="w-full space-y-1 text-sm sm:w-64">
        <div className="flex justify-between">
          <dt className="text-slate-500">{t("Total HT")}</dt>
          <dd className="tabular-nums">{money(totals.subtotal)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-slate-500">{t("TVA")}</dt>
          <dd className="tabular-nums">{money(totals.tax)}</dd>
        </div>
        <div className="flex justify-between border-t border-slate-200 pt-1 text-base font-semibold">
          <dt>{t("Total TTC")}</dt>
          <dd className="tabular-nums">{money(totals.total)}</dd>
        </div>
      </dl>
    </div>
  </Card>
  );
}
