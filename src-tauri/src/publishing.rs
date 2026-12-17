use crate::fs_ops::{self, PublishAsset};
use serde::Deserialize;
use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::process::Command;

mod docx;
#[cfg(target_os = "linux")]
pub mod native_print;

#[derive(Deserialize)]
enum Paper {
    A4,
    Letter,
}

#[derive(Deserialize)]
struct Margins {
    top: f64,
    right: f64,
    bottom: f64,
    left: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageLayout {
    page_size: Paper,
    margins: Margins,
}

impl PageLayout {
    pub fn validated_margins(&self) -> Result<[f64; 4], String> {
        let m = &self.margins;
        let values = [m.top, m.right, m.bottom, m.left];
        if !values.iter().all(|n| (5.0..=50.0).contains(n)) {
            return Err("Invalid page margins".into());
        }
        Ok(values)
    }
}

pub fn pandoc_available() -> bool {
    Command::new("pandoc")
        .arg("--version")
        .output()
        .is_ok_and(|output| output.status.success())
}

pub fn publish_with_pandoc(
    root: &Path,
    path: &Path,
    html: &str,
    assets: &[PublishAsset],
    protected_paths: &[String],
    manifest_source: Option<&str>,
    word_layout: Option<PageLayout>,
) -> Result<(), String> {
    publish_external_with(
        root,
        path,
        html,
        assets,
        protected_paths,
        manifest_source,
        |input, output, format| run_pandoc(input, output, format, word_layout),
    )
}

fn run_pandoc(
    input: &Path,
    output: &Path,
    format: &str,
    word_layout: Option<PageLayout>,
) -> Result<(), String> {
    let parent = input
        .parent()
        .ok_or("Pandoc input has no parent directory")?;
    let mut command = Command::new("pandoc");
    command
        .current_dir(parent)
        .arg(input)
        .arg("--from=html")
        .arg(format!("--to={format}"));
    if format == "epub" {
        command.arg("--mathml");
    } else if let Some(layout) = word_layout {
        let reference = parent.join("reference.docx");
        layout.write_reference(&reference)?;
        command.arg("--reference-doc").arg(reference);
    }
    let filter = parent.join("publication.lua");
    fs::write(&filter, include_str!("publication.lua"))
        .map_err(|error| format!("write Pandoc filter failed: {error}"))?;
    command.arg("--lua-filter").arg(filter);
    let result = command.arg("--output").arg(output).output();
    let result = match result {
        Ok(result) => result,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Err("Pandoc is not installed or is not available on PATH.".into());
        }
        Err(error) => return Err(format!("start Pandoc failed: {error}")),
    };
    if result.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
    Err(if stderr.is_empty() {
        format!("Pandoc conversion failed with status {}", result.status)
    } else {
        format!("Pandoc conversion failed: {stderr}")
    })
}

fn publish_external_with<F>(
    root: &Path,
    path: &Path,
    html: &str,
    assets: &[PublishAsset],
    protected_paths: &[String],
    manifest_source: Option<&str>,
    converter: F,
) -> Result<(), String>
where
    F: FnOnce(&Path, &Path, &str) -> Result<(), String>,
{
    let canonical_root =
        fs_ops::validate_publish_output(root, path, &["docx", "epub"], protected_paths)?;
    let parent = path
        .parent()
        .ok_or_else(|| format!("invalid publish path: {}", path.display()))?;
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("invalid publish filename: {}", path.display()))?;
    let format = path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| format!("invalid publish filename: {}", path.display()))?;
    let staging = tempfile::Builder::new()
        .prefix(".rune-pandoc-")
        .tempdir_in(parent)
        .map_err(|error| format!("create Pandoc staging failed: {error}"))?;
    let input = staging.path().join("input.html");
    // Close the temporary handle before Pandoc opens the file on Windows.
    let temporary = tempfile::NamedTempFile::new_in(staging.path())
        .map_err(|error| format!("create Pandoc output failed: {error}"))?
        .into_temp_path();
    fs::write(&input, html)
        .map_err(|error| format!("write Pandoc input failed '{}': {error}", input.display()))?;
    let asset_root = staging.path().join(format!("{stem}.assets"));
    fs_ops::stage_publication_assets(&canonical_root, &asset_root, assets)?;

    converter(&input, &temporary, &format)?;
    let output_metadata = fs::metadata(&temporary)
        .map_err(|error| format!("Pandoc did not create an output file: {error}"))?;
    if !output_metadata.is_file() || output_metadata.len() == 0 {
        return Err("Pandoc created an empty output file.".into());
    }

    fs::OpenOptions::new()
        .write(true)
        .open(&temporary)
        .and_then(|file| file.sync_all())
        .map_err(|error| format!("sync Pandoc output failed: {error}"))?;
    let source = fs_ops::PublicationSource::Project(manifest_source);
    let _guard = source.lock_for_commit(&canonical_root, path)?;
    temporary
        .persist(path)
        .map_err(|error| format!("promote Pandoc output failed: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_ops::PublishAsset;
    use std::fs;
    use std::process::Command;

    fn transient_paths(directory: &std::path::Path) -> Vec<String> {
        fs::read_dir(directory)
            .unwrap()
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| name.contains(".rune-pandoc-"))
            .collect()
    }

    #[test]
    fn checkout_during_conversion_keeps_the_previous_output() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("Book.docx");
        let manifest = dir.path().join(".rune-project.json");
        fs::write(&output, b"old").unwrap();
        fs::write(&manifest, b"first").unwrap();
        let error = publish_external_with(
            dir.path(), &output, "book", &[], &[], Some("first"),
            |_, target, _| {
                fs::write(&manifest, b"second").unwrap();
                fs::write(target, b"new").map_err(|error| error.to_string())
            },
        ).unwrap_err();
        assert_eq!(error, "PROJECT_MANIFEST_CONFLICT");
        assert_eq!(fs::read(&output).unwrap(), b"old");
        assert!(transient_paths(dir.path()).is_empty());
    }

    #[test]
    fn successful_conversion_atomically_replaces_the_previous_output() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("Book.docx");
        fs::write(&output, b"old").unwrap();

        publish_external_with(
            dir.path(),
            &output,
            "<h1>Book</h1>",
            &[],
            &[],
            None,
            |input, target, format| {
                assert_eq!(fs::read_to_string(input).unwrap(), "<h1>Book</h1>");
                assert_eq!(format, "docx");
                fs::write(target, b"new").map_err(|error| error.to_string())
            },
        )
        .unwrap();

        assert_eq!(fs::read(&output).unwrap(), b"new");
        assert!(transient_paths(dir.path()).is_empty());
    }

    #[test]
    fn an_empty_conversion_does_not_displace_an_existing_publication() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("Book.docx");
        fs::write(&output, b"original").unwrap();

        let result = publish_external_with(dir.path(), &output, "book", &[], &[], None, |_, _, _| Ok(()));

        assert!(result.unwrap_err().contains("empty output"));
        assert_eq!(fs::read(&output).unwrap(), b"original");
        assert!(transient_paths(dir.path()).is_empty());
    }

    #[test]
    fn failed_conversion_preserves_the_previous_output() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("Book.epub");
        fs::write(&output, b"old").unwrap();

        let result =
            publish_external_with(dir.path(), &output, "<h1>Book</h1>", &[], &[], None, |_, _, _| {
                Err("conversion failed".into())
            });

        assert_eq!(result.unwrap_err(), "conversion failed");
        assert_eq!(fs::read(&output).unwrap(), b"old");
        assert!(transient_paths(dir.path()).is_empty());
    }

    #[test]
    fn external_publish_rejects_outputs_outside_the_workspace_and_source_overwrites() {
        let workspace = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let source = workspace.path().join("chapter.docx");
        fs::write(&source, b"source").unwrap();

        let outside_result = publish_external_with(
            workspace.path(),
            &outside.path().join("Book.docx"),
            "html",
            &[],
            &[],
            None,
            |_, _, _| panic!("converter must not run"),
        );
        let source_result = publish_external_with(
            workspace.path(),
            &source,
            "html",
            &[],
            &[source.to_string_lossy().into_owned()],
            None,
            |_, _, _| panic!("converter must not run"),
        );

        assert!(outside_result.is_err());
        assert!(source_result.is_err());
        assert_eq!(fs::read(&source).unwrap(), b"source");
    }

    #[test]
    fn external_publish_stages_assets_under_the_output_stem() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("cover.png");
        let output = dir.path().join("exports").join("Book.epub");
        fs::write(&source, b"image").unwrap();
        let assets = [PublishAsset {
            source_path: source.to_string_lossy().into_owned(),
            relative_path: "doc-1/cover.png".into(),
        }];

        publish_external_with(
            dir.path(),
            &output,
            r#"<img src="Book.assets/doc-1/cover.png">"#,
            &assets,
            &[],
            None,
            |input, target, format| {
                assert_eq!(format, "epub");
                assert!(fs::read_to_string(input)
                    .unwrap()
                    .contains("Book.assets/doc-1/cover.png"));
                assert_eq!(
                    fs::read(input.parent().unwrap().join("Book.assets/doc-1/cover.png")).unwrap(),
                    b"image"
                );
                fs::write(target, b"epub").map_err(|error| error.to_string())
            },
        )
        .unwrap();

        assert_eq!(fs::read(&output).unwrap(), b"epub");
        assert!(transient_paths(output.parent().unwrap()).is_empty());
    }

    #[test]
    #[ignore = "requires installed Pandoc"]
    fn installed_pandoc_converts_rich_fixture_to_docx_and_epub() {
        assert!(
            pandoc_available(),
            "Pandoc must be installed for this integration test"
        );
        let workspace = tempfile::tempdir().unwrap();
        let source = workspace.path().join("cover.png");
        fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/32x32.png"),
            &source,
        )
        .unwrap();
        let assets = [PublishAsset {
            source_path: source.to_string_lossy().into_owned(),
            relative_path: "doc-1/cover.png".into(),
        }];
        let html = r##"<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><title>Rune 통합 문서</title></head><body>
<h1 id="chapter-one">제1장</h1>
<p><a href="#chapter-two">다음 장으로 이동</a></p>
<table><thead><tr><th>항목</th><th>값</th></tr></thead><tbody><tr><td>표</td><td>셀 값</td></tr></tbody></table>
<pre><code class="language-rust">println!(&quot;Rune&quot;);</code></pre>
<p><img src="Book.assets/doc-1/cover.png" alt="Rune cover"></p>
<h1 id="chapter-two">제2장</h1><p>안녕하세요, Rune.</p>
</body></html>"##;

        for format in ["docx", "epub"] {
            let output = workspace.path().join(format!("Book.{format}"));
            let layout = serde_json::from_str(
                r#"{"pageSize":"Letter","margins":{"top":12.7,"right":18,"bottom":15,"left":20}}"#,
            )
            .unwrap();
            publish_with_pandoc(workspace.path(), &output, html, &assets, &[], None, Some(layout))
                .unwrap();
            assert!(fs::metadata(&output).unwrap().len() > 0);

            let extracted = workspace.path().join(format!("{format}-media"));
            let roundtrip = Command::new("pandoc")
                .arg(&output)
                .arg("--to=html")
                .arg(format!("--extract-media={}", extracted.display()))
                .output()
                .unwrap();
            assert!(
                roundtrip.status.success(),
                "{}",
                String::from_utf8_lossy(&roundtrip.stderr)
            );
            let roundtrip = String::from_utf8(roundtrip.stdout).unwrap();
            for expected in ["제1장", "제2장", "셀 값", "println!", "안녕하세요, Rune."]
            {
                assert!(
                    roundtrip.contains(expected),
                    "{format} roundtrip omitted {expected:?}"
                );
            }
            if format == "epub" {
                let target = roundtrip
                    .split_once("href=\"#")
                    .and_then(|(_, rest)| rest.split_once('\"'))
                    .map(|(target, _)| target)
                    .expect("EPUB roundtrip lost the chapter link");
                assert!(
                    roundtrip.contains(&format!("id=\"{target}\"")),
                    "EPUB chapter link target is missing: {roundtrip}"
                );
            } else {
                // Pandoc regenerates heading IDs while reading DOCX. The golden
                // verifier checks the saved Word bookmarks and anchors directly.
                assert!(roundtrip.contains("다음 장으로 이동"));
            }
            assert!(fs::read_dir(&extracted).unwrap().next().is_some());
        }
    }
}
