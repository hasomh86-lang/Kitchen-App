-- Portions: one dish, several servings (calorie levels or sizes).
--
-- A level is defined once per menu ("350 kcal", "Large"). A dish offers a portion
-- for any of the menu's levels, or a custom portion of its own (level_id NULL and
-- its own label). Each portion carries its own nutrition and weighed ingredients.
--
-- Additive only: no existing table changes, and a dish without portions behaves
-- exactly as before (its own nutrition / ingredients / side_dishes columns).

CREATE TABLE portion_levels (
  id TEXT PRIMARY KEY,
  menu_id TEXT NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '{"en":"","ar":""}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_portion_levels_menu ON portion_levels(menu_id, sort_order);

CREATE TABLE dish_portions (
  id TEXT PRIMARY KEY,
  dish_id TEXT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  menu_id TEXT NOT NULL REFERENCES menus(id) ON DELETE CASCADE,
  level_id TEXT REFERENCES portion_levels(id) ON DELETE SET NULL,
  label TEXT NOT NULL DEFAULT '{"en":"","ar":""}',          -- shown when level_id is NULL
  nutrition TEXT NOT NULL DEFAULT '{"calories":0,"protein":0,"fat":0,"carbohydrates":0,"fiber":0}',
  ingredients TEXT NOT NULL DEFAULT '[]',                   -- [{"name":{"en":"","ar":""},"amount":120,"unit":"g"}]
  side_dishes TEXT NOT NULL DEFAULT '[]',                   -- same shape as ingredients
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_dish_portions_dish ON dish_portions(dish_id, sort_order);
CREATE INDEX idx_dish_portions_menu ON dish_portions(menu_id);
-- A dish offers at most one portion per level.
CREATE UNIQUE INDEX idx_dish_portions_level ON dish_portions(dish_id, level_id) WHERE level_id IS NOT NULL;
