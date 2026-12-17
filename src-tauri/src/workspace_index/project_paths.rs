use super::{is_markdown_path, source_offset, LinkReplacement, PlannedDocumentEdit};
use serde::Deserialize;
use serde_json::value::RawValue;
use std::path::Path;

// JSON 전체를 다시 쓰지 않고 경로가 있는 값만 원문의 byte 범위로 기록.
#[derive(Deserialize)]
struct Manifest<'a> {
    version: u32,
    #[serde(borrow)]
    files: Vec<&'a RawValue>,
    #[serde(borrow)]
    bibliography: Option<&'a RawValue>,
    #[serde(borrow)]
    publishing: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct Publishing<'a> {
    #[serde(borrow, default)]
    profiles: Vec<Profile<'a>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Profile<'a> {
    #[serde(borrow)]
    csl: Option<&'a RawValue>,
    #[serde(borrow)]
    output_directory: Option<&'a RawValue>,
}

pub(super) fn plan(
    root: &Path,
    source: &Path,
    destination: &Path,
) -> Result<Option<PlannedDocumentEdit>, String> {
    let path = root.join(".rune-project.json");
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_file() => {}
        _ => return Err("Cannot safely update .rune-project.json".into()),
    }
    let original = crate::fs_ops::read_text_file(&path)?;
    let manifest: Manifest = serde_json::from_str(&original).map_err(manifest_error)?;
    if !matches!(manifest.version, 1 | 2) {
        return Err("Unsupported .rune-project.json version".into());
    }
    let relative = |path: &Path| {
        let value = path
            .strip_prefix(root)
            .map_err(|_| "Path outside project")?;
        if !value
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
        {
            return Err("Invalid project path");
        }
        Ok(value.to_string_lossy().replace('\\', "/"))
    };
    let from = relative(source)?;
    let to = relative(destination)?;
    let mut replacements = Vec::new();
    let mut remap = |raw: &RawValue, markdown: bool| -> Result<(), String> {
        let value = serde_json::from_str::<String>(raw.get())
            .map_err(manifest_error)?
            .replace('\\', "/");
        let Some(suffix) = value.strip_prefix(&from) else {
            return Ok(());
        };
        if !suffix.is_empty() && !suffix.starts_with('/') {
            return Ok(());
        }
        let new_path = format!("{to}{suffix}");
        if markdown && !is_markdown_path(Path::new(&new_path)) {
            return Err(format!("Project document must remain Markdown: {new_path}"));
        }
        let old = &raw.get()[1..raw.get().len() - 1];
        let encoded = serde_json::to_string(&new_path).map_err(manifest_error)?;
        let byte_start = source_offset(&original, old).ok_or("Missing project path offset")?;
        replacements.push(LinkReplacement {
            line: original[..byte_start].lines().count(),
            old_href: old.to_string(),
            new_href: encoded[1..encoded.len() - 1].to_string(),
            byte_start,
            byte_end: byte_start + old.len(),
        });
        Ok(())
    };
    for file in manifest.files {
        remap(file, true)?;
    }
    if manifest.version == 2 {
        if let Some(bibliography) = manifest.bibliography {
            let paths: Vec<&RawValue> =
                serde_json::from_str(bibliography.get()).map_err(manifest_error)?;
            for path in paths {
                remap(path, false)?;
            }
        }
        if let Some(publishing) = manifest.publishing {
            let settings: Publishing =
                serde_json::from_str(publishing.get()).map_err(manifest_error)?;
            for profile in settings.profiles {
                for path in [profile.csl, profile.output_directory]
                    .into_iter()
                    .flatten()
                {
                    remap(path, false)?;
                }
            }
        }
    }
    if replacements.is_empty() {
        return Ok(None);
    }
    replacements.sort_by_key(|edit| edit.byte_start);
    let path = path.to_string_lossy().into_owned();
    Ok(Some(PlannedDocumentEdit {
        path: path.clone(),
        resulting_path: path,
        replacements,
        original,
    }))
}

fn manifest_error(error: serde_json::Error) -> String {
    format!("Invalid .rune-project.json: {error}")
}
