-- Independent of the synced document tables.
CREATE TABLE IF NOT EXISTS project_reviews (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
