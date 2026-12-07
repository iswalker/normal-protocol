CREATE TABLE IF NOT EXISTS intakes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  item        TEXT NOT NULL,
  brand       TEXT,
  daily_qty   REAL,
  source      TEXT,
  payment     TEXT,
  listing_id  TEXT
);

-- Price Records: what an Inventory item can be bought for (created on first use by functions/api/price-records.js too).
-- inventory_items.price_record_id (INTEGER, nullable) holds the record an item is costed from.
CREATE TABLE IF NOT EXISTS price_records (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id        INTEGER NOT NULL,
  merchant       TEXT    NOT NULL DEFAULT '',
  price          REAL,
  autoship_rate  REAL,
  autoship_price REAL,
  bottle_size    REAL,
  pack_count     REAL,
  sort_order     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_price_records_item ON price_records(item_id);

-- price_records.type (TEXT, '' by default): 'annual_sale' | 'off_cycle_sale' | 'anyday' -- which Inventory column the record's merchant feeds.

-- Payment Stacks: a merchant's stackable discounts, built from layers; a price record points at one with
-- price_records.payment_stack_id (INTEGER, nullable). Created on first use by functions/api/payment-stacks.js too.
CREATE TABLE IF NOT EXISTS payment_stacks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  merchant   TEXT    NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS stack_layers (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  stack_id         INTEGER NOT NULL,
  name             TEXT    NOT NULL DEFAULT '',
  percent          REAL,
  affects_subtotal INTEGER NOT NULL DEFAULT 0,
  sort_order       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_stack_layers_stack ON stack_layers(stack_id);
-- payment_stacks.month (TEXT, '' by default): the Month a stack is associated with ("Black Friday", "Prime Day", "November", ...).
-- stack_layers.excluded_brands (TEXT, '[]' by default): JSON array of Brand names (price_records.brand, case ignored) this layer does NOT apply to.
--   Shared: every layer with the same Merchant + Name + % (any of that merchant's stacks) uses ONE list, kept in
--   layer_exclusions (layer_key = 'merchant|name|percent' lower-cased, merchant, name, percent, excluded_brands JSON). The API resolves it
--   onto each layer; until a key has a row, the layers' own columns are merged. Rows with no layer left are deleted.
CREATE TABLE IF NOT EXISTS layer_exclusions (
  layer_key       TEXT PRIMARY KEY,
  merchant        TEXT NOT NULL DEFAULT '',
  name            TEXT NOT NULL DEFAULT '',
  percent         REAL,
  excluded_brands TEXT NOT NULL DEFAULT '[]'
);
--   (stack_layers.excluded_items, the older JSON array of inventory_items ids, is no longer read or written.)
-- price_records.brand (TEXT, '' by default): the product's Brand (free text), first column of the Price Records window.

-- Merchants: the central list (Inventory > Merchants). One row per merchant name (case ignored); price_records.merchant and
-- payment_stacks.merchant point at it by name. lead_time = days as text ("7" or "1-2"), '' = unknown. Filled on first read from the
-- merchants already on price records / stacks; a merchant typed on a price record is added by the page.
CREATE TABLE IF NOT EXISTS merchants (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  name      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  lead_time TEXT NOT NULL DEFAULT '',
  notes     TEXT NOT NULL DEFAULT ''
);
