use crate::fs_ops::{is_markdown_path, visible_component};
use notify::{Event, EventKind};
use serde::Serialize;
use std::path::{Component, Path};

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum EntryKind {
    Markdown,
    Directory,
    Other,
}

#[derive(Clone, Debug, Serialize)]
struct ChangedEntry {
    path: String,
    kind: EntryKind,
}

#[derive(Clone, Debug, Serialize)]
pub struct WorkspaceChange {
    root: String,
    entries: Vec<ChangedEntry>,
    rescan: bool,
}

fn entry_kind(relative: &Path, path: &Path) -> EntryKind {
    if !relative
        .components()
        .all(|part| matches!(part, Component::Normal(name) if visible_component(name)))
    {
        return EntryKind::Other;
    }
    match path.symlink_metadata() {
        Ok(info) if info.is_dir() => EntryKind::Directory,
        Ok(info) if info.is_file() && is_markdown_path(path) => EntryKind::Markdown,
        _ => EntryKind::Other,
    }
}

// An event kind describes the operation, not the result. A rename onto an
// existing Markdown file may also arrive as a remove/create pair.
pub fn change(root: &Path, result: notify::Result<Event>) -> Option<WorkspaceChange> {
    let mut batch = WorkspaceChange {
        root: root.to_string_lossy().into_owned(),
        entries: vec![],
        rescan: false,
    };
    let Ok(event) = result else {
        batch.rescan = true;
        return Some(batch);
    };
    if event.need_rescan() || matches!(event.kind, EventKind::Any) {
        batch.rescan = true;
        return Some(batch);
    }
    if !matches!(
        event.kind,
        EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_)
    ) {
        return None;
    }
    batch.rescan = event.paths.is_empty();
    for path in event.paths {
        let Ok(relative) = path.strip_prefix(root) else {
            continue;
        };
        if path == root {
            batch.rescan = true;
            break;
        }
        batch.entries.push(ChangedEntry {
            path: path.to_string_lossy().into_owned(),
            kind: entry_kind(relative, &path),
        });
    }
    (batch.rescan || !batch.entries.is_empty()).then_some(batch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, Flag, ModifyKind, RenameMode};

    #[test]
    fn filters_access_and_other_roots_but_propagates_lost_events() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let read = Event::new(EventKind::Access(AccessKind::Read)).add_path(root.join("a.md"));
        assert!(change(root, Ok(read)).is_none());
        let other =
            Event::new(EventKind::Modify(ModifyKind::Any)).add_path(root.with_extension("other"));
        assert!(change(root, Ok(other)).is_none());
        let overflow = Event::new(EventKind::Other).set_flag(Flag::Rescan);
        assert!(change(root, Ok(overflow)).unwrap().rescan);
        assert!(
            change(root, Err(notify::Error::generic("lost events")))
                .unwrap()
                .rescan
        );
    }

    #[test]
    fn reports_the_final_shape_of_both_ends_of_a_rename() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let dest = root.join("note.MARKDOWN");
        std::fs::write(&dest, "new").unwrap();
        let event = Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Both)))
            .add_path(root.join(".rune-tmp"))
            .add_path(dest);
        let batch = change(root, Ok(event)).unwrap();
        assert!(!batch.rescan);
        assert_eq!(batch.entries[0].kind, EntryKind::Other);
        assert_eq!(batch.entries[1].kind, EntryKind::Markdown);
    }
}
