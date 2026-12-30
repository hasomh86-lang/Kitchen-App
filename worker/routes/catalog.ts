import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { CORE_COMPONENTS, MAX_LEVELS_PER_MENU, MAX_PORTIONS_PER_DISH, SUITABLE_FOR, portionItemText, type CoreComponent, type L10n, type Nutrition, type PortionItem, type SuitableFor } from '@shared/types';
import type { AppContext } from '../env';
import { assertMenuAccess, requireRole } from '../lib/auth';
import { randomId } from '../lib/crypto';
import { audit, groupPortions, levelsOfMenu, now, portionsOfDish, portionsOfMenu, rowToCategory, rowToDish, rowToLevel, rowToPortion, touchMenu } from '../lib/db';
import { bad, bool, imageRef, l10n, l10nList, num, nutritionIn, portionItems, str, strList } from '../lib/validate';

export const catalog = new Hono<AppContext>();
catalog.use('*', requireRole('admin', 'sub-admin', 'butler', 'chef'));

const SF = SUITABLE_FOR.map((x) => x.id);
const CC = CORE_COMPONENTS.map((x) => x.id);
const canEdit = (role: string) => role === 'admin' || role === 'sub-admin';

/** Full staff catalog for one menu (all dishes, hidden included). */
catalog.get('/menus/:menuId/catalog', async (c) => {
  const menuId = c.req.param('menuId');
  assertMenuAccess(c, menuId);
  const [cats, dishes, portions, levels] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT * FROM categories WHERE menu_id = ? ORDER BY sort_order, created_at').bind(menuId),
    c.env.DB.prepare('SELECT * FROM dishes WHERE menu_id = ? ORDER BY sort_order, created_at').bind(menuId),
    portionsOfMenu(c.env.DB, menuId),
    levelsOfMenu(c.env.DB, menuId),
  ]);
  const byDish = groupPortions(portions.results);
  return c.json({
    categories: cats.results.map(rowToCategory),
    dishes: dishes.results.map((r: any) => rowToDish(r, byDish.get(r.id))),
    levels: levels.results.map(rowToLevel),
  });
});

/* ------------------------------ Portion levels ----------------------------- */
/*  Menu-wide serving levels ("350 kcal", "Large"). Dishes attach portions to   */
/*  them, so every dish names a level the same way and guests can pick one for  */
/*  the whole menu.                                                             */

const EDIT_ONLY = 'Only admins and sub-admins edit the menu';

function levelLabel(v: unknown): L10n {
  const label = l10n(v, 'label', 60);
  if (!label.en && !label.ar) bad('label is required');
  return label;
}

catalog.post('/menus/:menuId/levels', async (c) => {
  const menuId = c.req.param('menuId');
  const u = assertMenuAccess(c, menuId);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: EDIT_ONLY });
  const b = await c.req.json<any>();
  const label = levelLabel(b.label);
  const stat = await c.env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(sort_order),0) AS m FROM portion_levels WHERE menu_id = ?').bind(menuId).first<{ n: number; m: number }>();
  if ((stat?.n ?? 0) >= MAX_LEVELS_PER_MENU) bad(`A menu can have at most ${MAX_LEVELS_PER_MENU} portion levels`);
  const id = randomId('lv');
  await c.env.DB.prepare('INSERT INTO portion_levels (id, menu_id, label, sort_order) VALUES (?,?,?,?)')
    .bind(id, menuId, JSON.stringify(label), (stat?.m ?? 0) + 1).run();
  await audit(c.env.DB, u.id, 'level.create', 'level', id);
  const row = await c.env.DB.prepare('SELECT * FROM portion_levels WHERE id = ?').bind(id).first();
  return c.json({ level: rowToLevel(row) }, 201);
});

catalog.patch('/levels/:id', async (c) => {
  const id = c.req.param('id');
  const cur = await c.env.DB.prepare('SELECT * FROM portion_levels WHERE id = ?').bind(id).first<any>();
  if (!cur) throw new HTTPException(404, { message: 'Portion level not found' });
  const u = assertMenuAccess(c, cur.menu_id);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: EDIT_ONLY });
  const b = await c.req.json<any>();
  await c.env.DB.prepare('UPDATE portion_levels SET label = ? WHERE id = ?').bind(JSON.stringify(levelLabel(b.label)), id).run();
  await touchMenu(c.env.DB, cur.menu_id);
  await audit(c.env.DB, u.id, 'level.update', 'level', id);
  const row = await c.env.DB.prepare('SELECT * FROM portion_levels WHERE id = ?').bind(id).first();
  return c.json({ level: rowToLevel(row) });
});

/**
 * Deleting a level never deletes a dish's portion: the portions that used it keep
 * the level's name as their own label and become custom portions of their dish.
 */
catalog.delete('/levels/:id', async (c) => {
  const id = c.req.param('id');
  const cur = await c.env.DB.prepare('SELECT * FROM portion_levels WHERE id = ?').bind(id).first<any>();
  if (!cur) throw new HTTPException(404, { message: 'Portion level not found' });
  const u = assertMenuAccess(c, cur.menu_id);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: EDIT_ONLY });
  const [detached] = await c.env.DB.batch([
    c.env.DB.prepare('UPDATE dish_portions SET label = ?, level_id = NULL, updated_at = ? WHERE level_id = ?').bind(cur.label, now(), id),
    c.env.DB.prepare('DELETE FROM portion_levels WHERE id = ?').bind(id),
  ]);
  await touchMenu(c.env.DB, cur.menu_id);
  await audit(c.env.DB, u.id, 'level.delete', 'level', id, { detached: detached.meta.changes });
  return c.json({ ok: true, detached: detached.meta.changes });
});

/** Reorder: body { ids: string[] } in the desired order. */
catalog.post('/menus/:menuId/levels/reorder', async (c) => {
  const menuId = c.req.param('menuId');
  const u = assertMenuAccess(c, menuId);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: EDIT_ONLY });
  const { ids } = await c.req.json<{ ids: string[] }>();
  if (!Array.isArray(ids)) bad('ids must be a list');
  if (ids.length) await c.env.DB.batch(ids.map((id, i) => c.env.DB.prepare('UPDATE portion_levels SET sort_order=? WHERE id=? AND menu_id=?').bind(i + 1, String(id), menuId)));
  await touchMenu(c.env.DB, menuId);
  await audit(c.env.DB, u.id, 'level.reorder', 'menu', menuId);
  return c.json({ ok: true });
});

/* -------------------------------- Categories ------------------------------- */

catalog.post('/menus/:menuId/categories', async (c) => {
  const menuId = c.req.param('menuId');
  const u = assertMenuAccess(c, menuId);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: 'Only admins and sub-admins edit the menu' });
  const b = await c.req.json<any>();
  const id = randomId('ct');
  const max = await c.env.DB.prepare('SELECT COALESCE(MAX(sort_order),0) AS m FROM categories WHERE menu_id = ?').bind(menuId).first<{ m: number }>();
  await c.env.DB.prepare(
    `INSERT INTO categories (id, menu_id, name, description, image, is_hidden, sort_order, disclaimer_enabled, disclaimer_image, disclaimer_text)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).bind(
    id, menuId,
    JSON.stringify(l10n(b.name, 'name', 120)), JSON.stringify(l10n(b.description, 'description', 1000)),
    imageRef(b.image), bool(b.isHidden) ? 1 : 0, (max?.m ?? 0) + 1,
    bool(b.disclaimerEnabled) ? 1 : 0, imageRef(b.disclaimerImage), JSON.stringify(l10n(b.disclaimerText, 'disclaimerText', 4000)),
  ).run();
  await touchMenu(c.env.DB, menuId);
  await audit(c.env.DB, u.id, 'category.create', 'category', id);
  const row = await c.env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first();
  return c.json({ category: rowToCategory(row) }, 201);
});

catalog.patch('/categories/:id', async (c) => {
  const id = c.req.param('id');
  const cur = await c.env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first<any>();
  if (!cur) throw new HTTPException(404, { message: 'Category not found' });
  const u = assertMenuAccess(c, cur.menu_id);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: 'Only admins and sub-admins edit the menu' });
  const b = await c.req.json<any>();
  const cat = rowToCategory(cur);
  await c.env.DB.prepare(
    `UPDATE categories SET name=?, description=?, image=?, is_hidden=?, disclaimer_enabled=?, disclaimer_image=?, disclaimer_text=?, updated_at=? WHERE id=?`,
  ).bind(
    JSON.stringify(b.name !== undefined ? l10n(b.name, 'name', 120) : cat.name),
    JSON.stringify(b.description !== undefined ? l10n(b.description, 'description', 1000) : cat.description),
    b.image !== undefined ? imageRef(b.image) : cat.image,
    bool(b.isHidden, cat.isHidden) ? 1 : 0,
    bool(b.disclaimerEnabled, cat.disclaimerEnabled) ? 1 : 0,
    b.disclaimerImage !== undefined ? imageRef(b.disclaimerImage) : cat.disclaimerImage,
    JSON.stringify(b.disclaimerText !== undefined ? l10n(b.disclaimerText, 'disclaimerText', 4000) : cat.disclaimerText),
    now(), id,
  ).run();
  await touchMenu(c.env.DB, cur.menu_id);
  await audit(c.env.DB, u.id, 'category.update', 'category', id);
  const row = await c.env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first();
  return c.json({ category: rowToCategory(row) });
});

catalog.delete('/categories/:id', async (c) => {
  const id = c.req.param('id');
  const cur = await c.env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first<any>();
  if (!cur) throw new HTTPException(404, { message: 'Category not found' });
  const u = assertMenuAccess(c, cur.menu_id);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: 'Only admins and sub-admins edit the menu' });
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM dishes WHERE category_id = ?').bind(id).first<{ n: number }>();
  if ((count?.n ?? 0) > 0 && !c.req.query('force')) {
    throw new HTTPException(409, { message: `This category still has ${count!.n} dishes. Move them first or delete with force.` });
  }
  await c.env.DB.prepare('DELETE FROM categories WHERE id = ?').bind(id).run();
  await touchMenu(c.env.DB, cur.menu_id);
  await audit(c.env.DB, u.id, 'category.delete', 'category', id);
  return c.json({ ok: true });
});

/** Reorder: body { ids: string[] } in the desired order. */
catalog.post('/menus/:menuId/categories/reorder', async (c) => {
  const menuId = c.req.param('menuId');
  const u = assertMenuAccess(c, menuId);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: 'Only admins and sub-admins edit the menu' });
  const { ids } = await c.req.json<{ ids: string[] }>();
  if (!Array.isArray(ids)) bad('ids must be a list');
  await c.env.DB.batch(ids.map((id, i) => c.env.DB.prepare('UPDATE categories SET sort_order=? WHERE id=? AND menu_id=?').bind(i + 1, id, menuId)));
  await touchMenu(c.env.DB, menuId);
  await audit(c.env.DB, u.id, 'category.reorder', 'menu', menuId);
  return c.json({ ok: true });
});

/* ---------------------------------- Dishes --------------------------------- */

interface PortionIn {
  id: string;
  levelId: string | null;
  label: L10n;
  nutrition: Nutrition;
  ingredients: PortionItem[];
  sideDishes: PortionItem[];
}

/**
 * Validates the portions sent with a dish. `undefined` means "leave them as they are".
 * A portion keeps its id across saves (order tickets point at it); ids we do not
 * recognise for this dish are replaced with fresh ones.
 */
function portionsIn(v: unknown, levelIds: readonly string[], knownIds: ReadonlySet<string>): PortionIn[] | undefined {
  if (v === undefined) return undefined;
  if (v === null) return [];
  if (!Array.isArray(v)) bad('portions must be a list');
  if (v.length > MAX_PORTIONS_PER_DISH) bad(`A dish can have at most ${MAX_PORTIONS_PER_DISH} portions`);
  const usedLevels = new Set<string>();
  const usedIds = new Set<string>();
  return v.map((p: any, i: number): PortionIn => {
    if (!p || typeof p !== 'object') bad(`portions[${i}] must be an object`);
    const levelId = p.levelId === undefined || p.levelId === null || p.levelId === '' ? null : String(p.levelId);
    if (levelId) {
      if (!levelIds.includes(levelId)) bad(`portions[${i}] uses a portion level that is not in this menu`);
      if (usedLevels.has(levelId)) bad('Two portions of this dish use the same level');
      usedLevels.add(levelId);
    }
    const label = levelId ? { en: '', ar: '' } : l10n(p.label, `portions[${i}].label`, 60);
    if (!levelId && !label.en && !label.ar) bad(`portions[${i}] needs a level or a name`);
    const id = typeof p.id === 'string' && knownIds.has(p.id) && !usedIds.has(p.id) ? p.id : randomId('pt');
    usedIds.add(id);
    return {
      id, levelId, label,
      nutrition: nutritionIn(p.nutrition, `portions[${i}].nutrition`),
      ingredients: portionItems(p.ingredients, `portions[${i}].ingredients`),
      sideDishes: portionItems(p.sideDishes, `portions[${i}].sideDishes`),
    };
  });
}

/** Statements that replace a dish's portions with the given list (run inside a batch). */
function portionStatements(db: D1Database, menuId: string, dishId: string, portions: PortionIn[]): D1PreparedStatement[] {
  return [
    db.prepare('DELETE FROM dish_portions WHERE dish_id = ?').bind(dishId),
    ...portions.map((p, i) =>
      db.prepare(
        `INSERT INTO dish_portions (id, dish_id, menu_id, level_id, label, nutrition, ingredients, side_dishes, sort_order) VALUES (?,?,?,?,?,?,?,?,?)`,
      ).bind(p.id, dishId, menuId, p.levelId, JSON.stringify(p.label), JSON.stringify(p.nutrition), JSON.stringify(p.ingredients), JSON.stringify(p.sideDishes), i + 1),
    ),
  ];
}

/** The menu's level ids, in the menu's level order. */
async function menuLevelIds(db: D1Database, menuId: string): Promise<string[]> {
  const rows = await levelsOfMenu(db, menuId).all<{ id: string }>();
  return rows.results.map((r) => r.id);
}

/**
 * A dish with portions is read through its first one (see rowToDish). We also write
 * that portion into the dish's own columns, so a rollback to a release that predates
 * portions, or anything reading the table directly, still shows sensible values.
 */
function withDefaultPortion<F extends { nutrition: string; ingredients: string; side_dishes: string }>(f: F, portions: Omit<PortionIn, 'id'>[], levelOrder: string[]): F {
  if (!portions.length) return f;
  const rank = (p: (typeof portions)[number]) => (p.levelId ? levelOrder.indexOf(p.levelId) : levelOrder.length);
  const first = portions.reduce((a, b) => (rank(b) < rank(a) ? b : a));
  return {
    ...f,
    nutrition: JSON.stringify(first.nutrition),
    ingredients: JSON.stringify(first.ingredients.map(portionItemText)),
    side_dishes: JSON.stringify(first.sideDishes.map(portionItemText)),
  };
}

async function loadDish(db: D1Database, id: string) {
  const [dish, portions] = await db.batch([db.prepare('SELECT * FROM dishes WHERE id = ?').bind(id), portionsOfDish(db, id)]);
  return rowToDish(dish.results[0], portions.results.map(rowToPortion));
}

function dishFields(b: any, cur?: ReturnType<typeof rowToDish>) {
  const nutrition = cur?.nutrition ?? { calories: 0, protein: 0, fat: 0, carbohydrates: 0, fiber: 0 };
  return {
    name: JSON.stringify(b.name !== undefined ? l10n(b.name, 'name', 160) : cur?.name ?? { en: '', ar: '' }),
    description: JSON.stringify(b.description !== undefined ? l10n(b.description, 'description', 2000) : cur?.description ?? { en: '', ar: '' }),
    extra_info: JSON.stringify(b.extraInfo !== undefined ? l10n(b.extraInfo, 'extraInfo', 2000) : cur?.extraInfo ?? { en: '', ar: '' }),
    image: b.image !== undefined ? imageRef(b.image) : cur?.image ?? null,
    angle_images: JSON.stringify(b.angleImages !== undefined ? strList(b.angleImages, 'angleImages').map((x) => imageRef(x)).filter(Boolean).slice(0, 3) : cur?.angleImages ?? []),
    ingredients: JSON.stringify(b.ingredients !== undefined ? l10nList(b.ingredients, 'ingredients') : cur?.ingredients ?? []),
    side_dishes: JSON.stringify(b.sideDishes !== undefined ? l10nList(b.sideDishes, 'sideDishes') : cur?.sideDishes ?? []),
    nutrition: JSON.stringify(b.nutrition !== undefined ? nutritionIn(b.nutrition) : nutrition),
    suitable_for: JSON.stringify(b.suitableFor !== undefined ? strList<SuitableFor>(b.suitableFor, 'suitableFor', SF) : cur?.suitableFor ?? []),
    core_components: JSON.stringify(b.coreComponents !== undefined ? strList<CoreComponent>(b.coreComponents, 'coreComponents', CC) : cur?.coreComponents ?? []),
    tags: JSON.stringify(
      b.tags !== undefined
        ? (Array.isArray(b.tags) ? b.tags : []).slice(0, 4).map((t: any) => ({
            label: l10n(t?.label, 'tag.label', 40),
            color: /^#[0-9a-fA-F]{6}$/.test(String(t?.color)) ? String(t.color) : '#B08D57',
          }))
        : cur?.tags ?? [],
    ),
    recommended_dish_ids: JSON.stringify(b.recommendedDishIds !== undefined ? strList(b.recommendedDishIds, 'recommendedDishIds').slice(0, 6) : cur?.recommendedDishIds ?? []),
    is_hidden: bool(b.isHidden, cur?.isHidden ?? false) ? 1 : 0,
    is_featured: bool(b.isFeatured, cur?.isFeatured ?? false) ? 1 : 0,
  };
}

catalog.post('/menus/:menuId/dishes', async (c) => {
  const menuId = c.req.param('menuId');
  const u = assertMenuAccess(c, menuId);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: 'Only admins and sub-admins edit the menu' });
  const b = await c.req.json<any>();
  const categoryId = str(b.categoryId, 'categoryId', { required: true });
  const cat = await c.env.DB.prepare('SELECT id FROM categories WHERE id = ? AND menu_id = ?').bind(categoryId, menuId).first();
  if (!cat) throw new HTTPException(404, { message: 'Category not found in this menu' });
  const levelOrder = await menuLevelIds(c.env.DB, menuId);
  const portions = portionsIn(b.portions, levelOrder, new Set()) ?? [];
  const f = withDefaultPortion(dishFields(b), portions, levelOrder);
  const id = randomId('ds');
  const max = await c.env.DB.prepare('SELECT COALESCE(MAX(sort_order),0) AS m FROM dishes WHERE category_id = ?').bind(categoryId).first<{ m: number }>();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO dishes (id, menu_id, category_id, name, description, extra_info, image, angle_images, ingredients, side_dishes, nutrition,
         suitable_for, core_components, tags, recommended_dish_ids, is_hidden, is_featured, sort_order)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(
      id, menuId, categoryId, f.name, f.description, f.extra_info, f.image, f.angle_images, f.ingredients, f.side_dishes, f.nutrition,
      f.suitable_for, f.core_components, f.tags, f.recommended_dish_ids, f.is_hidden, f.is_featured, (max?.m ?? 0) + 1,
    ),
    ...portionStatements(c.env.DB, menuId, id, portions),
  ]);
  await touchMenu(c.env.DB, menuId);
  await audit(c.env.DB, u.id, 'dish.create', 'dish', id);
  return c.json({ dish: await loadDish(c.env.DB, id) }, 201);
});

catalog.patch('/dishes/:id', async (c) => {
  const id = c.req.param('id');
  const curRow = await c.env.DB.prepare('SELECT * FROM dishes WHERE id = ?').bind(id).first<any>();
  if (!curRow) throw new HTTPException(404, { message: 'Dish not found' });
  const u = assertMenuAccess(c, curRow.menu_id);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: 'Only admins and sub-admins edit the menu' });
  const b = await c.req.json<any>();
  const curPortions = (await portionsOfDish(c.env.DB, id).all<any>()).results.map(rowToPortion);
  const cur = rowToDish(curRow, curPortions);
  let categoryId = cur.categoryId;
  if (b.categoryId !== undefined && b.categoryId !== cur.categoryId) {
    categoryId = str(b.categoryId, 'categoryId', { required: true });
    const cat = await c.env.DB.prepare('SELECT id FROM categories WHERE id = ? AND menu_id = ?').bind(categoryId, cur.menuId).first();
    if (!cat) throw new HTTPException(404, { message: 'Target category not found in this menu' });
  }
  // Optimistic concurrency: reject if someone saved after the version the editor loaded.
  if (b.expectedUpdatedAt && b.expectedUpdatedAt !== cur.updatedAt) {
    throw new HTTPException(409, { message: 'This dish was changed by someone else. Reload and try again.' });
  }
  // portions: undefined = untouched, a list = replace them all (atomically with the dish).
  const levelOrder = await menuLevelIds(c.env.DB, cur.menuId);
  const portions = portionsIn(b.portions, levelOrder, new Set(curPortions.map((p) => p.id)));
  const f = withDefaultPortion(dishFields(b, cur), portions ?? curPortions, levelOrder);
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE dishes SET category_id=?, name=?, description=?, extra_info=?, image=?, angle_images=?, ingredients=?, side_dishes=?, nutrition=?,
         suitable_for=?, core_components=?, tags=?, recommended_dish_ids=?, is_hidden=?, is_featured=?, updated_at=? WHERE id=?`,
    ).bind(
      categoryId, f.name, f.description, f.extra_info, f.image, f.angle_images, f.ingredients, f.side_dishes, f.nutrition,
      f.suitable_for, f.core_components, f.tags, f.recommended_dish_ids, f.is_hidden, f.is_featured, now(), id,
    ),
    ...(portions ? portionStatements(c.env.DB, cur.menuId, id, portions) : []),
  ]);
  await touchMenu(c.env.DB, cur.menuId);
  await audit(c.env.DB, u.id, 'dish.update', 'dish', id, portions ? { portions: portions.length } : undefined);
  return c.json({ dish: await loadDish(c.env.DB, id) });
});

catalog.delete('/dishes/:id', async (c) => {
  const id = c.req.param('id');
  const cur = await c.env.DB.prepare('SELECT menu_id FROM dishes WHERE id = ?').bind(id).first<any>();
  if (!cur) throw new HTTPException(404, { message: 'Dish not found' });
  const u = assertMenuAccess(c, cur.menu_id);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: 'Only admins and sub-admins edit the menu' });
  await c.env.DB.prepare('DELETE FROM dishes WHERE id = ?').bind(id).run();
  await touchMenu(c.env.DB, cur.menu_id);
  await audit(c.env.DB, u.id, 'dish.delete', 'dish', id);
  return c.json({ ok: true });
});

/** Reorder dishes within a category: body { categoryId, ids } */
catalog.post('/menus/:menuId/dishes/reorder', async (c) => {
  const menuId = c.req.param('menuId');
  const u = assertMenuAccess(c, menuId);
  if (!canEdit(u.role)) throw new HTTPException(403, { message: 'Only admins and sub-admins edit the menu' });
  const { ids } = await c.req.json<{ ids: string[] }>();
  if (!Array.isArray(ids)) bad('ids must be a list');
  await c.env.DB.batch(ids.map((id, i) => c.env.DB.prepare('UPDATE dishes SET sort_order=? WHERE id=? AND menu_id=?').bind(i + 1, id, menuId)));
  await touchMenu(c.env.DB, menuId);
  await audit(c.env.DB, u.id, 'dish.reorder', 'menu', menuId);
  return c.json({ ok: true });
});

const IMPORT_ID = /^[\w-]{3,64}$/;

/** Of the given ids, the ones another menu already uses (looked up in chunks: D1 caps bound parameters). */
async function idsTakenElsewhere(db: D1Database, table: 'categories' | 'dishes' | 'portion_levels', menuId: string, ids: string[]): Promise<Set<string>> {
  const taken = new Set<string>();
  for (let i = 0; i < ids.length; i += 80) {
    const chunk = ids.slice(i, i + 80);
    const rows = await db.prepare(`SELECT id FROM ${table} WHERE menu_id != ? AND id IN (${chunk.map(() => '?').join(',')})`).bind(menuId, ...chunk).all<{ id: string }>();
    for (const r of rows.results) taken.add(r.id);
  }
  return taken;
}

/**
 * Bulk import (used by the migration script and the admin JSON import).
 * Body: { categories?, dishes?, levels?, replace? }. Dishes may carry `portions`.
 *
 * Without `replace` this merges: rows are matched by id and updated in place, so
 * whatever the payload does not mention (a category's other dishes, a dish's
 * portions) is left alone. An id that belongs to another menu is never touched:
 * the row gets a new id here, which is also how a menu is copied into another.
 */
catalog.post('/menus/:menuId/import', async (c) => {
  const menuId = c.req.param('menuId');
  const u = assertMenuAccess(c, menuId);
  if (u.role !== 'admin') throw new HTTPException(403, { message: 'Admin only' });
  const b = await c.req.json<{ categories?: any[]; dishes?: any[]; levels?: any[]; replace?: boolean }>();
  const list = (v: unknown, field: string): any[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.some((x) => !x || typeof x !== 'object')) bad(`${field} must be a list of objects`);
    return v;
  };
  const inCats = list(b.categories, 'categories');
  const inDishes = list(b.dishes, 'dishes');
  const inLevels = list(b.levels, 'levels');
  const given = (rows: any[]) => rows.map((r) => r?.id).filter((id): id is string => typeof id === 'string' && IMPORT_ID.test(id));
  const [takenCats, takenDishes, takenLevels] = await Promise.all([
    idsTakenElsewhere(c.env.DB, 'categories', menuId, given(inCats)),
    idsTakenElsewhere(c.env.DB, 'dishes', menuId, given(inDishes)),
    idsTakenElsewhere(c.env.DB, 'portion_levels', menuId, given(inLevels)),
  ]);
  const idFor = (raw: unknown, taken: Set<string>, prefix: string) =>
    typeof raw === 'string' && IMPORT_ID.test(raw) && !taken.has(raw) ? raw : randomId(prefix);

  const stmts: D1PreparedStatement[] = [];
  if (b.replace) {
    stmts.push(c.env.DB.prepare('DELETE FROM dishes WHERE menu_id = ?').bind(menuId)); // takes their portions along
    stmts.push(c.env.DB.prepare('DELETE FROM categories WHERE menu_id = ?').bind(menuId));
    // Levels are only replaced when the payload defines them; an import that knows nothing about levels keeps yours.
    if (b.levels !== undefined) stmts.push(c.env.DB.prepare('DELETE FROM portion_levels WHERE menu_id = ?').bind(menuId));
  }

  // Levels first: portions point at them.
  const keptLevels = b.replace && b.levels !== undefined ? [] : await menuLevelIds(c.env.DB, menuId);
  const levelIdMap = new Map<string, string>();
  const newLevels: string[] = [];
  let li = 0;
  for (const lv of inLevels) {
    const id = idFor(lv.id, takenLevels, 'lv');
    if (lv.id !== undefined && lv.id !== null) levelIdMap.set(String(lv.id), id);
    if (!keptLevels.includes(id)) newLevels.push(id);
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO portion_levels (id, menu_id, label, sort_order) VALUES (?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET label = excluded.label, sort_order = excluded.sort_order`,
      ).bind(id, menuId, JSON.stringify(levelLabel(lv.label)), num(lv.sortOrder, 'sortOrder', ++li)),
    );
  }
  const levelOrder = [...keptLevels, ...newLevels];
  if (levelOrder.length > MAX_LEVELS_PER_MENU) bad(`A menu can have at most ${MAX_LEVELS_PER_MENU} portion levels`);

  const catIdMap = new Map<string, string>();
  const knownCats = new Set<string>();
  if (!b.replace) {
    const rows = await c.env.DB.prepare('SELECT id FROM categories WHERE menu_id = ?').bind(menuId).all<{ id: string }>();
    for (const r of rows.results) knownCats.add(r.id);
  }
  let ci = 0;
  for (const cat of inCats) {
    const id = idFor(cat.id, takenCats, 'ct');
    catIdMap.set(String(cat.id ?? id), id);
    knownCats.add(id);
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO categories (id, menu_id, name, description, image, is_hidden, sort_order, disclaimer_enabled, disclaimer_image, disclaimer_text)
         VALUES (?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, image = excluded.image, is_hidden = excluded.is_hidden,
           sort_order = excluded.sort_order, disclaimer_enabled = excluded.disclaimer_enabled, disclaimer_image = excluded.disclaimer_image,
           disclaimer_text = excluded.disclaimer_text`,
      ).bind(
        id, menuId, JSON.stringify(l10n(cat.name, 'name', 120)), JSON.stringify(l10n(cat.description, 'description', 1000)),
        imageRef(cat.image), bool(cat.isHidden) ? 1 : 0, num(cat.sortOrder, 'sortOrder', ++ci),
        bool(cat.disclaimerEnabled) ? 1 : 0, imageRef(cat.disclaimerImage), JSON.stringify(l10n(cat.disclaimerText, 'disclaimerText', 4000)),
      ),
    );
  }

  // A portion keeps its id only when it already belongs to the same dish.
  const portionIdsByDish = new Map<string, Set<string>>();
  if (!b.replace && inDishes.some((d) => d?.portions !== undefined)) {
    const rows = await c.env.DB.prepare('SELECT id, dish_id FROM dish_portions WHERE menu_id = ?').bind(menuId).all<{ id: string; dish_id: string }>();
    for (const r of rows.results) {
      const set = portionIdsByDish.get(r.dish_id);
      if (set) set.add(r.id); else portionIdsByDish.set(r.dish_id, new Set([r.id]));
    }
  }

  // Dishes get their ids first, so "pairs well with" links survive an id that had to change.
  const dishIds = inDishes.map((d) => idFor(d.id, takenDishes, 'ds'));
  const dishIdMap = new Map<string, string>();
  inDishes.forEach((d, i) => { if (typeof d.id === 'string') dishIdMap.set(d.id, dishIds[i]); });

  let di = 0;
  let dishCount = 0;
  for (const [i, d] of inDishes.entries()) {
    if (!d.categoryId) continue;
    const categoryId = catIdMap.get(String(d.categoryId)) ?? String(d.categoryId);
    if (!knownCats.has(categoryId)) bad(`dishes[${i}] points at a category that is not in this menu`);
    const id = dishIds[i];
    if (Array.isArray(d.recommendedDishIds)) d.recommendedDishIds = d.recommendedDishIds.map((x: unknown) => dishIdMap.get(String(x)) ?? x);
    const portions = portionsIn(
      Array.isArray(d.portions) ? d.portions.map((p: any) => (p?.levelId ? { ...p, levelId: levelIdMap.get(String(p.levelId)) ?? p.levelId } : p)) : d.portions,
      levelOrder,
      portionIdsByDish.get(id) ?? new Set(),
    );
    const f = withDefaultPortion(dishFields(d), portions ?? [], levelOrder);
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO dishes (id, menu_id, category_id, name, description, extra_info, image, angle_images, ingredients, side_dishes, nutrition,
           suitable_for, core_components, tags, recommended_dish_ids, is_hidden, is_featured, sort_order)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET category_id = excluded.category_id, name = excluded.name, description = excluded.description,
           extra_info = excluded.extra_info, image = excluded.image, angle_images = excluded.angle_images, ingredients = excluded.ingredients,
           side_dishes = excluded.side_dishes, nutrition = excluded.nutrition, suitable_for = excluded.suitable_for,
           core_components = excluded.core_components, tags = excluded.tags, recommended_dish_ids = excluded.recommended_dish_ids,
           is_hidden = excluded.is_hidden, is_featured = excluded.is_featured, sort_order = excluded.sort_order, updated_at = ?`,
      ).bind(
        id, menuId, categoryId, f.name, f.description, f.extra_info, f.image, f.angle_images, f.ingredients, f.side_dishes, f.nutrition,
        f.suitable_for, f.core_components, f.tags, f.recommended_dish_ids, f.is_hidden, f.is_featured, num(d.sortOrder, 'sortOrder', ++di), now(),
      ),
    );
    if (portions) stmts.push(...portionStatements(c.env.DB, menuId, id, portions));
    dishCount++;
  }
  // D1 batch limit safety: chunk.
  for (let i = 0; i < stmts.length; i += 50) await c.env.DB.batch(stmts.slice(i, i + 50));
  await touchMenu(c.env.DB, menuId);
  const counts = { categories: inCats.length, dishes: dishCount, levels: inLevels.length };
  await audit(c.env.DB, u.id, 'catalog.import', 'menu', menuId, counts);
  return c.json({ ok: true, ...counts });
});
