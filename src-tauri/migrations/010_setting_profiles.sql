-- Local project data. Sync temporarily replaces documents during reconciliation.
CREATE TABLE IF NOT EXISTS setting_profiles (
  document_id TEXT PRIMARY KEY NOT NULL,
  profile TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS setting_types (
  name TEXT PRIMARY KEY NOT NULL,
  base TEXT NOT NULL
);
-- A desktop preference shared by all documents of a custom type. MCP recovery
-- can rebuild setting_types in a single transaction without resetting colors.
CREATE TABLE IF NOT EXISTS setting_type_colors (
  name TEXT PRIMARY KEY NOT NULL REFERENCES setting_types(name) DEFERRABLE INITIALLY DEFERRED,
  color TEXT NOT NULL
);
