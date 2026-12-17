use crate::fs_ops;
use notify::{RecursiveMode, Watcher};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, Theme, WebviewWindow};

#[tauri::command]
pub fn path_exists(path: String) -> Result<bool, String> {
    Path::new(&path)
        .try_exists()
        .map_err(|error| error.to_string())
}

async fn run_blocking<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_file(path: String) -> Result<String, String> {
    run_blocking(move || fs_ops::read_text_file(Path::new(&path))).await
}

#[tauri::command]
pub async fn list_dir(path: String) -> Result<Vec<crate::fs_ops::FileNode>, String> {
    run_blocking(move || {
        let root = Path::new(&path);
        if !root.is_dir() { return Err(format!("Not a directory: {path}")); }
        Ok(fs_ops::scan_dir(root))
    }).await
}

#[tauri::command]
pub async fn write_file(path: String, contents: String) -> Result<(), String> {
    run_blocking(move || fs_ops::write_text_file_atomic(Path::new(&path), &contents)).await
}

#[tauri::command]
pub async fn write_file_if_unchanged(
    path: String,
    expected_contents: Option<String>,
    contents: String,
) -> Result<bool, String> {
    run_blocking(move || {
        fs_ops::write_text_file_if_unchanged(Path::new(&path), expected_contents.as_deref(), &contents)
    }).await
}

#[tauri::command]
pub async fn format_project_citations(
    style_xml: Option<String>,
    locale: String,
    bibliography: Vec<String>,
    groups: Vec<Vec<crate::citations::Cite>>,
) -> Result<crate::citations::CitationOutput, String> {
    run_blocking(move || {
        crate::citations::format(style_xml, locale, bibliography, groups)
    }).await
}

#[tauri::command]
pub async fn publish_document_html(
    workspace_root: Option<String>,
    source_path: Option<String>,
    path: String,
    contents: String,
    assets: Vec<fs_ops::PublishAsset>,
) -> Result<(), String> {
    run_blocking(move || {
        fs_ops::publish_document_html(
            workspace_root.as_deref().map(Path::new),
            source_path.as_deref().map(Path::new),
            Path::new(&path),
            &contents,
            &assets,
        )
    }).await
}

#[tauri::command]
pub async fn publish_project_html(
    workspace_root: String,
    path: String,
    contents: String,
    assets: Vec<fs_ops::PublishAsset>,
    protected_paths: Vec<String>,
    manifest_source: Option<String>,
) -> Result<(), String> {
    run_blocking(move || {
        fs_ops::publish_html(Path::new(&workspace_root), Path::new(&path), &contents, &assets, &protected_paths, manifest_source.as_deref())
    }).await
}

#[tauri::command]
pub fn prepare_print(layout: crate::publishing::PageLayout) -> Result<(), String> {
    layout.validated_margins()?;
    #[cfg(target_os = "linux")]
    crate::publishing::native_print::prepare(layout)?;
    Ok(())
}

#[tauri::command]
pub async fn pandoc_available() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(crate::publishing::pandoc_available)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn publish_project_external(
    workspace_root: String,
    path: String,
    contents: String,
    assets: Vec<fs_ops::PublishAsset>,
    protected_paths: Vec<String>,
    manifest_source: Option<String>,
    word_layout: Option<crate::publishing::PageLayout>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::publishing::publish_with_pandoc(
            &PathBuf::from(workspace_root),
            &PathBuf::from(path),
            &contents,
            &assets,
            &protected_paths,
            manifest_source.as_deref(),
            word_layout,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn save_asset(doc_path: String, bytes: Vec<u8>, ext: String) -> Result<String, String> {
    let dir = Path::new(&doc_path).parent().ok_or("문서 경로에 폴더가 없음")?;
    fs_ops::save_asset(dir, &bytes, &ext)
}

fn settings_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    #[cfg(feature = "webdriver")]
    if let Some(path) = std::env::var_os("RUNE_WDIO_SETTINGS_PATH") {
        return Ok(path.into());
    }
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("settings.json"))
}

fn hot_exit_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    #[cfg(feature = "webdriver")]
    if let Some(path) = std::env::var_os("RUNE_WDIO_HOT_EXIT_PATH") {
        return Ok(path.into());
    }
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("hot-exit.json"))
}

#[tauri::command]
pub async fn load_settings(app: AppHandle) -> Result<crate::settings::StoredSettings, String> {
    let path = settings_path(&app)?;
    run_blocking(move || crate::settings::load(&path)).await
}

#[tauri::command]
pub async fn preserve_settings(app: AppHandle, revision: String) -> Result<String, String> {
    let path = settings_path(&app)?;
    run_blocking(move || crate::settings::preserve(&path, &revision)).await
}

#[tauri::command]
pub async fn save_settings(
    app: AppHandle,
    settings: crate::settings::Settings,
    revision: Option<String>,
) -> Result<Option<String>, String> {
    let path = settings_path(&app)?;
    run_blocking(move || crate::settings::save(&path, &settings, revision.as_deref())).await
}

#[tauri::command]
pub async fn load_hot_exit(app: AppHandle) -> Result<Option<crate::session_file::StoredSnapshot>, String> {
    let path = hot_exit_path(&app)?;
    run_blocking(move || crate::session_file::load(&path)).await
}

#[tauri::command]
pub async fn preserve_hot_exit(app: AppHandle, revision: String) -> Result<String, String> {
    let path = hot_exit_path(&app)?;
    run_blocking(move || crate::session_file::preserve(&path, &revision, "hot-exit-unrecognized-")).await
}

#[tauri::command]
pub async fn save_hot_exit(app: AppHandle, snapshot: serde_json::Value, revision: Option<String>) -> Result<String, String> {
    let path = hot_exit_path(&app)?;
    run_blocking(move || crate::session_file::save(&path, &snapshot, revision.as_deref())).await
}

#[tauri::command]
pub async fn clear_hot_exit(app: AppHandle, revision: String) -> Result<bool, String> {
    let path = hot_exit_path(&app)?;
    run_blocking(move || crate::session_file::clear(&path, &revision)).await
}

#[tauri::command]
pub fn watch_folder(app: AppHandle, state: tauri::State<crate::WatcherState>, path: String) -> Result<(), String> {
    let root = PathBuf::from(&path);
    let mut watcher = notify::recommended_watcher(move |event| {
        if let Some(change) = crate::workspace_watch::change(&root, event) {
            let _ = app.emit("fs-change", change);
        }
    })
    .map_err(|e| e.to_string())?;
    watcher
        .watch(std::path::Path::new(&path), RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;
    *state.0.lock().map_err(|e| e.to_string())? = Some(watcher); // replacing drops & stops the old watcher
    Ok(())
}

#[tauri::command]
pub async fn search(
    state: tauri::State<'_, crate::SearchState>,
    root: String,
    query: String,
    request_id: u64,
) -> Result<crate::search::SearchResults, String> {
    let canceled = state.0.clone();
    let canceled_for_scan = canceled.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        crate::search::search_files_until(std::path::Path::new(&root), &query, || {
            canceled_for_scan
                .lock()
                .map(|requests| requests.contains(&request_id))
                .unwrap_or(true)
        })
    })
    .await
    .map_err(|error| error.to_string())?;
    if let Ok(mut requests) = canceled.lock() {
        requests.remove(&request_id);
    }
    Ok(result)
}

#[tauri::command]
pub fn cancel_search(
    state: tauri::State<'_, crate::SearchState>,
    request_id: u64,
) -> Result<(), String> {
    state
        .0
        .lock()
        .map_err(|error| error.to_string())?
        .insert(request_id);
    Ok(())
}

fn current_workspace_index(
    state: &tauri::State<'_, crate::WorkspaceIndexState>,
    root: &str,
) -> Result<Arc<crate::workspace_index::WorkspaceIndex>, String> {
    let index = state.current.lock().map_err(|error| error.to_string())?
        .clone().ok_or("workspace index is not ready")?;
    if index.root() != Path::new(root) {
        return Err("workspace index belongs to a different folder".into());
    }
    Ok(index)
}

#[tauri::command]
pub async fn rebuild_workspace_index(
    state: tauri::State<'_, crate::WorkspaceIndexState>,
    root: String,
) -> Result<crate::workspace_index::IndexStats, String> {
    let _writer = state.writer.lock().await;
    let index = tauri::async_runtime::spawn_blocking(move || {
        crate::workspace_index::WorkspaceIndex::build(Path::new(&root))
    }).await.map_err(|error| error.to_string())??;
    let stats = index.stats();
    *state.current.lock().map_err(|error| error.to_string())? = Some(Arc::new(index));
    Ok(stats)
}

#[tauri::command]
pub async fn update_workspace_index(
    state: tauri::State<'_, crate::WorkspaceIndexState>,
    root: String,
    paths: Vec<String>,
) -> Result<crate::workspace_index::IndexStats, String> {
    let _writer = state.writer.lock().await;
    let index = current_workspace_index(&state, &root)?;
    let source = index.clone();
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let updated = tauri::async_runtime::spawn_blocking(move || source.updated(&paths))
        .await.map_err(|error| error.to_string())??;
    let stats = updated.stats();
    let mut current = state.current.lock().map_err(|error| error.to_string())?;
    if !current.as_ref().is_some_and(|current| Arc::ptr_eq(current, &index)) {
        return Err("workspace index changed while updating".into());
    }
    *current = Some(Arc::new(updated));
    Ok(stats)
}

#[tauri::command]
pub async fn search_workspace_index(
    index_state: tauri::State<'_, crate::WorkspaceIndexState>,
    search_state: tauri::State<'_, crate::SearchState>,
    root: String,
    scope_root: Option<String>,
    query: String,
    active_path: Option<String>,
    request_id: u64,
) -> Result<crate::search::SearchResults, String> {
    let index = current_workspace_index(&index_state, &root)?;
    let canceled = search_state.0.clone();
    let canceled_for_search = canceled.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        index.search_under(
            &query,
            scope_root.as_deref().map(Path::new),
            active_path.as_deref().map(Path::new),
            || canceled_for_search.lock()
                .map(|requests| requests.contains(&request_id))
                .unwrap_or(true),
        )
    }).await;
    if let Ok(mut requests) = canceled.lock() {
        requests.remove(&request_id);
    }
    result.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn workspace_index_headings(
    state: tauri::State<'_, crate::WorkspaceIndexState>,
    root: String,
) -> Result<Vec<crate::workspace_index::IndexedHeading>, String> {
    let index = current_workspace_index(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || index.headings())
        .await.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn workspace_index_link_targets(
    state: tauri::State<'_, crate::WorkspaceIndexState>,
    root: String,
    source_path: Option<String>,
) -> Result<Vec<crate::workspace_index::LinkTarget>, String> {
    let index = current_workspace_index(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        index.link_targets(source_path.as_deref().map(Path::new))
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn workspace_index_backlinks(
    state: tauri::State<'_, crate::WorkspaceIndexState>,
    root: String,
    target_path: String,
) -> Result<Vec<crate::workspace_index::Backlink>, String> {
    let index = current_workspace_index(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || index.backlinks(Path::new(&target_path)))
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn workspace_index_property_documents(
    state: tauri::State<'_, crate::WorkspaceIndexState>,
    root: String,
) -> Result<Vec<crate::workspace_index::PropertyDocument>, String> {
    let index = current_workspace_index(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || index.property_documents())
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn plan_path_change(
    state: tauri::State<'_, crate::WorkspaceIndexState>,
    root: String,
    source: String,
    destination: String,
) -> Result<crate::workspace_index::PathChangePlan, String> {
    let index = current_workspace_index(&state, &root)?;
    tauri::async_runtime::spawn_blocking(move || {
        index.plan_path_change(Path::new(&source), Path::new(&destination))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn apply_path_change(
    state: tauri::State<'_, crate::WorkspaceIndexState>,
    root: String,
    source: String,
    destination: String,
    expected_plan_id: String,
) -> Result<crate::workspace_index::IndexStats, String> {
    let _writer = state.writer.lock().await;
    let index = current_workspace_index(&state, &root)?;
    let updated = tauri::async_runtime::spawn_blocking(move || {
        index.apply_path_change(
            Path::new(&source),
            Path::new(&destination),
            &expected_plan_id,
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    let stats = updated.stats();
    *state.current.lock().map_err(|error| error.to_string())? = Some(Arc::new(updated));
    Ok(stats)
}

/// Return (and clear) the files Rune was launched with via file association.
/// Also marks the app "ready" so later OS open events are delivered live, not buffered.
#[tauri::command]
pub fn take_launch_file(
    launch: tauri::State<crate::LaunchFile>,
    ready: tauri::State<crate::AppReady>,
) -> Vec<String> {
    crate::take_queued_launch_files(&ready.0, &launch.0)
}

#[tauri::command]
pub fn delete_path(path: String) -> Result<(), String> {
    fs_ops::delete_to_trash(std::path::Path::new(&path))
}

#[tauri::command]
pub fn create_file(dir: String, name: String) -> Result<String, String> {
    fs_ops::create_file(std::path::Path::new(&dir), &name)
}

#[tauri::command]
pub fn create_dir(dir: String, name: String) -> Result<String, String> {
    fs_ops::create_dir(std::path::Path::new(&dir), &name)
}

/// Open the OS "default apps" UI so the user can make Rune the default .md handler.
/// Windows blocks programmatic default-handler changes (UserChoice hash), so we
/// deep-link into Settings and let the user confirm; Linux can set it directly.
#[tauri::command]
pub fn open_default_apps_settings() -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:defaultapps"])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("x-apple.systempreferences:")
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        // xdg allows setting the default handler directly (best-effort).
        let _ = std::process::Command::new("xdg-mime")
            .args(["default", "Rune.desktop", "text/markdown"])
            .spawn();
    }
    Ok(())
}

/// Maps the frontend's theme string to Tauri's `Theme` enum. `None` clears
/// any override (falls back to the OS theme) — not currently reachable from
/// the frontend, which always sends "light" or "dark", but kept total rather
/// than panicking on an unexpected value.
fn parse_theme(theme: &str) -> Option<Theme> {
    match theme {
        "dark" => Some(Theme::Dark),
        "light" => Some(Theme::Light),
        _ => None,
    }
}

/// Syncs the native window chrome (title bar, and on Windows the menu bar)
/// to Rune's own light/dark theme, instead of letting it default to the OS
/// theme. Without this, an OS in dark mode renders the native menu bar dark
/// regardless of which theme the user picked inside Rune, clashing with the
/// app's own light/dark-themed custom titlebar strip directly below it.
#[tauri::command]
pub fn set_window_theme(window: WebviewWindow, theme: String) -> Result<(), String> {
    window.set_theme(parse_theme(&theme)).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_theme_maps_known_values() {
        assert_eq!(parse_theme("dark"), Some(Theme::Dark));
        assert_eq!(parse_theme("light"), Some(Theme::Light));
    }

    #[test]
    fn parse_theme_falls_back_to_none_for_unknown_values() {
        assert_eq!(parse_theme("sepia"), None);
        assert_eq!(parse_theme(""), None);
    }
}
