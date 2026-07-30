UPDATE documents
SET icon = CASE
  WHEN kind = 'setting' AND icon IN ('file-text', 'book-open') THEN 'notebook-pen'
  WHEN kind = 'note' AND icon IN ('file-text', 'notebook-pen') THEN 'scroll-text'
  WHEN kind = 'flag' AND icon = 'file-text' THEN 'flag'
  ELSE icon
END;
