use loreweave_sync_core::*;
use serde_json::json;
use tempfile::TempDir;

fn entity(id: &str, kind: &str, device: &str, time: i64, content: &str) -> Entity {
    Entity {
        operation_id: uuid::Uuid::new_v4().to_string(),
        project_id: "project".into(),
        id: id.into(),
        kind: kind.into(),
        version: Version {
            modified_ms: time,
            counter: 0,
            device_id: device.into(),
        },
        deleted: false,
        payload: if kind == "project" {
            json!({"name":"Story"})
        } else {
            json!({"title":id,"kind":"body","content":content,"sortOrder":0,"directoryId":null})
        },
        assets: vec![],
    }
}
fn new_store(d: &TempDir, name: &str) -> Store {
    Store::open(&d.path().join(name)).unwrap()
}
fn replicate(from: &Store, to: &mut Store) {
    for e in from.all().unwrap() {
        to.accept(&e, false).unwrap();
    }
}

#[test]
fn two_offline_devices_converge_and_preserve_losing_content() {
    let d = TempDir::new().unwrap();
    let mut a = new_store(&d, "a");
    let mut b = new_store(&d, "b");
    let mut server = new_store(&d, "server");
    let p = entity("project", "project", "a", 1, "");
    a.accept(&p, true).unwrap();
    replicate(&a, &mut b);
    let old = entity("chapter", "document", "a", 2, "original");
    a.accept(&old, true).unwrap();
    replicate(&a, &mut b);
    let one = entity("chapter", "document", "a", 10, "first device");
    let two = entity("chapter", "document", "b", 11, "second device");
    a.accept(&one, true).unwrap();
    b.accept(&two, true).unwrap();
    a.accept(&entity("other", "document", "a", 12, "independent"), true)
        .unwrap();
    replicate(&b, &mut server);
    replicate(&a, &mut server);
    replicate(&server, &mut a);
    replicate(&server, &mut b);
    assert_eq!(a.all().unwrap(), b.all().unwrap());
    assert_eq!(
        a.get(&two.key()).unwrap().unwrap().payload["content"],
        "second device"
    );
    assert!(server
        .history()
        .unwrap()
        .iter()
        .any(|h| h.entity.payload["content"] == "first device"));
    assert!(a.get("project/document/other").unwrap().is_some());
}
#[test]
fn retry_ack_does_not_drop_an_edit_made_in_flight() {
    let d = TempDir::new().unwrap();
    let mut s = new_store(&d, "db");
    let first = entity("chapter", "document", "a", 1, "one");
    let next = entity("chapter", "document", "a", 2, "two");
    assert!(s.accept(&first, true).unwrap());
    assert!(!s.accept(&first, true).unwrap());
    s.accept(&next, true).unwrap();
    s.ack(&first).unwrap();
    assert_eq!(s.pending().unwrap(), vec![next.clone()]);
    let mut tampered = first;
    tampered.payload["content"] = json!("tampered");
    assert!(s.accept(&tampered, false).is_err());
    drop(s);
    let s = new_store(&d, "db");
    assert_eq!(s.pending().unwrap(), vec![next]);
}
#[test]
fn deletion_keeps_content_in_history_but_not_permanent_tombstone() {
    let d = TempDir::new().unwrap();
    let mut s = new_store(&d, "db");
    let mut e = entity("chapter", "document", "a", 3, "recover me");
    e.deleted = true;
    s.accept(&e, true).unwrap();
    assert_eq!(s.get(&e.key()).unwrap().unwrap().payload["content"], "");
    assert_eq!(
        s.history_entity(&e.operation_id).unwrap().payload["content"],
        "recover me"
    );
    assert_eq!(s.pending().unwrap()[0].payload["content"], "recover me");
    let canonical = s.get(&e.key()).unwrap().unwrap();
    assert!(!s.accept(&canonical, false).unwrap());
    assert_eq!(s.page(0, 100).unwrap().entities[0].payload["content"], "");
    s.conn.execute("UPDATE history SET saved_at=0", []).unwrap();
    assert!(s.history().unwrap().is_empty());
}
#[test]
fn newer_child_resurrects_ancestors_without_reviving_old_siblings() {
    let mut p = entity("project", "project", "a", 10, "");
    p.deleted = true;
    let mut dir = entity("folder", "directory", "a", 9, "");
    dir.deleted = true;
    let mut child = entity("chapter", "document", "b", 11, "new");
    child.payload["directoryId"] = json!("folder");
    let old = entity("old", "document", "a", 2, "old");
    let result = visible(&[p.clone(), dir.clone(), child.clone(), old]);
    assert_eq!(result.len(), 3);
    p.version.modified_ms = 20;
    assert!(visible(&[p, dir, child]).is_empty());
}
#[test]
fn equal_time_ties_are_deterministic_and_pages_survive_restart() {
    let d = TempDir::new().unwrap();
    let mut a = new_store(&d, "a");
    let mut b = new_store(&d, "b");
    let first = entity("chapter", "document", "a", 1, "one");
    let second = entity("chapter", "document", "b", 1, "two");
    a.accept(&first, false).unwrap();
    a.accept(&second, false).unwrap();
    b.accept(&second, false).unwrap();
    b.accept(&first, false).unwrap();
    assert_eq!(a.all().unwrap(), b.all().unwrap());
    let page = a.page(0, 1).unwrap();
    assert!(page.more);
    let cursor = page.cursor;
    drop(a);
    let a = new_store(&d, "a");
    let next = a.page(cursor, 1).unwrap();
    assert!(!next.more);
    assert!(next.cursor > cursor);
}
#[test]
fn compatibility_is_independent_of_exact_application_version() {
    let mut h = Handshake {
        server_version: "1.1.0".into(),
        protocol_version: 1,
        minimum_client_version: "1.1.0".into(),
        capabilities: CAPABILITIES.iter().map(|s| s.to_string()).collect(),
        epoch: "epoch".into(),
        server_time: now_ms(),
    };
    assert!(compatible(&h, "1.1.1", "1.1.0").is_ok());
    assert!(compatible(&h, "1.0.0", "1.1.0").is_err());
    assert!(compatible(&h, "1.1.0", "1.2.0").is_err());
    h.protocol_version = 2;
    assert!(compatible(&h, "1.1.0", "1.1.0").is_err());
    h.protocol_version = 1;
    h.capabilities.pop();
    assert!(compatible(&h, "1.1.0", "1.1.0").is_err());
}
#[test]
fn backup_snapshot_restores_entities_history_and_changes_epoch() {
    let d = TempDir::new().unwrap();
    let mut s = new_store(&d, "db");
    s.accept(&entity("chapter", "document", "a", 1, "one"), false)
        .unwrap();
    s.accept(&entity("chapter", "document", "a", 2, "two"), false)
        .unwrap();
    s.snapshot(&d.path().join("backup")).unwrap();
    let backup = new_store(&d, "backup");
    assert_eq!(backup.all().unwrap(), s.all().unwrap());
    assert_eq!(backup.history().unwrap().len(), 1);
    let old = backup.meta("epoch").unwrap();
    backup.set_meta("epoch", "new-epoch").unwrap();
    assert_ne!(old, backup.meta("epoch").unwrap());
}
#[test]
fn path_and_asset_validation_rejects_traversal() {
    let mut e = entity("chapter", "document", "a", 1, "");
    e.project_id = "..".into();
    assert!(e.validate().is_err());
    e.project_id = "project".into();
    e.assets.push(Asset {
        id: "../../x".into(),
        hash: hash(b"image"),
        extension: "png".into(),
    });
    assert!(e.validate().is_err());
}

#[test]
fn newer_database_schema_cannot_be_opened_by_an_old_binary() {
    let d = TempDir::new().unwrap();
    let s = new_store(&d, "db");
    s.conn.execute_batch("PRAGMA user_version=2").unwrap();
    drop(s);
    assert!(Store::open(&d.path().join("db")).is_err());
}

#[test]
fn parent_delete_cascades_even_when_offline_children_arrive_later() {
    let d = TempDir::new().unwrap();
    let mut s = new_store(&d, "db");
    let mut p = entity("project", "project", "a", 20, "");
    p.deleted = true;
    s.accept(&p, false).unwrap();
    let old = entity("chapter", "document", "b", 10, "late offline body");
    s.accept(&old, false).unwrap();
    let deleted = s.get(&old.key()).unwrap().unwrap();
    assert!(deleted.deleted);
    assert_eq!(deleted.payload["content"], "");
    assert!(s
        .history()
        .unwrap()
        .iter()
        .any(|h| h.entity.payload["content"] == "late offline body"));
    let new = entity("chapter", "document", "b", 21, "later edit");
    s.accept(&new, false).unwrap();
    assert_eq!(visible(&s.all().unwrap()).len(), 2);
}
