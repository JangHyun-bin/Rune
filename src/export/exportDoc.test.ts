import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLocale } from "../i18n/i18n";
import { materializeProjectHtml, materializeProjectHtmlForOutput } from "./publicationAssets";
import { buildDocumentPublication, buildHtmlDocument, printHtmlDocument, showHtmlPreview } from "./exportDoc";

type Listener = () => void;

class TestElement {
  children: TestElement[] = [];
  className = "";
  srcdoc = "";
  textContent = "";
  type = "";
  complete = false;
  naturalWidth = 0;
  style: Record<string, string> = {};
  parent: TestElement | null = null;
  contentWindow = { focus: vi.fn(), print: vi.fn() };
  contentDocument = { fonts: { ready: Promise.resolve() }, images: [] };
  private listeners = new Map<string, Listener[]>();
  private attributes = new Map<string, string>();

  append(...children: TestElement[]): void {
    for (const child of children) {
      child.parent = this;
      this.children.push(child);
    }
  }

  appendChild(child: TestElement): TestElement {
    this.append(child);
    return child;
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener();
  }

  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
  }
}

let body: TestElement;

beforeEach(() => {
  body = new TestElement();
  vi.stubGlobal("document", {
    body,
    createElement: () => new TestElement(),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("single-document publication", () => {
  it("embeds local WOFF2 for math only and never exports app-specific font URLs", async () => {
    const { html } = await buildDocumentPublication("$E=mc^2$", "Title", null, "math.html");
    expect(html).toContain("data:font/woff2;base64,");
    expect(html).not.toMatch(/url\([^)]*KaTeX_/);
    expect(buildHtmlDocument("Title", "Plain text")).not.toContain("@font-face");
  });
  it("resolves local images once, preserves suffixes and rebases ordinary links", async () => {
    const publication = await buildDocumentPublication([
      "---", 'lang: "fr-ca"', "---", "# Intro",
      "![cover](../images/My%20Cover.png?size=2#part) ![again](../images/My%20Cover.png)",
      "[guide](Guide%20A.md#start) [top](#intro) ![online](https://example.com/a.png)",
    ].join("\n"), "Title", "/book/chapter/intro.md", "/export/My Book.html");
    expect(publication.assets).toMatchObject([{ sourcePath: "/book/images/My Cover.png" }]);
    const html = materializeProjectHtmlForOutput(publication, "/export/My Book.html");
    expect(html).toContain('<html lang="fr-CA">');
    expect(html).toContain('src="My%20Book.assets/doc-1/asset-1-My%20Cover.png?size=2#part"');
    expect(html).toContain('href="../book/chapter/Guide%20A.md#start"');
    expect(html).toContain('href="#intro"');
    expect(html).toContain('<h1 id="intro">Intro</h1>');
    expect(html).toContain('src="https://example.com/a.png"');
    expect(html).not.toContain("__RUNE_PROJECT_ASSET");
    const print = materializeProjectHtml(publication, (asset) => "asset://localhost" + encodeURI(asset.sourcePath));
    expect(print).toContain('src="asset://localhost/book/images/My%20Cover.png?size=2#part"');
  });

  it("handles a different Windows output drive, invalid language and an untitled source", async () => {
    const publication = await buildDocumentPublication(
      '---\nlang: en"bad\n---\n[other](../A%20B.md) ![alt](image.png)', "Win", "C:\\book\\a.md", "D:\\out\\a.html",
    );
    expect(publication.html).toContain(`<html lang="${getLocale()}">`);
    expect(publication.html).toContain('href="file:///C:/A%20B.md"');
    expect(publication.assets[0].sourcePath).toBe("C:\\book\\image.png");
    await expect(buildDocumentPublication("![relative](img.png)", "untitled", null)).rejects.toThrow("Save");
    expect((await buildDocumentPublication("# untitled", "untitled", null)).assets).toEqual([]);
  });
});

describe("HTML preview", () => {
  it("shows the generated document in a closable iframe", () => {
    showHtmlPreview("<!doctype html><h1>Project</h1>", "Project preview");

    expect(body.children).toHaveLength(1);
    const overlay = body.children[0];
    expect(overlay.className).toBe("project-preview-overlay");
    const dialog = overlay.children[0];
    expect(dialog.children[0].textContent).toBe("Project preview");
    expect(dialog.children[1].srcdoc).toBe("<!doctype html><h1>Project</h1>");

    dialog.children[2].dispatch("click");
    expect(body.children).toHaveLength(0);
  });

  it("builds printable project sections from the same HTML document", () => {
    const html = buildHtmlDocument("Book", "<table><tr><td>Body</td></tr></table>", {
      theme: "serif",
      pageSize: "Letter",
      margins: { top: 1, right: 11, bottom: 99, left: 13 },
      pageBreakDocuments: true,
      metadata: { author: "Writer", subject: "Report" },
    });

    expect(html).toContain("font-family:Georgia");
    expect(html).toContain("@page{size:Letter;margin:5mm 11mm 50mm 13mm}");
    expect(html).toContain(".project-document:not(:first-of-type){break-before:page");
    expect(html).toContain('<meta name="author" content="Writer">');
    expect(html).toContain('<meta name="description" content="Report">');
    expect(html).toContain(".project-title{break-after:page;page-break-after:always}");
    expect(html).toContain(".project-toc{break-after:page;page-break-after:always}");
    expect(html).toContain("tr,blockquote,.mermaid,figure,img{break-inside:avoid-page;page-break-inside:avoid}");
    expect(html).toContain("table{width:100%;table-layout:auto;break-inside:auto;page-break-inside:auto}");
    expect(html).toContain("pre.hljs{white-space:pre-wrap");
    expect(html).toContain("overflow-wrap:anywhere");
    expect(html).toContain("blockquote,.mermaid,figure,img{break-inside:avoid-page;page-break-inside:avoid}");
    expect(html).toContain("img,svg{max-width:100%!important;height:auto!important}");
    expect(html).toContain("img{max-height:90vh!important}");
    expect(html).toContain(".mermaid svg{max-height:90vh}");
  });

  it("waits for the print document before opening the native print dialog", async () => {
    const printing = printHtmlDocument("<!doctype html><h1>Book</h1>", "Book");
    const iframe = body.children[0];

    expect(iframe.srcdoc).toContain("Book");
    expect(iframe.style).toMatchObject({ right: "100%", width: "100vw", height: "100vh" });
    expect(iframe.contentWindow.print).not.toHaveBeenCalled();
    iframe.dispatch("load");
    await printing;

    expect(iframe.contentWindow.focus).toHaveBeenCalledOnce();
    expect(iframe.contentWindow.print).toHaveBeenCalledOnce();
  });

  it("waits for fonts and pending images before opening the native print dialog", async () => {
    let fontsReady!: () => void;
    const pendingImage = new TestElement();
    const printing = printHtmlDocument("<!doctype html><h1>Book</h1>", "Book");
    const iframe = body.children[0];
    iframe.contentDocument = {
      fonts: { ready: new Promise<void>((resolve) => { fontsReady = resolve; }) },
      images: [pendingImage],
    };

    iframe.dispatch("load");
    await Promise.resolve();
    expect(iframe.contentWindow.print).not.toHaveBeenCalled();

    fontsReady();
    await Promise.resolve();
    expect(iframe.contentWindow.print).not.toHaveBeenCalled();

    pendingImage.dispatch("load");
    await printing;

    expect(iframe.contentWindow.print).toHaveBeenCalledOnce();
  });

  it("rejects failed images without printing and removes the iframe", async () => {
    const printing = printHtmlDocument("<!doctype html><h1>Book</h1>", "Book");
    const iframe = body.children[0];
    iframe.contentDocument = { fonts: { ready: Promise.resolve() }, images: [new TestElement()] };

    iframe.dispatch("load");
    await Promise.resolve();
    await Promise.resolve();
    iframe.contentDocument.images[0].dispatch("error");

    await expect(printing).rejects.toThrow("Print image failed to load");
    expect(iframe.contentWindow.print).not.toHaveBeenCalled();
    expect(body.children).toHaveLength(0);
  });

  it("rejects already-complete broken images without printing", async () => {
    const brokenImage = new TestElement();
    brokenImage.complete = true;
    const printing = printHtmlDocument("<!doctype html><h1>Book</h1>", "Book");
    const iframe = body.children[0];
    iframe.contentDocument = { fonts: { ready: Promise.resolve() }, images: [brokenImage] };

    iframe.dispatch("load");

    await expect(printing).rejects.toThrow("Print image failed to load");
    expect(iframe.contentWindow.print).not.toHaveBeenCalled();
    expect(body.children).toHaveLength(0);
  });
});
