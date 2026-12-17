"""Compare the contents of real Rune exports, ignoring ZIP times and generated IDs."""
from base64 import b64decode
from html.parser import HTMLParser
import gzip
import json
import os
from pathlib import Path
import posixpath
import re
import subprocess
import sys
import tempfile
from urllib.parse import unquote, urlsplit
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
GOLDEN = json.loads((ROOT / "fixtures/publication/golden.json").read_text(encoding="utf-8"))
COVER = (ROOT / "src-tauri/icons/32x32.png").read_bytes()
WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
DC = "{http://purl.org/dc/elements/1.1/}"


def check(condition, message):
    if not condition:
        raise ValueError(message)


def check_content(text, kind):
    # Word and syntax highlighting may split one visible phrase over many runs.
    compact = "".join(text.split())
    for item in GOLDEN["text"] + GOLDEN["citations"] + ["[^demo]:"]:
        check("".join(item.split()) in compact, f"{kind} omitted {item!r}")
    for item in GOLDEN["excluded"]:
        check("".join(item.split()) not in compact, f"{kind} leaked {item!r}")
    check(compact.count("".join(GOLDEN["reference"].split())) == 1, f"{kind} bibliography mismatch")


class Document(HTMLParser):
    def __init__(self, source):
        super().__init__()
        self.tags = []
        self.body = []
        self.in_body = self.in_style = False
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))
        if tag == "body":
            self.in_body = True
        if tag == "style":
            self.in_style = True

    def handle_endtag(self, tag):
        if tag == "body":
            self.in_body = False
        if tag == "style":
            self.in_style = False

    def handle_data(self, data):
        if self.in_body and not self.in_style:
            self.body.append(data)

    def select(self, name):
        return [attrs for tag, attrs in self.tags if tag == name]


def check_html(path):
    source = path.read_text(encoding="utf-8")
    doc = Document(source)
    check_content("".join(doc.body), "HTML")
    check(doc.select("html")[0]["lang"] == GOLDEN["language"], "HTML language")
    check(f'<title>{GOLDEN["title"]}</title>' in source, "HTML title")
    chapters = [[s["data-project-file"], s["lang"]] for s in doc.select("section") if "data-project-file" in s]
    check(chapters == GOLDEN["chapters"], f"Wrong chapter order or language {chapters}")
    ids = [attrs["id"] for tag, attrs in doc.tags if "id" in attrs]
    check(len(ids) == len(set(ids)), "Duplicate HTML IDs")
    anchors = [a["href"][1:] for a in doc.select("a") if a.get("href", "").startswith("#")]
    check(not set(anchors) - set(ids), f"Broken HTML links {set(anchors) - set(ids)}")
    check(anchors[:3] == GOLDEN["headings"], "HTML table of contents")
    check(all(anchors.count(h) == 2 for h in GOLDEN["headings"][:2]), "Missing cross-chapter links")
    check([anchors.count(h) for h in GOLDEN["footnotes"]] == [2, 1], "HTML repeated footnotes")
    check(sum(a.get("role") == "doc-backlink" for a in doc.select("a")) == 3, "HTML backlinks")
    check(len(doc.select("table")) == len(doc.select("math")) == len(doc.select("svg")) == 1,
          "Expected one table, one equation and one diagram")
    check([img["src"] for img in doc.select("img")] == [GOLDEN["image"]], "HTML asset URL")
    check((path.parent / unquote(GOLDEN["image"])).read_bytes() == COVER, "HTML cover bytes")
    for rule in GOLDEN["print"]:
        check(rule in source, f"Missing print rule {rule}")
    fonts = re.findall(r'data:font/woff2;base64,([a-zA-Z0-9+/=]+)', source)
    check(fonts and all(b64decode(font, validate=True).startswith(b"wOF2") for font in fonts), "HTML fonts")
    check(not re.search(r'url\([^)]*KaTeX_', source), "HTML refers to app fonts")


def check_print_layout(chrome, html):
    # Exercise print CSS with a disposable profile. The OS print dialog is a separate manual check.
    pdf = html.with_suffix(".pdf")
    with tempfile.TemporaryDirectory() as temp:
        target = Path(temp) / "output.pdf"
        subprocess.run([
            chrome, "--headless", "--disable-background-networking", "--no-first-run", "--disable-sync",
            "--disable-extensions", "--no-pdf-header-footer", f"--user-data-dir={temp}/profile",
            f"--print-to-pdf={target}", html.resolve().as_uri(),
        ], check=True, timeout=60)
        data = subprocess.check_output(["pdftotext", "-bbox", str(target), "-"], timeout=30)
        if os.environ.get("RUNE_GOLDEN_REPORT_DIR") and not pdf.exists():
            with pdf.open("xb") as report:
                report.write(target.read_bytes())
    check_pdf(data)


def check_pdf(data, paper="A4"):
    page_width, page_height = {"A4": (595.28, 841.89), "Letter": (612, 792)}[paper]
    margin = {edge: mm * 72 / 25.4 for edge, mm in GOLDEN["pdfMargins"].items()}
    pages = ET.fromstring(data).findall(".//{*}page")
    check(len(pages) == len(GOLDEN["pdfPages"]), f"Unexpected PDF page count {len(pages)}")
    text = []
    for number, (page, expected) in enumerate(zip(pages, GOLDEN["pdfPages"]), 1):
        width, height = float(page.get("width")), float(page.get("height"))
        check(abs(width - page_width) < 2 and abs(height - page_height) < 2, f"Page {number} is not {paper}")
        words = page.findall(".//{*}word")
        left = min(float(word.get("xMin")) for word in words)
        check(abs(left - margin["left"]) < 2, f"Page {number} left edge at {left:.2f}pt, expected {margin['left']:.2f}pt")
        for word in words:
            check(margin["left"] - 2 <= float(word.get("xMin")) < float(word.get("xMax")) <= width - margin["right"] + 2
                  and 0 <= float(word.get("yMin")) < float(word.get("yMax")) <= height - margin["bottom"] + 2
                  # Korean font extents can exceed visible ink. Test the line center as well as the physical page.
                  and (float(word.get("yMin")) + float(word.get("yMax"))) / 2 >= margin["top"],
                  f"Text outside PDF margins on page {number}: {word.text}")
        contents = "".join("".join(page.itertext()).split())
        for item in expected:
            check("".join(item.split()) in contents, f"PDF page {number} omitted {item!r}")
        text.append(contents)
    check_content("".join(text), "PDF")


def check_archive(archive, metadata):
    check(archive.testzip() is None, "Corrupted archive")
    for tag, expected in [("title", GOLDEN["title"]), ("language", GOLDEN["language"]),
                          ("creator", GOLDEN["author"]), ("description", GOLDEN["subject"])]:
        check(metadata.findtext(".//" + DC + tag) == expected, f"Invalid {tag} in {archive.filename}")
    pngs = [name for name in archive.namelist() if name.endswith(".png")]
    check(any(archive.read(name) == COVER for name in pngs), f"Missing cover in {archive.filename}")
    diagrams = [name for name in archive.namelist() if name.endswith((".svg", ".svgz"))]
    check(len(diagrams) == 1, f"Missing diagram in {archive.filename}")
    data = archive.read(diagrams[0])
    # Older Pandoc also uses .svgz for uncompressed image/svg+xml parts.
    svg = ET.fromstring(gzip.decompress(data) if data.startswith(b"\x1f\x8b") else data)
    check("viewBox" in svg.attrib and svg.find(".//{*}text") is not None, "Non-portable SVG")
    check(all(word in "".join(svg.itertext()) for word in ["Draft", "Print"]), "Diagram labels")


def check_docx(path):
    with ZipFile(path) as archive:
        check_archive(archive, ET.fromstring(archive.read("docProps/core.xml")))
        doc = ET.fromstring(archive.read("word/document.xml"))
        notes = ET.fromstring(archive.read("word/footnotes.xml"))
        section = doc.find(f"{WORD}body/{WORD}sectPr")
        check(section is not None, "Missing Word section properties")
        for tag, values in GOLDEN["wordSection"].items():
            item = section.find(WORD + tag)
            check(item is not None, f"Missing Word section {tag}")
            for key, value in values.items():
                check(item.get(WORD + key) == str(value), f"Unexpected Word {tag} {key}")
        body = "".join(node.text or "" for node in doc.iter(WORD + "t"))
        check_content(body + "".join(notes.itertext()), "DOCX")
        check(body.count(GOLDEN["title"]) == 1, "Duplicate DOCX title")
        ids = {node.get(WORD + "name") for node in doc.iter(WORD + "bookmarkStart")}
        anchors = [node.get(WORD + "anchor") for node in doc.iter(WORD + "hyperlink") if node.get(WORD + "anchor")]
        check(not set(anchors) - ids, f"Broken Word links {set(anchors) - ids}")
        # Word bookmark names may be generated hashes. Compare destinations
        # of the prose links to the corresponding table-of-contents entries.
        links = {"".join(node.itertext()).strip(): node.get(WORD + "anchor")
                 for node in doc.iter(WORD + "hyperlink")}
        for text, heading in [("다음 장", "Results"), ("Return to the opening", "첫 장")]:
            check(links.get(text) in ids and links[text] == links.get(heading), f"Word target for {text}")
        check(links["Results"] != links["첫 장"], "Word chapters share a bookmark")
        refs = [node.get(WORD + "id") for node in doc.iter(WORD + "footnoteReference")]
        definitions = {node.get(WORD + "id"): "".join(node.itertext()) for node in notes.iter(WORD + "footnote")}
        check([definitions.get(key, "").strip() for key in refs] == GOLDEN["noteText"], "Word note targets")
        check(len(doc.findall(".//{*}oMath")) == 1, "Missing native Word equation")
        check(len(doc.findall(".//" + WORD + "tbl")) == 1, "Missing Word table")
        check(len(doc.findall(".//" + WORD + "drawing")) == 2, "Word image count")
        check(sum(br.get(WORD + "type") == "page" for br in doc.iter(WORD + "br")) == 1,
              "Word chapter page break")


def check_epub(path):
    with ZipFile(path) as archive:
        check(archive.read("mimetype") == b"application/epub+zip", "EPUB mimetype")
        container = ET.fromstring(archive.read("META-INF/container.xml"))
        opf = container.find(".//{*}rootfile").attrib["full-path"]
        package = ET.fromstring(archive.read(opf))
        check_archive(archive, package)
        files = {name: ET.fromstring(archive.read(name)) for name in archive.namelist() if name.endswith(".xhtml")}
        ids = {name: {n.get("id") for n in doc.iter() if n.get("id")} for name, doc in files.items()}
        text = []
        anchors = []
        languages = {}
        for name, doc in files.items():
            text.extend(doc.find(".//{*}body").itertext())
            for heading in doc.findall(".//{*}h1"):
                languages["".join(heading.itertext()).strip()] = heading.get("lang")
            for node in doc.iter():
                url = node.get("href") or node.get("src")
                if not url or urlsplit(url).scheme:
                    continue
                parts = urlsplit(url)
                target = posixpath.normpath(posixpath.join(posixpath.dirname(name), unquote(parts.path))) if parts.path else name
                check(target in archive.namelist(), f"{name} refers to missing {target}")
                if parts.fragment:
                    fragment = unquote(parts.fragment)
                    check(fragment in ids.get(target, set()), f"{name} has a dangling link {url}")
                    anchors.append(fragment)
        check_content("".join(text), "EPUB")
        check([languages.get(h) for h in ("첫 장", "Results")] == [c[1] for c in GOLDEN["chapters"]],
              "EPUB chapter languages")
        check(all(anchors.count(h) >= 2 for h in GOLDEN["headings"][:2]), "EPUB chapter links")
        for tag, count in [("math", 1), ("table", 1), ("img", 2)]:
            check(sum(len(doc.findall(".//{*}" + tag)) for doc in files.values()) == count, f"EPUB {tag} count")


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    if directory.is_file() and directory.suffix == ".pdf":
        paper = os.environ.get("RUNE_PRINT_PAPER", "A4")
        check_pdf(subprocess.check_output(["pdftotext", "-bbox", str(directory), "-"], timeout=30), paper)
        images = subprocess.check_output(["pdfimages", "-list", str(directory)], text=True, timeout=30)
        check(re.search(r"^\s*3\s+\d+\s+image\s+32\s+32\s+", images, re.M), "Missing cover image on PDF page 3")
        print("Verified native PDF print layout, margins and cover image", paper)
        sys.exit(0)
    for extension, verify in [("html", check_html), ("docx", check_docx), ("epub", check_epub)]:
        verify(directory / f'{GOLDEN["title"]}.{extension}')
        print("Verified", extension.upper())
    if os.environ.get("RUNE_PRINT_CHROME"):
        check_print_layout(os.environ["RUNE_PRINT_CHROME"], directory / f'{GOLDEN["title"]}.html')
        print("Verified PDF print layout")
