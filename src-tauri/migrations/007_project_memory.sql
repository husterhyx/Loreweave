-- Local-only, survives the sync materializer's delete/reinsert of documents.
-- Missing sources remain reviewable. No foreign key cascade or sync triggers.
CREATE TABLE IF NOT EXISTS project_profile (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_memories (
    id TEXT PRIMARY KEY NOT NULL,
    data TEXT NOT NULL
);
