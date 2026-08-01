CREATE TABLE IF NOT EXISTS directories (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('setting', 'body', 'note', 'flag')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(kind, title)
);

ALTER TABLE documents ADD COLUMN directory_id TEXT REFERENCES directories(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_documents_directory_id ON documents(directory_id);
