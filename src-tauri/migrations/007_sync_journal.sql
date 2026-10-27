-- The companion Rust migration installs snapshot triggers and seeds existing rows.
-- Business changes and their journal events always commit together.
CREATE TABLE IF NOT EXISTS sync_context (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  enabled INTEGER NOT NULL,
  device TEXT NOT NULL,
  clock INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sync_journal (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT UNIQUE NOT NULL,
  kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  modified_ms INTEGER NOT NULL,
  deleted INTEGER NOT NULL,
  payload TEXT NOT NULL
);
