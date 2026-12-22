use super::{copy_directory_recursively, InitializationRecord, INITIALIZATION_RECORD_FILE};
use rusqlite::{Connection, OpenFlags};
use sha2::{Digest, Sha256};
use std::{fs, io, path::Path};
use uuid::Uuid;

// Use author-visible content, not the app version, SQLite page layout, or timestamps.
// Identical editions share a project ID across installations, including after sync.
fn edition(dir: &Path) -> Result<String, Box<dyn std::error::Error>> {
    let db = Connection::open_with_flags(
        dir.join("loreweave.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let mut hash = Sha256::new();
    for query in [
        "SELECT json_array(id,title,kind,sort_order) FROM directories ORDER BY id",
        "SELECT json_array(id,title,kind,icon,icon_color,directory_id,sort_order,content) FROM documents ORDER BY id",
    ] {
        let mut stmt = db.prepare(query)?;
        for row in stmt.query_map([], |row| row.get::<_, String>(0))? {
            hash.update(row?.as_bytes());
            hash.update([0]);
        }
    }
    let mut images = fs::read_dir(dir.join("assets"))?
        .map(|e| e.map(|entry| entry.path()))
        .collect::<io::Result<Vec<_>>>()?;
    images.sort();
    for image in images {
        if image.is_file() {
            hash.update(image.file_name().unwrap().as_encoded_bytes());
            hash.update([0]);
            hash.update(Sha256::digest(fs::read(image)?));
        }
    }
    Ok(format!("help-{:x}", hash.finalize()))
}

pub(super) fn install_on_startup(root: &Path) -> Result<(), Box<dyn std::error::Error>> {
    // Development restarts see intermediate edits to the bundled guide.
    if cfg!(debug_assertions) {
        return Ok(());
    }
    if let Some(source) = super::bundled_project_source("help-project") {
        install(root, &source)?;
    }
    Ok(())
}

fn install(root: &Path, source: &Path) -> Result<(), Box<dyn std::error::Error>> {
    let parent = root.parent().ok_or("Missing data directory")?;
    let record_path = parent.join(INITIALIZATION_RECORD_FILE);
    let mut record: InitializationRecord = serde_json::from_slice(&fs::read(&record_path)?)?;
    let id = edition(source)?;
    if record.bundled_projects.contains(&id) {
        return Ok(());
    }
    let target = root.join(&id);
    let legacy = root.join("help-project");
    // A pre-1.10.1 installation may already contain this edition under the old ID.
    let already_installed =
        target.try_exists()? || (legacy.is_dir() && edition(&legacy).is_ok_and(|old| old == id));
    if !already_installed {
        // Stage outside local-projects. A partial copy must not become a visible project.
        let stage = parent.join(format!(".help-{}", Uuid::new_v4()));
        fs::create_dir(&stage)?;
        let result = (|| -> Result<(), Box<dyn std::error::Error>> {
            fs::copy(source.join("project.json"), stage.join("project.json"))?;
            fs::copy(
                source.join("loreweave.sqlite"),
                stage.join("loreweave.sqlite"),
            )?;
            copy_directory_recursively(&source.join("assets"), &stage.join("assets"))?;
            fs::rename(&stage, &target)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&stage);
        }
        result?;
    }
    // Remember even a subsequently renamed or deleted copy. If this write fails,
    // the deterministic target above also makes the next launch safe to retry.
    record.bundled_projects.push(id);
    let temp = parent.join(format!(".initialization-{}.tmp", Uuid::new_v4()));
    fs::write(&temp, serde_json::to_vec_pretty(&record)?)?;
    if let Err(error) = fs::rename(&temp, record_path) {
        let _ = fs::remove_file(temp);
        return Err(error.into());
    }
    Ok(())
}

#[cfg(test)]
#[test]
#[ignore = "run separately with npm run test:help to own the process-wide projects root"]
fn verified_backup() {
    use super::{
        bundled_project_source, export_project, import_project, list_documents, list_image_assets,
    };
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("local-projects");
    super::TEST_PROJECTS_ROOT.set(root.clone()).unwrap();
    let source = bundled_project_source("help-project").unwrap();
    let id = edition(&source).unwrap();
    copy_directory_recursively(&source, &root.join(&id)).unwrap();
    let path = temp.path().join(format!(
        "Loreweave-help-{}.loreweave",
        env!("CARGO_PKG_VERSION")
    ));
    export_project(id.clone(), path.to_string_lossy().into()).unwrap();
    let restored = import_project(path.to_string_lossy().into()).unwrap();
    assert_ne!(id, restored.id);
    assert!(
        restored
            .name
            .starts_with(&format!("帮助 {}｜", env!("CARGO_PKG_VERSION"))),
        "Run node scripts/update-bundled-help.mjs to update the bundled help title"
    );
    assert_eq!(
        restored.name,
        fs::read_to_string(source.join("project.json")).unwrap()
    );
    let docs = list_documents(restored.id.clone()).unwrap();
    assert!(docs.iter().any(|d| d.content.contains("get_relations")));
    let images = list_image_assets(restored.id.clone()).unwrap();
    assert!(!images.is_empty());
    assert_eq!(edition(&root.join(&restored.id)).unwrap(), id);
    if let Some(out) = std::env::var_os("LOREWEAVE_HELP_OUTPUT_DIR") {
        let target = Path::new(&out).join(path.file_name().unwrap());
        fs::copy(&path, &target).unwrap();
        println!(
            "Verified {} ({} documents, {} images)",
            target.display(),
            docs.len(),
            images.len()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project_store::{bundled_project_source, initialize_bundled_projects};
    use std::path::PathBuf;

    struct Sandbox(PathBuf);
    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn fixture() -> (Sandbox, PathBuf, PathBuf) {
        let temp = Sandbox(std::env::temp_dir().join(format!("lw-help-{}", Uuid::new_v4())));
        let root = temp.0.join("local-projects");
        fs::create_dir_all(&root).unwrap();
        let source = temp.0.join("template");
        copy_directory_recursively(&bundled_project_source("help-project").unwrap(), &source)
            .unwrap();
        (temp, root, source)
    }

    #[cfg(debug_assertions)]
    #[test]
    fn development_startup_skips_help_and_preserves_existing_projects() {
        let (temp, root, _) = fixture();
        initialize_bundled_projects(&root).unwrap();
        let record = temp.0.join(INITIALIZATION_RECORD_FILE);
        let before = fs::read(&record).unwrap();
        install_on_startup(&root).unwrap();
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        assert!(root.join("example-project/project.json").is_file());

        let existing = root.join("help-project");
        fs::create_dir(&existing).unwrap();
        fs::write(existing.join("project.json"), "我的帮助笔记").unwrap();
        install_on_startup(&root).unwrap();
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        assert_eq!(
            fs::read_to_string(existing.join("project.json")).unwrap(),
            "我的帮助笔记"
        );
        assert_eq!(fs::read(record).unwrap(), before);
    }

    #[test]
    fn first_install_once_then_only_when_content_changes() {
        let (_temp, root, source) = fixture();
        initialize_bundled_projects(&root).unwrap();
        install(&root, &source).unwrap();
        let original = root.join(edition(&source).unwrap());
        assert!(original.join("project.json").is_file());
        assert!(root.join("example-project/project.json").is_file());
        fs::write(original.join("project.json"), "我的笔记").unwrap();
        let db = Connection::open(source.join("loreweave.sqlite")).unwrap();
        db.execute("UPDATE documents SET updated_at='later'", [])
            .unwrap();
        install(&root, &source).unwrap();
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        db.execute(
            "UPDATE documents SET title='新版入门' WHERE sort_order=0",
            [],
        )
        .unwrap();
        install(&root, &source).unwrap();
        let new = root.join(edition(&source).unwrap());
        assert_ne!(new, original);
        assert_eq!(
            fs::read_to_string(original.join("project.json")).unwrap(),
            "我的笔记"
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), 3);
        fs::remove_dir_all(&new).unwrap();
        install(&root, &source).unwrap();
        assert!(!new.exists());
    }

    #[test]
    fn upgrade_preserves_edits_and_welcome_state_and_retries_an_incomplete_copy() {
        let (temp, root, source) = fixture();
        let legacy = root.join("help-project");
        copy_directory_recursively(&source, &legacy).unwrap();
        let old = Connection::open(legacy.join("loreweave.sqlite")).unwrap();
        old.execute("UPDATE documents SET title='我的批注'", [])
            .unwrap();
        let record = temp.0.join(INITIALIZATION_RECORD_FILE);
        fs::write(&record, r#"{"appVersion":"1.2.0","initializedAt":42,"bundledProjects":["help-project"],"welcomeShown":true}"#).unwrap();
        let name = source.join("project.json");
        fs::remove_file(&name).unwrap();
        assert!(install(&root, &source).is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::write(name, "新版帮助").unwrap();
        install(&root, &source).unwrap();
        install(&root, &source).unwrap();
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        assert_eq!(
            old.query_row("SELECT title FROM documents LIMIT 1", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "我的批注"
        );
        let saved: InitializationRecord =
            serde_json::from_slice(&fs::read(record).unwrap()).unwrap();
        assert!(saved.welcome_shown);
        assert_eq!(saved.initialized_at, 42);
        assert_eq!(saved.bundled_projects.len(), 2);
        assert!(!root.join("example-project").exists());
    }

    #[test]
    fn identical_legacy_help_is_not_duplicated_and_asset_changes_count() {
        let (_temp, root, source) = fixture();
        let legacy = root.join("help-project");
        copy_directory_recursively(&source, &legacy).unwrap();
        initialize_bundled_projects(&root).unwrap();
        install(&root, &source).unwrap();
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::write(source.join("assets/new.png"), b"example").unwrap();
        install(&root, &source).unwrap();
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
    }
}
