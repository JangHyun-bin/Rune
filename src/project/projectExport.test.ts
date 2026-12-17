import { describe, expect, it, vi } from "vitest";
import { createProject } from "./project";
import type { CitationLibrary } from "./citations";

const renderDelays = vi.hoisted(() => new Map<string, number>());

vi.mock("../export/render", async (importOriginal) => {
  const original = await importOriginal<typeof import("../export/render")>();
  return {
    ...original,
    renderBody: async (markdown: string, options?: Parameters<typeof original.renderBody>[1]) => {
      const delay = renderDelays.get(markdown) ?? 0;
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      return original.renderBody(markdown, options);
    },
  };
});

import {
  buildProjectHtml,
  buildProjectPublication,
  materializeProjectHtml,
  materializeProjectHtmlForOutput,
  projectOutputPath,
} from "./projectExport";

describe("project HTML assembly", () => {
  it("passes both CSL notes and source notes to Pandoc without duplicate titles or forced breaks", async () => {
    const project = createProject("Book", ["one.md", "two.md"]);
    const { html } = await buildProjectPublication(project, [
      { path: "one.md", markdown: "Text[^a].\n\n[^a]: From the source." },
      { path: "two.md", markdown: "See [@author]." },
    ], {
      forPandoc: true,
      pageBreakDocuments: false,
      styledCitations: { citations: ["From CSL."], references: [], hangingIndent: false, notes: true },
    });
    expect(html).toContain("<title>Book</title>");
    expect(html).not.toContain("project-title");
    expect(html).not.toContain("rune-break-before");
    expect(html).not.toContain("doc-backlink");
    expect(html).toContain('<div class="rune-note" id="fn-doc-1-a">From the source.</div>');
    expect(html).toContain('<div class="rune-note" id="rune-note-1">From CSL.</div>');
    expect(html.match(/class="rune-noteref"/g)).toHaveLength(2);
  });

  it("uses the renderer's actual heading IDs for Setext headings and nested fences", async () => {
    const { html } = await buildProjectPublication(createProject("Book", ["a.md"]), [
      { path: "a.md", markdown: "Part\n====\n\n~~~~\n~~~\n# Phantom\n~~~~\n\n  ## Part\n# Part-2" },
    ], { tableOfContents: true });
    const toc = html.match(/<nav .*?<\/nav>/s)![0];
    expect(toc).not.toContain("Phantom");
    const ids = [...toc.matchAll(/href="#([^"]+)"/g)].map(([, id]) => id);
    expect(ids).toEqual(["doc-1-part", "doc-1-part-2", "doc-1-part-2-2"]);
    for (const id of ids) expect(html.split('id="' + id + '"')).toHaveLength(2);
  });
  it("renders linked citations and one first-use ordered references list without changing source Markdown", async () => {
    const library: CitationLibrary = {
      duplicates: [],
      entries: [
        { key: "kim2025", type: "article", sourcePath: "refs.bib", fields: { author: "Kim, Mina", title: "Rune Study", year: "2025" } },
        { key: "lee2024", type: "book", sourcePath: "refs.bib", fields: { author: "Lee, Joon", title: "Other Work", year: "2024" } },
      ],
    };
    const documents = [
      { path: "one.md", markdown: "First [@lee2024; @kim2025]. Missing [@gone]." },
      { path: "two.md", markdown: "Repeated [@lee2024]." },
    ];
    const source = documents.map((document) => document.markdown);

    const publication = await buildProjectPublication(
      createProject("Book", ["one.md", "two.md"]),
      documents,
      { citationLibrary: library },
    );

    expect(publication.html).toContain('href="#rune-reference-lee2024"');
    expect(publication.html).toContain('href="#rune-reference-kim2025"');
    expect(publication.html).toContain('id="rune-reference-lee2024"');
    expect(publication.html).toContain('id="rune-reference-kim2025"');
    expect(publication.html.indexOf('id="rune-reference-lee2024"'))
      .toBeLessThan(publication.html.indexOf('id="rune-reference-kim2025"'));
    expect(publication.html.match(/id="rune-reference-lee2024"/g)).toHaveLength(1);
    expect(publication.html).toContain("[@gone]");
    expect(documents.map((document) => document.markdown)).toEqual(source);
  });

  it("uses the source heading for the TOC and preserves locators in the built-in format", async () => {
    const citationLibrary = {
      entries: [{ key: "yes", type: "book", sourcePath: "a.bib", fields: { author: "Han, Mina", year: "2024" } }],
      duplicates: [],
    };
    const { html } = await buildProjectPublication(createProject("Book", ["a.md"]), [
      { path: "a.md", markdown: "# A [@yes]\r\nSee [@yes, p. 34].\r\n\r\n    [@not-cited]" },
    ], { tableOfContents: true, citationLibrary });
    const toc = html.match(/class="toc-entry toc-level-1"><a href="#([^"]+)"/);
    expect(html).toContain(`<h1 id="${toc![1]}">`);
    expect(html).toContain('See (<a href="#rune-reference-yes">Han, 2024</a>, p. 34).');
    expect(html).toContain("[@not-cited]");
    expect(html).not.toContain("!rune-cite-");
  });

  it("preserves per-document languages, style endnotes and links from citation headings", async () => {
    const project = createProject("Book", ["a.md", "b.md"]);
    const { html } = await buildProjectPublication(project, [
      { path: "a.md", markdown: "---\nlang: ja\n---\n# Intro [@key]" },
      { path: "b.md", markdown: "---\nlang: en-GB\n---\nNext [@key]." },
    ], {
      tableOfContents: true,
      styledCitations: { citations: ["First", "Ibid."], references: [], hangingIndent: false, notes: true },
    });
    expect(html).toContain('<html lang="ja">');
    expect(html).toContain('data-project-file="b.md" lang="en-GB"');
    expect(html).toContain('href="#rune-note-1"');
    expect(html).toContain('<li id="rune-note-2">Ibid.</li>');
    const toc = html.match(/class="toc-entry toc-level-1"><a href="#([^"]+)"/);
    expect(html).toContain(`<h1 id="${toc![1]}">`);
    expect(html).not.toContain("!rune-cite-");
  });

  it("builds safe external publication paths on Windows and POSIX", () => {
    expect(projectOutputPath("C:\\book", "exports", "My: Book", "docx"))
      .toBe("C:\\book\\exports\\My_ Book.docx");
    expect(projectOutputPath("/book", ".", "My Book", "epub"))
      .toBe("/book/My Book.epub");
  });

  it("renders selected documents in manifest order without front matter", async () => {
    const project = createProject("Research & Notes", ["intro.md", "chapters/two.md"]);
    const html = await buildProjectHtml(project, [
      { path: "chapters/two.md", markdown: "---\ntitle: Hidden Two\n---\n# Two" },
      { path: "intro.md", markdown: "---\ntitle: Hidden Intro\n---\n# Intro" },
    ]);

    expect(html).toContain("<title>Research &amp; Notes</title>");
    expect(html).toContain('<section id="doc-1" class="project-document" data-project-file="intro.md">');
    expect(html).toContain('<section id="doc-2" class="project-document" data-project-file="chapters/two.md">');
    expect(html.indexOf('<h1 id="doc-1-intro">Intro</h1>')).toBeLessThan(html.indexOf('<h1 id="doc-2-two">Two</h1>'));
    expect(html).not.toContain("Hidden Intro");
    expect(html).not.toContain("Hidden Two");
  });

  it("refuses missing or duplicate document inputs", async () => {
    const project = createProject("Book", ["one.md", "two.md"]);

    await expect(buildProjectHtml(project, [{ path: "one.md", markdown: "# One" }])).rejects.toThrow("two.md");
    await expect(buildProjectHtml(project, [
      { path: "one.md", markdown: "# One" },
      { path: "one.md", markdown: "# Duplicate" },
      { path: "two.md", markdown: "# Two" },
    ])).rejects.toThrow("one.md");
  });

  it("namespaces headings and footnotes and rewrites same-document and cross-document links", async () => {
    const project = createProject("Book", ["intro.md", "chapters/한글 문서.md"]);
    const publication = await buildProjectPublication(project, [
      {
        path: "intro.md",
        absolutePath: "C:\\book\\intro.md",
        markdown: "# Shared\n[Same](#shared) [Other](chapters/%ED%95%9C%EA%B8%80%20%EB%AC%B8%EC%84%9C.md#shared)\nText[^note].\n\n[^note]: Intro note",
      },
      {
        path: "chapters/한글 문서.md",
        absolutePath: "C:\\book\\chapters\\한글 문서.md",
        markdown: "# Shared\n[Back](..\\intro.md#shared)\nText[^note].\n\n[^note]: Other note",
      },
    ]);

    expect(publication.html).toContain('<h1 id="doc-1-shared">Shared</h1>');
    expect(publication.html).toContain('<h1 id="doc-2-shared">Shared</h1>');
    expect(publication.html).toContain('href="#doc-1-shared"');
    expect(publication.html).toContain('href="#doc-2-shared"');
    expect(publication.html).toContain('id="fn-doc-1-note"');
    expect(publication.html).toContain('id="fn-doc-2-note"');
    expect(publication.html).toContain('href="#fn-doc-1-note"');
    expect(publication.html).toContain('href="#fn-doc-2-note"');
  });

  it("assembles the same logical project deterministically across paths and render timing", async () => {
    const project = createProject("Book", ["chapters/intro.md", "chapters/two.md"]);
    const intro = "# Shared\n[Other](two.md#shared)\nText[^note].\n\n[^note]: Intro note\n\n![Intro](../assets/intro.png)";
    const two = "# Shared\n[Back](intro.md#shared)\nText[^note].\n\n[^note]: Two note\n\n![Two](../assets/two.png)";
    const windows = [
      { path: "chapters/two.md", absolutePath: "C:\\book\\chapters\\two.md", markdown: two },
      { path: "chapters/intro.md", absolutePath: "C:\\book\\chapters\\intro.md", markdown: intro },
    ];
    const posix = [
      { path: "chapters/two.md", absolutePath: "/book/chapters/two.md", markdown: two },
      { path: "chapters/intro.md", absolutePath: "/book/chapters/intro.md", markdown: intro },
    ];
    const sourceMarkdown = windows.map((document) => document.markdown);

    renderDelays.set(intro, 10);
    const windowsPublication = await buildProjectPublication(project, windows, { workspaceRoot: "C:\\book" });
    renderDelays.clear();
    renderDelays.set(two, 10);
    const posixPublication = await buildProjectPublication(project, posix, { workspaceRoot: "/book" });
    renderDelays.clear();

    expect(windows.map((document) => document.markdown)).toEqual(sourceMarkdown);
    expect(windowsPublication.html).toBe(posixPublication.html);
    expect(windowsPublication.html).toContain('<h1 id="doc-1-shared">Shared</h1>');
    expect(windowsPublication.html).toContain('<h1 id="doc-2-shared">Shared</h1>');
    expect(windowsPublication.html).toContain('href="#doc-1-shared"');
    expect(windowsPublication.html).toContain('href="#doc-2-shared"');
    expect(windowsPublication.html).toContain('id="fn-doc-1-note"');
    expect(windowsPublication.html).toContain('id="fn-doc-2-note"');
    expect(windowsPublication.assets.map(({ token, relativePath }) => ({ token, relativePath }))).toEqual([
      { token: "__RUNE_PROJECT_ASSET_0001__", relativePath: "doc-1/asset-1-intro.png" },
      { token: "__RUNE_PROJECT_ASSET_0002__", relativePath: "doc-2/asset-2-two.png" },
    ]);
    expect(posixPublication.assets.map(({ token, relativePath }) => ({ token, relativePath })))
      .toEqual(windowsPublication.assets.map(({ token, relativePath }) => ({ token, relativePath })));
  });

  it("collects relative images with stable collision-free paths and preserves remote and data URLs", async () => {
    const project = createProject("Book", ["chapters/one.md"]);
    const publication = await buildProjectPublication(project, [{
      path: "chapters/one.md",
      absolutePath: "C:\\book\\chapters\\one.md",
      markdown: "![One](../assets/My%20Cover.png) ![Two](../other/My%20Cover.png) ![Remote](https://example.com/a.png) ![Data](data:image/png;base64,abc)",
    }]);

    expect(publication.assets).toEqual([
      {
        token: "__RUNE_PROJECT_ASSET_0001__",
        sourcePath: "C:\\book\\assets\\My Cover.png",
        relativePath: "doc-1/asset-1-My Cover.png",
      },
      {
        token: "__RUNE_PROJECT_ASSET_0002__",
        sourcePath: "C:\\book\\other\\My Cover.png",
        relativePath: "doc-1/asset-2-My Cover.png",
      },
    ]);
    const saved = materializeProjectHtmlForOutput(publication, "C:\\exports\\My Book.html");
    expect(saved).toContain("My%20Book.assets/doc-1/asset-1-My%20Cover.png");
    expect(saved).toContain("My%20Book.assets/doc-1/asset-2-My%20Cover.png");
    expect(saved).toContain("https://example.com/a.png");
    expect(saved).toContain("data:image/png;base64,abc");
    expect(saved).not.toContain("__RUNE_PROJECT_ASSET_");
  });

  it("materializes local linked assets while preserving URL suffixes", async () => {
    const markdown = "[Guide](../assets/guide.pdf?download=1#page=2) [Again](../assets/guide.pdf#summary) ![Cover](../assets/cover.png?size=large#top) [Remote](https://example.com/guide.pdf) [Data](data:application/pdf;base64,abc) [Secret](../../secret.pdf) Token: `__RUNE_PROJECT_ASSET_0001__`";
    const documents = [{
      path: "chapters/one.md",
      absolutePath: "C:\\book\\chapters\\one.md",
      markdown,
    }];
    const publication = await buildProjectPublication(createProject("Book", ["chapters/one.md"]), documents, { workspaceRoot: "C:\\book" });

    expect(publication.assets).toEqual([
      {
        token: "__RUNE_PROJECT_ASSET_0001__",
        sourcePath: "C:\\book\\assets\\guide.pdf",
        relativePath: "doc-1/asset-1-guide.pdf",
      },
      {
        token: "__RUNE_PROJECT_ASSET_0002__",
        sourcePath: "C:\\book\\assets\\cover.png",
        relativePath: "doc-1/asset-2-cover.png",
      },
    ]);

    const saved = materializeProjectHtmlForOutput(publication, "C:\\exports\\Book.html");
    expect(saved).toContain('href="Book.assets/doc-1/asset-1-guide.pdf?download=1#page=2"');
    expect(saved).toContain('href="Book.assets/doc-1/asset-1-guide.pdf#summary"');
    expect(saved).toContain('src="Book.assets/doc-1/asset-2-cover.png?size=large#top"');
    expect(saved).toContain('href="https://example.com/guide.pdf"');
    expect(saved).toContain("[Data](data:application/pdf;base64,abc)");
    expect(saved).toContain('href="../../secret.pdf"');
    expect(saved).toContain("<code>__RUNE_PROJECT_ASSET_0001__</code>");
    expect(documents[0].markdown).toBe(markdown);
  });

  it("does not collect images outside the configured workspace root", async () => {
    const publication = await buildProjectPublication(createProject("Book", ["one.md"]), [{
      path: "one.md",
      absolutePath: "C:\\book\\one.md",
      markdown: "![Secret](../secret.png)",
    }], { workspaceRoot: "C:\\book" });

    expect(publication.assets).toEqual([]);
    expect(publication.html).toContain('src="../secret.png"');
  });

  it("builds deterministic output with an optional heading TOC and print settings", async () => {
    const project = createProject("Book", ["one.md"]);
    const documents = [{ path: "one.md", absolutePath: "/book/one.md", markdown: "# One\n## Detail" }];
    const options = {
      tableOfContents: true,
      tableOfContentsDepth: 1,
      pageSize: "Letter" as const,
      margins: { top: 10, right: 11, bottom: 12, left: 13 },
    };

    const first = await buildProjectPublication(project, documents, options);
    const second = await buildProjectPublication(project, documents, options);

    expect(first).toEqual(second);
    expect(first.html).toContain('<header class="project-title"><h1>Book</h1></header>');
    expect(first.html).toContain('<nav class="project-toc"');
    expect(first.html.indexOf('class="project-title"')).toBeLessThan(first.html.indexOf('class="project-toc"'));
    expect(first.html.indexOf('class="project-toc"')).toBeLessThan(first.html.indexOf('class="project-document"'));
    expect(first.html).toContain('href="#doc-1-one"');
    expect(first.html).not.toContain('href="#doc-1-detail"');
    expect(first.html).toContain("@page{size:Letter;margin:10mm 11mm 12mm 13mm}");
    expect(materializeProjectHtml(first, () => "unused")).toBe(first.html);
  });

  it("replaces only generated image attributes when source text contains an asset token", async () => {
    const publication = await buildProjectPublication(createProject("Book", ["one.md"]), [{
      path: "one.md",
      absolutePath: "/book/one.md",
      markdown: "Token: `__RUNE_PROJECT_ASSET_0001__`\n\n![Image](image.png)",
    }]);

    const html = materializeProjectHtml(publication, () => "Book.assets/image.png");

    expect(html).toContain("<code>__RUNE_PROJECT_ASSET_0001__</code>");
    expect(html).toContain('src="Book.assets/image.png"');
  });
});
