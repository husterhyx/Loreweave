CREATE TABLE IF NOT EXISTS document_references (
  source_document_id TEXT NOT NULL,
  target_document_id TEXT NOT NULL,
  PRIMARY KEY (source_document_id, target_document_id)
);

CREATE INDEX IF NOT EXISTS idx_document_references_target ON document_references(target_document_id);
