import { z } from 'zod';
import type { CustomEntity, CustomField, Prisma } from '@prisma/client';
import { prisma } from './prisma.js';
import { HttpError } from './http.js';
import type { Change } from './audit.js';

type Value = string | number | boolean;
type Values = Record<string, Value>;

/** Valeurs reçues : { idDuChamp: valeur } ; null ou "" efface. */
export const customSchema = z.record(z.string(), z.union([z.string().trim().max(2000), z.number(), z.boolean(), z.null()])).optional();

function check(f: CustomField, v: Value): Value {
  const bad = (msg: string) => new HttpError(400, `${f.label} : ${msg}`);
  switch (f.type) {
    case 'NUMBER': {
      const n = typeof v === 'string' ? Number(v.replace(/\s/g, '').replace(',', '.')) : v;
      if (typeof n !== 'number' || !Number.isFinite(n)) throw bad('nombre attendu');
      return n;
    }
    case 'CHECKBOX':
      if (typeof v === 'boolean') return v;
      if (v === 'true' || v === 'false') return v === 'true';
      throw bad('oui ou non attendu');
    case 'DATE': {
      const s = String(v);
      const d = new Date(`${s}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw bad('date attendue (AAAA-MM-JJ)');
      return s;
    }
    case 'SELECT':
      if (!f.options.includes(String(v))) throw bad('choix inconnu');
      return String(v);
    default:
      return String(v);
  }
}

/** Fusionne les valeurs reçues avec celles de la fiche, après contrôle du type. */
export async function mergeCustom(entity: CustomEntity, current: Prisma.JsonValue | undefined, patch: z.infer<typeof customSchema>) {
  const before = (current && typeof current === 'object' && !Array.isArray(current) ? current : {}) as Values;
  if (!patch || !Object.keys(patch).length) return { data: undefined, changes: [] as Change[] };
  const fields = new Map((await prisma.customField.findMany({ where: { entity } })).map((f) => [f.id, f]));
  const next: Values = { ...before };
  const changes: Change[] = [];
  for (const [id, raw] of Object.entries(patch)) {
    const f = fields.get(id);
    if (!f) throw new HttpError(400, 'Champ personnalisé inconnu');
    if (raw === null || raw === '') delete next[id];
    else next[id] = check(f, raw);
    if (before[id] !== next[id]) changes.push({ field: 'custom', label: f.label, from: before[id] ?? null, to: next[id] ?? null });
  }
  return { data: next as Prisma.InputJsonObject, changes };
}

/** Colonnes supplémentaires des exports CSV. */
export async function customColumns(entity: CustomEntity) {
  const fields = await prisma.customField.findMany({ where: { entity }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] });
  return {
    headers: fields.map((f) => f.label),
    cells: (custom: Prisma.JsonValue) => {
      const v = (custom ?? {}) as Values;
      return fields.map((f) => (typeof v[f.id] === 'boolean' ? (v[f.id] ? 'Oui' : 'Non') : (v[f.id] as string | number | undefined)));
    },
  };
}
