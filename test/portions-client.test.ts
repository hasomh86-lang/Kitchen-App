import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Dish, Portion, PortionItem } from '../shared/types';
import { portionAmountText, portionItemText } from '../shared/types';
import {
  addPortion, addRow, cleanNumber, dishesForLevel, fromDraft, kcalRange, matchPortion, mergeBack, normalizeBundle, parseItemText, removePortion, splitIntoPortions, toDraft, unnamedPortion,
} from '../src/lib/portions';

const item = (en: string, ar: string, amount: number | null, unit: PortionItem['unit'] = 'g'): PortionItem => ({ name: { en, ar }, amount, unit });
const kcal = (calories: number) => ({ calories, protein: 30, fat: 10, carbohydrates: 20, fiber: 4 });
const portion = (id: string, levelId: string | null, calories: number, ingredients: PortionItem[] = [], sideDishes: PortionItem[] = []): Portion => ({
  id, levelId, label: levelId ? { en: '', ar: '' } : { en: 'Family tray', ar: 'صينية عائلية' }, nutrition: kcal(calories), ingredients, sideDishes, sortOrder: 0,
});
const dish = (id: string, portions: Portion[], calories = 0): Dish => ({
  id, menuId: 'mn', categoryId: 'ct', name: { en: id, ar: id }, description: { en: '', ar: '' }, extraInfo: { en: '', ar: '' }, image: null, angleImages: [],
  ingredients: [], sideDishes: [], nutrition: portions[0]?.nutrition ?? kcal(calories), portions, suitableFor: [], coreComponents: [], tags: [],
  recommendedDishIds: [], isHidden: false, isFeatured: false, sortOrder: 0, updatedAt: '',
});

describe('reading ingredient lines written the old way', () => {
  const cases: [string, string, PortionItem][] = [
    ['Chicken breast: 150g', 'صدر دجاج: 150غ', item('Chicken breast', 'صدر دجاج', 150)],
    ['Olive oil: 10 ml', 'زيت زيتون: 10 مل', item('Olive oil', 'زيت زيتون', 10, 'ml')],
    ['Eggs: 2', 'بيض: 2', item('Eggs', 'بيض', 2, 'pc')],
    ['Rice: 1.5kg', '', item('Rice', '', 1500)],
    ['Beef: 1,200g', '', item('Beef', '', 1200)],
    ['Saffron: 0,5g', '', item('Saffron', '', 0.5)],
    ['', 'ملح: 3جم', item('', 'ملح', 3)],
    ['Sea salt', 'ملح بحري', item('Sea salt', 'ملح بحري', null)],
    ['Ratio 2:1 dressing', '', item('Ratio 2:1 dressing', '', null)],
    ['', 'صدر دجاج: ١٥٠غ', item('', 'صدر دجاج', 150)],
    ['', 'زعفران: ٠٫٥ غ', item('', 'زعفران', 0.5)],
    ['', 'أوميغا ٣: ٢', item('', 'أوميغا ٣', 2, 'pc')],
  ];
  for (const [en, ar, want] of cases) {
    test(`${en || ar}`, () => assert.deepEqual(parseItemText({ en, ar }), want));
  }

  test('and writing them back gives the same line', () => {
    for (const line of [{ en: 'Chicken breast: 150g', ar: 'صدر دجاج: 150غ' }, { en: 'Eggs: 2', ar: 'بيض: 2' }, { en: 'Sea salt', ar: 'ملح بحري' }, { en: 'Olive oil: 10ml', ar: 'زيت زيتون: 10مل' }]) {
      assert.deepEqual(portionItemText(parseItemText(line)), line);
    }
  });

  test('a guest reads the same amount from a portion as from the old line', () => {
    assert.equal(portionAmountText(item('Salmon', 'سلمون', 160), 'ar'), '160غ');
    assert.equal(portionAmountText(item('Milk', 'حليب', 150, 'ml'), 'en'), '150ml');
    assert.equal(portionAmountText(item('Eggs', 'بيض', 4, 'pc'), 'ar'), '4');
    assert.equal(portionAmountText(item('Saffron', 'زعفران', 0.5), 'en'), '0.5g');
    assert.equal(portionAmountText(item('Lemon', 'ليمون', null), 'ar'), '');
    for (const it of [item('Salmon', 'سلمون', 160), item('Milk', 'حليب', 150, 'ml'), item('Eggs', 'بيض', 4, 'pc'), item('Lemon', 'ليمون', null)]) {
      for (const lang of ['en', 'ar'] as const) {
        const amount = portionAmountText(it, lang);
        assert.equal(portionItemText(it)[lang], amount ? `${it.name[lang]}: ${amount}` : it.name[lang]);
      }
    }
  });
});

describe('numbers typed into a cell', () => {
  const cases: [string, string][] = [
    ['350', '350'], ['٣٥٠', '350'], ['۳۵۰', '350'], ['١٢٫٥', '12.5'], ['12,5', '12.5'], ['12.5', '12.5'],
    ['1.2.3', '1.23'], ['.5', '.5'], ['12g', '12'], ['-4', '4'], ['abc', ''], ['', ''],
  ];
  for (const [typed, want] of cases) test(`"${typed}" → "${want}"`, () => assert.equal(cleanNumber(typed), want));
});

describe('the editing grid', () => {
  const p350 = portion('pt_a', 'lv_350', 350, [item('Chicken breast', 'صدر دجاج', 120), item('Sea salt', 'ملح بحري', null)]);
  const p500 = portion('pt_b', 'lv_500', 500, [item('Chicken breast', 'صدر دجاج', 180), item('Sea salt', 'ملح بحري', null), item('Olive oil', 'زيت زيتون', 10, 'ml')], [item('Brown rice', 'رز بني', 80)]);

  test('lays each ingredient out once, with a quantity per portion', () => {
    const d = toDraft([p350, p500]);
    const [a, b] = d.portions.map((p) => p.key);
    assert.deepEqual(d.ingredients.map((r) => [r.name.en, r.unit, r.amounts[a], r.amounts[b]]), [
      ['Chicken breast', 'g', '120', '180'],
      ['Sea salt', 'g', '', ''],
      ['Olive oil', 'ml', '0', '10'], // not in the 350 portion
    ]);
    assert.deepEqual(d.sides.map((r) => [r.name.en, r.amounts[a], r.amounts[b]]), [['Brown rice', '0', '80']]);
  });

  test('saves back exactly what it was given', () => {
    const saved = fromDraft(toDraft([p350, p500]));
    assert.deepEqual(saved.map((p) => p.id), ['pt_a', 'pt_b']);
    assert.deepEqual(saved.map((p) => p.nutrition), [p350.nutrition, p500.nutrition]);
    assert.deepEqual(saved[0].ingredients, p350.ingredients);
    assert.deepEqual(saved[1].ingredients, p500.ingredients);
    assert.deepEqual(saved[0].sideDishes, []);
    assert.deepEqual(saved[1].sideDishes, p500.sideDishes);
  });

  test('keeps the same ingredient in one row when only one portion gives a quantity', () => {
    const d = toDraft([portion('a', 'l1', 300, [item('Olive oil', 'زيت', null)]), portion('b', 'l2', 500, [item('Olive oil', 'زيت', 10, 'ml')])]);
    assert.equal(d.ingredients.length, 1);
    assert.equal(d.ingredients[0].unit, 'ml');
  });

  test('a new portion starts with every ingredient on the plate and no quantities', () => {
    const d = addPortion(toDraft([p350]));
    const added = d.portions[1];
    assert.equal(added.id, null);
    assert.ok(d.ingredients.every((r) => r.amounts[added.key] === ''));
    assert.equal(unnamedPortion(d)?.key, added.key, 'and has to be named before saving');

    d.portions[1] = { ...added, levelId: 'lv_500' };
    assert.equal(unnamedPortion(d), undefined);
    const saved = fromDraft(d);
    assert.equal(saved[1].id, undefined);
    assert.deepEqual(saved[1].ingredients.map((i) => [i.name.en, i.amount]), [['Chicken breast', null], ['Sea salt', null]]);
  });

  test('figures are saved as typed, and an empty or unreadable cell is zero', () => {
    const d = toDraft([portion('pt_z', 'lv_350', 0)]);
    assert.equal(d.portions[0].nutrition.calories, '', 'zero shows as an empty cell');
    d.portions[0] = { ...d.portions[0], nutrition: { calories: '412.5', protein: '.5', fat: '', carbohydrates: '.', fiber: '7' } };
    assert.deepEqual(fromDraft(d)[0].nutrition, { calories: 412.5, protein: 0.5, fat: 0, carbohydrates: 0, fiber: 7 });
  });

  test('rows without a name and zero quantities are not saved', () => {
    let d = addRow(toDraft([p350]), 'ingredients');
    const key = d.portions[0].key;
    d = { ...d, ingredients: d.ingredients.map((r) => (r.name.en === 'Sea salt' ? { ...r, amounts: { [key]: '0' } } : r)) };
    assert.deepEqual(fromDraft(d)[0].ingredients.map((i) => i.name.en), ['Chicken breast']);
  });

  test('a custom portion is saved under its own name, never a level', () => {
    const d = toDraft([portion('pt_c', null, 1800)]);
    assert.equal(d.portions[0].custom, true);
    const saved = fromDraft({ ...d, portions: [{ ...d.portions[0], levelId: 'lv_stale', label: { en: ' Family tray ', ar: 'صينية عائلية' } }] });
    assert.equal(saved[0].levelId, null);
    assert.deepEqual(saved[0].label, { en: 'Family tray', ar: 'صينية عائلية' });
  });

  test('splitting a dish and merging it back loses nothing', () => {
    const base = { nutrition: kcal(640), ingredients: [{ en: 'Chicken breast: 150g', ar: 'صدر دجاج: 150غ' }, { en: 'Sea salt', ar: 'ملح بحري' }], sideDishes: [{ en: 'Eggs: 2', ar: 'بيض: 2' }] };
    const d = splitIntoPortions(base);
    assert.equal(d.portions.length, 1);
    assert.equal(d.portions[0].nutrition.calories, '640');
    assert.deepEqual(d.ingredients.map((r) => [r.name.en, r.unit, r.amounts[d.portions[0].key]]), [['Chicken breast', 'g', '150'], ['Sea salt', 'g', '']]);
    assert.deepEqual(mergeBack(d, d.portions[0].key), base);
  });

  test('removing a portion removes its column only', () => {
    const d = toDraft([p350, p500]);
    const left = removePortion(d, d.portions[0].key);
    assert.deepEqual(left.portions.map((p) => p.id), ['pt_b']);
    assert.deepEqual(fromDraft(left)[0].ingredients, p500.ingredients);
  });
});

describe('what a guest sees', () => {
  const soup = dish('soup', [], 180);
  const chicken = dish('chicken', [portion('c350', 'lv_350', 350, [item('Chicken breast', 'صدر دجاج', 120)]), portion('c500', 'lv_500', 500, [item('Chicken breast', 'صدر دجاج', 180)])]);
  const steak = dish('steak', [portion('s500', 'lv_500', 520)]);

  test('with no level picked, every dish leads with its first portion', () => {
    const shown = dishesForLevel([soup, chicken, steak], null);
    assert.deepEqual(shown.map((d) => [d.id, d.nutrition.calories, d.shown?.id ?? null]), [['soup', 180, null], ['chicken', 350, 'c350'], ['steak', 520, 's500']]);
  });

  test('picking a level shows that portion and hides dishes not offered at it', () => {
    const shown = dishesForLevel([soup, chicken, steak], 'lv_350');
    assert.deepEqual(shown.map((d) => d.id), ['soup', 'chicken']);
    const at500 = dishesForLevel([soup, chicken, steak], 'lv_500');
    assert.deepEqual(at500.map((d) => [d.id, d.nutrition.calories]), [['soup', 180], ['chicken', 500], ['steak', 520]]);
    assert.deepEqual(at500[1].ingredients, [{ en: 'Chicken breast: 180g', ar: 'صدر دجاج: 180غ' }]);
  });

  test('a nutrition filter finds a dish through any of its portions', () => {
    const [, c] = dishesForLevel([soup, chicken], null);
    const over400 = matchPortion(c, false, (n) => n.calories > 400);
    assert.equal(over400?.shown?.id, 'c500');
    assert.equal(over400?.nutrition.calories, 500);
    assert.equal(matchPortion(c, false, (n) => n.calories > 900), null);
    // Once a level is picked, only that portion counts.
    const [, at350] = dishesForLevel([soup, chicken], 'lv_350');
    assert.equal(matchPortion(at350, true, (n) => n.calories > 400), null);
  });

  test('a menu saved on the tablet before portions existed still opens', () => {
    const { portions: _none, ...oldDish } = soup;
    const saved = JSON.parse(JSON.stringify({ menu: { id: 'mn' }, categories: [], dishes: [oldDish] }));
    const bundle = normalizeBundle(saved);
    assert.deepEqual(bundle.levels, []);
    assert.deepEqual(bundle.dishes[0].portions, []);
    assert.deepEqual(dishesForLevel(bundle.dishes, null).map((d) => [d.id, d.nutrition.calories]), [['soup', 180]]);
    // A current one comes through untouched.
    const now = { ...saved, levels: [{ id: 'lv_350', menuId: 'mn', label: { en: '350', ar: '350' }, sortOrder: 1 }], dishes: [chicken] };
    assert.deepEqual(normalizeBundle(now), now);
  });

  test('calories read as a range until a portion is chosen', () => {
    assert.equal(kcalRange(chicken, false), '350–500');
    assert.equal(kcalRange(chicken, true), '350');
    assert.equal(kcalRange(soup, false), '180');
    assert.equal(kcalRange(steak, false), '520');
  });
});
