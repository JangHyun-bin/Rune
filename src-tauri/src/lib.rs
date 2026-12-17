mod citations;
mod fs_ops;
mod session_file;
mod native_drag;
mod menu;
mod commands;
mod publishing;
mod settings;
mod search;
mod workspace_index;
mod workspace_watch;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};
// desktop covers macOS/Windows/Linux; Manager/Emitter are needed unconditionally
// there now (menu::build_menu's .setup() call uses app_handle/manage/emit on
// every desktop build, webdriver feature or not — not just the narrower set
// queue_open_file_until_ready alone would have needed).
#[cfg(desktop)]
use tauri::{Emitter, Manager};

#[cfg(all(feature = "webdriver", target_os = "linux"))]
#[link(name = "X11")]
extern "C" {
    fn XInitThreads() -> std::ffi::c_int;
}

pub struct WatcherState(pub Mutex<Option<notify::RecommendedWatcher>>);
pub struct SearchState(pub Arc<Mutex<HashSet<u64>>>);
#[derive(Default)]
pub struct WorkspaceIndexState {
    pub current: Mutex<Option<Arc<workspace_index::WorkspaceIndex>>>,
    pub writer: tauri::async_runtime::Mutex<()>,
}
/// File paths Rune was launched with (double-clicked .md via file association),
/// pending until the frontend is ready to open them.
pub struct LaunchFile(pub Mutex<Vec<String>>);

/// True once the frontend has registered its `open-file` listener (it drains
/// `LaunchFile` on startup). Before that, OS file-open events are buffered into
/// `LaunchFile`; after, they are delivered live.
pub struct AppReady(pub AtomicBool);

/// First CLI argument that is an existing file (skips the exe path and any flags).
/// This is how a double-clicked file arrives on Windows/Linux.
fn file_from_args(args: &[String]) -> Option<String> {
    args.iter()
        .skip(1)
        .find(|a| !a.starts_with('-') && std::path::Path::new(a.as_str()).is_file())
        .cloned()
}

#[cfg(any(
    test,
    target_os = "macos",
    all(desktop, not(feature = "webdriver"))
))]
fn queue_open_file_until_ready(
    ready: &AtomicBool,
    launch: &Mutex<Vec<String>>,
    path: String,
) -> bool {
    let Ok(mut pending) = launch.lock() else {
        return false;
    };
    if ready.load(Ordering::SeqCst) {
        return false;
    }
    pending.push(path);
    true
}

pub(crate) fn take_queued_launch_files(
    ready: &AtomicBool,
    launch: &Mutex<Vec<String>>,
) -> Vec<String> {
    let Ok(mut pending) = launch.lock() else {
        return Vec::new();
    };
    ready.store(true, Ordering::SeqCst);
    std::mem::take(&mut *pending)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(all(feature = "webdriver", target_os = "linux"))]
    assert_ne!(unsafe { XInitThreads() }, 0, "failed to initialize Xlib threads");

    #[cfg(all(feature = "webdriver", target_os = "linux"))]
    if let Some(path) = std::env::var_os("RUNE_WDIO_PID_PATH") {
        std::fs::write(path, std::process::id().to_string()).expect("write test process ID");
    }

    let initial = file_from_args(&std::env::args().collect::<Vec<_>>());

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    // single-instance MUST be the first plugin registered. When a second launch
    // happens (e.g. user double-clicks another .md), route the file to the running
    // window instead of opening a new process.
    #[cfg(all(desktop, not(feature = "webdriver")))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if let Some(path) = file_from_args(&argv) {
                if !queue_open_file_until_ready(
                    &app.state::<AppReady>().0,
                    &app.state::<LaunchFile>().0,
                    path.clone(),
                ) {
                    let _ = app.emit("open-file", path);
                }
            }
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_focus();
            }
        }));
    }

    #[cfg(feature = "webdriver")]
    if !cfg!(target_os = "linux")
        || std::env::var("RUNE_EMBEDDED_DESKTOP").as_deref() == Ok("1")
    {
        builder = builder
            .plugin(tauri_plugin_wdio::init())
            .plugin(tauri_plugin_wdio_webdriver::init());
    }

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(WatcherState(Mutex::new(None)))
        .manage(SearchState(Arc::new(Mutex::new(HashSet::new()))))
        .manage(WorkspaceIndexState::default())
        .manage(LaunchFile(Mutex::new(initial.into_iter().collect())))
        .manage(AppReady(AtomicBool::new(false)))
        .setup(|app| {
            #[cfg(target_os = "linux")]
            if let Some(window) = app.get_webview_window("main") {
                publishing::native_print::connect(&window)?;
            }
            // Menu construction/installation is cosmetic, always-on chrome with no feature
            // flag — a failure here (e.g. flaky GTK init on some Linux desktop) must not
            // take the whole app down with it (finding I5). Log and continue without a
            // menu bar; `MenuState` is always managed (with an empty lookup on failure) so
            // a later `set_menu_labels` call from the frontend is a harmless no-op rather
            // than a "state not managed" panic.
            let target_os = menu::TargetOs::current();
            let handle = app.app_handle();
            let lookup = match menu::build_menu(handle, target_os) {
                Ok((built_menu, lookup)) => {
                    // Windows/Linux: scope the menu to the main window only, so it never
                    // leaks onto detached `view-*` windows (finding I2 — `app.set_menu` is
                    // app-wide and would otherwise attach to every window with no menu of
                    // its own). macOS menus are inherently app-global; there is no
                    // per-window menu API there.
                    let set_result = if target_os == menu::TargetOs::MacOs {
                        app.set_menu(built_menu).map(|_| ())
                    } else {
                        match app.get_webview_window("main") {
                            Some(main_window) => main_window.set_menu(built_menu).map(|_| ()),
                            None => Err(tauri::Error::WindowNotFound),
                        }
                    };
                    match set_result {
                        Ok(()) => {
                            let emit_handle = handle.clone();
                            app.on_menu_event(move |_app, event| {
                                // Always target the main window (finding I2) so a click in
                                // any window can only ever affect the main document/state.
                                let _ = emit_handle.emit_to("main", "menu-action", event.id().0.clone());
                            });
                            lookup
                        }
                        Err(e) => {
                            eprintln!("menu: failed to install native menu bar, continuing without one: {e}");
                            HashMap::new()
                        }
                    }
                }
                Err(e) => {
                    eprintln!("menu: failed to build native menu bar, continuing without one: {e}");
                    HashMap::new()
                }
            };
            app.manage(menu::MenuState(Mutex::new(lookup)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::path_exists,
            commands::read_file,
            commands::write_file,
            commands::write_file_if_unchanged,
            commands::format_project_citations,
            commands::publish_document_html,
            commands::publish_project_html,
            commands::prepare_print,
            commands::pandoc_available,
            commands::publish_project_external,
            commands::save_asset,
            commands::list_dir,
            commands::load_settings,
            commands::preserve_settings,
            commands::save_settings,
            commands::load_hot_exit,
            commands::preserve_hot_exit,
            commands::save_hot_exit,
            commands::clear_hot_exit,
            commands::watch_folder,
            commands::search,
            commands::cancel_search,
            commands::rebuild_workspace_index,
            commands::update_workspace_index,
            commands::search_workspace_index,
            commands::workspace_index_headings,
            commands::workspace_index_link_targets,
            commands::workspace_index_backlinks,
            commands::workspace_index_property_documents,
            commands::plan_path_change,
            commands::apply_path_change,
            commands::take_launch_file,
            commands::open_default_apps_settings,
            commands::set_window_theme,
            commands::delete_path,
            commands::create_file,
            commands::create_dir,
            native_drag::native_webview_origin,
            menu::set_menu_labels
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            // macOS delivers file-open via the Opened event, not argv.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &event {
                for url in urls {
                    if let Ok(path) = url.to_file_path() {
                        let p = path.to_string_lossy().to_string();
                        if !queue_open_file_until_ready(
                            &app.state::<AppReady>().0,
                            &app.state::<LaunchFile>().0,
                            p.clone(),
                        ) {
                            let _ = app.emit("open-file", p);
                        }
                    }
                }
            }
            let _ = (&app, &event);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drains_initial_and_second_instance_files_in_arrival_order() {
        let ready = AtomicBool::new(false);
        let launch = Mutex::new(vec!["C:/vault/initial.md".to_owned()]);

        assert!(queue_open_file_until_ready(
            &ready,
            &launch,
            "C:/vault/second.md".into()
        ));
        assert_eq!(
            take_queued_launch_files(&ready, &launch),
            vec!["C:/vault/initial.md", "C:/vault/second.md"]
        );
    }
}
