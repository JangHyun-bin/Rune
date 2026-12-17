mod project_paths;

use crate::fs_ops::{is_markdown_path, visible_component, workspace_entries};
use crate::search::{SearchHit, SearchResults};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IndexStats {
    pub documents: usize,
    pub bytes: usize,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IndexedHeading {
    pub path: String,
    pub name: String,
    pub text: String,
    pub level: usize,
    pub line: usize,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkTargetHeading {
    pub text: String,
    pub level: usize,
    pub line: usize,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    pub path: String,
    pub relative_path: String,
    pub href: String,
    pub name: String,
    pub title: String,
    pub headings: Vec<LinkTargetHeading>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Backlink {
    pub path: String,
    pub name: String,
    pub line: usize,
    pub href: String,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PropertyDocument {
    pub path: String,
    pub relative_path: String,
    pub name: String,
    pub title: String,
    pub properties: BTreeMap<String, Vec<String>>,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PathChange {
    pub from: String,
    pub to: String,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkReplacement {
    pub line: usize,
    pub old_href: String,
    pub new_href: String,
    pub byte_start: usize,
    pub byte_end: usize,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlannedDocumentEdit {
    pub path: String,
    pub resulting_path: String,
    pub replacements: Vec<LinkReplacement>,
    #[serde(skip)]
    original: String,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PathChangeIssueKind {
    DestinationExists,
    StaleIndex,
    UnreadableDocument,
    UnresolvedLink,
    UnsupportedLink,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PathChangeIssue {
    pub kind: PathChangeIssueKind,
    pub path: String,
    pub href: Option<String>,
    pub blocking: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PathChangePlan {
    pub plan_id: String,
    pub source: String,
    pub destination: String,
    pub can_apply: bool,
    pub path_changes: Vec<PathChange>,
    pub edits: Vec<PlannedDocumentEdit>,
    pub issues: Vec<PathChangeIssue>,
}

#[derive(Debug, Clone)]
struct DocumentHeading {
    text: String,
    level: usize,
    line: usize,
}

#[derive(Debug, Clone)]
struct IndexedDocument {
    path: PathBuf,
    #[allow(dead_code)]
    canonical_path: PathBuf,
    relative_path: String,
    name: String,
    #[allow(dead_code)]
    modified_millis: u128,
    title: String,
    #[allow(dead_code)]
    tags: Vec<String>,
    properties: BTreeMap<String, Vec<String>>,
    #[allow(dead_code)]
    outbound_links: Vec<OutboundLink>,
    body: String,
    headings: Vec<DocumentHeading>,
}

#[derive(Debug, Clone)]
pub struct WorkspaceIndex {
    root: PathBuf,
    documents: Vec<Arc<IndexedDocument>>,
    bytes: usize,
}

impl WorkspaceIndex {
    pub fn build(root: &Path) -> Result<Self, String> {
        if !root.is_dir() {
            return Err(format!("not a folder: {}", root.display()));
        }
        let mut paths = markdown_paths(root);
        paths.sort();
        let documents: Vec<_> = paths
            .iter()
            .filter_map(|path| read_document(root, path).map(Arc::new))
            .collect();
        let bytes = documents.iter().map(|document| document.body.len()).sum();
        Ok(Self {
            root: root.to_path_buf(),
            documents,
            bytes,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn stats(&self) -> IndexStats {
        IndexStats {
            documents: self.documents.len(),
            bytes: self.bytes,
        }
    }

    pub fn headings(&self) -> Vec<IndexedHeading> {
        self.documents
            .iter()
            .flat_map(|document| {
                document.headings.iter().map(|heading| IndexedHeading {
                    path: document.path.to_string_lossy().into_owned(),
                    name: document.name.clone(),
                    text: heading.text.clone(),
                    level: heading.level,
                    line: heading.line,
                })
            })
            .collect()
    }

    pub fn link_targets(&self, source_path: Option<&Path>) -> Vec<LinkTarget> {
        self.documents
            .iter()
            .map(|document| LinkTarget {
                path: document.path.to_string_lossy().into_owned(),
                relative_path: document.relative_path.replace('\\', "/"),
                href: relative_href(source_path, &document.path, &self.root),
                name: document.name.clone(),
                title: document.title.clone(),
                headings: document
                    .headings
                    .iter()
                    .map(|heading| LinkTargetHeading {
                        text: heading.text.clone(),
                        level: heading.level,
                        line: heading.line,
                    })
                    .collect(),
            })
            .collect()
    }

    pub fn backlinks(&self, target_path: &Path) -> Vec<Backlink> {
        let target = target_path
            .canonicalize()
            .unwrap_or_else(|_| target_path.to_path_buf());
        self.documents
            .iter()
            .flat_map(|document| {
                let target = target.clone();
                document.outbound_links.iter().filter_map(move |link| {
                    if resolve_link_path(&document.path, &link.href)? != target {
                        return None;
                    }
                    Some(Backlink {
                        path: document.path.to_string_lossy().into_owned(),
                        name: document.name.clone(),
                        line: link.line,
                        href: link.href.clone(),
                    })
                })
            })
            .collect()
    }

    pub fn property_documents(&self) -> Vec<PropertyDocument> {
        self.documents
            .iter()
            .map(|document| PropertyDocument {
                path: document.path.to_string_lossy().into_owned(),
                relative_path: document.relative_path.replace('\\', "/"),
                name: document.name.clone(),
                title: document
                    .properties
                    .get("title")
                    .and_then(|values| values.first())
                    .cloned()
                    .unwrap_or_else(|| document.title.clone()),
                properties: document.properties.clone(),
            })
            .collect()
    }

    pub fn plan_path_change(
        &self,
        source: &Path,
        destination: &Path,
    ) -> Result<PathChangePlan, String> {
        let root_identity = self.root.canonicalize().map_err(|error| {
            format!(
                "cannot resolve workspace '{}': {error}",
                self.root.display()
            )
        })?;
        let source_identity = source
            .canonicalize()
            .map_err(|error| format!("cannot resolve source '{}': {error}", source.display()))?;
        if source_identity == root_identity || !source_identity.starts_with(&root_identity) {
            return Err(format!("source is outside workspace: {}", source.display()));
        }
        if std::fs::symlink_metadata(source)
            .map_err(|error| format!("cannot inspect source '{}': {error}", source.display()))?
            .file_type()
            .is_symlink()
        {
            return Err(format!("source symlink is unsafe: {}", source.display()));
        }
        let destination_parent = destination.parent().ok_or_else(|| {
            format!(
                "destination is outside workspace: {}",
                destination.display()
            )
        })?;
        let destination_parent_identity = destination_parent.canonicalize().map_err(|error| {
            format!(
                "cannot resolve destination parent '{}': {error}",
                destination_parent.display()
            )
        })?;
        if destination.file_name().is_none()
            || !destination_parent_identity.starts_with(&root_identity)
        {
            return Err(format!(
                "destination is outside workspace: {}",
                destination.display()
            ));
        }
        if path_contains_symlink(&self.root, source)
            || path_contains_symlink(&self.root, destination_parent)
        {
            return Err("path change through a symlink is unsafe".into());
        }
        if source.is_dir() && destination_parent_identity.starts_with(&source_identity) {
            return Err(format!(
                "destination is inside source: {}",
                destination.display()
            ));
        }
        let path_changes: Vec<_> = self
            .documents
            .iter()
            .filter_map(|document| {
                remap_moved_path(&document.canonical_path, &source_identity, destination).map(
                    |to| PathChange {
                        from: document.path.to_string_lossy().into_owned(),
                        to: to.to_string_lossy().into_owned(),
                    },
                )
            })
            .collect();
        let mut edits = Vec::new();
        let mut link_issues = Vec::new();
        let targets: BTreeMap<_, _> = self.documents.iter()
            .map(|doc| (doc.canonical_path.as_path(), &doc.path))
            .collect();
        for document in &self.documents {
            let resulting_path =
                remap_moved_path(&document.canonical_path, &source_identity, destination)
                    .unwrap_or_else(|| document.path.clone());
            let source_moved = resulting_path != document.path;
            let replacements: Vec<_> = document
                .outbound_links
                .iter()
                .filter_map(|link| {
                    let Some(resolved) = resolve_link_path(&document.path, &link.href) else {
                        if let Some(kind) = unresolved_link_issue(&link.href) {
                            link_issues.push(PathChangeIssue {
                                kind,
                                path: document.path.to_string_lossy().into_owned(),
                                href: Some(link.href.clone()),
                                blocking: false,
                            });
                        }
                        return None;
                    };
                    if link.href.starts_with(['#', '?']) { return None; }
                    let target = if let Some(target) = targets.get(resolved.as_path()) {
                        (*target).clone()
                    } else if !is_markdown_path(&resolved) && resolved.is_file()
                        && resolved.starts_with(&root_identity)
                    {
                        // index는 Markdown만 포함. 같은 workspace의 일반 asset도 상대 위치를 갱신.
                        let raw = link.href.split(['?', '#']).next()?;
                        let original = document.path.parent()?.join(percent_decode(raw)?);
                        if path_contains_symlink(&self.root, &original) { return None; }
                        self.root.join(resolved.strip_prefix(&root_identity).ok()?)
                    } else {
                        if unresolved_link_issue(&link.href).is_some() {
                            link_issues.push(PathChangeIssue {
                                kind: PathChangeIssueKind::UnsupportedLink,
                                path: document.path.to_string_lossy().into_owned(),
                                href: Some(link.href.clone()),
                                blocking: false,
                            });
                        }
                        return None;
                    };
                    let moved_target = remap_moved_path(&resolved, &source_identity, destination);
                    if !source_moved && moved_target.is_none() { return None; }
                    let resulting_target = moved_target.as_ref().unwrap_or(&target);
                    if source_moved && relative_href(Some(&document.path), &target, &self.root)
                        == relative_href(Some(&resulting_path), resulting_target, &self.root)
                    {
                        return None;
                    }
                    let new_href = moved_link_href(&resulting_path, resulting_target, &link.href);
                    (new_href != link.href).then(|| LinkReplacement {
                        line: link.line,
                        old_href: link.href.clone(),
                        new_href,
                        byte_start: link.byte_start,
                        byte_end: link.byte_end,
                    })
                })
                .collect();
            if !replacements.is_empty() {
                edits.push(PlannedDocumentEdit {
                    path: document.path.to_string_lossy().into_owned(),
                    resulting_path: resulting_path.to_string_lossy().into_owned(),
                    replacements,
                    original: document.body.clone(),
                });
            }
        }
        if let Some(edit) = project_paths::plan(&self.root, source, destination)? {
            edits.push(edit);
        }
        let mut issues = link_issues;
        for document in &self.documents {
            match std::fs::read_to_string(&document.path) {
                Ok(current) if current != document.body => issues.push(PathChangeIssue {
                    kind: PathChangeIssueKind::StaleIndex,
                    path: document.path.to_string_lossy().into_owned(),
                    href: None,
                    blocking: true,
                }),
                Err(_) => issues.push(PathChangeIssue {
                    kind: PathChangeIssueKind::UnreadableDocument,
                    path: document.path.to_string_lossy().into_owned(),
                    href: None,
                    blocking: true,
                }),
                _ => {}
            }
        }
        let indexed_paths: HashSet<_> = self
            .documents
            .iter()
            .map(|document| &document.path)
            .collect();
        let mut current_paths = markdown_paths(&self.root);
        current_paths.sort();
        issues.extend(
            current_paths
                .into_iter()
                .filter(|path| !indexed_paths.contains(path))
                .map(|path| PathChangeIssue {
                    kind: PathChangeIssueKind::UnreadableDocument,
                    path: path.to_string_lossy().into_owned(),
                    href: None,
                    blocking: true,
                }),
        );
        if destination.symlink_metadata().is_ok() {
            issues.push(PathChangeIssue {
                kind: PathChangeIssueKind::DestinationExists,
                path: destination.to_string_lossy().into_owned(),
                href: None,
                blocking: true,
            });
        }
        let plan_id = path_change_plan_id(
            source,
            destination,
            &self.documents,
            &path_changes,
            &edits,
            &issues,
        )?;
        Ok(PathChangePlan {
            plan_id,
            source: source.to_string_lossy().into_owned(),
            destination: destination.to_string_lossy().into_owned(),
            can_apply: !issues.iter().any(|issue| issue.blocking),
            path_changes,
            edits,
            issues,
        })
    }

    pub fn apply_path_change(
        &self,
        source: &Path,
        destination: &Path,
        expected_plan_id: &str,
    ) -> Result<Self, String> {
        self.apply_path_change_with(source, destination, expected_plan_id, write_revision)
    }

    fn apply_path_change_with<F>(
        &self,
        source: &Path,
        destination: &Path,
        expected_plan_id: &str,
        mut write: F,
    ) -> Result<Self, String>
    where
        F: FnMut(&Path, &str, &str) -> Result<(), String>,
    {
        let plan = self.plan_path_change(source, destination)?;
        if plan.plan_id != expected_plan_id {
            return Err("stale path change plan; refresh preview".into());
        }
        if !plan.can_apply {
            return Err("path change plan has blocking issues".into());
        }
        let writes: Vec<_> = plan
            .edits
            .into_iter()
            .map(|edit| {
                let rewritten = rewrite_document(&edit.original, &edit.replacements)?;
                Ok((PathBuf::from(edit.resulting_path), edit.original, rewritten))
            })
            .collect::<Result<_, String>>()?;

        std::fs::rename(source, destination).map_err(|error| {
            format!(
                "rename failed '{}' -> '{}': {error}",
                source.display(),
                destination.display()
            )
        })?;
        for (written, (path, original, rewritten)) in writes.iter().enumerate() {
            if let Err(error) = write(path, original, rewritten) {
                let mut rollback_errors = Vec::new();
                for (written_path, original, applied) in writes[..written].iter().rev() {
                    if let Err(rollback_error) =
                        write_revision(written_path, applied, original)
                    {
                        rollback_errors.push(rollback_error);
                    }
                }
                if source.symlink_metadata().is_ok() {
                    rollback_errors.push(format!("rollback destination exists: {}", source.display()));
                } else if let Err(rollback_error) = std::fs::rename(destination, source) {
                    rollback_errors.push(format!("rename rollback failed: {rollback_error}"));
                }
                return Err(if rollback_errors.is_empty() {
                    format!("apply failed and was rolled back: {error}")
                } else {
                    format!(
                        "apply failed: {error}; rollback failed: {}",
                        rollback_errors.join("; ")
                    )
                });
            }
        }
        Self::build(&self.root)
    }

    pub fn search(&self, query: &str) -> SearchResults {
        self.search_under(query, None, None, || false)
    }

    pub fn updated(&self, changed_paths: &[PathBuf]) -> Result<Self, String> {
        // An overflow notification has no trustworthy path list.
        if changed_paths.is_empty() || changed_paths.iter().any(|path| path == &self.root) {
            return Self::build(&self.root);
        }
        let mut paths: Vec<_> = changed_paths.iter().filter(|path| {
            path.strip_prefix(&self.root).is_ok_and(|relative| {
                relative.components().all(|part| matches!(part,
                    std::path::Component::Normal(name) if visible_component(name)))
            })
        }).collect();
        paths.sort_unstable();

        // Both lists are ordered by path component. A folder replaces one
        // contiguous range, including files removed since the last scan.
        let mut documents = Vec::with_capacity(self.documents.len());
        let mut rest = self.documents.as_slice();
        let mut previous: Option<&Path> = None;
        for path in paths {
            if previous.is_some_and(|parent| path.starts_with(parent)) {
                continue;
            }
            previous = Some(path);
            let start = rest.partition_point(|doc| doc.path < *path);
            documents.extend_from_slice(&rest[..start]);
            rest = &rest[start..];
            let removed = rest.partition_point(|doc| doc.path.starts_with(path));
            rest = &rest[removed..];
            if path_contains_symlink(&self.root, path) {
                continue;
            }
            if path.is_dir() {
                let mut subtree = markdown_paths(path);
                subtree.sort_unstable();
                documents.extend(subtree.iter().filter_map(|file| read_document(&self.root, file).map(Arc::new)));
            } else if is_markdown_path(path) && path.is_file() {
                if let Some(document) = read_document(&self.root, path) {
                    documents.push(Arc::new(document));
                }
            }
        }
        documents.extend_from_slice(rest);
        let bytes = documents.iter().map(|doc| doc.body.len()).sum();
        Ok(Self { root: self.root.clone(), documents, bytes })
    }

    pub fn search_under(
        &self,
        query: &str,
        scope_root: Option<&Path>,
        active_path: Option<&Path>,
        mut is_canceled: impl FnMut() -> bool,
    ) -> SearchResults {
        let query = query.to_lowercase();
        if query.trim().is_empty() {
            return SearchResults {
                hits: Vec::new(),
                truncated: false,
            };
        }
        let mut documents = Vec::new();
        for document in self
            .documents
            .iter()
            .filter(|document| scope_root.is_none_or(|scope| document.path.starts_with(scope)))
        {
            if is_canceled() {
                return SearchResults {
                    hits: Vec::new(),
                    truncated: false,
                };
            }
            let mut hits = Vec::new();
            for (line_index, line) in document.body.lines().enumerate() {
                if is_canceled() {
                    return SearchResults {
                        hits: documents
                            .into_iter()
                            .flat_map(|(_, hits, _, _)| hits)
                            .take(200)
                            .collect(),
                        truncated: false,
                    };
                }
                if !line.to_lowercase().contains(&query) {
                    continue;
                }
                hits.push(SearchHit {
                    path: document.path.to_string_lossy().into_owned(),
                    line: line_index + 1,
                    snippet: line.trim().chars().take(160).collect(),
                });
            }
            if hits.is_empty() {
                continue;
            }
            let exact_name = document.name.eq_ignore_ascii_case(&query)
                || document.title.eq_ignore_ascii_case(&query)
                || Path::new(&document.name)
                    .file_stem()
                    .is_some_and(|stem| stem.to_string_lossy().eq_ignore_ascii_case(&query));
            let heading_match = document
                .headings
                .iter()
                .any(|heading| heading.text.to_lowercase().contains(&query));
            documents.push((document, hits, exact_name, heading_match));
        }
        documents.sort_by(|a, b| {
            let a_active = active_path.is_some_and(|path| a.0.path == path);
            let b_active = active_path.is_some_and(|path| b.0.path == path);
            b_active
                .cmp(&a_active)
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| b.3.cmp(&a.3))
                .then_with(|| b.1.len().cmp(&a.1.len()))
                .then_with(|| a.1[0].line.cmp(&b.1[0].line))
                .then_with(|| {
                    a.0.relative_path
                        .to_lowercase()
                        .cmp(&b.0.relative_path.to_lowercase())
                })
        });
        let total = documents
            .iter()
            .map(|(_, hits, _, _)| hits.len())
            .sum::<usize>();
        SearchResults {
            hits: documents
                .into_iter()
                .flat_map(|(_, hits, _, _)| hits)
                .take(200)
                .collect(),
            truncated: total > 200,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct OutboundLink {
    href: String,
    line: usize,
    byte_start: usize,
    byte_end: usize,
}

fn write_revision(path: &Path, original: &str, contents: &str) -> Result<(), String> {
    if crate::fs_ops::write_text_file_if_unchanged(path, Some(original), contents)? {
        Ok(())
    } else {
        Err(format!("file changed during rename: {}", path.display()))
    }
}

fn rewrite_document(body: &str, replacements: &[LinkReplacement]) -> Result<String, String> {
    let mut ordered: Vec<_> = replacements.iter().collect();
    ordered.sort_by_key(|replacement| replacement.byte_start);
    let mut rewritten = String::with_capacity(body.len());
    let mut cursor = 0;
    for replacement in ordered {
        if replacement.byte_start < cursor
            || replacement.byte_end > body.len()
            || body.get(replacement.byte_start..replacement.byte_end)
                != Some(replacement.old_href.as_str())
        {
            return Err(format!(
                "stale link replacement at line {}",
                replacement.line
            ));
        }
        rewritten.push_str(&body[cursor..replacement.byte_start]);
        rewritten.push_str(&replacement.new_href);
        cursor = replacement.byte_end;
    }
    rewritten.push_str(&body[cursor..]);
    Ok(rewritten)
}

fn path_change_plan_id(
    source: &Path,
    destination: &Path,
    documents: &[Arc<IndexedDocument>],
    path_changes: &[PathChange],
    edits: &[PlannedDocumentEdit],
    issues: &[PathChangeIssue],
) -> Result<String, String> {
    let mut hash = Sha256::new();
    hash.update(source.to_string_lossy().as_bytes());
    hash.update([0]);
    hash.update(destination.to_string_lossy().as_bytes());
    hash.update([0]);
    for document in documents {
        hash.update(document.path.to_string_lossy().as_bytes());
        hash.update([0]);
        hash.update(document.body.as_bytes());
        hash.update([0]);
    }
    for edit in edits {
        hash.update(edit.original.as_bytes());
        hash.update([0]);
    }
    hash.update(
        serde_json::to_vec(&(path_changes, edits, issues)).map_err(|error| error.to_string())?,
    );
    Ok(hash
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

fn relative_href(source_path: Option<&Path>, target: &Path, root: &Path) -> String {
    let base = source_path.and_then(Path::parent).unwrap_or(root);
    let base_components: Vec<_> = base.components().collect();
    let target_components: Vec<_> = target.components().collect();
    let common = base_components
        .iter()
        .zip(&target_components)
        .take_while(|(left, right)| left == right)
        .count();
    let mut parts = vec!["..".to_string(); base_components.len().saturating_sub(common)];
    parts.extend(
        target_components[common..]
            .iter()
            .map(|component| component.as_os_str().to_string_lossy().into_owned()),
    );
    parts.join("/")
}

fn moved_link_href(source_path: &Path, target: &Path, old_href: &str) -> String {
    let relative = relative_href(Some(source_path), target, Path::new(""));
    let fragment = old_href
        .find(['?', '#'])
        .map(|index| &old_href[index..])
        .unwrap_or_default();
    format!("{}{}", percent_encode_path(&relative), fragment)
}

fn remap_moved_path(
    identity_path: &Path,
    source_identity: &Path,
    destination: &Path,
) -> Option<PathBuf> {
    let suffix = identity_path.strip_prefix(source_identity).ok()?;
    Some(if suffix.as_os_str().is_empty() {
        destination.to_path_buf()
    } else {
        destination.join(suffix)
    })
}

fn path_contains_symlink(root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let mut current = root.to_path_buf();
    for component in relative.components() {
        current.push(component);
        if std::fs::symlink_metadata(&current)
            .is_ok_and(|metadata| metadata.file_type().is_symlink())
        {
            return true;
        }
    }
    false
}

fn percent_encode_path(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(*byte, b'/' | b'.' | b'-' | b'_' | b'~') {
            encoded.push(*byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn read_document(root: &Path, path: &Path) -> Option<IndexedDocument> {
    if path.symlink_metadata().ok()?.file_type().is_symlink() {
        return None;
    }
    let body = std::fs::read_to_string(path).ok()?;
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let relative_path = path
        .strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned();
    let modified_millis = path
        .metadata()
        .ok()
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|modified| modified.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis())
        .unwrap_or_default();
    let (headings, outbound_links) = parse_structure(&body);
    let title = headings
        .iter()
        .find(|heading| heading.level == 1)
        .map(|heading| heading.text.clone())
        .unwrap_or_else(|| {
            path.file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        });
    let properties = parse_frontmatter_properties(&body);
    let tags = properties.get("tags").cloned().unwrap_or_default();
    Some(IndexedDocument {
        path: path.to_path_buf(),
        canonical_path: path.canonicalize().unwrap_or_else(|_| path.to_path_buf()),
        relative_path,
        name,
        modified_millis,
        title,
        tags,
        properties,
        outbound_links,
        headings,
        body,
    })
}

fn markdown_paths(root: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for (path, is_dir) in workspace_entries(&dir) {
            if is_dir { stack.push(path); }
            else { paths.push(path); }
        }
    }
    paths
}

// Match the publication front matter boundaries and retain borrowed offsets.
fn markdown_body(source: &str) -> &str {
    let body = source.strip_prefix('\u{feff}').unwrap_or(source);
    if !body.starts_with("---") {
        return body;
    }
    let mut lines = body.split_inclusive('\n');
    let opening = lines.next().unwrap_or("");
    if opening.trim_end() != "---" {
        return body;
    }
    let mut offset = opening.len();
    for line in lines {
        offset += line.len();
        if matches!(line.trim_end(), "---" | "...") {
            return &body[offset..];
        }
    }
    body
}

fn heading_text(block: &str) -> String {
    let source = block.trim_end();
    if let Some((title, _underline)) = source.rsplit_once('\n') {
        return title.trim().replace("\r\n", "\n");
    }
    let title = source.trim_start_matches('#');
    let without_hashes = title.trim_end_matches('#');
    if without_hashes.ends_with([' ', '\t']) {
        without_hashes.trim().to_string()
    } else {
        title.trim().to_string()
    }
}

fn parse_frontmatter_values(markdown: &str, key: &str) -> Vec<String> {
    let source = markdown.strip_prefix('\u{feff}').unwrap_or(markdown);
    if markdown_body(source).len() == source.len() {
        return Vec::new();
    }
    let mut lines = source.lines().skip(1);
    let mut values = Vec::new();
    let mut in_list = false;
    for line in lines {
        let trimmed = line.trim();
        if trimmed == "---" || trimmed == "..." {
            break;
        }
        let field = (!line.starts_with([' ', '\t']))
            .then(|| trimmed.split_once(':'))
            .flatten();
        if let Some((_, value)) = field
            .filter(|(field_key, _)| *field_key == key || (key == "tags" && *field_key == "tag"))
        {
            in_list = value.trim().is_empty();
            let value = value.trim();
            let parsed = if matches!(key, "tags" | "aliases") {
                split_metadata_values(value.trim_start_matches('[').trim_end_matches(']'))
            } else {
                vec![clean_metadata_value(value)]
            };
            values.extend(parsed.into_iter().filter(|value| !value.is_empty()));
        } else if in_list {
            if let Some(value) = trimmed.strip_prefix('-') {
                let value = clean_metadata_value(value);
                if !value.is_empty() {
                    values.push(value);
                }
            } else if !line.starts_with([' ', '\t']) {
                in_list = false;
            }
        }
    }
    values.sort();
    values.dedup();
    values
}

fn parse_frontmatter_properties(markdown: &str) -> BTreeMap<String, Vec<String>> {
    ["title", "tags", "aliases", "lang"]
        .into_iter()
        .filter_map(|key| {
            let values = parse_frontmatter_values(markdown, key);
            (!values.is_empty()).then(|| (key.to_string(), values))
        })
        .collect()
}

fn clean_metadata_value(value: &str) -> String {
    let value = value.trim();
    if value.starts_with('"') && value.ends_with('"') {
        if let Ok(decoded) = serde_json::from_str::<String>(value) {
            return decoded;
        }
    }
    if value.starts_with('\'') && value.ends_with('\'') && value.len() >= 2 {
        return value[1..value.len() - 1].replace("''", "'");
    }
    value.to_string()
}

fn split_metadata_values(value: &str) -> Vec<String> {
    let mut values = Vec::new();
    let mut quote = None;
    let mut escaped = false;
    let mut start = 0;
    for (index, character) in value.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if character == '\\' && quote == Some('"') {
            escaped = true;
            continue;
        }
        if matches!(character, '\'' | '"') {
            quote = if quote == Some(character) {
                None
            } else if quote.is_none() {
                Some(character)
            } else {
                quote
            };
        } else if character == ',' && quote.is_none() {
            values.push(clean_metadata_value(&value[start..index]));
            start = index + character.len_utf8();
        }
    }
    values.push(clean_metadata_value(&value[start..]));
    values
}

// 원문에서 그대로 빌린 범위만 교체. escape나 entity를 해석한 문자열로 원문의 위치를 추측하지 않음.
fn source_offset(source: &str, slice: &str) -> Option<usize> {
    let start = (slice.as_ptr() as usize).checked_sub(source.as_ptr() as usize)?;
    (source.get(start..start.checked_add(slice.len())?) == Some(slice)).then_some(start)
}

fn parse_structure(markdown: &str) -> (Vec<DocumentHeading>, Vec<OutboundLink>) {
    use pulldown_cmark::{Event, LinkType, Options, Parser, Tag};
    let body = markdown_body(markdown);
    let offset = markdown.len() - body.len();
    let parser = Parser::new_ext(body, Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_MATH);
    let mut headings = Vec::new();
    let mut heading_line = 1;
    let mut previous_heading = 0;
    let mut links = Vec::new();
    let mut add = |href: &str| {
        if href.is_empty() { return; }
        let Some(byte_start) = source_offset(markdown, href) else { return; };
        links.push(OutboundLink {
            href: href.to_string(),
            line: 0,
            byte_start,
            byte_end: byte_start + href.len(),
        });
    };
    for (_, definition) in parser.reference_definitions().iter() {
        add(&definition.dest);
    }
    for (event, range) in parser.into_offset_iter() {
        match event {
            Event::Start(Tag::Heading { level, .. }) => {
                let start = offset + range.start;
                heading_line += markdown[previous_heading..start].bytes().filter(|b| *b == b'\n').count();
                previous_heading = start;
                let text = heading_text(&body[range]);
                if !text.is_empty() {
                    headings.push(DocumentHeading { text, level: level as usize, line: heading_line });
                }
            }
            Event::Start(Tag::Link { link_type: LinkType::Inline, dest_url, .. }
                | Tag::Image { link_type: LinkType::Inline, dest_url, .. }) => add(&dest_url),
            _ => {}
        }
    }
    links.sort_unstable_by_key(|link| link.byte_start);
    let mut line = 1;
    let mut previous = 0;
    for link in &mut links {
        line += markdown[previous..link.byte_start].bytes().filter(|b| *b == b'\n').count();
        link.line = line;
        previous = link.byte_start;
    }
    (headings, links)
}

fn resolve_link_path(source_path: &Path, href: &str) -> Option<PathBuf> {
    if href.starts_with("//") || has_uri_scheme(href) {
        return None;
    }
    let raw_path = href.split(['?', '#']).next().unwrap_or_default();
    if raw_path.is_empty() {
        return source_path.canonicalize().ok();
    }
    let decoded = percent_decode(raw_path)?;
    let path = Path::new(&decoded);
    if path.is_absolute() {
        return None;
    }
    source_path.parent()?.join(path).canonicalize().ok()
}

fn has_uri_scheme(value: &str) -> bool {
    let Some(colon) = value.find(':') else {
        return false;
    };
    let scheme = &value[..colon];
    !scheme.is_empty()
        && scheme.as_bytes()[0].is_ascii_alphabetic()
        && scheme
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'))
}

fn unresolved_link_issue(href: &str) -> Option<PathChangeIssueKind> {
    if href.starts_with("//") {
        return None;
    }
    let raw_path = href.split(['?', '#']).next().unwrap_or_default();
    if raw_path.is_empty() {
        return None;
    }
    let windows_absolute = raw_path.as_bytes().get(1) == Some(&b':')
        && raw_path
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphabetic);
    if has_uri_scheme(raw_path) && !windows_absolute {
        return None;
    }
    let Some(decoded) = percent_decode(raw_path) else {
        return Some(PathChangeIssueKind::UnsupportedLink);
    };
    let path = Path::new(&decoded);
    if !is_markdown_path(path) {
        return None;
    }
    if path.is_absolute() || raw_path.starts_with(['/', '\\']) || windows_absolute {
        Some(PathChangeIssueKind::UnsupportedLink)
    } else {
        Some(PathChangeIssueKind::UnresolvedLink)
    }
}

fn percent_decode(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'%' {
            decoded.push(bytes[index]);
            index += 1;
            continue;
        }
        let high = hex_value(*bytes.get(index + 1)?)?;
        let low = hex_value(*bytes.get(index + 2)?)?;
        decoded.push((high << 4) | low);
        index += 3;
    }
    String::from_utf8(decoded).ok()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tree_index_and_fallback_search_share_document_rules() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let deep = (0..14).fold(root.to_path_buf(), |path, i| path.join(i.to_string()));
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(deep.join("deep.md"), "needle").unwrap();
        std::fs::write(root.join("upper.MARKDOWN"), "needle").unwrap();
        std::fs::write(root.join("note.MD"), "needle").unwrap();
        for name in [".hidden", "node_modules", "target"] {
            std::fs::create_dir(root.join(name)).unwrap();
            std::fs::write(root.join(name).join("ignore.md"), "needle").unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&deep, root.join("alias")).unwrap();
        let index = WorkspaceIndex::build(root).unwrap();
        let updated = index.updated(&[
            root.join(".hidden/ignore.md"), root.join("node_modules/ignore.md"),
            root.join("target/ignore.md"), root.join("alias/deep.md"),
        ]).unwrap();
        let mut tree = crate::fs_ops::scan_dir(root);
        let mut files = Vec::new();
        while let Some(node) = tree.pop() {
            if node.is_dir { tree.extend(node.children); }
            else { files.push(node.path); }
        }
        files.sort();
        let expected: Vec<_> = index.link_targets(None).into_iter().map(|item| item.path).collect();
        assert_eq!(expected.len(), 3);
        assert_eq!(files, expected);
        assert_eq!(updated.link_targets(None), index.link_targets(None));
        let mut hits: Vec<_> = crate::search::search_files(root, "needle").hits.into_iter().map(|hit| hit.path).collect();
        hits.sort();
        assert_eq!(hits, expected);
    }

    #[test]
    fn rewrites_real_links_and_reference_definitions_without_touching_code_or_examples() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("a.md");
        let renamed = dir.path().join("renamed.md");
        let source = dir.path().join("source.md");
        let body = concat!(
            "실제 [A](a.md) and [A](a.md?x=1#frag)\r\n",
            "예시 `[A](a.md)` and `` [A](a.md) ` ``\r\n",
            "````md\n```\n[A](a.md)\n````\n\n    [A](a.md)\n",
            "<!-- [A](a.md) -->\n",
            "[문헌][ref] and [문헌][ref]\n\n[ref]: <a.md> \"title\"\n",
        );
        std::fs::write(&target, "# Target").unwrap();
        std::fs::write(&source, body).unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let plan = index.plan_path_change(&target, &renamed).unwrap();
        assert_eq!(plan.edits[0].replacements.iter().map(|item| item.line).collect::<Vec<_>>(), [1, 1, 12]);
        let updated = index.apply_path_change(&target, &renamed, &plan.plan_id).unwrap();
        let expected = body.replacen("(a.md)", "(renamed.md)", 1)
            .replace("a.md?x", "renamed.md?x").replace("<a.md>", "<renamed.md>");
        assert_eq!(std::fs::read_to_string(source).unwrap(), expected);
        assert_eq!(updated.backlinks(&renamed).len(), 3);
    }

    #[test]
    fn moves_manifest_paths_with_the_folder_but_preserves_unknown_fields_and_formatting() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let from = root.join("notes");
        let to = root.join("guide");
        std::fs::create_dir(&from).unwrap();
        std::fs::write(from.join("one.md"), "# One").unwrap();
        let manifest = root.join(".rune-project.json");
        let original = r#"{
 "version":2, "files":["notes/one.md","notes2/one.md"], "title":"notes/one.md",
 "bibliography":["notes/data.bib"], "extras": { "files": ["notes/one.md"] },
 "publishing":{"profiles":[{"csl":"notes/style.csl","outputDirectory":"notes/out"}]}
}"#;
        std::fs::write(&manifest, original).unwrap();
        let index = WorkspaceIndex::build(root).unwrap();
        let plan = index.plan_path_change(&from, &to).unwrap();
        assert_eq!(plan.edits.len(), 1);
        assert_eq!(plan.edits[0].replacements.len(), 4);
        assert!(!serde_json::to_string(&plan).unwrap().contains("extras"));
        let expected = original.replacen("notes/one.md", "guide/one.md", 1)
            .replace("notes/data.bib", "guide/data.bib")
            .replace("notes/style.csl", "guide/style.csl")
            .replace("notes/out", "guide/out");
        index.apply_path_change(&from, &to, &plan.plan_id).unwrap();
        assert_eq!(std::fs::read_to_string(manifest).unwrap(), expected);
    }

    #[test]
    fn rejects_stale_project_edits_and_rolls_back_when_the_manifest_changes_during_apply() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let from = root.join("a.md");
        let to = root.join("b.md");
        let links = root.join("links.md");
        let manifest = root.join(".rune-project.json");
        let original = r#"{"version":1,"files":["a.md"],"title":"Book"}"#;
        let external = original.replace("Book", "New title");
        std::fs::write(&from, "# A").unwrap();
        std::fs::write(&links, "[A](a.md)").unwrap();
        std::fs::write(&manifest, original).unwrap();
        let index = WorkspaceIndex::build(root).unwrap();
        let plan = index.plan_path_change(&from, &to).unwrap();
        std::fs::write(&manifest, &external).unwrap();
        assert!(index.apply_path_change(&from, &to, &plan.plan_id).unwrap_err().contains("stale"));
        std::fs::write(&manifest, original).unwrap();
        let error = index.apply_path_change_with(&from, &to, &plan.plan_id, |path, old, new| {
            if path == manifest { std::fs::write(&manifest, &external).unwrap(); }
            write_revision(path, old, new)
        }).unwrap_err();
        assert!(error.contains("rolled back"));
        assert!(from.exists());
        assert!(!to.exists());
        assert_eq!(std::fs::read_to_string(&links).unwrap(), "[A](a.md)");
        assert_eq!(std::fs::read_to_string(&manifest).unwrap(), external);
    }

    #[test]
    fn heading_fixture_matches_the_outline_and_preserves_link_offsets() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!("../../fixtures/markdown/headings.json")).unwrap();
        let source = fixture["markdown"].as_str().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("headings.md");
        for markdown in [source.to_string(), source.replace('\n', "\r\n")] {
            std::fs::write(&path, &markdown).unwrap();
            let document = read_document(dir.path(), &path).unwrap();
            let headings: Vec<_> = document.headings.iter().map(|heading| serde_json::json!({
                "text": heading.text, "level": heading.level, "line": heading.line,
            })).collect();
            assert_eq!(serde_json::json!(headings), fixture["expected"]);
            assert_eq!(document.outbound_links.len(), 1);
            let link = &document.outbound_links[0];
            assert_eq!(&markdown[link.byte_start..link.byte_end], "other.md#guide");
            assert_eq!(link.line, 31);
        }
    }

    #[test]
    fn builds_markdown_documents_and_headings() {
        let dir = tempfile::tempdir().unwrap();
        let markdown = "# One\n```\n# Hidden\n```\n## Two ##\n";
        std::fs::write(dir.path().join("a.md"), markdown).unwrap();
        std::fs::write(dir.path().join("ignored.txt"), "# Ignored").unwrap();

        let index = WorkspaceIndex::build(dir.path()).unwrap();

        assert_eq!(index.stats().documents, 1);
        assert_eq!(index.stats().bytes, markdown.len());
        assert_eq!(
            index.headings(),
            vec![
                IndexedHeading {
                    path: dir.path().join("a.md").to_string_lossy().into(),
                    name: "a.md".into(),
                    text: "One".into(),
                    level: 1,
                    line: 1
                },
                IndexedHeading {
                    path: dir.path().join("a.md").to_string_lossy().into(),
                    name: "a.md".into(),
                    text: "Two".into(),
                    level: 2,
                    line: 5
                },
            ]
        );
    }

    #[test]
    fn stores_document_identity_and_link_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.md");
        std::fs::write(
            &path,
            "---\ntags: [alpha, beta]\n---\n# Document title\nSee [Guide](guide.md).\n",
        )
        .unwrap();

        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let document = &index.documents[0];

        assert_eq!(document.canonical_path, path.canonicalize().unwrap());
        assert_eq!(document.relative_path, "notes.md");
        assert_eq!(document.title, "Document title");
        assert_eq!(document.tags, vec!["alpha", "beta"]);
        assert_eq!(document.outbound_links.len(), 1);
        assert_eq!(document.outbound_links[0].href, "guide.md");
        assert_eq!(document.outbound_links[0].line, 5);
        assert!(document.modified_millis > 0);
    }

    #[test]
    fn returns_supported_properties_from_the_shared_index() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("one.md"),
            "---\ntitle: Project One\ntags: [project, \"한국어,문서\"]\naliases:\n  - First\n  - 첫째\nlang: ko\nunknown: keep\n---\n# Heading\n",
        )
        .unwrap();

        let documents = WorkspaceIndex::build(dir.path())
            .unwrap()
            .property_documents();

        assert_eq!(documents.len(), 1);
        assert_eq!(documents[0].relative_path, "one.md");
        assert_eq!(documents[0].title, "Project One");
        assert_eq!(
            documents[0].properties.get("tags").unwrap(),
            &["project", "한국어,문서"]
        );
        assert_eq!(
            documents[0].properties.get("aliases").unwrap(),
            &["First", "첫째"]
        );
        assert_eq!(documents[0].properties.get("lang").unwrap(), &["ko"]);
        assert!(!documents[0].properties.contains_key("unknown"));
    }

    #[test]
    fn keeps_the_existing_singular_tag_alias() {
        assert_eq!(
            parse_frontmatter_values("---\ntag: solo\n---\n", "tags"),
            vec!["solo"]
        );
    }

    #[test]
    fn decodes_json_quoted_property_values() {
        assert_eq!(
            split_metadata_values(r#""He said \"hi\"", "한국어""#),
            vec!["He said \"hi\"", "한국어"]
        );
    }

    #[test]
    fn returns_relative_markdown_link_targets_with_headings() {
        let dir = tempfile::tempdir().unwrap();
        let notes = dir.path().join("notes");
        std::fs::create_dir(&notes).unwrap();
        let source = notes.join("draft.md");
        let guide = dir.path().join("안내 문서.md");
        std::fs::write(&source, "# Draft\n").unwrap();
        std::fs::write(&guide, "# 시작\n## 세부 항목\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let targets = index.link_targets(Some(&source));
        let target = targets
            .iter()
            .find(|target| target.path == guide.to_string_lossy())
            .unwrap();

        assert_eq!(target.href, "../안내 문서.md");
        assert_eq!(target.title, "시작");
        assert_eq!(target.headings.len(), 2);
        assert_eq!(target.headings[1].text, "세부 항목");
        assert_eq!(target.headings[1].line, 2);
    }

    #[test]
    fn returns_backlinks_with_source_lines() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("안내 문서.md");
        let source = dir.path().join("notes.md");
        std::fs::write(&target, "# Guide\n").unwrap();
        std::fs::write(
            &source,
            "# Notes\nRead [the guide](%EC%95%88%EB%82%B4%20%EB%AC%B8%EC%84%9C.md#guide).\n",
        )
        .unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        assert_eq!(
            index.backlinks(&target),
            vec![Backlink {
                path: source.to_string_lossy().into_owned(),
                name: "notes.md".into(),
                line: 2,
                href: "%EC%95%88%EB%82%B4%20%EB%AC%B8%EC%84%9C.md#guide".into(),
            }]
        );
    }

    #[test]
    fn plans_an_inbound_link_rewrite_without_mutating_disk() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("안내 문서.md");
        let renamed = dir.path().join("가이드 문서.md");
        let source = dir.path().join("notes.md");
        std::fs::write(&target, "# Guide\n").unwrap();
        let original = "[guide](%EC%95%88%EB%82%B4%20%EB%AC%B8%EC%84%9C.md#guide)\n";
        std::fs::write(&source, original).unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let plan = index.plan_path_change(&target, &renamed).unwrap();

        assert!(plan.can_apply);
        assert_eq!(plan.path_changes.len(), 1);
        assert_eq!(plan.path_changes[0].from, target.to_string_lossy());
        assert_eq!(plan.path_changes[0].to, renamed.to_string_lossy());
        assert_eq!(plan.edits.len(), 1);
        assert_eq!(plan.edits[0].path, source.to_string_lossy());
        assert_eq!(plan.edits[0].resulting_path, source.to_string_lossy());
        assert_eq!(plan.edits[0].replacements.len(), 1);
        assert_eq!(plan.edits[0].replacements[0].line, 1);
        assert_eq!(
            plan.edits[0].replacements[0].old_href,
            "%EC%95%88%EB%82%B4%20%EB%AC%B8%EC%84%9C.md#guide"
        );
        assert_eq!(
            plan.edits[0].replacements[0].new_href,
            "%EA%B0%80%EC%9D%B4%EB%93%9C%20%EB%AC%B8%EC%84%9C.md#guide"
        );
        assert_eq!(std::fs::read_to_string(&source).unwrap(), original);
        assert!(target.exists());
        assert!(!renamed.exists());
    }

    #[test]
    fn rewrites_outbound_links_when_the_source_document_moves() {
        let dir = tempfile::tempdir().unwrap();
        let drafts = dir.path().join("drafts");
        let archive = dir.path().join("archive").join("deep");
        std::fs::create_dir(&drafts).unwrap();
        std::fs::create_dir_all(&archive).unwrap();
        let source = drafts.join("note.md");
        let destination = archive.join("note.md");
        let target = dir.path().join("guide.md");
        std::fs::write(&target, "# Guide\n## Section\n").unwrap();
        std::fs::write(&source, "[guide](../guide.md#section)\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let plan = index.plan_path_change(&source, &destination).unwrap();

        assert_eq!(plan.edits.len(), 1);
        assert_eq!(plan.edits[0].path, source.to_string_lossy());
        assert_eq!(plan.edits[0].resulting_path, destination.to_string_lossy());
        assert_eq!(
            plan.edits[0].replacements,
            vec![LinkReplacement {
                line: 1,
                old_href: "../guide.md#section".into(),
                new_href: "../../guide.md#section".into(),
                byte_start: 8,
                byte_end: 27,
            }]
        );
    }

    #[test]
    fn renaming_a_document_keeps_self_links_and_assets_resolvable() {
        let dir = tempfile::tempdir().unwrap();
        let dest_dir = dir.path().join("notes");
        std::fs::create_dir(&dest_dir).unwrap();
        let source = dir.path().join("old.md");
        let destination = dest_dir.join("new.md");
        std::fs::write(dir.path().join("figure one.png"), "png").unwrap();
        std::fs::write(dir.path().join("guide.pdf"), "guide").unwrap();
        std::fs::write(&source, concat!(
            "[here](old.md#text) [local](#text)\n",
            "![fig](figure%20one.png?large=1#top) [guide][doc]\n",
            "[remote](https://example.org/page) `[code](old.md)`\n\n",
            "[doc]: guide.pdf#page=1\n"
        )).unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let plan = index.plan_path_change(&source, &destination).unwrap();
        let _updated = index.apply_path_change(&source, &destination, &plan.plan_id).unwrap();
        assert_eq!(std::fs::read_to_string(destination).unwrap(), concat!(
            "[here](new.md#text) [local](#text)\n",
            "![fig](../figure%20one.png?large=1#top) [guide][doc]\n",
            "[remote](https://example.org/page) `[code](old.md)`\n\n",
            "[doc]: ../guide.pdf#page=1\n"
        ));
    }

    #[test]
    fn moving_an_asset_folder_rewrites_inbound_images_without_touching_jointly_moved_references() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("img");
        let destination = dir.path().join("figures");
        std::fs::create_dir(&source).unwrap();
        std::fs::write(source.join("one.png"), "png").unwrap();
        std::fs::write(source.join("notes.md"), "![stay](./one.png)").unwrap();
        let doc = dir.path().join("book.md");
        std::fs::write(&doc, "![move](img/one.png)").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let plan = index.plan_path_change(&source, &destination).unwrap();
        index.apply_path_change(&source, &destination, &plan.plan_id).unwrap();
        assert_eq!(std::fs::read_to_string(doc).unwrap(), "![move](figures/one.png)");
        assert_eq!(std::fs::read_to_string(destination.join("notes.md")).unwrap(), "![stay](./one.png)");
    }

    #[test]
    fn plans_folder_moves_and_keeps_links_between_jointly_moved_files_stable() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("project");
        let archive = dir.path().join("archive");
        std::fs::create_dir(&project).unwrap();
        std::fs::create_dir(&archive).unwrap();
        let first = project.join("a.md");
        let second = project.join("b.md");
        let guide = dir.path().join("guide.md");
        let inbound = dir.path().join("index.md");
        std::fs::write(&first, "[peer](./b.md#part) [guide](../guide.md)\n").unwrap();
        std::fs::write(&second, "# B\n## Part\n").unwrap();
        std::fs::write(&guide, "# Guide\n").unwrap();
        std::fs::write(&inbound, "[first](project/a.md)\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let plan = index
            .plan_path_change(&project, &archive.join("project"))
            .unwrap();

        assert_eq!(plan.path_changes.len(), 2);
        assert_eq!(plan.edits.len(), 2);
        let moved_edit = plan
            .edits
            .iter()
            .find(|edit| edit.path == first.to_string_lossy())
            .unwrap();
        assert_eq!(
            moved_edit.resulting_path,
            archive.join("project").join("a.md").to_string_lossy()
        );
        assert_eq!(
            moved_edit.replacements,
            vec![LinkReplacement {
                line: 1,
                old_href: "../guide.md".into(),
                new_href: "../../guide.md".into(),
                byte_start: 28,
                byte_end: 39,
            }]
        );
        let inbound_edit = plan
            .edits
            .iter()
            .find(|edit| edit.path == inbound.to_string_lossy())
            .unwrap();
        assert_eq!(
            inbound_edit.replacements,
            vec![LinkReplacement {
                line: 1,
                old_href: "project/a.md".into(),
                new_href: "archive/project/a.md".into(),
                byte_start: 8,
                byte_end: 20,
            }]
        );
    }

    #[test]
    fn blocks_a_plan_when_the_destination_already_exists() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("a.md");
        let destination = dir.path().join("b.md");
        std::fs::write(&source, "# A\n").unwrap();
        std::fs::write(&destination, "# B\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let plan = index.plan_path_change(&source, &destination).unwrap();

        assert!(!plan.can_apply);
        assert_eq!(plan.issues.len(), 1);
        assert_eq!(plan.issues[0].kind, PathChangeIssueKind::DestinationExists);
        assert_eq!(plan.issues[0].path, destination.to_string_lossy());
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "# A\n");
        assert_eq!(std::fs::read_to_string(&destination).unwrap(), "# B\n");
    }

    #[test]
    fn blocks_a_plan_when_an_indexed_document_changed_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.md");
        let renamed = dir.path().join("renamed.md");
        let source = dir.path().join("notes.md");
        std::fs::write(&target, "# Target\n").unwrap();
        std::fs::write(&source, "[target](target.md)\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        std::fs::write(&source, "externally changed\n[target](target.md)\n").unwrap();

        let plan = index.plan_path_change(&target, &renamed).unwrap();

        assert!(!plan.can_apply);
        assert!(plan.issues.iter().any(|issue| {
            issue.kind == PathChangeIssueKind::StaleIndex && issue.path == source.to_string_lossy()
        }));
        assert!(target.exists());
        assert!(!renamed.exists());
    }

    #[test]
    fn blocks_a_plan_when_a_markdown_document_cannot_be_indexed() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.md");
        let renamed = dir.path().join("renamed.md");
        let unreadable = dir.path().join("unreadable.md");
        std::fs::write(&target, "# Target\n").unwrap();
        std::fs::write(&unreadable, [0xff, 0xfe]).unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let plan = index.plan_path_change(&target, &renamed).unwrap();

        assert!(!plan.can_apply);
        assert!(plan.issues.iter().any(|issue| {
            issue.kind == PathChangeIssueKind::UnreadableDocument
                && issue.path == unreadable.to_string_lossy()
        }));
    }

    #[test]
    fn reports_unresolved_and_unsupported_links_without_guessing() {
        let dir = tempfile::tempdir().unwrap();
        let source_dir = dir.path().join("drafts");
        let destination_dir = dir.path().join("archive");
        std::fs::create_dir(&source_dir).unwrap();
        std::fs::create_dir(&destination_dir).unwrap();
        let source = source_dir.join("note.md");
        let destination = destination_dir.join("note.md");
        std::fs::write(
            &source,
            "[missing](../missing.md) [absolute](/outside.md) [web](https://example.com/a.md)\n",
        )
        .unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let plan = index.plan_path_change(&source, &destination).unwrap();

        assert!(plan.can_apply);
        assert!(plan.issues.iter().any(|issue| {
            issue.kind == PathChangeIssueKind::UnresolvedLink
                && issue.href.as_deref() == Some("../missing.md")
                && !issue.blocking
        }));
        assert!(plan.issues.iter().any(|issue| {
            issue.kind == PathChangeIssueKind::UnsupportedLink
                && issue.href.as_deref() == Some("/outside.md")
                && !issue.blocking
        }));
        assert!(!plan
            .issues
            .iter()
            .any(|issue| issue.href.as_deref() == Some("https://example.com/a.md")));
        assert!(plan.edits.is_empty());
    }

    #[test]
    fn reports_a_resolved_markdown_link_outside_the_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = dir.path().join("vault");
        std::fs::create_dir(&workspace).unwrap();
        std::fs::write(dir.path().join("outside.md"), "# Outside\n").unwrap();
        let source = workspace.join("source.md");
        std::fs::write(&source, "[outside](../outside.md)\n").unwrap();
        let index = WorkspaceIndex::build(&workspace).unwrap();

        let plan = index
            .plan_path_change(&source, &workspace.join("renamed.md"))
            .unwrap();

        assert!(plan.issues.iter().any(|issue| {
            issue.kind == PathChangeIssueKind::UnsupportedLink
                && issue.href.as_deref() == Some("../outside.md")
                && !issue.blocking
        }));
        assert!(plan.edits.is_empty());
    }

    #[test]
    fn reports_unresolved_local_links_in_unmoved_documents() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.md");
        let renamed = dir.path().join("renamed.md");
        let source = dir.path().join("source.md");
        std::fs::write(&target, "# Target\n").unwrap();
        std::fs::write(&source, "[missing](missing.md)\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let plan = index.plan_path_change(&target, &renamed).unwrap();

        assert!(plan.issues.iter().any(|issue| {
            issue.kind == PathChangeIssueKind::UnresolvedLink
                && issue.path == source.to_string_lossy()
                && issue.href.as_deref() == Some("missing.md")
                && !issue.blocking
        }));
    }

    #[test]
    fn rejects_a_destination_outside_the_open_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let source = dir.path().join("note.md");
        std::fs::write(&source, "# Note\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let error = index
            .plan_path_change(&source, &outside.path().join("note.md"))
            .unwrap_err();

        assert!(error.contains("outside workspace"));
        assert!(source.exists());
        assert!(!outside.path().join("note.md").exists());
    }

    #[test]
    fn rewrites_only_exact_link_targets_with_titles_and_duplicates() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.md");
        let renamed = dir.path().join("renamed.md");
        let source = dir.path().join("source.md");
        let body = "[one](target.md \"title\") and [two](target.md)\n";
        std::fs::write(&target, "# Target\n").unwrap();
        std::fs::write(&source, body).unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let plan = index.plan_path_change(&target, &renamed).unwrap();
        let edit = plan
            .edits
            .iter()
            .find(|edit| edit.path == source.to_string_lossy())
            .unwrap();

        assert_eq!(
            rewrite_document(body, &edit.replacements).unwrap(),
            "[one](renamed.md \"title\") and [two](renamed.md)\n"
        );
    }

    #[test]
    fn rewrites_an_angle_wrapped_link_with_spaces_and_a_title() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("old name.md");
        let renamed = dir.path().join("new name.md");
        let source = dir.path().join("source.md");
        let body = "[target](<old name.md> \"title\")\n";
        std::fs::write(&target, "# Target\n").unwrap();
        std::fs::write(&source, body).unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let plan = index.plan_path_change(&target, &renamed).unwrap();
        let edit = plan
            .edits
            .iter()
            .find(|edit| edit.path == source.to_string_lossy())
            .unwrap();

        assert_eq!(
            rewrite_document(body, &edit.replacements).unwrap(),
            "[target](<new%20name.md> \"title\")\n"
        );
    }

    #[test]
    fn applies_a_confirmed_plan_and_returns_a_refreshed_index() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.md");
        let renamed = dir.path().join("renamed.md");
        let source = dir.path().join("source.md");
        std::fs::write(&target, "# Target\n").unwrap();
        std::fs::write(&source, "[target](target.md#part)\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let plan = index.plan_path_change(&target, &renamed).unwrap();

        let updated = index
            .apply_path_change(&target, &renamed, &plan.plan_id)
            .unwrap();

        assert!(!target.exists());
        assert_eq!(
            std::fs::read_to_string(&source).unwrap(),
            "[target](renamed.md#part)\n"
        );
        assert_eq!(updated.backlinks(&renamed).len(), 1);
    }

    #[test]
    fn rejects_moving_a_folder_into_itself() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("folder");
        std::fs::create_dir(&source).unwrap();
        std::fs::write(source.join("note.md"), "# Note\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let error = index
            .plan_path_change(&source, &source.join("nested"))
            .unwrap_err();

        assert!(error.contains("inside source"));
        assert!(source.join("note.md").exists());
    }

    #[test]
    fn rolls_back_the_rename_and_prior_link_writes_when_apply_fails() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.md");
        let renamed = dir.path().join("renamed.md");
        let first = dir.path().join("a.md");
        let second = dir.path().join("b.md");
        std::fs::write(&target, "# Target\n").unwrap();
        std::fs::write(&first, "[target](target.md)\n").unwrap();
        std::fs::write(&second, "[target](target.md)\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let plan = index.plan_path_change(&target, &renamed).unwrap();
        let mut writes = 0;

        let error = index
            .apply_path_change_with(&target, &renamed, &plan.plan_id, |path, original, contents| {
                writes += 1;
                if writes == 2 {
                    return Err("injected write failure".into());
                }
                write_revision(path, original, contents)
            })
            .unwrap_err();

        assert!(error.contains("rolled back"));
        assert!(target.exists());
        assert!(!renamed.exists());
        assert_eq!(
            std::fs::read_to_string(first).unwrap(),
            "[target](target.md)\n"
        );
        assert_eq!(
            std::fs::read_to_string(second).unwrap(),
            "[target](target.md)\n"
        );
    }

    #[test]
    fn rejects_a_confirmed_plan_after_an_external_document_change() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.md");
        let renamed = dir.path().join("renamed.md");
        let source = dir.path().join("source.md");
        std::fs::write(&target, "# Target\n").unwrap();
        std::fs::write(&source, "[target](target.md)\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let plan = index.plan_path_change(&target, &renamed).unwrap();
        std::fs::write(&source, "externally changed\n").unwrap();

        let error = index
            .apply_path_change(&target, &renamed, &plan.plan_id)
            .unwrap_err();

        assert!(error.contains("stale"));
        assert!(target.exists());
        assert!(!renamed.exists());
        assert_eq!(
            std::fs::read_to_string(source).unwrap(),
            "externally changed\n"
        );
    }

    #[test]
    fn rejects_an_old_plan_after_the_watcher_refreshes_the_index() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.md");
        let destination = dir.path().join("destination.md");
        std::fs::write(&source, "# Original\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let plan = index.plan_path_change(&source, &destination).unwrap();
        std::fs::write(&source, "# Externally changed without links\n").unwrap();
        let refreshed = WorkspaceIndex::build(dir.path()).unwrap();

        let error = refreshed
            .apply_path_change(&source, &destination, &plan.plan_id)
            .unwrap_err();

        assert!(error.contains("stale"));
        assert!(source.exists());
        assert!(!destination.exists());
    }

    #[test]
    fn rejects_a_confirmed_plan_when_the_destination_appears() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.md");
        let destination = dir.path().join("destination.md");
        std::fs::write(&source, "# Source\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let plan = index.plan_path_change(&source, &destination).unwrap();
        std::fs::write(&destination, "# External\n").unwrap();

        let error = index
            .apply_path_change(&source, &destination, &plan.plan_id)
            .unwrap_err();

        assert!(error.contains("stale"));
        assert!(source.exists());
        assert_eq!(
            std::fs::read_to_string(destination).unwrap(),
            "# External\n"
        );
    }

    #[test]
    fn applies_a_recursive_folder_move_with_inbound_and_outbound_links() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("folder");
        let moved = dir.path().join("archive").join("folder");
        std::fs::create_dir(&folder).unwrap();
        std::fs::create_dir(dir.path().join("archive")).unwrap();
        std::fs::write(folder.join("note.md"), "[root](../root.md)\n").unwrap();
        std::fs::write(dir.path().join("root.md"), "[note](folder/note.md)\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let plan = index.plan_path_change(&folder, &moved).unwrap();

        let updated = index
            .apply_path_change(&folder, &moved, &plan.plan_id)
            .unwrap();

        assert!(!folder.exists());
        assert_eq!(
            std::fs::read_to_string(moved.join("note.md")).unwrap(),
            "[root](../../root.md)\n"
        );
        assert_eq!(
            std::fs::read_to_string(dir.path().join("root.md")).unwrap(),
            "[note](archive/folder/note.md)\n"
        );
        assert_eq!(updated.backlinks(&moved.join("note.md")).len(), 1);
    }

    #[test]
    fn rejects_a_destination_reached_through_a_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("source.md");
        let real = dir.path().join("real");
        let alias = dir.path().join("alias");
        std::fs::write(&source, "# Source\n").unwrap();
        std::fs::create_dir(&real).unwrap();
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&real, &alias);
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir(&real, &alias);
        if linked.is_err() {
            eprintln!("symlink creation unavailable; skipping platform assertion");
            return;
        }
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let error = index
            .plan_path_change(&source, &alias.join("moved.md"))
            .unwrap_err();

        assert!(error.contains("symlink"));
        assert!(source.exists());
    }

    #[test]
    fn refreshes_link_queries_after_rename_delete_and_external_edit() {
        let dir = tempfile::tempdir().unwrap();
        let old_target = dir.path().join("guide.md");
        let new_target = dir.path().join("renamed.md");
        let source = dir.path().join("notes.md");
        std::fs::write(&old_target, "# Guide\n").unwrap();
        std::fs::write(&source, "[guide](guide.md)\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        assert_eq!(index.backlinks(&old_target).len(), 1);

        std::fs::rename(&old_target, &new_target).unwrap();
        let index = index.updated(&[old_target, new_target.clone()]).unwrap();
        assert!(index.backlinks(&new_target).is_empty());
        assert!(index
            .link_targets(Some(&source))
            .iter()
            .any(|target| target.href == "renamed.md"));

        std::fs::write(&source, "[guide](renamed.md)\n").unwrap();
        let index = index.updated(std::slice::from_ref(&source)).unwrap();
        assert_eq!(index.backlinks(&new_target).len(), 1);

        std::fs::remove_file(&new_target).unwrap();
        let index = index.updated(std::slice::from_ref(&new_target)).unwrap();
        assert!(index.backlinks(&new_target).is_empty());
    }

    #[test]
    fn skips_invalid_utf8_and_keeps_readable_documents() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("broken.md"), [0xff, 0xfe]).unwrap();
        std::fs::write(dir.path().join("good.md"), "readable").unwrap();

        let index = WorkspaceIndex::build(dir.path()).unwrap();

        assert_eq!(index.stats().documents, 1);
        assert_eq!(index.search("readable").hits.len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn skips_unreadable_files_and_keeps_readable_documents() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let unreadable = dir.path().join("unreadable.md");
        std::fs::write(&unreadable, "hidden").unwrap();
        std::fs::write(dir.path().join("good.md"), "readable").unwrap();
        std::fs::set_permissions(&unreadable, std::fs::Permissions::from_mode(0o000)).unwrap();

        let index = WorkspaceIndex::build(dir.path()).unwrap();

        std::fs::set_permissions(&unreadable, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(index.stats().documents, 1);
        assert_eq!(index.search("readable").hits.len(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn skips_locked_files_and_keeps_readable_documents() {
        use std::os::windows::fs::OpenOptionsExt;

        let dir = tempfile::tempdir().unwrap();
        let locked = dir.path().join("locked.md");
        std::fs::write(&locked, "hidden").unwrap();
        std::fs::write(dir.path().join("good.md"), "readable").unwrap();
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&locked)
            .unwrap();

        let index = WorkspaceIndex::build(dir.path()).unwrap();

        drop(lock);
        assert_eq!(index.stats().documents, 1);
        assert_eq!(index.search("readable").hits.len(), 1);
    }

    #[test]
    fn skips_symlinked_directories_instead_of_following_cycles() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("good.md"), "readable").unwrap();
        let link = dir.path().join("cycle");
        #[cfg(windows)]
        if std::os::windows::fs::symlink_dir(dir.path(), &link).is_err() {
            return;
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.path(), &link).unwrap();

        let index = WorkspaceIndex::build(dir.path()).unwrap();

        assert_eq!(index.stats().documents, 1);
    }

    #[test]
    fn searches_the_in_memory_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        std::fs::write(&path, "Needle here").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        std::fs::write(&path, "changed on disk").unwrap();

        let result = index.search("needle");

        assert_eq!(result.hits.len(), 1);
        assert_eq!(result.hits[0].line, 1);
        assert!(!result.truncated);
    }

    #[test]
    fn reports_truncated_index_search_results() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.md"), "needle\n".repeat(201)).unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let result = index.search("needle");

        assert_eq!(result.hits.len(), 200);
        assert!(result.truncated);
    }

    #[test]
    fn incrementally_adds_updates_and_removes_documents() {
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first.md");
        let second = dir.path().join("second.md");
        std::fs::write(&first, "old needle").unwrap();
        std::fs::write(&second, "unchanged needle").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        std::fs::write(&first, "new value").unwrap();
        std::fs::write(&second, "changed only on disk").unwrap();
        let third = dir.path().join("third.md");
        std::fs::write(&third, "third value").unwrap();
        let index = index.updated(&[first.clone(), third.clone()]).unwrap();

        assert_eq!(index.stats().documents, 3);
        assert_eq!(index.search("old needle").hits.len(), 0);
        assert_eq!(index.search("new value").hits.len(), 1);
        assert_eq!(index.search("unchanged needle").hits.len(), 1);
        assert_eq!(index.search("third value").hits.len(), 1);

        std::fs::remove_file(&first).unwrap();
        let index = index.updated(std::slice::from_ref(&first)).unwrap();
        assert_eq!(index.stats().documents, 2);
        assert_eq!(index.search("new value").hits.len(), 0);
    }

    #[test]
    fn a_subtree_refresh_deduplicates_events_and_does_not_read_unrelated_files() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("chapter");
        let other = dir.path().join("chapter-other.md");
        std::fs::create_dir(&nested).unwrap();
        std::fs::write(nested.join("old.md"), "# Old").unwrap();
        std::fs::write(&other, "# Other").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        std::fs::write(&other, "# Not part of the batch").unwrap();
        std::fs::remove_file(nested.join("old.md")).unwrap();
        let next = nested.join("new.md");
        std::fs::write(&next, "# New").unwrap();

        let updated = index.updated(&[next.clone(), nested.clone(), next]).unwrap();
        assert_eq!(updated.stats().documents, 2);
        assert_eq!(updated.search("# Other").hits.len(), 1);
        assert_eq!(updated.search("# New").hits.len(), 1);
        assert_eq!(updated.search("# Old").hits.len(), 0);
        assert_eq!(index.search("# Old").hits.len(), 1);
        assert_eq!(updated.stats().bytes, "# Other# New".len());

        std::fs::remove_dir_all(&nested).unwrap();
        std::fs::write(&nested, "directory replaced by a file").unwrap();
        assert_eq!(updated.updated(&[nested]).unwrap().stats().documents, 1);
    }

    #[test]
    fn an_event_without_paths_rescans_after_watcher_overflow() {
        let dir = tempfile::tempdir().unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        std::fs::write(dir.path().join("new.md"), "# New").unwrap();
        assert_eq!(index.updated(&[]).unwrap().stats().documents, 1);
    }

    #[test]
    fn rebuilds_when_a_changed_path_is_a_directory() {
        let dir = tempfile::tempdir().unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let nested = dir.path().join("nested");
        std::fs::create_dir(&nested).unwrap();
        std::fs::write(nested.join("added.md"), "directory event").unwrap();

        let index = index.updated(std::slice::from_ref(&nested)).unwrap();

        assert_eq!(index.stats().documents, 1);
        assert_eq!(index.search("directory event").hits.len(), 1);
    }

    #[test]
    fn ignores_removed_temp_files_without_rebuilding_every_document() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        std::fs::write(&path, "indexed snapshot").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        std::fs::write(&path, "changed only on disk").unwrap();

        let index = index
            .updated(&[dir.path().join(".a.md.tmp-removed")])
            .unwrap();

        assert_eq!(index.search("indexed snapshot").hits.len(), 1);
        assert_eq!(index.search("changed only on disk").hits.len(), 0);
    }

    #[test]
    fn removes_documents_under_a_deleted_directory() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("nested");
        std::fs::create_dir(&nested).unwrap();
        std::fs::write(nested.join("a.md"), "removed with directory").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        std::fs::remove_dir_all(&nested).unwrap();

        let index = index.updated(std::slice::from_ref(&nested)).unwrap();

        assert_eq!(index.stats().documents, 0);
    }

    #[test]
    fn scopes_and_ranks_search_results_deterministically() {
        let dir = tempfile::tempdir().unwrap();
        let notes = dir.path().join("notes");
        std::fs::create_dir(&notes).unwrap();
        let active = notes.join("active.md");
        std::fs::write(&active, "needle in active").unwrap();
        std::fs::write(notes.join("needle.md"), "needle in exact filename").unwrap();
        std::fs::write(dir.path().join("outside.md"), "needle outside scope").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let result = index.search_under("needle", Some(&notes), Some(&active), || false);

        assert_eq!(result.hits.len(), 2);
        assert_eq!(result.hits[0].path, active.to_string_lossy());
        assert!(result.hits[1].path.ends_with("needle.md"));
    }

    #[test]
    fn ranks_headings_then_body_frequency_position_and_relative_path() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("heading.md"), "# Needle section\n").unwrap();
        std::fs::write(dir.path().join("many.md"), "needle\nneedle\n").unwrap();
        std::fs::write(dir.path().join("early-a.md"), "needle\n").unwrap();
        std::fs::write(dir.path().join("early-b.md"), "needle\n").unwrap();
        std::fs::write(dir.path().join("late.md"), "intro\nneedle\n").unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();

        let result = index.search("needle");
        let names: Vec<_> = result
            .hits
            .iter()
            .map(|hit| Path::new(&hit.path).file_name().unwrap().to_string_lossy())
            .collect();

        assert_eq!(
            names,
            [
                "heading.md",
                "many.md",
                "many.md",
                "early-a.md",
                "early-b.md",
                "late.md",
            ]
        );
    }

    #[test]
    fn stops_index_search_when_canceled() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.md"), "needle\n".repeat(100)).unwrap();
        let index = WorkspaceIndex::build(dir.path()).unwrap();
        let checks = std::cell::Cell::new(0);

        let result = index.search_under("needle", None, None, || {
            checks.set(checks.get() + 1);
            checks.get() > 2
        });

        assert!(result.hits.len() < 100);
        assert_eq!(checks.get(), 3);
    }

    #[test]
    #[ignore = "manual workspace benchmark"]
    fn measures_incremental_workspace_changes() {
        use std::time::Instant;
        let dir = tempfile::tempdir().unwrap();
        let body = format!("# Chapter\n[Source](../source.md)\n{}", "원고 paragraph.\n".repeat(80));
        for count in [1_000, 10_000] {
            for batch in 0..count / 100 {
                let folder = dir.path().join(format!("part-{batch:03}"));
                if folder.exists() { continue; }
                std::fs::create_dir(&folder).unwrap();
                for n in 0..100 {
                    std::fs::write(folder.join(format!("{n:02}.md")), &body).unwrap();
                }
            }
            let start = Instant::now();
            let index = WorkspaceIndex::build(dir.path()).unwrap();
            let build = start.elapsed();
            let changed = dir.path().join("part-000/00.md");
            std::fs::write(&changed, "# New headline\n").unwrap();
            let mut samples = Vec::new();
            for _ in 0..20 {
                let start = Instant::now();
                let updated = index.updated(std::slice::from_ref(&changed)).unwrap();
                samples.push(start.elapsed());
                assert_eq!(updated.stats().documents, count);
                assert_eq!(updated.documents[0].title, "New headline");
            }
            samples.sort();
            let start = Instant::now();
            let updated = index.updated(&[dir.path().join("part-000")]).unwrap();
            let subtree = start.elapsed();
            assert_eq!(updated.stats().documents, count);
            assert_eq!(updated.documents[0].title, "New headline");
            std::fs::write(&changed, &body).unwrap();
            eprintln!(
                "documents={count} build={build:?} edit_p50={:?} edit_p95={:?} folder={subtree:?}",
                samples[9], samples[18]
            );
        }
    }

    #[test]
    #[ignore = "manual performance baseline"]
    fn measures_link_query_performance() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target.md");
        std::fs::write(&target, "# Target\n## Section\n").unwrap();
        for index in 0..1_000 {
            std::fs::write(
                dir.path().join(format!("note-{index:04}.md")),
                "[target](target.md#section)\n",
            )
            .unwrap();
        }

        let started = std::time::Instant::now();
        let workspace = WorkspaceIndex::build(dir.path()).unwrap();
        let build = started.elapsed();
        let started = std::time::Instant::now();
        let targets = workspace.link_targets(Some(&target));
        let target_query = started.elapsed();
        let started = std::time::Instant::now();
        let backlinks = workspace.backlinks(&target);
        let backlink_query = started.elapsed();
        let started = std::time::Instant::now();
        let plan = workspace
            .plan_path_change(&target, &dir.path().join("renamed.md"))
            .unwrap();
        let impact_plan = started.elapsed();

        assert_eq!(targets.len(), 1_001);
        assert_eq!(backlinks.len(), 1_000);
        assert_eq!(plan.edits.len(), 1_000);
        assert!(impact_plan < std::time::Duration::from_secs(10));
        eprintln!(
            "link baseline: build={build:?}, targets={target_query:?}, backlinks={backlink_query:?}, impact_plan={impact_plan:?}"
        );
    }
}
