use crate::session_file;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct LayoutSettings {
    pub sidebar_width: Option<u16>,
    pub outline_height: Option<u16>,
    pub split_ratio: Option<f32>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PaneLayoutNode {
    Pane {
        #[serde(rename = "paneId")]
        pane_id: String,
    },
    Split {
        direction: String,
        children: Vec<PaneLayoutNode>,
        ratios: Vec<f32>,
    },
}

#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PaneSnapshot {
    pub id: String,
    pub open_tabs: Vec<String>,
    pub active_path: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PaneWorkspaceSnapshot {
    pub version: u8,
    pub root: PaneLayoutNode,
    pub active_pane_id: String,
    pub panes: Vec<PaneSnapshot>,
}

fn deserialize_pane_layout_lossy<'de, D>(
    deserializer: D,
) -> Result<Option<PaneWorkspaceSnapshot>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let value = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(value.and_then(|value| serde_json::from_value(value).ok()))
}

#[derive(Serialize, Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: Option<String>,
    pub last_folder: Option<String>,
    pub open_tabs: Vec<String>,
    pub locale: Option<String>,
    pub editor_width: Option<String>,
    pub editor_mode: Option<String>,
    pub sidebar_width: Option<u16>,
    pub ui_scale: Option<f32>,
    pub editor_font_scale: Option<f32>,
    pub layout: Option<LayoutSettings>,
    pub workbench_layout: Option<serde_json::Value>,
    pub view_window_layout: Option<serde_json::Value>,
    pub named_layouts: Option<serde_json::Value>,
    pub active_named_layout: Option<String>,
    pub focus_mode: Option<bool>,
    pub typewriter_mode: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_pane_layout_lossy")]
    pub pane_layout: Option<PaneWorkspaceSnapshot>,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct StoredSettings {
    pub settings: Settings,
    pub revision: Option<String>,
    pub preserved_path: Option<String>,
}

pub fn load(path: &Path) -> Result<StoredSettings, String> {
    let Some(record) = session_file::load(path)? else {
        return Ok(StoredSettings::default());
    };
    let value = record.snapshot.filter(serde_json::Value::is_object);
    let had_pane = value
        .as_ref()
        .is_some_and(|value| !value["paneLayout"].is_null());
    let parsed = value.and_then(|value| serde_json::from_value::<Settings>(value).ok());
    let incomplete = parsed.as_ref().is_none_or(|settings| {
        had_pane
            && settings
                .pane_layout
                .as_ref()
                .is_none_or(|pane| pane.version != 1)
    });
    let preserved_path = if incomplete {
        Some(preserve(path, &record.revision)?)
    } else {
        None
    };
    Ok(StoredSettings {
        revision: Some(record.revision),
        settings: parsed.unwrap_or_default(),
        preserved_path,
    })
}

pub fn preserve(path: &Path, revision: &str) -> Result<String, String> {
    session_file::preserve(path, revision, "settings-unrecognized-")
}

pub fn save(
    path: &Path,
    settings: &Settings,
    expected: Option<&str>,
) -> Result<Option<String>, String> {
    let source = serde_json::to_vec_pretty(settings).map_err(|error| error.to_string())?;
    session_file::replace(path, &source, expected)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_default() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        let initial = load(&p).unwrap();
        assert!(initial.revision.is_none());
        assert!(initial.preserved_path.is_none());
        assert!(initial.settings.theme.is_none());
        assert!(initial.settings.editor_width.is_none());
        assert!(initial.settings.sidebar_width.is_none());
        assert!(initial.settings.layout.is_none());
        assert!(initial.settings.pane_layout.is_none());
        assert!(initial.settings.workbench_layout.is_none());
        std::fs::write(
            &p,
            r#"{"theme":"light","openTabs":["/w/legacy.md"],"layout":{"sidebarWidth":280}}"#,
        )
        .unwrap();
        let stored = load(&p).unwrap();
        let legacy = stored.settings;
        assert_eq!(legacy.open_tabs, vec!["/w/legacy.md".to_string()]);
        assert!(legacy.pane_layout.is_none());
        let s = Settings {
            theme: Some("dark".into()),
            last_folder: Some("/w".into()),
            open_tabs: vec!["/w/a.md".into()],
            locale: None,
            editor_width: Some("wide".into()),
            editor_mode: Some("source".into()),
            sidebar_width: Some(320),
            ui_scale: Some(1.25),
            editor_font_scale: Some(1.1),
            layout: Some(LayoutSettings {
                sidebar_width: Some(330),
                outline_height: Some(180),
                split_ratio: Some(0.6),
            }),
            workbench_layout: Some(serde_json::json!({
                "version": 7,
                "custom": { "future": ["shape", 42] }
            })),
            view_window_layout: Some(serde_json::json!({
                "version": 2,
                "sessionState": "running",
                "windows": [{
                    "label": "view-3",
                    "groups": [{ "containerId": "explorer", "groupId": "explorer:outline" }],
                    "root": { "type": "group", "groupId": "explorer:outline" },
                    "activeGroupId": "explorer:outline",
                    "activeViewId": "outline",
                    "bounds": { "x": -420, "y": 20, "width": 420, "height": 640 },
                    "monitor": { "name": "Left", "scaleFactor": 1.25, "x": -1920, "y": 0, "width": 1920, "height": 1080 }
                }]
            })),
            named_layouts: None,
            active_named_layout: None,
            focus_mode: None,
            typewriter_mode: None,
            pane_layout: Some(PaneWorkspaceSnapshot {
                version: 1,
                root: PaneLayoutNode::Split {
                    direction: "row".into(),
                    children: vec![
                        PaneLayoutNode::Pane {
                            pane_id: "pane-1".into(),
                        },
                        PaneLayoutNode::Pane {
                            pane_id: "pane-2".into(),
                        },
                    ],
                    ratios: vec![0.4, 0.6],
                },
                active_pane_id: "pane-2".into(),
                panes: vec![
                    PaneSnapshot {
                        id: "pane-1".into(),
                        open_tabs: vec!["/w/a.md".into()],
                        active_path: Some("/w/a.md".into()),
                    },
                    PaneSnapshot {
                        id: "pane-2".into(),
                        open_tabs: vec!["/w/b.md".into()],
                        active_path: Some("/w/b.md".into()),
                    },
                ],
            }),
        };
        save(&p, &s, stored.revision.as_deref()).unwrap().unwrap();
        let raw_json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        assert_eq!(
            raw_json["paneLayout"]["root"]["children"][0]["paneId"],
            serde_json::json!("pane-1")
        );
        assert_eq!(
            raw_json["paneLayout"]["activePaneId"],
            serde_json::json!("pane-2")
        );
        assert_eq!(
            raw_json["paneLayout"]["panes"][0]["openTabs"][0],
            serde_json::json!("/w/a.md")
        );
        assert_eq!(
            raw_json["workbenchLayout"],
            serde_json::json!({
                "version": 7,
                "custom": { "future": ["shape", 42] }
            })
        );
        let got = load(&p).unwrap().settings;
        assert_eq!(got.theme.as_deref(), Some("dark"));
        assert_eq!(got.open_tabs, vec!["/w/a.md".to_string()]);
        assert_eq!(got.editor_width.as_deref(), Some("wide"));
        assert_eq!(got.editor_mode.as_deref(), Some("source"));
        assert_eq!(got.sidebar_width, Some(320));
        assert_eq!(got.ui_scale, Some(1.25));
        assert_eq!(got.editor_font_scale, Some(1.1));
        assert_eq!(
            got.workbench_layout,
            Some(serde_json::json!({
                "version": 7,
                "custom": { "future": ["shape", 42] }
            }))
        );
        assert_eq!(got.view_window_layout.as_ref().unwrap()["version"], 2);
        assert_eq!(
            got.view_window_layout.as_ref().unwrap()["windows"][0]["label"],
            "view-3"
        );
        let layout = got.layout.unwrap();
        assert_eq!(layout.sidebar_width, Some(330));
        assert_eq!(layout.outline_height, Some(180));
        assert_eq!(layout.split_ratio, Some(0.6));
        let pane_layout = got.pane_layout.unwrap();
        assert_eq!(pane_layout.version, 1);
        assert_eq!(pane_layout.active_pane_id, "pane-2");
        assert_eq!(pane_layout.panes.len(), 2);
        match pane_layout.root {
            PaneLayoutNode::Split {
                direction,
                children,
                ratios,
            } => {
                assert_eq!(direction, "row");
                assert_eq!(children.len(), 2);
                assert_eq!(ratios, vec![0.4, 0.6]);
            }
            PaneLayoutNode::Pane { .. } => panic!("expected split pane layout"),
        }
    }

    #[test]
    fn archives_corrupted_or_unsupported_settings_before_replacing_them() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        for bytes in [
            b"{bad".as_slice(),
            b"null",
            b"[]",
            &[0xff],
            br#"{"theme":13}"#,
            br#"{"paneLayout":{"version":3}}"#,
        ] {
            std::fs::write(&path, bytes).unwrap();
            let stored = load(&path).unwrap();
            let backup = stored.preserved_path.unwrap();
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
            save(&path, &stored.settings, stored.revision.as_deref())
                .unwrap()
                .unwrap();
            assert_eq!(std::fs::read(&backup).unwrap(), bytes);
            assert!(load(&path).unwrap().preserved_path.is_none());
        }
    }

    #[test]
    fn guards_existing_and_new_settings_against_racing_writers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let settings = Settings::default();
        let old = save(&path, &settings, None).unwrap().unwrap();
        std::fs::write(&path, r#"{"theme":"light"}"#).unwrap();
        assert!(save(&path, &settings, None).unwrap().is_none());
        assert!(save(&path, &settings, Some(&old)).unwrap().is_none());
        assert_eq!(
            load(&path).unwrap().settings.theme.as_deref(),
            Some("light")
        );
        assert!(load(dir.path()).is_err());
    }

    #[test]
    fn malformed_pane_layout_preserves_other_settings() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        std::fs::write(
            &p,
            r#"{
                "theme": "dark",
                "openTabs": ["/w/a.md"],
                "layout": { "sidebarWidth": 280, "splitRatio": 0.6 },
                "workbenchLayout": {
                    "version": 1,
                    "futureContainer": { "arbitrary": true }
                },
                "paneLayout": {
                    "version": 1,
                    "root": { "type": "pane", "paneId": 42 },
                    "activePaneId": "pane-1",
                    "panes": []
                }
            }"#,
        )
        .unwrap();

        let got = load(&p).unwrap().settings;
        assert_eq!(got.theme.as_deref(), Some("dark"));
        assert_eq!(got.open_tabs, vec!["/w/a.md".to_string()]);
        let layout = got.layout.unwrap();
        assert_eq!(layout.sidebar_width, Some(280));
        assert_eq!(layout.split_ratio, Some(0.6));
        assert!(got.pane_layout.is_none());
        assert_eq!(
            got.workbench_layout,
            Some(serde_json::json!({
                "version": 1,
                "futureContainer": { "arbitrary": true }
            }))
        );
        assert!(got.ui_scale.is_none());
        assert!(got.editor_font_scale.is_none());
    }

    #[test]
    fn named_layouts_roundtrip_as_frontend_owned_data() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.json");
        let named_layouts = serde_json::json!([{
            "version": 1,
            "name": "Writing",
            "workbenchLayout": { "version": 1 },
            "layout": { "sidebarWidth": 240, "outlineHeight": 220, "splitRatio": 0.5 },
            "editorWidth": "readable",
            "editorMode": "preview"
        }]);
        std::fs::write(
            &p,
            serde_json::json!({
                "namedLayouts": named_layouts,
                "activeNamedLayout": "saved:Writing",
                "focusMode": true,
                "typewriterMode": false
            })
            .to_string(),
        )
        .unwrap();

        let stored = load(&p).unwrap();
        let loaded = stored.settings;
        assert_eq!(loaded.named_layouts, Some(named_layouts.clone()));
        assert_eq!(loaded.active_named_layout.as_deref(), Some("saved:Writing"));
        assert_eq!(loaded.focus_mode, Some(true));
        assert_eq!(loaded.typewriter_mode, Some(false));
        save(&p, &loaded, stored.revision.as_deref())
            .unwrap()
            .unwrap();
        let saved: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap();
        assert_eq!(saved["namedLayouts"], named_layouts);
        assert_eq!(saved["activeNamedLayout"], "saved:Writing");
        assert_eq!(saved["focusMode"], true);
        assert_eq!(saved["typewriterMode"], false);
    }
}
