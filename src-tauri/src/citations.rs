use hayagriva::{
    archive::{locales, ArchivedStyle},
    citationberg::{taxonomy::Locator, IndependentStyle, Locale, LocaleCode, Style, StyleClass},
    io::from_biblatex_str,
    BibliographyDriver, BibliographyRequest, BufWriteFormat, CitationItem, CitationRequest,
    CitePurpose, ElemChild, ElemChildren, LocatorPayload, SpecificLocator,
};
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cite {
    key: String,
    suppress_author: bool,
    page: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CitationOutput {
    citations: Vec<String>,
    references: Vec<Reference>,
    hanging_indent: bool,
    notes: bool,
}

#[derive(Serialize)]
struct Reference {
    key: String,
    html: String,
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

// Hayagriva의 HTML writer는 원문을 그대로 삽입. 문헌과 CSL의 값은 text로만 허용.
fn escape_child(child: &mut ElemChild) {
    match child {
        ElemChild::Elem(element) => element.children.0.iter_mut().for_each(escape_child),
        ElemChild::Text(value) => value.text = escape(&value.text),
        ElemChild::Markup(value) => *value = escape(value),
        ElemChild::Link { text, .. } => {
            text.text = escape(&text.text);
            *child = ElemChild::Text(text.clone());
        }
        ElemChild::Transparent { .. } => {}
    }
}

fn html(mut children: ElemChildren) -> String {
    children.0.iter_mut().for_each(escape_child);
    let mut output = String::new();
    children
        .write_buf(&mut output, BufWriteFormat::Html)
        .expect("writing to String");
    output
}

// 독립 CSL의 macro 순환이나 누락은 renderer가 참조를 따라가기 전에 차단.
fn validate_macros(style: &IndependentStyle) -> Result<(), String> {
    use hayagriva::citationberg::{LayoutRenderingElement as Element, SortKey, TextTarget};
    use std::collections::{HashMap, HashSet};

    fn references<'a>(elements: &'a [Element], refs: &mut Vec<&'a str>) {
        for element in elements {
            match element {
                Element::Text(text) => {
                    if let TextTarget::Macro { name } = &text.target {
                        refs.push(name);
                    }
                }
                Element::Names(names) => {
                    if let Some(substitute) = names.substitute() {
                        references(&substitute.children, refs);
                    }
                }
                Element::Group(group) => references(&group.children, refs),
                Element::Choose(choose) => {
                    for branch in choose.branches() {
                        references(&branch.children, refs);
                    }
                    if let Some(branch) = &choose.otherwise {
                        references(&branch.children, refs);
                    }
                }
                _ => {}
            }
        }
    }

    fn check<'a>(
        name: &'a str,
        graph: &HashMap<&'a str, Vec<&'a str>>,
        visiting: &mut HashSet<&'a str>,
        checked: &mut HashSet<&'a str>,
    ) -> Result<(), String> {
        if checked.contains(name) {
            return Ok(());
        }
        let children = graph
            .get(name)
            .ok_or_else(|| format!("Unknown CSL macro: {name}"))?;
        if !visiting.insert(name) {
            return Err(format!("Circular CSL macro: {name}"));
        }
        for child in children {
            check(child, graph, visiting, checked)?;
        }
        visiting.remove(name);
        checked.insert(name);
        Ok(())
    }

    let mut graph = HashMap::new();
    for entry in &style.macros {
        let mut refs = Vec::new();
        references(&entry.children, &mut refs);
        if graph.insert(entry.name.as_str(), refs).is_some() {
            return Err(format!("Duplicate CSL macro: {}", entry.name));
        }
    }
    let mut roots = Vec::new();
    references(&style.citation.layout.elements, &mut roots);
    if let Some(bib) = &style.bibliography {
        references(&bib.layout.elements, &mut roots);
    }
    for sort in [
        style.citation.sort.as_ref(),
        style
            .bibliography
            .as_ref()
            .and_then(|bib| bib.sort.as_ref()),
    ]
    .into_iter()
    .flatten()
    {
        for key in &sort.keys {
            if let SortKey::MacroName { name, .. } = key {
                roots.push(name);
            }
        }
    }
    let mut checked = HashSet::new();
    let mut visiting = HashSet::new();
    for name in roots {
        check(name, &graph, &mut visiting, &mut checked)?;
    }
    Ok(())
}

pub fn format(
    style_xml: Option<String>,
    locale: String,
    bibliography: Vec<String>,
    groups: Vec<Vec<Cite>>,
) -> Result<CitationOutput, String> {
    let style = match style_xml {
        Some(xml) => {
            let style = IndependentStyle::from_xml(&xml)
                .map_err(|e| format!("Invalid independent CSL style: {e}"))?;
            validate_macros(&style)?;
            style
        }
        None => match ArchivedStyle::AmericanPsychologicalAssociation.get() {
            Style::Independent(style) => style,
            Style::Dependent(_) => return Err("Bundled APA style is not independent".into()),
        },
    };
    static LOCALES: OnceLock<Vec<Locale>> = OnceLock::new();
    let files = LOCALES.get_or_init(locales);
    let locale = (!locale.is_empty()).then_some(LocaleCode(locale));
    if let Some(code) = &locale {
        if !files
            .iter()
            .chain(&style.locale)
            .filter_map(|item| item.lang.as_ref())
            .any(|lang| {
                lang.0
                    .split('-')
                    .next()
                    .unwrap_or_default()
                    .eq_ignore_ascii_case(code.0.split('-').next().unwrap_or_default())
            })
        {
            return Err(format!("Unsupported citation locale: {}", code.0));
        }
    }
    let library = from_biblatex_str(&bibliography.join("\n")).map_err(|errors| {
        errors
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(", ")
    })?;
    let notes = style.settings.class == StyleClass::Note;
    let mut driver = BibliographyDriver::new();
    for (number, group) in groups.iter().enumerate() {
        let mut items = Vec::new();
        for cite in group {
            let entry = library
                .get(&cite.key)
                .ok_or_else(|| format!("Missing citation: {}", cite.key))?;
            let mut item = CitationItem::with_entry(entry);
            if cite.suppress_author {
                if cite.page.is_some() {
                    return Err(format!(
                        "Cannot combine a year-only citation and a page locator: {}",
                        cite.key
                    ));
                }
                item.purpose = Some(CitePurpose::Year);
            }
            if let Some(page) = &cite.page {
                item.locator = Some(SpecificLocator(Locator::Page, LocatorPayload::Str(page)));
            }
            items.push(item);
        }
        if items.is_empty() {
            return Err("Empty citation group".into());
        }
        driver.citation(CitationRequest::new(
            items,
            &style,
            locale.clone(),
            files,
            notes.then_some(number + 1),
        ));
    }
    let result = driver.finish(BibliographyRequest::new(&style, locale, files));
    let citations = result
        .citations
        .into_iter()
        .map(|item| html(item.citation))
        .collect();
    let hanging_indent = result
        .bibliography
        .as_ref()
        .is_some_and(|bib| bib.hanging_indent);
    let references = result
        .bibliography
        .into_iter()
        .flat_map(|bib| bib.items)
        .map(|item| {
            let mut content = html(item.content);
            if let Some(first) = item.first_field {
                let label = html(ElemChildren(vec![first]));
                content = format!("{label} {content}");
            }
            Reference {
                key: item.key,
                html: content,
            }
        })
        .collect();
    Ok(CitationOutput {
        citations,
        references,
        hanging_indent,
        notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const CSL: &str = r#"<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0" class="in-text">
        <info><title>Rune</title><id>https://example.org/rune</id><updated>2026-01-01T00:00:00Z</updated></info>
        <citation><layout prefix="(" suffix=")" delimiter=", ">
            <text variable="citation-number"/><text term="and" prefix=" "/>
            <text variable="locator" prefix=" "/>
        </layout></citation>
        <bibliography><layout><text variable="title" font-style="italic"/></layout></bibliography>
    </style>"#;

    fn sample(locale: &str) -> CitationOutput {
        let item = || Cite {
            key: "one".into(),
            suppress_author: false,
            page: Some("42".into()),
        };
        format(
            Some(CSL.into()),
            locale.into(),
            vec!["@book{one, title={Test <script>}, author={Han, Mina}, year={2025}}".into()],
            vec![vec![item()], vec![item()]],
        )
        .unwrap()
    }

    #[test]
    fn formats_the_entire_project_with_its_style_and_locale() {
        let en = sample("en-US");
        let fr = sample("fr-FR");
        assert_eq!(en.citations, ["(1 and 42)", "(1 and 42)"]);
        assert_eq!(fr.citations, ["(1 et 42)", "(1 et 42)"]);
        assert_eq!(en.references.len(), 1);
        let reference = &en.references[0].html;
        assert!(reference.contains("italic"), "{reference}");
        assert!(!reference.contains("<script>"), "{reference}");
        assert!(reference.contains("&lt;script&gt;"), "{reference}");
    }

    #[test]
    fn locale_only_uses_bundled_apa_and_handles_empty_and_missing_citations() {
        let en = "en-US".to_string();
        let empty = format(None, en.clone(), vec![], vec![]).unwrap();
        assert!(empty.citations.is_empty() && empty.references.is_empty());
        let cite = || Cite {
            key: "one".into(),
            suppress_author: false,
            page: Some("23".into()),
        };
        let entry = "@book{one, title={Paper}, author={Han, Mina}, year={2025}}";
        let apa = format(None, en.clone(), vec![entry.into()], vec![vec![cite()]]).unwrap();
        assert!(
            apa.citations[0].contains("Han")
                && apa.citations[0].contains("2025")
                && apa.citations[0].contains("23"),
            "{:?}",
            apa.citations
        );
        assert_eq!(apa.references[0].key, "one");
        assert!(format(None, en, vec![], vec![vec![cite()]]).is_err());
    }

    #[test]
    fn checks_csl_macro_references_before_rendering() {
        let missing = CSL.replace(r#"variable="citation-number""#, r#"macro="test""#);
        let circular = missing.replace(
            "<citation>",
            r#"<macro name="test"><group><text macro="test"/></group></macro><citation>"#,
        );
        for xml in [missing, circular] {
            let style = IndependentStyle::from_xml(&xml).unwrap();
            assert!(validate_macros(&style).is_err());
        }
    }

    #[test]
    fn rejects_invalid_styles_and_unsupported_locales() {
        assert!(format(Some("<style/>".into()), "".into(), vec![], vec![]).is_err());
        assert!(format(None, "zz-ZZ".into(), vec![], vec![]).is_err());
    }
}
