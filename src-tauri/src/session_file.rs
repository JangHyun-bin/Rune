use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::Path;
use std::sync::Mutex;

// 같은 app에서 실행 중인 저장과 삭제는 확인한 session file만 교체.
static SESSION_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Serialize)]
pub struct StoredSnapshot {
    pub revision: String,
    pub snapshot: Option<Value>,
}

fn revision(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) if !metadata.is_file() => {
            return Err(format!("Not a session file: {}", path.display()))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!(
                "Inspect session file '{}' failed: {error}",
                path.display()
            ))
        }
        _ => {}
    }
    std::fs::read(path)
        .map(Some)
        .map_err(|error| format!("Read session file '{}' failed: {error}", path.display()))
}

pub fn load(path: &Path) -> Result<Option<StoredSnapshot>, String> {
    Ok(read(path)?.map(|bytes| StoredSnapshot {
        revision: revision(&bytes),
        snapshot: serde_json::from_slice(&bytes).ok(),
    }))
}

fn checked_read(path: &Path, expected: Option<&str>) -> Result<Option<Vec<u8>>, String> {
    let bytes = read(path)?;
    if bytes.as_deref().map(revision).as_deref() != expected {
        return Err(format!(
            "Session file changed since startup or last save: {}",
            path.display()
        ));
    }
    Ok(bytes)
}

// 복구 원본을 건드리기 전에 해석할 수 없는 bytes를 별도 file로 보존.
pub fn preserve(path: &Path, expected: &str, prefix: &str) -> Result<String, String> {
    let _guard = SESSION_LOCK.lock().map_err(|error| error.to_string())?;
    let bytes = checked_read(path, Some(expected))?.ok_or("Missing session file")?;
    let parent = path.parent().ok_or("Missing session directory")?;
    let mut copy = tempfile::Builder::new()
        .prefix(prefix)
        .suffix(".json")
        .tempfile_in(parent)
        .map_err(|error| format!("Create session backup failed: {error}"))?;
    copy.write_all(&bytes)
        .and_then(|_| copy.as_file().sync_all())
        .map_err(|error| format!("Write session backup failed: {error}"))?;
    let (_, saved) = copy
        .keep()
        .map_err(|error| format!("Keep session backup failed: {error}"))?;
    Ok(saved.to_string_lossy().into_owned())
}

pub fn save(path: &Path, snapshot: &Value, expected: Option<&str>) -> Result<String, String> {
    let source = serde_json::to_vec(snapshot)
        .map_err(|error| format!("serialize Hot Exit recovery failed: {error}"))?;
    replace(path, &source, expected)?.ok_or_else(|| {
        format!(
            "Recovery file changed since startup or last save: {}",
            path.display()
        )
    })
}

/// None means another writer won. Never replace unobserved session data.
pub fn replace(
    path: &Path,
    source: &[u8],
    expected: Option<&str>,
) -> Result<Option<String>, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            format!(
                "create session directory failed '{}': {error}",
                parent.display()
            )
        })?;
    }
    let temp = crate::fs_ops::stage_bytes(path, source)?;
    let _guard = SESSION_LOCK.lock().map_err(|error| error.to_string())?;
    if read(path)?.as_deref().map(revision).as_deref() != expected {
        return Ok(None);
    }
    if expected.is_none() {
        if let Err(error) = temp.persist_noclobber(path) {
            if error.error.kind() == std::io::ErrorKind::AlreadyExists {
                return Ok(None);
            }
            return Err(format!("Create session file failed: {error}"));
        }
    } else {
        crate::fs_ops::commit_temp(path, temp)?;
    }
    Ok(Some(revision(source)))
}

pub fn clear(path: &Path, expected: &str) -> Result<bool, String> {
    let _guard = SESSION_LOCK.lock().map_err(|error| error.to_string())?;
    let Some(bytes) = read(path)? else {
        return Ok(true);
    };
    if revision(&bytes) != expected {
        return Ok(false);
    }
    std::fs::remove_file(path).map_err(|error| {
        format!(
            "clear Hot Exit recovery failed '{}': {error}",
            path.display()
        )
    })?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn roundtrips_and_atomically_replaces_a_recovery_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("app/hot-exit.json");
        assert!(load(&p).unwrap().is_none());
        let first = save(&p, &json!({"draft": "one"}), None).unwrap();
        let latest = json!({"draft": "two"});
        let second = save(&p, &latest, Some(&first)).unwrap();
        let loaded = load(&p).unwrap().unwrap();
        assert_eq!(loaded.revision, second);
        assert_eq!(loaded.snapshot, Some(latest));
        assert!(!clear(&p, &first).unwrap());
        assert!(clear(&p, &second).unwrap());
        assert!(clear(&p, &second).unwrap());
    }

    #[test]
    fn distinguishes_absence_from_json_null_malformed_json_and_binary_data() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("hot-exit.json");
        for bytes in [
            b"null".as_slice(),
            b"{bad",
            &[0xff, 0xfe],
            b"",
            br#"{"version":99}"#,
        ] {
            std::fs::write(&p, bytes).unwrap();
            let loaded = load(&p).unwrap().unwrap();
            let copy = preserve(&p, &loaded.revision, "hot-exit-unrecognized-").unwrap();
            assert_eq!(std::fs::read(&p).unwrap(), bytes);
            let next = save(&p, &json!({"draft":"new"}), Some(&loaded.revision)).unwrap();
            assert!(clear(&p, &next).unwrap());
            assert_eq!(std::fs::read(copy).unwrap(), bytes);
        }
    }

    #[test]
    fn refuses_changed_files_and_does_not_leave_staged_writes() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("hot-exit.json");
        let old = save(&p, &json!({"v":1}), None).unwrap();
        std::fs::write(&p, "other process").unwrap();
        assert!(preserve(&p, &old, "hot-exit-unrecognized-").is_err());
        assert!(save(&p, &json!({}), Some(&old)).is_err());
        assert!(save(&p, &json!({}), None).is_err());
        assert!(!clear(&p, &old).unwrap());
        assert_eq!(std::fs::read_to_string(p).unwrap(), "other process");
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    }

    #[test]
    fn unreadable_paths_are_not_missing_and_cannot_be_replaced() {
        let dir = tempfile::tempdir().unwrap();
        assert!(load(dir.path()).is_err());
        assert!(save(dir.path(), &json!({}), None).is_err());
        assert!(clear(dir.path(), "wrong").is_err());
        assert!(dir.path().is_dir());
    }
}
