-- Part of a full project snapshot, outside the published document graph.
CREATE TABLE IF NOT EXISTS recovery_drafts (
  id TEXT PRIMARY KEY,
  copy_key TEXT NOT NULL UNIQUE,
  snapshot TEXT NOT NULL
);
