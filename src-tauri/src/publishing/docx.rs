use serde::Deserialize;
use std::fs::File;
use std::io::Write;
use std::path::Path;
use zip::{write::SimpleFileOptions, ZipWriter};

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
pub struct WordLayout {
    page_size: Paper,
    margins: Margins,
}

fn twips(mm: f64) -> u32 {
    (mm * 1440.0 / 25.4).round() as u32
}

impl WordLayout {
    fn document(&self) -> Result<String, String> {
        let m = &self.margins;
        let values = [m.top, m.right, m.bottom, m.left];
        if !values.iter().all(|n| (5.0..=50.0).contains(n)) {
            return Err("Invalid Word page margins".into());
        }
        let [top, right, bottom, left] = values.map(twips);
        let (width, height) = match self.page_size {
            Paper::A4 => (twips(210.0), twips(297.0)),
            Paper::Letter => (twips(215.9), twips(279.4)),
        };
        let header = top / 2;
        let footer = bottom / 2;
        Ok(format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body><w:sectPr>
    <w:footnotePr><w:numRestart w:val="eachSect"/></w:footnotePr>
    <w:pgSz w:w="{width}" w:h="{height}"/>
    <w:pgMar w:top="{top}" w:right="{right}" w:bottom="{bottom}" w:left="{left}" w:header="{header}" w:footer="{footer}" w:gutter="0"/>
  </w:sectPr></w:body>
</w:document>"#
        ))
    }

    pub(super) fn write_reference(&self, path: &Path) -> Result<(), String> {
        // Pandoc reads Word geometry from the reference section, not CSS @page.
        // Supplying just this part retains the installed Pandoc version's styles and numbering.
        let document = self.document()?;
        let write = || -> zip::result::ZipResult<()> {
            let mut zip = ZipWriter::new(File::create(path)?);
            zip.start_file("word/document.xml", SimpleFileOptions::default())?;
            zip.write_all(document.as_bytes())?;
            zip.finish()?;
            Ok(())
        };
        write().map_err(|e| format!("Create Word reference failed: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letter_layout_converts_each_edge_to_twips() {
        let layout: WordLayout = serde_json::from_str(
            r#"{"pageSize":"Letter","margins":{"top":12.7,"right":19.05,"bottom":25.4,"left":38.1}}"#,
        ).unwrap();
        let xml = layout.document().unwrap();
        assert!(xml.contains(r#"<w:pgSz w:w="12240" w:h="15840"/>"#));
        assert!(xml.contains(r#"w:top="720" w:right="1080" w:bottom="1440" w:left="2160""#));
    }

    #[test]
    fn invalid_margins_never_create_a_reference_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("reference.docx");
        for value in [4.9, 50.1, f64::NAN, f64::INFINITY] {
            let layout = WordLayout {
                page_size: Paper::A4,
                margins: Margins {
                    top: 5.0,
                    right: 50.0,
                    bottom: value,
                    left: 18.0,
                },
            };
            assert!(layout.write_reference(&path).is_err());
            assert!(!path.exists());
        }
    }
}
