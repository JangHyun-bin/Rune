import { renderBody } from "./render";
import { convertFileSrc, isTauri } from "@tauri-apps/api/core";
import { getLocale, t } from "../i18n/i18n";
import { parseReadOnlyProperties } from "../workspace/propertiesPanel";
import { samePath } from "../workspace/paths";
import {
  absoluteSibling, createPublicationAssets, hrefParts, materializeProjectHtml, materializeProjectHtmlForOutput,
  relativeFileUrl, type ProjectPublication,
} from "./publicationAssets";
import { commands } from "../ipc/bindings";
import { save } from "@tauri-apps/plugin-dialog";
import katexCss from "katex/dist/katex.min.css?raw";
import hljsCss from "highlight.js/styles/github.css?inline";

const mathFonts = import.meta.glob<string>("../../node_modules/katex/dist/fonts/*.woff2", {
  eager: true, query: "?inline", import: "default",
});

function mathStyles(body: string): string {
  if (!body.includes('class="katex"')) return "";
  return katexCss.replace(/src:url\(fonts\/([^)]*\.woff2)\)[^}]+/g, (_match, name: string) => {
    const font = mathFonts[`../../node_modules/katex/dist/fonts/${name}`];
    if (!font) throw new Error(`Missing KaTeX font: ${name}`);
    return `src:url("${font}") format("woff2")`;
  });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] as string));
}

function validLanguage(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return Intl.getCanonicalLocales(value)[0];
  } catch {
    return undefined;
  }
}

export function documentLanguage(markdown: string): string | undefined {
  const properties = parseReadOnlyProperties(markdown);
  return properties.kind === "properties"
    ? validLanguage(properties.entries.find((entry) => entry.key === "lang")?.values[0])
    : undefined;
}

export interface HtmlDocumentOptions {
  forPandoc?: boolean;
  language?: string;
  theme?: "default" | "serif";
  pageSize?: "A4" | "Letter";
  margins?: { top: number; right: number; bottom: number; left: number };
  pageBreakDocuments?: boolean;
  metadata?: { author?: string; subject?: string };
}

const defaultPage = { pageSize: "A4" as const, margins: { top: 18, right: 18, bottom: 18, left: 18 } };

function safeMargin(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? Math.max(5, Math.min(50, value as number)) : fallback;
}

function meta(name: string, value: string | undefined): string {
  return value?.trim() ? `<meta name="${name}" content="${escapeHtml(value.trim()).replace(/"/g, "&quot;")}">` : "";
}

export function buildHtmlDocument(title: string, body: string, options: HtmlDocumentOptions = {}): string {
  const margins = options.margins ?? defaultPage.margins;
  const family = options.theme === "serif"
    ? "Georgia,'Times New Roman','Noto Serif KR',serif"
    : "'Pretendard Variable',Pretendard,-apple-system,system-ui,'Apple SD Gothic Neo',sans-serif";
  const head = `<!doctype html><html lang="${validLanguage(options.language) ?? getLocale()}"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>${meta("author", options.metadata?.author)}${meta("description", options.metadata?.subject)}`;
  if (options.forPandoc) return `${head}</head><body>${body}</body></html>`;
  return `${head}
<style>
${mathStyles(body)}
${hljsCss}
:root{color-scheme:light}
body{font-family:${family};max-width:760px;margin:40px auto;padding:0 24px;line-height:1.7;color:#1a1a1a;background:#fff}
h1,h2,h3,h4{line-height:1.25}
pre.hljs{background:#f6f8fa;padding:12px 14px;border-radius:8px;overflow:auto}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.92em}
table{border-collapse:collapse} th,td{border:1px solid #ddd;padding:6px 10px;text-align:left} th{background:#f6f8fa}
blockquote{border-left:3px solid #ddd;color:#666;padding-left:1em;margin-left:0}
blockquote.callout{border:1px solid #d0d7de;border-left-width:4px;border-radius:8px;color:#24292f;background:#f6f8fa;padding:12px 14px;margin:1em 0}
blockquote.callout::before{content:attr(data-callout-title);display:block;font-weight:700;margin-bottom:.35em}
blockquote.callout-note{border-left-color:#0969da}
blockquote.callout-tip{border-left-color:#1a7f37}
blockquote.callout-important{border-left-color:#8250df}
blockquote.callout-warning{border-left-color:#9a6700}
blockquote.callout-caution{border-left-color:#cf222e}
.footnote-ref a{text-decoration:none}
.footnotes{border-top:1px solid #d0d7de;margin-top:2em;padding-top:1em;font-size:.9em;color:#57606a}
.footnotes ol{padding-left:1.5em}
.footnote-backref{text-decoration:none;margin-left:.25em}
.mermaid{display:flex;justify-content:center;margin:1em 0}
img{max-width:100%}
.project-title{margin-bottom:2rem}.project-title>h1{font-size:2rem}
.project-toc{margin:0 0 3rem}.project-toc ol{list-style:none;padding:0}.toc-entry{margin:.25rem 0}.toc-entry a{color:inherit;text-decoration:none}.toc-level-2{padding-left:1rem}.toc-level-3{padding-left:2rem}.toc-level-4{padding-left:3rem}.toc-level-5{padding-left:4rem}.toc-level-6{padding-left:5rem}
.project-document{min-width:0}
.project-references.hanging-indent>div{padding-left:1.5rem;text-indent:-1.5rem}
.project-references{border-top:1px solid #d0d7de;margin-top:3rem;padding-top:1rem}.project-references ol{padding-left:1.5rem}.project-references li{margin:.5rem 0}.project-document a[href^="#rune-reference-"]{text-decoration:none}
@page{size:${options.pageSize ?? defaultPage.pageSize};margin:${safeMargin(margins.top, 18)}mm ${safeMargin(margins.right, 18)}mm ${safeMargin(margins.bottom, 18)}mm ${safeMargin(margins.left, 18)}mm}
@media print{
  body{max-width:none;margin:0;padding:0;color:#000;background:#fff}
  .project-title{break-after:page;page-break-after:always}
  .project-toc{break-after:page;page-break-after:always}
  ${options.pageBreakDocuments === false ? "" : ".project-document:not(:first-of-type){break-before:page;page-break-before:always}"}
  h1,h2,h3,h4{break-after:avoid-page;page-break-after:avoid}
  tr,blockquote,.mermaid,figure,img{break-inside:avoid-page;page-break-inside:avoid}
  table{width:100%;table-layout:auto;break-inside:auto;page-break-inside:auto}pre.hljs{white-space:pre-wrap;overflow-wrap:anywhere;overflow:visible}
  img,svg{max-width:100%!important;height:auto!important}img{max-height:90vh!important}.mermaid{overflow:visible}.mermaid svg{max-height:90vh}
  a{color:inherit}.project-toc a{text-decoration:none}
}
</style></head><body><article>${body}</article></body></html>`;
}

export function showHtmlPreview(html: string, title: string, closeLabel = "Close"): void {
  const overlay = document.createElement("div");
  overlay.className = "project-preview-overlay";
  const dialog = document.createElement("div");
  dialog.className = "project-preview-dialog";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  const heading = document.createElement("h2");
  heading.textContent = title;
  const iframe = document.createElement("iframe");
  iframe.className = "project-preview-frame";
  iframe.setAttribute("title", title);
  iframe.srcdoc = html;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "btn btn-secondary";
  close.textContent = closeLabel;
  close.addEventListener("click", () => overlay.remove());
  dialog.append(heading, iframe, close);
  overlay.appendChild(dialog);
  document.body.appendChild(overlay);
}

export async function buildDocumentPublication(
  markdown: string,
  title: string,
  sourcePath: string | null,
  outputPath?: string,
): Promise<ProjectPublication> {
  const { assets, collect } = createPublicationAssets();
  const body = await renderBody(markdown, {
    idPrefix: "",
    rewriteHref(href, kind) {
      const parts = hrefParts(href);
      if (!parts?.path) return href;
      if (!sourcePath) throw new Error(t("export.saveFirst", { path: href }));
      const source = absoluteSibling(sourcePath, parts.path);
      if (!source) throw new Error(t("export.invalidPath", { path: href }));
      if (kind === "image") return collect(source, parts.suffix, 0);
      if (samePath(sourcePath, source)) return parts.suffix || "#";
      return (outputPath ? relativeFileUrl(outputPath, source) : convertFileSrc(source)) + parts.suffix;
    },
  });
  return { html: buildHtmlDocument(title, body, { language: documentLanguage(markdown) }), assets };
}

export async function exportHtml(
  markdown: string, title: string, sourcePath: string | null, workspaceRoot: string | null,
): Promise<void> {
  const path = await save({ filters: [{ name: "HTML", extensions: ["html"] }], defaultPath: `${title}.html` });
  if (typeof path !== "string") return;
  const publication = await buildDocumentPublication(markdown, title, sourcePath, path);
  const html = materializeProjectHtmlForOutput(publication, path);
  const assets = publication.assets.map(({ sourcePath, relativePath }) => ({ sourcePath, relativePath }));
  const result = await commands.publishDocumentHtml(workspaceRoot, sourcePath, path, html, assets);
  if (result.status === "error") throw new Error(result.error);
}

export async function exportPdf(markdown: string, title: string, sourcePath: string | null): Promise<void> {
  const publication = await buildDocumentPublication(markdown, title, sourcePath);
  await printHtmlDocument(materializeProjectHtml(publication, (asset) => convertFileSrc(asset.sourcePath)), title);
}

export async function printHtmlDocument(
  html: string, title: string,
  layout: Required<Pick<HtmlDocumentOptions, "pageSize" | "margins">> = defaultPage,
): Promise<void> {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("title", title);
  // WebKit measures fluid SVGs and viewport-relative images before entering print media.
  // Give them a real layout box outside the visible editor.
  Object.assign(iframe.style, {
    position: "fixed", right: "100%", top: "0", width: "100vw", height: "100vh",
    border: "0", pointerEvents: "none",
  });
  document.body.appendChild(iframe);
  try {
    await new Promise<void>((resolve, reject) => {
      iframe.addEventListener("load", () => resolve(), { once: true });
      iframe.addEventListener("error", () => reject(new Error(t("export.printPreview"))), { once: true });
      iframe.srcdoc = html;
    });
    const w = iframe.contentWindow;
    if (!w) throw new Error(t("export.printWindow"));
    await iframe.contentDocument?.fonts?.ready;
    const images = [...(iframe.contentDocument?.images ?? [])];
    await Promise.all(images.map((image) => image.complete
      ? image.naturalWidth === 0 ? Promise.reject(new Error(t("export.printImage"))) : Promise.resolve()
      : new Promise<void>((resolve, reject) => {
      image.addEventListener("load", () => resolve(), { once: true });
      image.addEventListener("error", () => reject(new Error(t("export.printImage"))), { once: true });
    })));
    if (isTauri()) {
      const result = await commands.preparePrint({ pageSize: layout.pageSize, margins: layout.margins });
      if (result.status === "error") throw new Error(result.error);
    }
    w.focus();
    w.print();
    setTimeout(() => iframe.remove(), 1500);
  } catch (error) {
    iframe.remove();
    throw error;
  }
}
