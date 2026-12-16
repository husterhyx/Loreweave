-- Local story events survive synced document replacement.
CREATE TABLE IF NOT EXISTS project_timeline (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
