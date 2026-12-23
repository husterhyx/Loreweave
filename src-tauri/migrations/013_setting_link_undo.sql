-- Local undo metadata only. Keep at most one batch per setting, without manuscript text.
CREATE TABLE IF NOT EXISTS setting_link_undo (
    setting_id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    entries TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS drop_setting_link_undo AFTER DELETE ON documents
WHEN OLD.kind='setting'
BEGIN
    DELETE FROM setting_link_undo WHERE setting_id=OLD.id;
END;
