//! A single idle SQLite reader. Reuse only digest pairs, never project content.
//! The connection is taken out while in use. No lock is held across a review.
use super::*;
use parking_lot::Mutex;
use std::collections::VecDeque;

static IDLE: Mutex<Option<Reader>> = Mutex::new(None);

pub(super) struct Reader {
    project: String,
    c: Connection,
    version: i64,
    pages: VecDeque<(String, Value, Value)>,
}
pub(crate) fn clear() {
    IDLE.lock().take();
}

impl Reader {
    pub(super) fn open(id: &str) -> Result<Self> {
        let cached = IDLE.lock().take();
        if let Some(r) = cached.filter(|r| {
            r.project == id
                && store::project_path(id).is_ok_and(|p| p.join("loreweave.sqlite").is_file())
        }) {
            return Ok(r);
        }
        let c = store::open_database(id)?;
        c.pragma_update(None, "query_only", true).map_err(err)?;
        Ok(Self {
            project: id.to_owned(),
            c,
            version: -1,
            pages: VecDeque::new(),
        })
    }
    pub(super) fn query(mut self, a: &Value) -> Result<Value> {
        let result = self.read(a)?;
        *IDLE.lock() = Some(self);
        Ok(result)
    }
    fn read(&mut self, a: &Value) -> Result<Value> {
        // data_version only has meaning between reads on this same connection.
        let tx = self.c.transaction().map_err(err)?;
        tx.query_row("SELECT 1 FROM sqlite_schema LIMIT 1", [], |_| Ok(()))
            .map_err(err)?;
        let version = tx
            .pragma_query_value(None, "data_version", |r| r.get::<_, i64>(0))
            .map_err(err)?;
        if version != self.version {
            self.pages.clear();
            self.version = version;
        }
        let mut scope = a.clone();
        let known = scope.as_object_mut().and_then(|m| m.remove("knownDigest"));
        let key = doc::hash(&scope);
        if let Some((_, digest, result)) = self
            .pages
            .iter()
            .find(|(k, d, _)| *k == key && known.as_ref() == Some(d))
        {
            return Ok(json!({"unchanged":true,"digest":digest,"resultDigest":result}));
        }
        let out = reviews::read(&tx, a, "get_review_context")?;
        if out["digest"].is_string() && out["resultDigest"].is_string() {
            self.pages.retain(|(k, _, _)| *k != key);
            if self.pages.len() == 32 {
                self.pages.pop_front();
            }
            self.pages
                .push_back((key, out["digest"].clone(), out["resultDigest"].clone()));
        }
        Ok(out)
    }
}

#[test]
fn external_edits_and_budget_changes_invalidate_reviews() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("test.sqlite");
    let writer = Connection::open(&path).unwrap();
    store::migrate_documents(&writer).unwrap();
    writer
        .execute(
            "INSERT INTO documents (id,title,kind,content) VALUES ('a','旅店','body','风雪')",
            [],
        )
        .unwrap();
    let mut r = Reader {
        project: "demo".into(),
        c: Connection::open(path).unwrap(),
        version: -1,
        pages: VecDeque::new(),
    };
    let first = r.read(&json!({})).unwrap();
    let again = json!({"knownDigest":first["digest"]});
    assert_eq!(r.read(&again).unwrap()["unchanged"], true);
    assert!(r
        .read(&json!({"knownDigest":first["digest"],"visibleOnly":true}))
        .is_err());
    writer
        .execute("UPDATE documents SET content='雪停了'", [])
        .unwrap();
    assert_ne!(r.read(&again).unwrap()["unchanged"], true);
    assert_eq!(r.pages.len(), 1);
}
