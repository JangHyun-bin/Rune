import {
  absoluteSibling, createPublicationAssets, escapeAttribute, hrefParts, isWithinRoot, materializeProjectHtmlForOutput,
  type ProjectPublication,
} from "../export/publicationAssets";
export { materializeProjectHtml, materializeProjectHtmlForOutput, type ProjectPublication, type ProjectAsset } from "../export/publicationAssets";
import { buildHtmlDocument, documentLanguage, type HtmlDocumentOptions } from "../export/exportDoc";
import { renderBody, type RenderedHeading } from "../export/render";
import { markdownHeadingSlug } from "../editor/markdownLinks";
import type { CitationOutput } from "../ipc/bindings";
import { activePublishingProfile, type ProjectOutputFormat, type RuneProject } from "./project";
import {
  citationReferenceId,
  findCitationGroups,
  referenceText,
  citationLabel,
  type CitationGroup,
  type CitationEntry,
  type CitationLibrary,
} from "./citations";

export interface ProjectDocument {
  path: string;
  absolutePath?: string;
  markdown: string;
}

export interface ProjectExportOptions extends HtmlDocumentOptions {
  tableOfContents?: boolean;
  tableOfContentsDepth?: number;
  workspaceRoot?: string;
  citationLibrary?: CitationLibrary;
  styledCitations?: CitationOutput;
}

export function projectOutputPath(
  root: string,
  outputDirectory: string,
  title: string,
  format: ProjectOutputFormat,
): string {
  const separator = root.includes("\\") ? "\\" : "/";
  const directory = outputDirectory === "."
    ? root.replace(/[\\/]$/, "")
    : `${root.replace(/[\\/]$/, "")}${separator}${outputDirectory.replace(/[\\/]/g, separator)}`;
  const name = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "").trim() || "publication";
  return `${directory}${separator}${name}.${format}`;
}

interface DocumentContext {
  document: ProjectDocument;
  index: number;
  sectionId: string;
  idPrefix: string;
  headings: RenderedHeading[];
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[character] as string);
}

function pathKey(path: string, windows: boolean): string {
  const normalized = path.replace(/\\/g, "/");
  return windows ? normalized.toLocaleLowerCase() : normalized;
}

function normalizeRelativePath(sourcePath: string, targetPath: string): string | null {
  const parts = sourcePath.replace(/\\/g, "/").split("/").slice(0, -1);
  for (const part of targetPath.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function isMarkdownPath(path: string): boolean {
  return path === "" || /\.(md|markdown)$/i.test(path);
}

function buildTableOfContents(contexts: DocumentContext[], depth: number): string {
  const items = contexts.flatMap((context) => {
    const headings = context.headings.filter((heading) => heading.level <= depth);
    if (headings.length === 0) {
      return [`<li class="toc-entry toc-level-1"><a href="#${context.sectionId}">${escapeHtml(context.document.path)}</a></li>`];
    }
    return headings.map((heading) => `<li class="toc-entry toc-level-${heading.level}"><a href="#${escapeAttribute(heading.id)}">${escapeHtml(heading.text)}</a></li>`);
  });
  return `<nav class="project-toc" aria-label="Table of contents"><ol>${items.join("\n")}</ol></nav>`;
}

function buildReferences(entries: CitationEntry[]): string {
  if (!entries.length) return "";
  const items = entries.map((entry) =>
    `<li id="${escapeAttribute(citationReferenceId(entry.key))}">${escapeHtml(referenceText(entry))}</li>`).join("\n");
  return `<section class="project-references" role="doc-bibliography"><h2>References</h2><ol>${items}</ol></section>`;
}

function citationRenderer(library?: CitationLibrary, output?: CitationOutput, forPandoc = false) {
  const entries = new Map(library?.entries.map((entry) => [entry.key.toLocaleLowerCase(), entry]));
  const cited = new Map<string, CitationEntry>();
  const keys = new Map(output?.references.map(({ key }) => [key.toLocaleLowerCase(), key]));
  function builtIn(markdown: string, group: CitationGroup): string {
    let result = "(";
    let cursor = group.from + 1;
    for (const item of group.items) {
      const key = item.key.toLocaleLowerCase();
      const entry = entries.get(key);
      result += escapeHtml(markdown.slice(cursor, item.from));
      if (entry) {
        cited.set(key, entry);
        const label = item.suppressAuthor ? entry.fields.year || citationLabel(entry) : citationLabel(entry);
        result += `<a href="#${citationReferenceId(entry.key)}">${escapeHtml(label)}</a>`;
      } else result += `[@${escapeHtml(item.key)}]`;
      cursor = item.to;
    }
    return result + escapeHtml(markdown.slice(cursor, group.to - 1)) + ")";
  }

  const notes: string[] = [];
  let index = 0;
  return {
    document(markdown: string) {
      const citationHtml = new Map<string, { html: string; source: string }>();
      let result = "";
      let cursor = 0;
      let marker = 0;
      for (const group of findCitationGroups(markdown)) {
        let html: string;
        if (!output) html = builtIn(markdown, group);
        else {
          const citation = output.citations[index++];
          if (citation === undefined) throw new Error("Missing formatted citation");
          const key = group.items.length === 1 ? keys.get(group.items[0].key.toLocaleLowerCase()) : undefined;
          const prefix = escapeHtml(markdown.slice(group.from + 1, group.items[0].from));
          const linked = key ? `<a href="#${citationReferenceId(key)}">${citation}</a>` : citation;
          html = prefix + linked;
          if (output.notes && forPandoc) {
            notes.push(`<div class="rune-note" id="rune-note-${index}">${html}</div>`);
            html = `<a class="rune-noteref" href="#rune-note-${index}">${index}</a>`;
          } else if (output.notes) {
            notes.push(`<li id="rune-note-${index}">${html}</li>`);
            html = `<sup><a role="doc-noteref" href="#rune-note-${index}">${index}</a></sup>`;
          }
        }
        let token: string;
        do token = `[!rune-cite-${++marker}]`; while (markdown.includes(token));
        citationHtml.set(token, { html, source: markdown.slice(group.from, group.to) });
        result += markdown.slice(cursor, group.from) + token;
        cursor = group.to;
      }
      return { markdown: result + markdown.slice(cursor), citationHtml };
    },
    endMatter() {
      if (!output) return buildReferences([...cited.values()]);
      if (index !== output.citations.length) throw new Error("Unexpected formatted citation");
      const endnotes = forPandoc ? notes.join("\n") : notes.length ? `<section role="doc-endnotes"><ol>${notes.join("\n")}</ol></section>` : "";
      if (!output.references.length) return endnotes;
      const items = output.references.map(({ key, html }) =>
        `<div id="${citationReferenceId(key)}">${html}</div>`).join("\n");
      const indent = output.hangingIndent ? " hanging-indent" : "";
      return `${endnotes}<section class="project-references${indent}" role="doc-bibliography"><h2>References</h2>${items}</section>`;
    },
  };
}

export async function buildProjectPublication(
  project: RuneProject,
  documents: ProjectDocument[],
  options: ProjectExportOptions = {},
): Promise<ProjectPublication> {
  const byPath = new Map<string, ProjectDocument>();
  for (const document of documents) {
    if (byPath.has(document.path)) throw new Error(`Duplicate project document: ${document.path}`);
    byPath.set(document.path, document);
  }

  const contexts = project.files.map((path, index): DocumentContext => {
    const document = byPath.get(path);
    if (!document) throw new Error(`Missing project document: ${path}`);
    return { document, index, headings: [], sectionId: `doc-${index + 1}`, idPrefix: `doc-${index + 1}-` };
  });
  const exactContexts = new Map(contexts.map((context) => [pathKey(context.document.path, false), context]));
  const windowsContexts = new Map(contexts.map((context) => [pathKey(context.document.path, true), context]));
  const { assets, collect } = createPublicationAssets();

  const profile = activePublishingProfile(project);
  if ((profile.csl || profile.citationLocale) && !options.styledCitations) {
    throw new Error("Citation style has not been processed");
  }
  const citations = options.citationLibrary || options.styledCitations
    ? citationRenderer(options.citationLibrary, options.styledCitations, options.forPandoc) : undefined;
  const sections: string[] = [];
  let language = options.language;
  for (const context of contexts) {
    const windows = /^[A-Za-z]:[\\/]/.test(context.document.absolutePath ?? "");
    const rewriteHref = (href: string, kind: "link" | "image"): string => {
      if (kind === "link" && href.startsWith("#rune-reference-")) return href;
      const parts = hrefParts(href);
      if (!parts) return href;
      if (kind === "link" && isMarkdownPath(parts.path)) {
        const targetPath = parts.path ? normalizeRelativePath(context.document.path, parts.path) : context.document.path;
        if (!targetPath) return href;
        const target = (windows ? windowsContexts : exactContexts).get(pathKey(targetPath, windows));
        if (!target) return href;
        if (!parts.fragment) return `#${target.sectionId}`;
        return `#${target.idPrefix}${markdownHeadingSlug(parts.fragment) || "section"}`;
      }

      if (!parts.path || !context.document.absolutePath) return href;
      const sourcePath = absoluteSibling(context.document.absolutePath, parts.path);
      if (!sourcePath || !isWithinRoot(sourcePath, options.workspaceRoot, windows)) return href;
      return collect(sourcePath, parts.suffix, context.index);
    };
    const formatted = citations?.document(context.document.markdown);
    const body = await renderBody(formatted?.markdown ?? context.document.markdown, {
      idPrefix: context.idPrefix, rewriteHref, citationHtml: formatted?.citationHtml,
      onHeading: (heading) => context.headings.push(heading),
      forPandoc: options.forPandoc,
    });
    const lang = documentLanguage(context.document.markdown);
    language ??= lang;
    const langAttribute = lang ? ` lang="${lang}"` : "";
    const pageBreak = options.forPandoc && context.index > 0 && options.pageBreakDocuments !== false;
    const classes = pageBreak ? "project-document rune-break-before" : "project-document";
    sections.push(`<section id="${context.sectionId}" class="${classes}" data-project-file="${escapeAttribute(context.document.path)}"${langAttribute}>${body}</section>`);
  }

  const tocDepth = Math.max(1, Math.min(6, Math.trunc(options.tableOfContentsDepth ?? 3)));
  const toc = options.tableOfContents ? buildTableOfContents(contexts, tocDepth) : "";
  const title = options.forPandoc ? "" : `<header class="project-title"><h1>${escapeHtml(project.title)}</h1></header>`;
  return {
    html: buildHtmlDocument(project.title, `${title}${toc}${sections.join("\n")}${citations?.endMatter() ?? ""}`, { ...options, language }),
    assets,
  };
}

export async function buildProjectHtml(project: RuneProject, documents: ProjectDocument[]): Promise<string> {
  const publication = await buildProjectPublication(project, documents);
  return materializeProjectHtmlForOutput(publication, "project.html");
}
