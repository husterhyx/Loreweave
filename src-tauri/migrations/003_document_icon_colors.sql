ALTER TABLE documents ADD COLUMN icon_color TEXT NOT NULL DEFAULT '#d7d4dc';

UPDATE documents
SET icon = CASE kind
  WHEN 'setting' THEN 'notebook-pen'
  WHEN 'note' THEN 'scroll-text'
  WHEN 'flag' THEN 'flag'
  ELSE 'file-text'
END
WHERE icon = 'file-text';
