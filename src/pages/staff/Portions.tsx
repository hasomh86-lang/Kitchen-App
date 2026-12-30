// Portions in the staff console: the grid a dish's portions are edited in
// (one column per portion) and the menu's shared portion levels.
import { useEffect, useMemo, useState } from 'react';
import type { Dish, L10n, PortionLevel } from '@shared/types';
import { AMOUNT_UNITS, MAX_LEVELS_PER_MENU, MAX_PORTIONS_PER_DISH, emptyL10n } from '@shared/types';
import { api } from '@/lib/api';
import { countDishes, useI18n, type StringKey } from '@/lib/i18n';
import { addPortion, addRow, cleanNumber, removePortion, type DraftPortion, type NutritionText, type PortionsDraft } from '@/lib/portions';
import { useInvalidate } from '@/lib/staff';
import { Plus } from '@/components/icons';
import { Badge, Button, Confirm, Modal, cx, useToast } from '@/components/ui';

const CUSTOM = '__custom';
const NEW = '__new';
type Which = 'ingredients' | 'sides';

// The grid's column widths, in rem: names (two languages and a unit), one cell per portion, the remove button, the gap (gap-1.5).
const NAMES_MIN = 17.5;
const CELL = 4.75;
const END = 1.75;
const GAP = 0.375;

const NUTRIENTS: { k: keyof NutritionText; label: StringKey; grams: boolean }[] = [
  { k: 'calories', label: 'menu.cals', grams: false },
  { k: 'protein', label: 'menu.protein', grams: true },
  { k: 'fat', label: 'menu.fat', grams: true },
  { k: 'carbohydrates', label: 'menu.carbs', grams: true },
  { k: 'fiber', label: 'menu.fiber', grams: true },
];

// The longest names the server takes: a level or portion name, and one line of a recipe.
const LABEL_MAX = 60;
const ITEM_MAX = 300;

/** The Arabic and English name of something, side by side. */
function NamePair({ value, onChange, onEnter, autoFocus, sample, max = LABEL_MAX }: {
  value: L10n; onChange: (v: L10n) => void; onEnter?: () => void; autoFocus?: boolean; sample?: L10n; max?: number;
}) {
  const enter = (e: React.KeyboardEvent) => { if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); } };
  return (
    <>
      <input dir="rtl" value={value.ar} onChange={(e) => onChange({ ...value, ar: e.target.value })} onKeyDown={enter} autoFocus={autoFocus}
        maxLength={max} placeholder={sample?.ar ?? 'عربي'} className="input cell min-w-0 flex-1" />
      <input dir="ltr" value={value.en} onChange={(e) => onChange({ ...value, en: e.target.value })} onKeyDown={enter}
        maxLength={max} placeholder={sample?.en ?? 'English'} className="input cell min-w-0 flex-1" />
    </>
  );
}

/* ------------------------------------------------------------------------- */
/*  A dish's portions                                                          */
/* ------------------------------------------------------------------------- */
export function PortionsEditor({ draft, update, onLastRemoved, levels, menuId }: {
  draft: PortionsDraft;
  update: (change: (d: PortionsDraft) => PortionsDraft) => void;
  /** The only portion left was removed: the dish goes back to one set of figures, taken from it. */
  onLastRemoved: (key: string) => void;
  levels: PortionLevel[];
  menuId: string;
}) {
  const { t, l } = useI18n();
  const toast = useToast();
  const invalidate = useInvalidate();
  const [made, setMade] = useState<PortionLevel[]>([]); // created here, before the catalog has reloaded
  const [naming, setNaming] = useState<{ key: string; label: L10n } | null>(null);
  const [busy, setBusy] = useState(false);

  const all = useMemo(() => [...levels, ...made.filter((m) => !levels.some((x) => x.id === m.id))], [levels, made]);
  const taken = new Set(draft.portions.filter((p) => !p.custom && p.levelId).map((p) => p.levelId as string));
  const titleOf = (p: DraftPortion, i: number) => {
    const label = p.custom ? p.label : all.find((x) => x.id === p.levelId)?.label;
    return l(label) || `${t('portion.one')} ${i + 1}`;
  };

  const setPortion = (key: string, patch: Partial<DraftPortion>) =>
    update((d) => ({ ...d, portions: d.portions.map((p) => (p.key === key ? { ...p, ...patch } : p)) }));
  const setFigure = (key: string, k: keyof NutritionText, v: string) =>
    update((d) => ({ ...d, portions: d.portions.map((p) => (p.key === key ? { ...p, nutrition: { ...p.nutrition, [k]: cleanNumber(v) } } : p)) }));
  const setRow = (which: Which, rowKey: string, patch: Partial<PortionsDraft[Which][number]>) =>
    update((d) => ({ ...d, [which]: d[which].map((r) => (r.key === rowKey ? { ...r, ...patch } : r)) }));
  const setAmount = (which: Which, rowKey: string, portionKey: string, v: string) =>
    update((d) => ({ ...d, [which]: d[which].map((r) => (r.key === rowKey ? { ...r, amounts: { ...r.amounts, [portionKey]: cleanNumber(v) } } : r)) }));
  const dropRow = (which: Which, rowKey: string) => update((d) => ({ ...d, [which]: d[which].filter((r) => r.key !== rowKey) }));
  const dropPortion = (key: string) => {
    if (naming?.key === key) setNaming(null);
    if (draft.portions.length === 1) onLastRemoved(key);
    else update((d) => removePortion(d, key));
  };

  const chooseLevel = (p: DraftPortion, v: string) => {
    if (v === NEW) return setNaming({ key: p.key, label: emptyL10n() });
    if (naming?.key === p.key) setNaming(null);
    setPortion(p.key, v === CUSTOM ? { custom: true } : { custom: false, levelId: v });
  };
  const createLevel = async () => {
    if (!naming) return;
    const label = { en: naming.label.en.trim(), ar: naming.label.ar.trim() };
    if (!label.en && !label.ar) return;
    setBusy(true);
    try {
      const { level } = await api.post<{ level: PortionLevel }>(`/api/catalog/menus/${menuId}/levels`, { label });
      setMade((m) => [...m, level]);
      setPortion(naming.key, { custom: false, levelId: level.id });
      setNaming(null);
      invalidate('catalog');
    } catch (e: any) { toast.push(e.message, 'err'); } finally { setBusy(false); }
  };

  // Names take whatever room is left; past their minimum the grid scrolls sideways instead of squeezing them.
  const count = draft.portions.length;
  const cols = { gridTemplateColumns: `minmax(${NAMES_MIN}rem, 1fr) repeat(${count}, ${CELL}rem) ${END}rem` };
  const gridMin = { minWidth: `${NAMES_MIN + count * CELL + END + (count + 1) * GAP}rem` };
  const head = 'text-xs font-medium tracking-wide text-fg-2';

  const itemRows = (which: Which, title: string) => (
    <>
      <div className="mt-4 mb-1.5 flex items-center justify-between">
        <span className={head}>{title}</span>
        <button type="button" onClick={() => update((d) => addRow(d, which))} className="text-xs text-accent">+ {t('common.add')}</button>
      </div>
      <div className="space-y-1.5">
        {draft[which].map((r) => (
          <div key={r.key} className="grid items-center gap-1.5" style={cols}>
            <div className="flex min-w-0 gap-1.5">
              <NamePair value={r.name} onChange={(name) => setRow(which, r.key, { name })} max={ITEM_MAX} />
              <div className="w-[4.5rem] shrink-0">
                <select aria-label={t('portion.unit')} value={r.unit} onChange={(e) => setRow(which, r.key, { unit: e.target.value as typeof r.unit })} className="input cell">
                  {AMOUNT_UNITS.map((u) => <option key={u.id} value={u.id}>{l(u.label)}</option>)}
                </select>
              </div>
            </div>
            {draft.portions.map((p, i) => (
              <input key={p.key} dir="ltr" inputMode="decimal" value={r.amounts[p.key] ?? ''} onChange={(e) => setAmount(which, r.key, p.key, e.target.value)}
                aria-label={`${l(r.name)} — ${titleOf(p, i)}`} className="input cell text-center" />
            ))}
            <button type="button" onClick={() => dropRow(which, r.key)} aria-label={t('common.remove')} className="rounded-lg text-fg-3 hover:text-rose-600">✕</button>
          </div>
        ))}
      </div>
    </>
  );

  return (
    <div className="rounded-xl border border-line p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className={head}>{t('portion.title')}</span>
        {draft.portions.length < MAX_PORTIONS_PER_DISH && (
          <button type="button" onClick={() => update(addPortion)} className="text-xs text-accent">+ {t('portion.add')}</button>
        )}
      </div>

      {/* Which portions the dish comes in */}
      <div className="space-y-1.5">
        {draft.portions.map((p, i) => (
          <div key={p.key}>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-bg-3 text-[11px] font-medium text-fg-2">{i + 1}</span>
              <div className="w-56 max-w-full">
                <select aria-label={`${t('portion.one')} ${i + 1}`} value={p.custom ? CUSTOM : p.levelId ?? ''} onChange={(e) => chooseLevel(p, e.target.value)} className="input cell">
                  <option value="" disabled>{t('portion.chooseLevel')}</option>
                  {all.filter((x) => x.id === p.levelId || !taken.has(x.id)).map((x) => <option key={x.id} value={x.id}>{l(x.label)}</option>)}
                  <option value={CUSTOM}>{t('portion.custom')}</option>
                  {all.length < MAX_LEVELS_PER_MENU && <option value={NEW}>+ {t('portion.newLevel')}</option>}
                </select>
              </div>
              {p.custom && <div className="flex min-w-[14rem] flex-1 gap-1.5"><NamePair value={p.label} onChange={(label) => setPortion(p.key, { label })} /></div>}
              <button type="button" onClick={() => dropPortion(p.key)} title={t('portion.remove')} aria-label={t('portion.remove')} className="ms-auto rounded-lg px-2 py-1 text-fg-3 hover:text-rose-600">✕</button>
            </div>
            {naming?.key === p.key && (
              <div className="mt-1.5 ms-[1.875rem] flex flex-wrap items-center gap-1.5 rounded-lg bg-bg-3 p-2">
                <div className="flex min-w-[14rem] flex-1 gap-1.5">
                  <NamePair value={naming.label} onChange={(label) => setNaming({ key: p.key, label })} onEnter={createLevel} autoFocus sample={{ ar: '350 سعرة', en: '350 kcal' }} />
                </div>
                <Button type="button" size="sm" onClick={createLevel} loading={busy} disabled={!naming.label.en.trim() && !naming.label.ar.trim()}>{t('common.add')}</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setNaming(null)}>{t('common.cancel')}</Button>
              </div>
            )}
          </div>
        ))}
      </div>

      {/* One column per portion */}
      <div className="mt-4 overflow-x-auto pb-1">
        <div style={gridMin}>
          <div className="grid items-end gap-1.5" style={cols}>
            <span className={head}>{t('menu.composition')}</span>
            {draft.portions.map((p, i) => (
              <span key={p.key} title={titleOf(p, i)} className={cx('truncate text-center text-[11px] font-medium', p.custom || p.levelId ? 'text-fg' : 'text-fg-3')}>{titleOf(p, i)}</span>
            ))}
            <span />
          </div>
          <div className="mt-1.5 space-y-1.5">
            {NUTRIENTS.map((n) => (
              <div key={n.k} className="grid items-center gap-1.5" style={cols}>
                <span className="text-xs text-fg-2">{t(n.label)}{n.grams && <span className="text-fg-3"> ({t('menu.g')})</span>}</span>
                {draft.portions.map((p, i) => (
                  <input key={p.key} dir="ltr" inputMode="decimal" placeholder="0" value={p.nutrition[n.k]} onChange={(e) => setFigure(p.key, n.k, e.target.value)}
                    aria-label={`${t(n.label)} — ${titleOf(p, i)}`} className="input cell text-center" />
                ))}
                <span />
              </div>
            ))}
          </div>
          {itemRows('ingredients', t('menu.ingredients'))}
          {itemRows('sides', t('menu.sides'))}
        </div>
      </div>
      <p className="mt-3 text-[11px] leading-relaxed text-fg-3">{t('portion.amountHint')}</p>
    </div>
  );
}

/* ------------------------------------------------------------------------- */
/*  The menu's portion levels                                                  */
/* ------------------------------------------------------------------------- */
export function LevelsManager({ open, onClose, menuId, levels, dishes }: {
  open: boolean; onClose: () => void; menuId: string; levels: PortionLevel[]; dishes: Dish[];
}) {
  const { t } = useI18n();
  const toast = useToast();
  const invalidate = useInvalidate();
  const [order, setOrder] = useState(levels);
  useEffect(() => setOrder(levels), [levels]);
  const [fresh, setFresh] = useState<L10n>(emptyL10n());
  const [adding, setAdding] = useState(false);
  const [del, setDel] = useState<PortionLevel | null>(null);

  const used = useMemo(() => {
    const n = new Map<string, number>();
    for (const d of dishes) for (const p of d.portions) if (p.levelId) n.set(p.levelId, (n.get(p.levelId) ?? 0) + 1);
    return n;
  }, [dishes]);

  const move = async (i: number, by: -1 | 1) => {
    const next = [...order];
    const [moved] = next.splice(i, 1);
    next.splice(i + by, 0, moved);
    setOrder(next);
    try { await api.post(`/api/catalog/menus/${menuId}/levels/reorder`, { ids: next.map((x) => x.id) }); invalidate('catalog'); }
    catch (e: any) { toast.push(e.message, 'err'); setOrder(levels); }
  };
  const add = async () => {
    const label = { en: fresh.en.trim(), ar: fresh.ar.trim() };
    if (!label.en && !label.ar) return;
    const sent = fresh;
    setAdding(true);
    try {
      await api.post(`/api/catalog/menus/${menuId}/levels`, { label });
      setFresh((now) => (now === sent ? emptyL10n() : now)); // keep whatever was typed while it was saving
      invalidate('catalog');
    } catch (e: any) { toast.push(e.message, 'err'); } finally { setAdding(false); }
  };
  const remove = async () => {
    try { await api.del(`/api/catalog/levels/${del!.id}`); invalidate('catalog'); }
    catch (e: any) { toast.push(e.message, 'err'); }
  };

  return (
    <Modal open={open} onClose={onClose} title={t('portion.levels')} footer={<Button variant="ghost" onClick={onClose}>{t('common.close')}</Button>}>
      <p className="mb-4 text-[13px] leading-relaxed text-fg-2">{t('portion.levelsHint')}</p>
      {order.length === 0 && <div className="mb-3 rounded-xl border border-dashed border-line p-4 text-center text-xs text-fg-3">{t('portion.levelsEmpty')}</div>}
      <div className="space-y-1.5">
        {order.map((lv, i) => (
          <LevelRow key={lv.id} level={lv} used={used.get(lv.id) ?? 0} onUp={i > 0 ? () => move(i, -1) : undefined} onDown={i < order.length - 1 ? () => move(i, 1) : undefined} onDelete={() => setDel(lv)} />
        ))}
      </div>
      {order.length < MAX_LEVELS_PER_MENU && (
        <div className="mt-4 border-t border-line pt-4">
          <div className="mb-1.5 text-xs font-medium tracking-wide text-fg-2">{t('portion.levelName')}</div>
          <div className="flex items-center gap-1.5">
            <NamePair value={fresh} onChange={setFresh} onEnter={add} sample={{ ar: '350 سعرة', en: '350 kcal' }} />
            <Button type="button" size="sm" className="shrink-0" onClick={add} loading={adding} disabled={!fresh.en.trim() && !fresh.ar.trim()}><Plus size={14} />{t('common.add')}</Button>
          </div>
        </div>
      )}
      <Confirm open={!!del} onClose={() => setDel(null)} onConfirm={remove} danger title={t('portion.deleteLevel')} body={t('portion.deleteLevelBody')} />
    </Modal>
  );
}

function LevelRow({ level, used, onUp, onDown, onDelete }: { level: PortionLevel; used: number; onUp?: () => void; onDown?: () => void; onDelete: () => void }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const invalidate = useInvalidate();
  const [label, setLabel] = useState(level.label);
  const [busy, setBusy] = useState(false);
  useEffect(() => setLabel(level.label), [level.label.en, level.label.ar]);
  const next = { en: label.en.trim(), ar: label.ar.trim() };
  const dirty = (next.en !== level.label.en || next.ar !== level.label.ar) && !!(next.en || next.ar);

  const save = async () => {
    if (!dirty) return;
    setBusy(true);
    try { await api.patch(`/api/catalog/levels/${level.id}`, { label: next }); invalidate('catalog'); toast.push(t('common.saved')); }
    catch (e: any) { toast.push(e.message, 'err'); } finally { setBusy(false); }
  };
  const arrow = 'flex h-4 w-6 items-center justify-center rounded text-[9px] text-fg-3 hover:bg-bg-3 hover:text-fg disabled:opacity-25 disabled:hover:bg-transparent';

  return (
    <div className="flex items-center gap-1.5">
      <div className="flex shrink-0 flex-col">
        <button type="button" onClick={onUp} disabled={!onUp} aria-label={t('portion.moveUp')} title={t('portion.moveUp')} className={arrow}>▲</button>
        <button type="button" onClick={onDown} disabled={!onDown} aria-label={t('portion.moveDown')} title={t('portion.moveDown')} className={arrow}>▼</button>
      </div>
      <NamePair value={label} onChange={setLabel} onEnter={save} />
      {dirty
        ? <Button type="button" size="sm" className="shrink-0" onClick={save} loading={busy}>{t('common.save')}</Button>
        : <Badge className="shrink-0">{used ? countDishes(used, lang) : t('portion.unused')}</Badge>}
      <button type="button" onClick={onDelete} aria-label={t('common.delete')} title={t('common.delete')} className="shrink-0 rounded-lg px-2 py-1 text-fg-3 hover:text-rose-600">✕</button>
    </div>
  );
}
