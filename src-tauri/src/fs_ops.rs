use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

/// UTF-8 텍스트 파일을 읽는다.
pub fn read_text_file(path: &Path) -> Result<String, String> {
    fs::read_to_string(path).map_err(|e| format!("read failed '{}': {e}", path.display()))
}

// Rune 내부에서 원문 비교와 교체 사이에 다른 저장이 끼어들지 않도록 묶음.
// 임시 file 쓰기와 fsync는 lock 밖에서 수행. 다른 process의 쓰기는 통제할 수 없음.
static COMMIT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

// rename은 symlink의 대상 대신 link 자체를 교체. 대상과 link를 모두 보존하고 초안은 Save As로 저장.
fn replaceable_file(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_symlink() => Err(format!(
            "Cannot replace a symlink. Use Save As to choose a regular file: {}",
            path.display()
        )),
        Ok(meta) if !meta.is_file() => Err(format!("Not a regular file: {}", path.display())),
        // A writable directory can allow rename over a read-only document.
        // Check the destination both before staging and immediately before commit.
        Ok(meta) if meta.permissions().readonly() => Err(format!(
            "Read-only file. Use Save As to keep your changes: {}",
            path.display()
        )),
        Ok(meta) => Ok(Some(meta)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Inspect file '{}' failed: {e}", path.display())),
    }
}

pub(crate) fn stage_bytes(path: &Path, bytes: &[u8]) -> Result<tempfile::NamedTempFile, String> {
    let existing = replaceable_file(path)?;
    let parent = path.parent().ok_or_else(|| format!("invalid path: {}", path.display()))?;
    let mut temp = tempfile::Builder::new()
        .prefix(".rune-")
        .tempfile_in(parent)
        .map_err(|e| format!("create temp failed '{}': {e}", path.display()))?;
    temp.write_all(bytes)
        .map_err(|e| format!("write temp failed '{}': {e}", path.display()))?;
    if let Some(metadata) = existing {
        temp.as_file().set_permissions(metadata.permissions())
            .map_err(|e| format!("set permissions failed '{}': {e}", path.display()))?;
    }
    temp.as_file().sync_all()
        .map_err(|e| format!("sync failed '{}': {e}", path.display()))?;
    Ok(temp)
}

pub(crate) fn commit_temp(path: &Path, temp: tempfile::NamedTempFile) -> Result<(), String> {
    replaceable_file(path)?;
    temp.persist(path)
        .map(|_| ())
        .map_err(|e| format!("rename failed '{}': {}", path.display(), e.error))
}

pub fn write_text_file_atomic(path: &Path, contents: &str) -> Result<(), String> {
    write_bytes_atomic(path, contents.as_bytes())
}

pub fn write_text_file_if_unchanged(
    path: &Path,
    expected_contents: Option<&str>,
    contents: &str,
) -> Result<bool, String> {
    let temp = stage_bytes(path, contents.as_bytes())?;
    let _guard = COMMIT_LOCK.lock().map_err(|e| e.to_string())?;
    let Some(expected) = expected_contents else {
        return match temp.persist_noclobber(path) {
            Ok(_) => Ok(true),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
            Err(e) => Err(format!("create failed '{}': {}", path.display(), e.error)),
        };
    };
    match fs::read_to_string(path) {
        Ok(current) if current == expected => commit_temp(path, temp).map(|_| true),
        Ok(_) => Ok(false),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("read failed '{}': {error}", path.display())),
    }
}

fn write_bytes_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let temp = stage_bytes(path, bytes)?;
    let _guard = COMMIT_LOCK.lock().map_err(|e| e.to_string())?;
    commit_temp(path, temp)
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PublishAsset {
    pub source_path: String,
    pub relative_path: String,
}

const PUBLICATION_MARKER: &str = ".rune-publication";

fn safe_relative_asset_path(path: &str) -> Result<PathBuf, String> {
    let value = Path::new(path);
    if value.is_absolute()
        || value.components().any(|component| !matches!(component, std::path::Component::Normal(_)))
    {
        return Err(format!("invalid publish asset path: {path}"));
    }
    Ok(value.to_path_buf())
}

pub(crate) fn stage_publication_assets(
    canonical_root: &Path,
    destination: &Path,
    assets: &[PublishAsset],
) -> Result<(), String> {
    for asset in assets {
        let relative = safe_relative_asset_path(&asset.relative_path)?;
        let source = Path::new(&asset.source_path);
        if !source.is_file() {
            return Err(format!("publish asset is not a readable file: {}", source.display()));
        }
        let canonical_source = fs::canonicalize(source)
            .map_err(|error| format!("resolve publish asset failed '{}': {error}", source.display()))?;
        if !canonical_source.starts_with(canonical_root) {
            return Err(format!("publish asset is outside workspace: {}", source.display()));
        }
        let target = destination.join(relative);
        if let Some(directory) = target.parent() {
            fs::create_dir_all(directory)
                .map_err(|error| format!("create publish asset directory failed '{}': {error}", directory.display()))?;
        }
        fs::copy(&canonical_source, &target)
            .map_err(|error| format!("copy publish asset failed '{}' -> '{}': {error}", source.display(), target.display()))?;
    }
    Ok(())
}

pub(crate) fn validate_publish_output(
    root: &Path,
    path: &Path,
    extensions: &[&str],
    protected_paths: &[String],
) -> Result<PathBuf, String> {
    if !path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|value| extensions.iter().any(|extension| value.eq_ignore_ascii_case(extension)))
    {
        return Err(format!(
            "publish output must use one of these extensions: {}",
            extensions.iter().map(|value| format!(".{value}")).collect::<Vec<_>>().join(", ")
        ));
    }
    let parent = path.parent().ok_or_else(|| format!("invalid publish path: {}", path.display()))?;
    let canonical_root = fs::canonicalize(root)
        .map_err(|error| format!("resolve workspace root failed '{}': {error}", root.display()))?;
    let mut existing_parent = parent;
    while !existing_parent.exists() {
        existing_parent = existing_parent.parent()
            .ok_or_else(|| format!("publish path is outside workspace: {}", path.display()))?;
    }
    let canonical_existing_parent = fs::canonicalize(existing_parent)
        .map_err(|error| format!("resolve publish directory failed '{}': {error}", existing_parent.display()))?;
    if !canonical_existing_parent.starts_with(&canonical_root) {
        return Err(format!("publish path is outside workspace: {}", path.display()));
    }
    if path.exists() || path.is_symlink() {
        let metadata = fs::symlink_metadata(path)
            .map_err(|error| format!("inspect publish output failed '{}': {error}", path.display()))?;
        if metadata.file_type().is_symlink() {
            return Err(format!("publish output may not be a symlink: {}", path.display()));
        }
        let canonical_output = fs::canonicalize(path)
            .map_err(|error| format!("resolve publish output failed '{}': {error}", path.display()))?;
        for protected in protected_paths {
            if fs::canonicalize(protected).is_ok_and(|source| source == canonical_output) {
                return Err(format!("publish output would overwrite a source file: {}", path.display()));
            }
        }
    }
    fs::create_dir_all(parent).map_err(|error| format!("create publish directory failed '{}': {error}", parent.display()))?;
    let canonical_parent = fs::canonicalize(parent)
        .map_err(|error| format!("resolve publish directory failed '{}': {error}", parent.display()))?;
    if !canonical_parent.starts_with(&canonical_root) {
        return Err(format!("publish path is outside workspace: {}", path.display()));
    }
    Ok(canonical_root)
}

pub(crate) enum PublicationSource<'a> {
    Document,
    Project(Option<&'a str>),
}

impl PublicationSource<'_> {
    // Keep Rune saves out of the final manifest check and replacement.
    // An external writer may still race the filesystem rename.
    pub(crate) fn lock_for_commit(
        &self,
        root: &Path,
        output: &Path,
    ) -> Result<std::sync::MutexGuard<'static, ()>, String> {
        let guard = COMMIT_LOCK.lock().map_err(|e| e.to_string())?;
        replaceable_file(output)?;
        if let Self::Project(expected) = self {
            let current = match fs::read_to_string(root.join(".rune-project.json")) {
                Ok(value) => Some(value),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                Err(error) => return Err(format!("read project manifest failed: {error}")),
            };
            if current.as_deref() != *expected {
                return Err("PROJECT_MANIFEST_CONFLICT".into());
            }
        }
        Ok(guard)
    }
}

/// HTML과 복사된 asset 디렉터리를 한 publication 단위로 교체한다.
/// asset 준비가 실패하면 기존 HTML과 asset은 그대로 남는다.
pub fn publish_html(
    root: &Path,
    path: &Path,
    contents: &str,
    assets: &[PublishAsset],
    protected_paths: &[String],
    manifest_source: Option<&str>,
) -> Result<(), String> {
    let canonical_root = validate_publish_output(root, path, &["html"], protected_paths)?;
    publish_html_bundle(
        &canonical_root, path, contents, assets, protected_paths, PublicationSource::Project(manifest_source),
    )
}

pub fn publish_document_html(
    workspace_root: Option<&Path>,
    source: Option<&Path>,
    path: &Path,
    contents: &str,
    assets: &[PublishAsset],
) -> Result<(), String> {
    let parent = path.parent().ok_or("Missing export directory")?;
    let protected: Vec<String> = source.iter().map(|path| path.to_string_lossy().into_owned()).collect();
    let output_root = validate_publish_output(parent, path, &["html"], &protected)?;
    let asset_root = if assets.is_empty() {
        output_root
    } else {
        let source = fs::canonicalize(source.ok_or("Save the document before exporting local images")?)
            .map_err(|error| format!("resolve source document failed: {error}"))?;
        let root = workspace_root.and_then(|root| fs::canonicalize(root).ok())
            .filter(|root| source.starts_with(root));
        root.or_else(|| source.parent().map(Path::to_path_buf)).ok_or("Missing document directory")?
    };
    publish_html_bundle(&asset_root, path, contents, assets, &protected, PublicationSource::Document)
}

fn managed_assets(path: &Path) -> bool {
    let marker = path.join(PUBLICATION_MARKER);
    path.is_dir() && !path.is_symlink() && !marker.is_symlink()
        && fs::read_to_string(marker).is_ok_and(|value| value == "Rune project assets\n")
}

fn publish_html_bundle(
    canonical_root: &Path,
    path: &Path,
    contents: &str,
    assets: &[PublishAsset],
    protected_paths: &[String],
    source: PublicationSource,
) -> Result<(), String> {
    static PUBLISH_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = PUBLISH_LOCK.lock().map_err(|e| e.to_string())?;
    let parent = path.parent().ok_or_else(|| format!("invalid publish path: {}", path.display()))?;
    let stem = path.file_stem().and_then(|value| value.to_str()).filter(|value| !value.is_empty())
        .ok_or_else(|| format!("invalid publish filename: {}", path.display()))?;
    let target_assets = parent.join(format!("{stem}.assets"));
    let backup_assets = parent.join(format!(".{stem}.assets.backup"));

    if backup_assets.exists() || backup_assets.is_symlink() {
        if target_assets.exists() || target_assets.is_symlink() || !managed_assets(&backup_assets) {
            return Err(format!("publish backup already exists: {}", backup_assets.display()));
        }
        fs::rename(&backup_assets, &target_assets)
            .map_err(|error| format!("restore interrupted publish failed: {error}"))?;
    }
    if target_assets.exists() || target_assets.is_symlink() {
        if !managed_assets(&target_assets) {
            return Err(format!(
                "publish assets would replace an unmanaged path: {}",
                target_assets.display()
            ));
        }
        let canonical_assets = fs::canonicalize(&target_assets)
            .map_err(|error| format!("resolve publish assets failed '{}': {error}", target_assets.display()))?;
        let protected_source = protected_paths.iter()
            .filter_map(|protected| fs::canonicalize(protected).ok())
            .chain(assets.iter().filter_map(|asset| fs::canonicalize(&asset.source_path).ok()))
            .find(|source| source.starts_with(&canonical_assets));
        if let Some(source) = protected_source {
            return Err(format!(
                "publish assets would replace a source file: {}",
                source.display()
            ));
        }
    }

    let staging = if assets.is_empty() {
        None
    } else {
        let staged_assets = tempfile::Builder::new().prefix(".rune-assets-").tempdir_in(parent)
            .map_err(|error| format!("create publish staging failed: {error}"))?;
        fs::write(staged_assets.path().join(PUBLICATION_MARKER), "Rune project assets\n")
            .map_err(|error| format!("write publish marker failed: {error}"))?;
        stage_publication_assets(canonical_root, staged_assets.path(), assets)?;
        Some(staged_assets)
    };

    let staged_html = stage_bytes(path, contents.as_bytes())?;
    let guard = source.lock_for_commit(canonical_root, path)?;
    if target_assets.exists() {
        fs::rename(&target_assets, &backup_assets)
            .map_err(|error| format!("backup previous publish assets failed: {error}"))?;
    }
    if let Some(staged_assets) = staging {
        if let Err(error) = fs::rename(staged_assets.path(), &target_assets) {
            if backup_assets.exists() {
                let _ = fs::rename(&backup_assets, &target_assets);
            }
            return Err(format!("promote publish assets failed: {error}"));
        }
    }

    if let Err(error) = commit_temp(path, staged_html) {
        if target_assets.exists() {
            let _ = fs::remove_dir_all(&target_assets);
        }
        if backup_assets.exists() {
            let _ = fs::rename(&backup_assets, &target_assets);
        }
        return Err(error);
    }
    drop(guard);
    if backup_assets.exists() {
        fs::remove_dir_all(&backup_assets)
            .map_err(|error| format!("remove previous publish assets failed: {error}"))?;
    }
    Ok(())
}

/// 바이트를 <doc_dir>/assets/<sha256>.<ext> 에 저장하고 "assets/<name>" 반환.
pub fn save_asset(doc_dir: &Path, bytes: &[u8], ext: &str) -> Result<String, String> {
    let assets = doc_dir.join("assets");
    fs::create_dir_all(&assets).map_err(|e| format!("create assets dir failed: {e}"))?;
    let mut h = Sha256::new();
    h.update(bytes);
    let digest = h.finalize();
    let hash: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    let safe_ext: String = ext.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let name = if safe_ext.is_empty() { hash } else { format!("{hash}.{safe_ext}") };
    let path = assets.join(&name);
    if !path.exists() { write_bytes_atomic(&path, bytes)?; }
    Ok(format!("assets/{name}"))
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub children: Vec<FileNode>,
}

pub(crate) fn is_markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            extension.eq_ignore_ascii_case("md") || extension.eq_ignore_ascii_case("markdown")
        })
}

pub(crate) fn visible_component(name: &std::ffi::OsStr) -> bool {
    !name.to_string_lossy().starts_with('.') && !matches!(name.to_str(), Some("node_modules" | "target"))
}

/// tree, index, 검색에서 같은 directory와 일반 Markdown file만 노출. symlink는 따라가지 않음.
pub(crate) fn workspace_entries(dir: &Path) -> impl Iterator<Item = (PathBuf, bool)> {
    fs::read_dir(dir).into_iter().flatten().filter_map(|item| {
        let entry = item.ok()?;
        if !visible_component(&entry.file_name()) { return None; }
        let kind = entry.file_type().ok()?;
        let path = entry.path();
        (kind.is_dir() || (kind.is_file() && is_markdown_path(&path))).then_some((path, kind.is_dir()))
    })
}

pub fn scan_dir(root: &Path) -> Vec<FileNode> {
    let mut nodes: Vec<_> = workspace_entries(root).map(|(path, is_dir)| FileNode {
        name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(),
        path: path.to_string_lossy().into_owned(),
        is_dir,
        children: if is_dir { scan_dir(&path) } else { Vec::new() },
    }).collect();
    nodes.sort_by_cached_key(|node| (!node.is_dir, node.name.to_lowercase(), node.name.clone()));
    nodes
}

/// dir/<name> 검증: 빈 이름·경로구분자·상위참조 금지.
fn safe_child(dir: &Path, name: &str) -> Result<PathBuf, String> {
    let n = name.trim();
    if n.is_empty() {
        return Err("name is empty".into());
    }
    if n.contains('/') || n.contains('\\') || n == "." || n == ".." {
        return Err("name may not contain path separators".into());
    }
    Ok(dir.join(n))
}

/// dir 안에 빈 파일 생성. 새 경로 반환.
pub fn create_file(dir: &Path, name: &str) -> Result<String, String> {
    let target = safe_child(dir, name)?;
    if target.exists() {
        return Err(format!("already exists: {}", target.display()));
    }
    fs::File::create(&target).map_err(|e| format!("create file failed: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

/// dir 안에 폴더 생성. 새 경로 반환.
pub fn create_dir(dir: &Path, name: &str) -> Result<String, String> {
    let target = safe_child(dir, name)?;
    if target.exists() {
        return Err(format!("already exists: {}", target.display()));
    }
    fs::create_dir(&target).map_err(|e| format!("create dir failed: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

/// path를 OS 휴지통으로 이동(되돌릴 수 있음).
pub fn delete_to_trash(path: &Path) -> Result<(), String> {
    trash::delete(path).map_err(|e| format!("delete failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_write_then_read() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.md");
        write_text_file_atomic(&file, "# Hello\n").unwrap();
        assert_eq!(read_text_file(&file).unwrap(), "# Hello\n");
    }

    #[test]
    fn atomic_write_overwrites_existing() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.md");
        write_text_file_atomic(&file, "v1").unwrap();
        write_text_file_atomic(&file, "v2 longer").unwrap();
        assert_eq!(read_text_file(&file).unwrap(), "v2 longer");
    }

    #[test]
    fn read_only_documents_survive_autosave_and_a_late_permission_change() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.md");
        fs::write(&file, "original").unwrap();
        let staged = stage_bytes(&file, b"earlier draft").unwrap();
        let writable = file.metadata().unwrap().permissions();
        let mut locked = writable.clone();
        locked.set_readonly(true);
        fs::set_permissions(&file, locked).unwrap();
        let late = commit_temp(&file, staged);
        let autosave = write_text_file_if_unchanged(&file, Some("original"), "later draft");
        let original = fs::read_to_string(&file).unwrap();
        fs::set_permissions(&file, writable).unwrap();
        assert!(late.is_err(), "a file locked during staging was replaced");
        assert!(autosave.is_err());
        assert_eq!(original, "original");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        assert!(write_text_file_if_unchanged(&file, Some("original"), "retry").unwrap());
    }

    #[test]
    fn interrupted_staging_leaves_the_original_and_allows_retry() {
        const CHILD: &str = "RUNE_TEST_STAGING_CHILD";
        if let Some(path) = std::env::var_os(CHILD) {
            let _staged = stage_bytes(Path::new(&path), b"unfinished").unwrap();
            // Skip destructors just as an unexpected process exit would.
            std::process::exit(73);
        }
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.md");
        fs::write(&file, "original").unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "fs_ops::tests::interrupted_staging_leaves_the_original_and_allows_retry"])
            .env(CHILD, &file)
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(73));
        assert_eq!(fs::read_to_string(&file).unwrap(), "original");
        assert!(write_text_file_if_unchanged(&file, Some("original"), "retry").unwrap());
        assert_eq!(fs::read_to_string(file).unwrap(), "retry");
    }

    #[test]
    fn competing_saves_cannot_both_replace_the_same_revision() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note.md");
        fs::write(&file, "original").unwrap();
        let barrier = std::sync::Barrier::new(8);
        let winners = std::thread::scope(|scope| {
            let jobs: Vec<_> = (0..8)
                .map(|id| {
                    let file = &file;
                    let barrier = &barrier;
                    scope.spawn(move || {
                        let text = format!("edit-{id}");
                        barrier.wait();
                        write_text_file_if_unchanged(file, Some("original"), &text)
                            .unwrap()
                            .then_some(text)
                    })
                })
                .collect();
            jobs.into_iter().filter_map(|job| job.join().unwrap()).collect::<Vec<_>>()
        });
        assert_eq!(winners, vec![fs::read_to_string(file).unwrap()]);
    }

    #[test]
    fn atomic_write_does_not_truncate_an_existing_sibling() {
        let dir = tempfile::tempdir().unwrap();
        let sibling = dir.path().join(".note.md.tmp");
        fs::write(&sibling, "unrelated").unwrap();
        write_text_file_atomic(&dir.path().join("note.md"), "mine").unwrap();
        assert_eq!(fs::read_to_string(sibling).unwrap(), "unrelated");
    }

    #[test]
    fn conditional_write_saves_only_when_source_is_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("project.json");
        write_text_file_atomic(&file, "original").unwrap();

        assert!(write_text_file_if_unchanged(&file, Some("original"), "saved").unwrap());
        assert_eq!(read_text_file(&file).unwrap(), "saved");

        write_text_file_atomic(&file, "external").unwrap();
        assert!(!write_text_file_if_unchanged(&file, Some("saved"), "lost").unwrap());
        assert_eq!(read_text_file(&file).unwrap(), "external");
    }

    #[test]
    fn conditional_write_detects_creation_and_deletion() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("project.json");

        assert!(write_text_file_if_unchanged(&file, None, "created").unwrap());
        assert!(!write_text_file_if_unchanged(&file, None, "overwritten").unwrap());
        assert_eq!(read_text_file(&file).unwrap(), "created");

        fs::remove_file(&file).unwrap();
        assert!(!write_text_file_if_unchanged(&file, Some("created"), "recreated").unwrap());
        assert!(!file.exists());
    }

    #[test]
    #[cfg(any(unix, windows))]
    fn saves_never_replace_a_symlink_or_its_target() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("original.md");
        let link = dir.path().join("shortcut.md");
        fs::write(&target, "original").unwrap();
        let staged = stage_bytes(&link, b"staged before the link appeared").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &link).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(&target, &link).is_err() {
            eprintln!("File symlinks unavailable on this runner");
            return;
        }
        assert_eq!(read_text_file(&link).unwrap(), "original");
        assert!(commit_temp(&link, staged).unwrap_err().contains("symlink"));
        let result = write_text_file_if_unchanged(&link, Some("original"), "draft");
        assert!(result.unwrap_err().contains("symlink"));
        assert!(write_text_file_atomic(&link, "draft").is_err());
        assert!(link.is_symlink());
        assert_eq!(read_text_file(&target).unwrap(), "original");
        fs::remove_file(&target).unwrap();
        assert!(write_text_file_if_unchanged(&link, None, "new").is_err());
        assert!(link.is_symlink());
        assert!(!target.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn read_missing_file_is_err() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("nope.md");
        assert!(read_text_file(&file).is_err());
    }

    #[test]
    fn write_to_missing_parent_dir_is_err_and_leaves_no_temp() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("no_such_subdir").join("note.md");
        assert!(write_text_file_atomic(&file, "x").is_err());
        let tmp = dir.path().join("no_such_subdir").join(".note.md.tmp");
        assert!(!tmp.exists());
    }

    #[test]
    fn roundtrip_utf8_cjk() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("한글.md");
        let content = "# 안녕하세요\n世界 🌍\n";
        write_text_file_atomic(&file, content).unwrap();
        assert_eq!(read_text_file(&file).unwrap(), content);
    }

    #[test]
    fn save_asset_writes_hashed_file_and_returns_relative_path() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = b"\x89PNG fake image";
        let rel = save_asset(dir.path(), bytes, "png").unwrap();
        assert!(rel.starts_with("assets/") && rel.ends_with(".png"));
        assert!(dir.path().join(&rel).exists());
    }

    #[test]
    fn save_asset_is_idempotent_for_same_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let b = b"same";
        let a1 = save_asset(dir.path(), b, "png").unwrap();
        let a2 = save_asset(dir.path(), b, "png").unwrap();
        assert_eq!(a1, a2);
    }

    #[test]
    fn document_export_can_copy_workspace_images_to_another_directory_without_removing_user_files() {
        let dir = tempfile::tempdir().unwrap();
        let dest = tempfile::tempdir().unwrap();
        let doc = dir.path().join("ch/one.md");
        fs::create_dir(doc.parent().unwrap()).unwrap();
        fs::write(&doc, "source").unwrap();
        let image = dir.path().join("cover.png");
        fs::write(&image, "png bytes").unwrap();
        let output = dest.path().join("One.html");
        let user_dir = dest.path().join(".One.assets.tmp");
        fs::create_dir(&user_dir).unwrap();
        fs::write(user_dir.join("notes"), "keep").unwrap();
        let mut assets = vec![PublishAsset {
            source_path: image.to_string_lossy().into_owned(),
            relative_path: "doc-1/cover.png".into(),
        }];
        let publish = |assets: &[PublishAsset], html: &str| {
            publish_document_html(Some(dir.path()), Some(&doc), &output, html, assets)
        };
        publish(&assets, "first").unwrap();
        assert_eq!(fs::read(dest.path().join("One.assets/doc-1/cover.png")).unwrap(), b"png bytes");
        assert_eq!(fs::read_to_string(user_dir.join("notes")).unwrap(), "keep");
        assets[0].source_path = user_dir.join("notes").to_string_lossy().into_owned();
        assert!(publish(&assets, "second").is_err());
        assert_eq!(fs::read_to_string(&output).unwrap(), "first");
        assert_eq!(fs::read(dest.path().join("One.assets/doc-1/cover.png")).unwrap(), b"png bytes");
        assert!(publish_document_html(None, Some(&doc), &doc, "html", &[]).is_err());
        assert_eq!(fs::read_to_string(doc).unwrap(), "source");
    }

    #[test]
    fn interrupted_publication_never_promotes_or_deletes_unmanaged_backups() {
        let dir = tempfile::tempdir().unwrap();
        let backup = dir.path().join(".Book.assets.backup");
        fs::create_dir(&backup).unwrap();
        fs::write(backup.join("notes"), "keep").unwrap();
        let result = publish_html(dir.path(), &dir.path().join("Book.html"), "book", &[], &[], None);
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(backup.join("notes")).unwrap(), "keep");
        assert!(!dir.path().join("Book.assets").exists());
    }

    #[test]
    fn publish_html_copies_assets_and_replaces_the_previous_publication() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("cover.png");
        fs::write(&source, b"png bytes").unwrap();
        let output = dir.path().join("dist").join("Book.html");

        publish_html(dir.path(), &output, "first", &[PublishAsset {
            source_path: source.to_string_lossy().into_owned(),
            relative_path: "doc-1/cover.png".into(),
        }], &[], None).unwrap();

        assert_eq!(fs::read_to_string(&output).unwrap(), "first");
        assert_eq!(fs::read(output.parent().unwrap().join("Book.assets/doc-1/cover.png")).unwrap(), b"png bytes");

        publish_html(dir.path(), &output, "second", &[], &[], None).unwrap();
        assert_eq!(fs::read_to_string(&output).unwrap(), "second");
        assert!(!output.parent().unwrap().join("Book.assets").exists());
    }

    #[test]
    fn publish_html_keeps_the_previous_publication_when_asset_staging_fails() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("Book.html");
        fs::write(&output, "original").unwrap();
        fs::create_dir(dir.path().join("Book.assets")).unwrap();
        fs::write(dir.path().join("Book.assets/keep.txt"), "keep").unwrap();

        let result = publish_html(dir.path(), &output, "replacement", &[PublishAsset {
            source_path: dir.path().join("missing.png").to_string_lossy().into_owned(),
            relative_path: "doc-1/missing.png".into(),
        }], &[], None);

        assert!(result.is_err());
        assert_eq!(fs::read_to_string(&output).unwrap(), "original");
        assert_eq!(fs::read_to_string(dir.path().join("Book.assets/keep.txt")).unwrap(), "keep");
    }

    #[test]
    fn publish_html_rejects_unsafe_asset_destinations() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("asset.bin");
        fs::write(&source, "asset").unwrap();
        let result = publish_html(dir.path(), &dir.path().join("Book.html"), "html", &[PublishAsset {
            source_path: source.to_string_lossy().into_owned(),
            relative_path: "../escape.bin".into(),
        }], &[], None);
        assert!(result.is_err());
        assert!(!dir.path().join("escape.bin").exists());
    }

    #[test]
    fn publish_html_rejects_assets_and_outputs_outside_the_workspace() {
        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let source = outside.path().join("secret.png");
        fs::write(&source, "secret").unwrap();
        let asset_result = publish_html(workspace.path(), &workspace.path().join("Book.html"), "html", &[PublishAsset {
            source_path: source.to_string_lossy().into_owned(),
            relative_path: "doc-1/secret.png".into(),
        }], &[], None);
        let output_result = publish_html(workspace.path(), &outside.path().join("Book.html"), "html", &[], &[], None);

        assert!(asset_result.is_err());
        assert!(output_result.is_err());
        assert!(!outside.path().join("Book.html").exists());
    }

    #[test]
    fn stale_or_missing_manifest_cannot_replace_an_html_bundle() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("Book.html");
        let assets = dir.path().join("Book.assets");
        let manifest = dir.path().join(".rune-project.json");
        fs::write(&output, "old").unwrap();
        fs::create_dir(&assets).unwrap();
        fs::write(assets.join(PUBLICATION_MARKER), "Rune project assets\n").unwrap();
        fs::write(assets.join("cover.png"), "original").unwrap();
        fs::write(&manifest, "new branch").unwrap();
        for expected in [None, Some("old branch")] {
            let error = publish_html(dir.path(), &output, "new", &[], &[], expected).unwrap_err();
            assert_eq!(error, "PROJECT_MANIFEST_CONFLICT");
        }
        fs::remove_file(&manifest).unwrap();
        assert!(publish_html(dir.path(), &output, "new", &[], &[], Some("new branch")).is_err());
        assert_eq!(fs::read_to_string(&output).unwrap(), "old");
        assert_eq!(fs::read_to_string(assets.join("cover.png")).unwrap(), "original");
    }

    #[test]
    fn republishing_cannot_remove_citation_files_in_the_previous_bundle() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("Book.html");
        let cover = dir.path().join("cover.png");
        fs::write(&cover, b"cover").unwrap();
        publish_html(dir.path(), &output, "previous", &[PublishAsset {
            source_path: cover.to_string_lossy().into_owned(),
            relative_path: "cover.png".into(),
        }], &[], None).unwrap();
        for name in ["refs.bib", "custom.csl"] {
            let source = dir.path().join("Book.assets").join(name);
            fs::write(&source, b"original").unwrap();
            let protected = [source.to_string_lossy().into_owned()];
            assert!(publish_html(dir.path(), &output, "new", &[], &protected, None).is_err());
            assert_eq!(fs::read(&source).unwrap(), b"original");
            assert_eq!(fs::read(&output).unwrap(), b"previous");
        }
    }

    #[test]
    fn publish_html_rejects_an_asset_directory_containing_source_files() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("Book.html");
        let assets = dir.path().join("Book.assets");
        fs::create_dir(&assets).unwrap();
        fs::write(assets.join(PUBLICATION_MARKER), "Rune project assets\n").unwrap();
        let document = assets.join("chapter.md");
        let image = assets.join("cover.png");
        fs::write(&document, "# Chapter").unwrap();
        fs::write(&image, "image").unwrap();

        let document_result = publish_html(
            dir.path(),
            &output,
            "replacement",
            &[],
            &[document.to_string_lossy().into_owned()],
            None,
        );
        let image_result = publish_html(
            dir.path(),
            &output,
            "replacement",
            &[PublishAsset {
                source_path: image.to_string_lossy().into_owned(),
                relative_path: "doc-1/cover.png".into(),
            }],
            &[],
            None,
        );

        assert!(document_result.is_err());
        assert!(image_result.is_err());
        assert_eq!(fs::read_to_string(document).unwrap(), "# Chapter");
        assert_eq!(fs::read_to_string(image).unwrap(), "image");
        assert!(!output.exists());
    }

    #[test]
    fn publish_html_does_not_replace_an_unmanaged_asset_path() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("Book.html");
        let assets = dir.path().join("Book.assets");
        fs::create_dir(&assets).unwrap();
        let user_file = assets.join("notes.txt");
        fs::write(&user_file, "keep").unwrap();

        let result = publish_html(dir.path(), &output, "replacement", &[], &[], None);

        assert!(result.is_err());
        assert_eq!(fs::read_to_string(user_file).unwrap(), "keep");
        assert!(!output.exists());
    }

    #[test]
    fn create_file_makes_empty_and_returns_path() {
        let dir = tempfile::tempdir().unwrap();
        let p = create_file(dir.path(), "note.md").unwrap();
        assert!(std::path::Path::new(&p).exists());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "");
    }

    #[test]
    fn create_dir_makes_dir() {
        let dir = tempfile::tempdir().unwrap();
        let p = create_dir(dir.path(), "sub").unwrap();
        assert!(std::path::Path::new(&p).is_dir());
    }

    #[test]
    fn names_with_separators_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        assert!(create_file(dir.path(), "a/b.md").is_err());
        assert!(create_file(dir.path(), "..").is_err());
        assert!(create_file(dir.path(), "").is_err());
        assert!(create_dir(dir.path(), "a\\b").is_err());
    }

    #[test]
    fn scan_dir_lists_md_and_subdirs_sorted() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        std::fs::write(dir.path().join("b.md"), "b").unwrap();
        std::fs::write(dir.path().join("a.md"), "a").unwrap();
        std::fs::write(dir.path().join("ignore.txt"), "x").unwrap();
        std::fs::write(dir.path().join("sub").join("c.md"), "c").unwrap();
        let nodes = scan_dir(dir.path());
        assert_eq!(nodes.iter().map(|n| n.name.as_str()).collect::<Vec<_>>(), vec!["sub", "a.md", "b.md"]);
        let sub = &nodes[0];
        assert!(sub.is_dir && sub.children.len() == 1 && sub.children[0].name == "c.md");
    }
}
