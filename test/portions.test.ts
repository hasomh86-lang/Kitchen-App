import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { Dish, PortionLevel, PublicMenuBundle } from '../shared/types';
import { MAX_PORTIONS_PER_DISH } from '../shared/types';
import { SqliteD1 } from '../server/shims';
import { applyMigrations, startKitchen, type Kitchen } from './harness';

let k: Kitchen;
before(async () => { k = await startKitchen(); });
after(() => k.close());

type Menu = Awaited<ReturnType<Kitchen['menu']>>;

const kcal = (calories: number, protein = 30) => ({ calories, protein, fat: 10, carbohydrates: 20, fiber: 4 });
const item = (en: string, ar: string, amount: number | null, unit = 'g') => ({ name: { en, ar }, amount, unit });

async function level(m: Menu, en: string, ar = en): Promise<PortionLevel> {
  return (await k.admin.ok('POST', `/api/catalog/menus/${m.id}/levels`, { label: { en, ar } })).level;
}
async function dish(m: Menu, body: Record<string, unknown>): Promise<Dish> {
  return (await k.admin.ok('POST', `/api/catalog/menus/${m.id}/dishes`, { categoryId: m.categoryId, name: { en: 'Grilled chicken', ar: 'دجاج مشوي' }, ...body })).dish;
}
async function catalog(m: Menu): Promise<{ dishes: Dish[]; levels: PortionLevel[]; categories: any[] }> {
  return k.admin.ok('GET', `/api/catalog/menus/${m.id}/catalog`);
}
async function publicMenu(m: Menu): Promise<PublicMenuBundle> {
  const r = await k.guest().get(`/api/public/menu/${m.slug}`, { 'x-device-token': m.deviceToken });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

describe('dishes without portions', () => {
  test('behave exactly as before', async () => {
    const m = await k.menu();
    const d = await dish(m, { nutrition: kcal(640), ingredients: [{ en: 'Chicken breast: 150g', ar: 'صدر دجاج: 150غ' }] });
    assert.deepEqual(d.portions, []);
    assert.equal(d.nutrition.calories, 640);
    assert.deepEqual(d.ingredients, [{ en: 'Chicken breast: 150g', ar: 'صدر دجاج: 150غ' }]);

    const pub = await publicMenu(m);
    assert.deepEqual(pub.levels, []);
    assert.deepEqual(pub.dishes[0].portions, []);
    assert.equal(pub.dishes[0].nutrition.calories, 640);
  });

  test('a database from before portions upgrades in place', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kitchen-upgrade-'));
    try {
      const db = new SqliteD1(join(dir, 'kitchen.db'));
      applyMigrations(db, '0001_init.sql');
      db.db.exec(`
        INSERT INTO clients (id, name, slug) VALUES ('cl_old', 'Old House', 'old-house');
        INSERT INTO menus (id, client_id, name, slug) VALUES ('mn_old', 'cl_old', 'Old menu', 'old-menu');
        INSERT INTO categories (id, menu_id, name) VALUES ('ct_old', 'mn_old', '{"en":"Mains","ar":""}');
        INSERT INTO dishes (id, menu_id, category_id, name, nutrition) VALUES ('ds_old', 'mn_old', 'ct_old', '{"en":"Kabsa","ar":"كبسة"}', '{"calories":700,"protein":40,"fat":20,"carbohydrates":80,"fiber":5}');
      `);
      applyMigrations(db); // now everything, including 0002
      const dishes = db.db.prepare('SELECT id, nutrition FROM dishes').all() as any[];
      assert.equal(dishes.length, 1);
      assert.equal(JSON.parse(dishes[0].nutrition).calories, 700);
      assert.equal((db.db.prepare('SELECT COUNT(*) AS n FROM dish_portions').get() as any).n, 0);
      db.db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('portions on a dish', () => {
  test('are saved with the dish and come back in the menu\'s level order', async () => {
    const m = await k.menu();
    const l350 = await level(m, '350 kcal', '٣٥٠ سعرة');
    const l500 = await level(m, '500 kcal', '٥٠٠ سعرة');
    const d = await dish(m, {
      nutrition: kcal(1), // ignored: the dish speaks through its first portion
      portions: [
        { label: { en: 'Family tray', ar: 'صينية عائلية' }, nutrition: kcal(1800), ingredients: [item('Chicken breast', 'صدر دجاج', 600)] },
        { levelId: l500.id, nutrition: kcal(500, 45), ingredients: [item('Chicken breast', 'صدر دجاج', 180), item('Olive oil', 'زيت زيتون', 10, 'ml')], sideDishes: [item('Eggs', 'بيض', 2, 'pc')] },
        { levelId: l350.id, nutrition: kcal(350, 32), ingredients: [item('Chicken breast', 'صدر دجاج', 120), item('Sea salt', 'ملح بحري', null)] },
      ],
    });

    assert.deepEqual(d.portions.map((p) => p.levelId), [l350.id, l500.id, null]);
    assert.deepEqual(d.portions.map((p) => p.nutrition.calories), [350, 500, 1800]);
    assert.deepEqual(d.portions[2].label, { en: 'Family tray', ar: 'صينية عائلية' });
    assert.deepEqual(d.portions[1].sideDishes, [item('Eggs', 'بيض', 2, 'pc')]);

    // The fields that predate portions describe the first portion.
    assert.equal(d.nutrition.calories, 350);
    assert.equal(d.nutrition.protein, 32);
    assert.deepEqual(d.ingredients, [{ en: 'Chicken breast: 120g', ar: 'صدر دجاج: 120غ' }, { en: 'Sea salt', ar: 'ملح بحري' }]);

    // …and so do the dish's own columns, for anything that reads the table directly.
    const row = k.db.db.prepare('SELECT nutrition, ingredients FROM dishes WHERE id = ?').get(d.id) as any;
    assert.equal(JSON.parse(row.nutrition).calories, 350);
    assert.deepEqual(JSON.parse(row.ingredients)[0], { en: 'Chicken breast: 120g', ar: 'صدر دجاج: 120غ' });

    const again = (await catalog(m)).dishes.find((x) => x.id === d.id)!;
    assert.deepEqual(again.portions, d.portions);
  });

  test('keep their ids across edits, and other edits leave them alone', async () => {
    const m = await k.menu();
    const l350 = await level(m, '350 kcal');
    const d = await dish(m, { portions: [{ levelId: l350.id, nutrition: kcal(350) }, { label: { en: 'Large', ar: 'كبير' }, nutrition: kcal(700) }] });
    const [a, b] = d.portions;

    // An edit that says nothing about portions (or only knows the older fields) leaves them alone.
    const hidden = (await k.admin.ok('PATCH', `/api/catalog/dishes/${d.id}`, { isHidden: true, nutrition: kcal(999) })).dish as Dish;
    assert.deepEqual(hidden.portions.map((p) => p.id), [a.id, b.id]);
    assert.equal(hidden.nutrition.calories, 350);
    assert.equal(JSON.parse((k.db.db.prepare('SELECT nutrition FROM dishes WHERE id = ?').get(d.id) as any).nutrition).calories, 350);

    const edited = (await k.admin.ok('PATCH', `/api/catalog/dishes/${d.id}`, {
      portions: [{ ...a, nutrition: kcal(360) }, { ...b, id: 'pt_made_up_by_client' }, { label: { en: 'Kids', ar: 'أطفال' }, nutrition: kcal(250) }],
    })).dish as Dish;
    assert.equal(edited.portions[0].id, a.id);
    assert.equal(edited.portions[0].nutrition.calories, 360);
    assert.notEqual(edited.portions[1].id, 'pt_made_up_by_client');
    assert.equal(edited.portions.length, 3);

    const cleared = (await k.admin.ok('PATCH', `/api/catalog/dishes/${d.id}`, { portions: [], nutrition: kcal(410) })).dish as Dish;
    assert.deepEqual(cleared.portions, []);
    assert.equal(cleared.nutrition.calories, 410);
  });

  test('are covered by the edit conflict check', async () => {
    const m = await k.menu();
    const d = await dish(m, { portions: [{ label: { en: 'Regular', ar: 'عادي' }, nutrition: kcal(400) }] });
    await k.admin.ok('PATCH', `/api/catalog/dishes/${d.id}`, { expectedUpdatedAt: d.updatedAt, description: { en: 'First editor wins', ar: '' } });
    const stale = await k.admin.patch(`/api/catalog/dishes/${d.id}`, { expectedUpdatedAt: d.updatedAt, portions: [] });
    assert.equal(stale.status, 409);
    assert.equal((await catalog(m)).dishes[0].portions.length, 1);
  });

  test('are validated', async () => {
    const m = await k.menu();
    const other = await k.menu();
    const mine = await level(m, '350 kcal');
    const theirs = await level(other, '350 kcal');
    const d = await dish(m, {});
    const save = (portions: unknown) => k.admin.patch(`/api/catalog/dishes/${d.id}`, { portions });

    assert.equal((await save([{ levelId: mine.id }, { levelId: mine.id }])).status, 400, 'same level twice');
    assert.equal((await save([{ levelId: theirs.id }])).status, 400, 'level of another menu');
    assert.equal((await save([{ nutrition: kcal(300) }])).status, 400, 'neither level nor name');
    assert.equal((await save([{ levelId: mine.id, nutrition: kcal(-5) }])).status, 400, 'negative calories');
    assert.equal((await save([{ levelId: mine.id, ingredients: [item('Rice', 'رز', 100, 'cups')] }])).status, 400, 'unknown unit');
    assert.equal((await save(Array.from({ length: MAX_PORTIONS_PER_DISH + 1 }, (_, i) => ({ label: { en: `P${i}`, ar: '' } })))).status, 400, 'too many');
    assert.equal((await save('nope')).status, 400, 'not a list');
    assert.deepEqual((await catalog(m)).dishes[0].portions, [], 'nothing was saved by the rejected requests');

    // Lines without a name are dropped rather than stored empty.
    const ok = await save([{ levelId: mine.id, ingredients: [item('', '', 50), item('Rice', 'رز', 100)] }]);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.dish.portions[0].ingredients.length, 1);

    // A name can be as long as an ingredient line could be before portions, and no longer.
    const long = 'x'.repeat(300);
    assert.equal((await save([{ levelId: mine.id, ingredients: [item(long, '', 100)] }])).status, 200);
    assert.equal((await save([{ levelId: mine.id, ingredients: [item(long + 'x', '', 100)] }])).status, 400, 'name too long');
  });
});

describe('portion levels', () => {
  test('are managed by menu editors only', async () => {
    const m = await k.menu();
    const butler = await k.staff('butler', [m.id]);
    const editor = await k.staff('sub-admin', [m.id]);
    const outsider = await k.staff('sub-admin', []);

    assert.equal((await butler.post(`/api/catalog/menus/${m.id}/levels`, { label: { en: 'Large', ar: '' } })).status, 403);
    assert.equal((await outsider.post(`/api/catalog/menus/${m.id}/levels`, { label: { en: 'Large', ar: '' } })).status, 403);
    assert.equal((await k.guest().post(`/api/catalog/menus/${m.id}/levels`, { label: { en: 'Large', ar: '' } })).status, 401);
    assert.equal((await editor.post(`/api/catalog/menus/${m.id}/levels`, { label: { en: '', ar: '' } })).status, 400);

    const made = await editor.post(`/api/catalog/menus/${m.id}/levels`, { label: { en: 'Large', ar: 'كبير' } });
    assert.equal(made.status, 201);
    const renamed = await editor.patch(`/api/catalog/levels/${made.body.level.id}`, { label: { en: 'Extra large', ar: 'كبير جداً' } });
    assert.equal(renamed.body.level.label.en, 'Extra large');
    // The butler still reads them (the order screen shows portion names).
    assert.equal((await butler.get(`/api/catalog/menus/${m.id}/catalog`)).body.levels.length, 1);
  });

  test('reordering changes which portion a dish leads with', async () => {
    const m = await k.menu();
    const small = await level(m, 'Small');
    const large = await level(m, 'Large');
    const d = await dish(m, { portions: [{ levelId: small.id, nutrition: kcal(300) }, { levelId: large.id, nutrition: kcal(900) }] });
    assert.equal(d.nutrition.calories, 300);

    await k.admin.ok('POST', `/api/catalog/menus/${m.id}/levels/reorder`, { ids: [large.id, small.id] });
    const c = await catalog(m);
    assert.deepEqual(c.levels.map((l) => l.id), [large.id, small.id]);
    assert.deepEqual(c.dishes[0].portions.map((p) => p.levelId), [large.id, small.id]);
    assert.equal(c.dishes[0].nutrition.calories, 900);
  });

  test('deleting one keeps every dish\'s portion, under the level\'s name', async () => {
    const m = await k.menu();
    const l350 = await level(m, '350 kcal', '٣٥٠ سعرة');
    const l500 = await level(m, '500 kcal', '٥٠٠ سعرة');
    const d = await dish(m, { portions: [{ levelId: l350.id, nutrition: kcal(350) }, { levelId: l500.id, nutrition: kcal(500) }] });

    const gone = await k.admin.ok('DELETE', `/api/catalog/levels/${l350.id}`);
    assert.equal(gone.detached, 1);

    const c = await catalog(m);
    assert.deepEqual(c.levels.map((l) => l.id), [l500.id]);
    const portions = c.dishes[0].portions;
    assert.equal(portions.length, 2, 'the portion itself survives');
    assert.deepEqual(portions.map((p) => p.levelId), [l500.id, null]);
    assert.deepEqual(portions[1].label, { en: '350 kcal', ar: '٣٥٠ سعرة' });
    assert.equal(portions[1].id, d.portions[0].id);
  });
});

describe('the guest menu', () => {
  test('carries portions and only the levels a visible dish offers', async () => {
    const m = await k.menu();
    const l350 = await level(m, '350 kcal');
    const l500 = await level(m, '500 kcal');
    const unused = await level(m, '800 kcal');
    await dish(m, { portions: [{ levelId: l350.id, nutrition: kcal(350) }] });
    await dish(m, { name: { en: 'Secret special', ar: '' }, isHidden: true, portions: [{ levelId: l500.id, nutrition: kcal(500) }] });

    const pub = await publicMenu(m);
    assert.deepEqual(pub.levels.map((l) => l.id), [l350.id]);
    assert.ok(!pub.levels.some((l) => l.id === unused.id || l.id === l500.id));
    assert.equal(pub.dishes.length, 1);
    assert.equal(pub.dishes[0].portions[0].nutrition.calories, 350);
  });

  test('is refreshed on tablets when a level is renamed', async () => {
    const m = await k.menu();
    const l = await level(m, '350 kcal');
    await dish(m, { portions: [{ levelId: l.id, nutrition: kcal(350) }] });
    const first = await k.guest().get(`/api/public/menu/${m.slug}`, { 'x-device-token': m.deviceToken });
    const etag = first.headers.get('etag')!;
    assert.equal((await k.guest().get(`/api/public/menu/${m.slug}`, { 'x-device-token': m.deviceToken, 'if-none-match': etag })).status, 304);

    await new Promise((r) => setTimeout(r, 5));
    await k.admin.ok('PATCH', `/api/catalog/levels/${l.id}`, { label: { en: 'Light', ar: 'خفيف' } });
    const next = await k.guest().get(`/api/public/menu/${m.slug}`, { 'x-device-token': m.deviceToken, 'if-none-match': etag });
    assert.equal(next.status, 200);
    assert.equal(next.body.levels[0].label.en, 'Light');
  });
});

describe('import', () => {
  test('merging a category keeps the dishes it does not mention', async () => {
    const m = await k.menu();
    const kept = await dish(m, { name: { en: 'Already here', ar: '' } });
    const r = await k.admin.ok('POST', `/api/catalog/menus/${m.id}/import`, {
      categories: [{ id: m.categoryId, name: { en: 'Main courses', ar: 'الأطباق الرئيسية' } }],
      dishes: [{ id: 'ds_imported_one', categoryId: m.categoryId, name: { en: 'New arrival', ar: '' } }],
    });
    assert.equal(r.dishes, 1);
    const c = await catalog(m);
    assert.equal(c.categories[0].name.en, 'Main courses');
    assert.deepEqual(c.dishes.map((d) => d.id).sort(), [kept.id, 'ds_imported_one'].sort());
  });

  test('re-importing a dish keeps its portions unless the payload brings new ones', async () => {
    const m = await k.menu();
    const l350 = await level(m, '350 kcal');
    const d = await dish(m, { portions: [{ levelId: l350.id, nutrition: kcal(350) }] });

    await k.admin.ok('POST', `/api/catalog/menus/${m.id}/import`, { dishes: [{ id: d.id, categoryId: m.categoryId, name: { en: 'Renamed', ar: '' } }] });
    let now = (await catalog(m)).dishes[0];
    assert.equal(now.name.en, 'Renamed');
    assert.equal(now.portions.length, 1);
    assert.equal(now.portions[0].id, d.portions[0].id);

    await k.admin.ok('POST', `/api/catalog/menus/${m.id}/import`, {
      dishes: [{ id: d.id, categoryId: m.categoryId, name: { en: 'Renamed', ar: '' }, portions: [{ levelId: l350.id, nutrition: kcal(340) }, { label: { en: 'Double', ar: '' }, nutrition: kcal(700) }] }],
    });
    now = (await catalog(m)).dishes[0];
    assert.deepEqual(now.portions.map((p) => p.nutrition.calories), [340, 700]);
  });

  test('a menu can be copied into another without touching the original', async () => {
    const a = await k.menu();
    const l350 = await level(a, '350 kcal');
    const l500 = await level(a, '500 kcal');
    const side = await dish(a, { name: { en: 'Side salad', ar: '' } });
    await dish(a, { recommendedDishIds: [side.id], portions: [{ levelId: l500.id, nutrition: kcal(500) }, { levelId: l350.id, nutrition: kcal(350) }] });
    const exported = await catalog(a);

    const b = await k.menu();
    await k.admin.ok('POST', `/api/catalog/menus/${b.id}/import`, { ...exported, replace: true });

    const original = await catalog(a);
    assert.deepEqual(original, exported, 'the source menu is untouched');

    const copy = await catalog(b);
    assert.equal(copy.levels.length, 2);
    assert.equal(copy.dishes.length, 2);
    const ids = (c: typeof copy) => [...c.levels.map((l) => l.id), ...c.dishes.map((d) => d.id), ...c.categories.map((x) => x.id)];
    assert.ok(ids(copy).every((id) => !ids(original).includes(id)), 'the copy has its own ids');
    const main = copy.dishes.find((d) => d.portions.length)!;
    assert.deepEqual(main.portions.map((p) => p.levelId), copy.levels.map((l) => l.id));
    assert.deepEqual(main.portions.map((p) => p.nutrition.calories), [350, 500]);
    assert.deepEqual(main.recommendedDishIds, [copy.dishes.find((d) => !d.portions.length)!.id], 'links follow the new ids');
  });

  test('replace clears the menu but keeps levels the payload says nothing about', async () => {
    const m = await k.menu();
    const l350 = await level(m, '350 kcal');
    await dish(m, { portions: [{ levelId: l350.id, nutrition: kcal(350) }] });
    await k.admin.ok('POST', `/api/catalog/menus/${m.id}/import`, {
      replace: true,
      categories: [{ id: 'ct_fresh_start', name: { en: 'Fresh', ar: '' } }],
      dishes: [{ categoryId: 'ct_fresh_start', name: { en: 'Only dish', ar: '' }, portions: [{ levelId: l350.id, nutrition: kcal(345) }] }],
    });
    const c = await catalog(m);
    assert.deepEqual(c.levels.map((l) => l.id), [l350.id]);
    assert.equal(c.dishes.length, 1);
    assert.equal(c.dishes[0].portions[0].nutrition.calories, 345);
    assert.equal((k.db.db.prepare('SELECT COUNT(*) AS n FROM dish_portions WHERE menu_id = ?').get(m.id) as any).n, 1);
  });

  test('a bad payload changes nothing', async () => {
    const m = await k.menu();
    await dish(m, {});
    const before = await catalog(m);
    const bad = [
      { dishes: [{ categoryId: 'ct_not_here', name: { en: 'Orphan', ar: '' } }] },
      { dishes: [{ categoryId: m.categoryId, name: { en: 'Bad level', ar: '' }, portions: [{ levelId: 'lv_missing' }] }] },
      { categories: ['not an object'] },
      { levels: [{ label: { en: '', ar: '' } }] },
    ];
    for (const payload of bad) {
      const r = await k.admin.post(`/api/catalog/menus/${m.id}/import`, { ...payload, replace: true });
      assert.equal(r.status, 400, JSON.stringify(payload));
    }
    assert.deepEqual(await catalog(m), before);
  });
});

describe('orders', () => {
  test('remember which portion was asked for', async () => {
    const m = await k.menu();
    const l350 = await level(m, '350 kcal', '٣٥٠ سعرة');
    const d = await dish(m, { portions: [{ levelId: l350.id, nutrition: kcal(350) }, { label: { en: 'Family tray', ar: 'صينية عائلية' }, nutrition: kcal(1800) }] });
    const plain = await dish(m, { name: { en: 'Soup', ar: 'شوربة' } });
    const butler = await k.staff('butler', [m.id]);
    const chef = await k.staff('chef', [m.id]);

    const made = await butler.post(`/api/orders/menus/${m.id}/orders`, {
      customerName: 'Majlis',
      status: 'submitted',
      items: [
        { dishId: d.id, quantity: 2, portionId: d.portions[0].id, portionLabel: { en: 'whatever the client says', ar: '' } },
        { dishId: d.id, quantity: 1, portionId: d.portions[1].id },
        { dishId: plain.id, quantity: 1, portionId: d.portions[0].id }, // not a portion of that dish
        { dishId: plain.id, quantity: 3 },
      ],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const items = made.body.order.items;
    assert.deepEqual(items[0].portionLabel, { en: '350 kcal', ar: '٣٥٠ سعرة' });
    assert.deepEqual(items[1].portionLabel, { en: 'Family tray', ar: 'صينية عائلية' });
    assert.equal(items[2].portionId, null);
    assert.equal(items[2].portionLabel, null);
    assert.equal(items[3].portionId, null);

    // The ticket keeps its wording when the menu changes afterwards.
    await k.admin.ok('PATCH', `/api/catalog/levels/${l350.id}`, { label: { en: 'Light', ar: 'خفيف' } });
    await k.admin.ok('PATCH', `/api/catalog/dishes/${d.id}`, { portions: [] });
    const queue = await chef.get(`/api/orders/menus/${m.id}/orders`);
    assert.deepEqual(queue.body.orders[0].items[0].portionLabel, { en: '350 kcal', ar: '٣٥٠ سعرة' });

    // Editing the order after the portion is gone does not lose what was ordered.
    const edited = await butler.patch(`/api/orders/orders/${made.body.order.id}`, { items: queue.body.orders[0].items.map((it: any) => ({ ...it, quantity: it.quantity + 1 })) });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.deepEqual(edited.body.order.items[0].portionLabel, { en: '350 kcal', ar: '٣٥٠ سعرة' });
    assert.equal(edited.body.order.items[0].quantity, 3);
  });
});

describe('the audit log', () => {
  test('keeps a line for every change to the menu and to an order', async () => {
    const m = await k.menu();
    const small = await level(m, 'Small');
    const large = await level(m, 'Large');
    const d = await dish(m, { portions: [{ levelId: small.id, nutrition: kcal(300) }] });
    await k.admin.ok('PATCH', `/api/catalog/dishes/${d.id}`, { name: { en: 'Roast chicken', ar: 'دجاج محمّر' } });
    await k.admin.ok('PATCH', `/api/catalog/dishes/${d.id}`, { portions: [{ levelId: small.id, nutrition: kcal(300) }, { levelId: large.id, nutrition: kcal(500) }] });
    await k.admin.ok('POST', `/api/catalog/menus/${m.id}/dishes/reorder`, { ids: [d.id] });
    await k.admin.ok('POST', `/api/catalog/menus/${m.id}/levels/reorder`, { ids: [large.id, small.id] });
    await k.admin.ok('PATCH', `/api/catalog/categories/${m.categoryId}`, { name: { en: 'Main dishes', ar: 'الأطباق الرئيسية' } });
    await k.admin.ok('POST', `/api/catalog/menus/${m.id}/categories/reorder`, { ids: [m.categoryId] });
    const butler = await k.staff('butler', [m.id]);
    const made = await butler.post(`/api/orders/menus/${m.id}/orders`, { customerName: 'Majlis', items: [{ dishId: d.id, quantity: 1, portionId: d.portions[0].id }] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const edited = await butler.patch(`/api/orders/orders/${made.body.order.id}`, { customerName: 'Garden majlis' });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));

    const { entries } = await k.admin.ok('GET', '/api/admin/audit');
    const of = (entityId: string): any[] => entries.filter((e: any) => e.entity_id === entityId).reverse();
    assert.deepEqual(of(d.id).map((e) => e.action), ['dish.create', 'dish.update', 'dish.update']);
    // An edit that replaces the portions says how many the dish has now.
    assert.deepEqual(of(d.id).map((e) => e.detail), [null, null, '{"portions":2}']);
    assert.deepEqual(of(m.categoryId).map((e) => e.action), ['category.create', 'category.update']);
    assert.deepEqual(of(m.id).map((e) => e.action).filter((a) => a.endsWith('.reorder')), ['dish.reorder', 'level.reorder', 'category.reorder']);
    assert.deepEqual(of(made.body.order.id).map((e) => e.action), ['order.create', 'order.update']);
    // Each line names who did it.
    const byButler = of(made.body.order.id).map((e) => e.email);
    assert.equal(new Set(byButler).size, 1);
    assert.match(byButler[0], /^butler/);
    assert.equal(of(d.id)[0].email, 'owner@kitchen.test');
  });
});
