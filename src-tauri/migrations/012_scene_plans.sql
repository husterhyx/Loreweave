-- Unplaced scenes are project notes, never chapters or story facts.
CREATE TABLE IF NOT EXISTS scene_plans (
    id TEXT PRIMARY KEY NOT NULL,
    data TEXT NOT NULL
);
