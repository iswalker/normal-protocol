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
