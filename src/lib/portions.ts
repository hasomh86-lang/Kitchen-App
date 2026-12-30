// Portions on the client: what a guest sees for a chosen level, and the editing
// grid the admin fills in (one row per ingredient, one column per portion).
// Pure functions only — no React, so they are covered by `npm test`.
import type { AmountUnit, Dish, L10n, Nutrition, Portion, PortionItem, PublicMenuBundle } from '@shared/types';
import { emptyL10n, emptyNutrition, portionItemText } from '@shared/types';

/* ------------------------------------------------------------------------- */
/*  "Chicken breast: 150g"  →  { name, amount, unit }                          */
/* ------------------------------------------------------------------------- */
const AMOUNT = /^(.*?):\s*([\d.,]+)\s*(kg|gm|gr|g|ml|كجم|كغ|غرام|جم|غ|مل)?\s*$/i;
const UNIT: Record<string, { unit: AmountUnit; times: number }> = {
  g: { unit: 'g', times: 1 }, gm: { unit: 'g', times: 1 }, gr: { unit: 'g', times: 1 }, غ: { unit: 'g', times: 1 }, جم: { unit: 'g', times: 1 }, غرام: { unit: 'g', times: 1 },
  kg: { unit: 'g', times: 1000 }, كجم: { unit: 'g', times: 1000 }, كغ: { unit: 'g', times: 1000 },
  ml: { unit: 'ml', times: 1 }, مل: { unit: 'ml', times: 1 },
};

const EASTERN = '٠١٢٣٤٥٦٧٨٩';
const PERSIAN = '۰۱۲۳۴۵۶۷۸۹';
/** ٣٥٠ → 350 and ٫ → "." — one character for one, so positions in the text stay where they were. */
const latinDigits = (s: string) => s
  .replace(/[٠-٩]/g, (d) => String(EASTERN.indexOf(d)))
  .replace(/[۰-۹]/g, (d) => String(PERSIAN.indexOf(d)))
  .replace(/٫/g, '.');

function parseSide(text: string): { name: string; amount: number | null; unit: AmountUnit } {
  const s = text.trim();
  const m = AMOUNT.exec(latinDigits(s));
  if (!m) return { name: s, amount: null, unit: 'g' };
  // "1,200" is a thousand and two hundred; "1,5" is one and a half.
  const digits = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(m[2]) ? m[2].replace(/,/g, '') : m[2].replace(',', '.');
  const n = Number(digits);
  if (!Number.isFinite(n)) return { name: s, amount: null, unit: 'g' };
  const u = m[3] ? UNIT[m[3].toLowerCase()] : undefined;
  // The name is cut from the text as it was written: a digit in the name itself ("أوميغا ٣") stays as typed.
  return { name: s.slice(0, m[1].length).trim(), amount: Math.round(n * (u?.times ?? 1) * 100) / 100, unit: u?.unit ?? 'pc' };
}

/** Reads an ingredient line written the old way, in either language. */
export function parseItemText(v: L10n): PortionItem {
  const en = parseSide(v.en ?? '');
  const ar = parseSide(v.ar ?? '');
  const src = en.amount !== null ? en : ar;
  return { name: { en: en.name, ar: ar.name }, amount: src.amount, unit: src.unit };
}

/* ------------------------------------------------------------------------- */
/*  What a guest sees                                                          */
/* ------------------------------------------------------------------------- */

/**
 * A menu kept on a tablet from before portions existed has neither levels nor
 * portions. The server answers "not modified" until the menu next changes, so
 * that copy can stay in use for a long time: fill the gaps in instead of failing.
 */
export function normalizeBundle(b: PublicMenuBundle): PublicMenuBundle {
  return { ...b, levels: b.levels ?? [], dishes: (b.dishes ?? []).map((d) => (d.portions ? d : { ...d, portions: [] })) };
}

/** A dish as it is shown on the menu: `shown` is the portion its figures come from (null: the dish has none). */
export interface MenuDish extends Dish { shown: Portion | null }

export function showPortion(d: Dish, p: Portion | null): MenuDish {
  if (!p) return { ...d, shown: null };
  return { ...d, nutrition: p.nutrition, ingredients: p.ingredients.map(portionItemText), sideDishes: p.sideDishes.map(portionItemText), shown: p };
}

/**
 * The menu for a guest who picked a level: dishes that are offered in portions but
 * not at this level drop out; dishes that have no portions at all are always there.
 * With no level picked, every dish leads with its first portion.
 */
export function dishesForLevel(dishes: Dish[], levelId: string | null): MenuDish[] {
  const out: MenuDish[] = [];
  for (const d of dishes) {
    if (!d.portions.length) { out.push(showPortion(d, null)); continue; }
    const p = levelId ? d.portions.find((x) => x.levelId === levelId) : d.portions[0];
    if (p) out.push(showPortion(d, p));
  }
  return out;
}

/**
 * Nutrition filters ("under 400 kcal"). When the guest has not picked a level, a dish
 * qualifies if any of its portions does, and it is then shown with that portion.
 */
export function matchPortion(d: MenuDish, levelPicked: boolean, ok: (n: Nutrition) => boolean): MenuDish | null {
  if (levelPicked || !d.portions.length) return ok(d.nutrition) ? d : null;
  if (ok(d.nutrition)) return d;
  const p = d.portions.find((x) => ok(x.nutrition));
  return p ? showPortion(d, p) : null;
}

/** "350" for one figure, "350–500" when the dish's portions differ. */
export function kcalRange(d: Pick<Dish, 'nutrition' | 'portions'>, single: boolean): string {
  const one = String(Math.round(d.nutrition.calories));
  if (single || d.portions.length < 2) return one;
  const all = d.portions.map((p) => Math.round(p.nutrition.calories));
  const lo = Math.min(...all), hi = Math.max(...all);
  return lo === hi ? String(lo) : `${lo}–${hi}`;
}

/* ------------------------------------------------------------------------- */
/*  The editing grid                                                           */
/* ------------------------------------------------------------------------- */

/**
 * A number as it is typed into a cell. An Arabic keyboard gives ٣٥٠ and ٫ (or a
 * comma) for the decimal point; all of them end up as plain "350" / "12.5".
 */
export function cleanNumber(typed: string): string {
  const latin = latinDigits(typed)
    .replace(/[،,]/g, '.')
    .replace(/[^\d.]/g, '');
  const [whole, ...rest] = latin.split('.');
  return rest.length ? `${whole}.${rest.join('')}` : whole;
}

const NUTRIENTS = ['calories', 'protein', 'fat', 'carbohydrates', 'fiber'] as const satisfies readonly (keyof Nutrition)[];
export type NutritionText = Record<keyof Nutrition, string>;

const typed = (n: Nutrition): NutritionText =>
  Object.fromEntries(NUTRIENTS.map((k) => [k, n[k] ? String(n[k]) : ''])) as NutritionText;
const figure = (s: string) => { const n = Number(s); return Number.isFinite(n) && n > 0 ? n : 0; };
const figures = (n: NutritionText): Nutrition =>
  Object.fromEntries(NUTRIENTS.map((k) => [k, figure(n[k])])) as unknown as Nutrition;

export interface DraftPortion {
  key: string;             // stable while editing
  id: string | null;       // the saved portion's id, if it has one
  levelId: string | null;
  custom: boolean;         // named on this dish only, instead of using a menu level
  label: L10n;
  nutrition: NutritionText; // as typed; an empty cell is 0
}

/** One ingredient across all portions. Per portion: '' = on the plate, quantity not shown; '0' = not in this portion. */
export interface DraftRow {
  key: string;
  name: L10n;
  unit: AmountUnit;
  amounts: Record<string, string>;
}

export interface PortionsDraft { portions: DraftPortion[]; ingredients: DraftRow[]; sides: DraftRow[] }

let seq = 0;
const newKey = (prefix: string) => `${prefix}${++seq}`;

function rowsOf(portions: { key: string; items: PortionItem[] }[]): DraftRow[] {
  const rows: DraftRow[] = [];
  const unitKnown = new Set<DraftRow>(); // rows whose unit comes from a real quantity
  for (const p of portions) {
    const used = new Set<DraftRow>();
    for (const it of p.items) {
      let row = rows.find((r) => !used.has(r) && r.name.en === it.name.en && r.name.ar === it.name.ar
        && (it.amount === null || !unitKnown.has(r) || r.unit === it.unit));
      if (!row) { row = { key: newKey('r'), name: it.name, unit: it.unit, amounts: {} }; rows.push(row); }
      if (it.amount !== null) { row.unit = it.unit; unitKnown.add(row); }
      used.add(row);
      row.amounts[p.key] = it.amount === null ? '' : String(it.amount);
    }
  }
  for (const r of rows) for (const p of portions) if (!(p.key in r.amounts)) r.amounts[p.key] = '0';
  return rows;
}

export function toDraft(portions: Portion[]): PortionsDraft {
  const cols = portions.map((p): DraftPortion => ({ key: newKey('p'), id: p.id, levelId: p.levelId, custom: !p.levelId, label: p.label, nutrition: typed(p.nutrition) }));
  return {
    portions: cols,
    ingredients: rowsOf(portions.map((p, i) => ({ key: cols[i].key, items: p.ingredients }))),
    sides: rowsOf(portions.map((p, i) => ({ key: cols[i].key, items: p.sideDishes }))),
  };
}

/** Turns a dish that has one set of figures into a dish with one portion, ready for more. */
export function splitIntoPortions(base: Pick<Dish, 'nutrition' | 'ingredients' | 'sideDishes'>): PortionsDraft {
  const key = newKey('p');
  const rows = (items: L10n[]) => rowsOf([{ key, items: items.map(parseItemText).filter((x) => x.name.en || x.name.ar) }]);
  return {
    portions: [{ key, id: null, levelId: null, custom: false, label: emptyL10n(), nutrition: typed(base.nutrition) }],
    ingredients: rows(base.ingredients),
    sides: rows(base.sideDishes),
  };
}

export function addPortion(d: PortionsDraft): PortionsDraft {
  const key = newKey('p');
  const widen = (rows: DraftRow[]) => rows.map((r) => ({ ...r, amounts: { ...r.amounts, [key]: '' } }));
  return {
    portions: [...d.portions, { key, id: null, levelId: null, custom: false, label: emptyL10n(), nutrition: typed(emptyNutrition()) }],
    ingredients: widen(d.ingredients),
    sides: widen(d.sides),
  };
}

export function removePortion(d: PortionsDraft, key: string): PortionsDraft {
  const narrow = (rows: DraftRow[]) => rows.map((r) => { const { [key]: _gone, ...amounts } = r.amounts; return { ...r, amounts }; });
  return { portions: d.portions.filter((p) => p.key !== key), ingredients: narrow(d.ingredients), sides: narrow(d.sides) };
}

export function addRow(d: PortionsDraft, which: 'ingredients' | 'sides'): PortionsDraft {
  const row: DraftRow = { key: newKey('r'), name: emptyL10n(), unit: 'g', amounts: Object.fromEntries(d.portions.map((p) => [p.key, ''])) };
  return { ...d, [which]: [...d[which], row] };
}

const blank = (s: string | undefined) => s === undefined || s.trim() === '';
const isZero = (s: string | undefined) => !blank(s) && Number(s) === 0;

function itemsOf(rows: DraftRow[], key: string): PortionItem[] {
  return rows
    .filter((r) => (r.name.en.trim() || r.name.ar.trim()) && !isZero(r.amounts[key]))
    .map((r) => {
      const n = Number(r.amounts[key]);
      return { name: { en: r.name.en.trim(), ar: r.name.ar.trim() }, unit: r.unit, amount: blank(r.amounts[key]) || !Number.isFinite(n) ? null : n };
    });
}

/** The portions as the API takes them. */
export function fromDraft(d: PortionsDraft) {
  return d.portions.map((p) => ({
    ...(p.id ? { id: p.id } : {}),
    levelId: p.custom ? null : p.levelId,
    label: p.custom ? { en: p.label.en.trim(), ar: p.label.ar.trim() } : emptyL10n(),
    nutrition: figures(p.nutrition),
    ingredients: itemsOf(d.ingredients, p.key),
    sideDishes: itemsOf(d.sides, p.key),
  }));
}

/** A portion still needs a level or a name of its own before it can be saved. */
export const unnamedPortion = (d: PortionsDraft) => d.portions.find((p) => (p.custom ? !p.label.en.trim() && !p.label.ar.trim() : !p.levelId));

/** Back to a dish with a single set of figures: it keeps those of the given portion. */
export function mergeBack(d: PortionsDraft, key: string): Pick<Dish, 'nutrition' | 'ingredients' | 'sideDishes'> {
  const p = d.portions.find((x) => x.key === key) ?? d.portions[0];
  return {
    nutrition: p ? figures(p.nutrition) : emptyNutrition(),
    ingredients: p ? itemsOf(d.ingredients, p.key).map(portionItemText) : [],
    sideDishes: p ? itemsOf(d.sides, p.key).map(portionItemText) : [],
  };
}
