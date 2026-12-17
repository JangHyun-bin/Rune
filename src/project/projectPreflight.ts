import { markdownLanguage } from "@codemirror/lang-markdown";
import { footnoteDefinitions } from "../export/render";
import { commands, type LinkTarget, type CitationOutput, type StyledCitation } from "../ipc/bindings";
import { headingLinesBySlug, markdownHeadingSlug, parseHeadings, stripFrontMatter } from "../editor/outline";
import { activePublishingProfile, validateProject, type RuneProject } from "./project";
import { isWindowsPath, pathKey } from "../workspace/paths";
import { absoluteSibling, isWithinRoot } from "../export/publicationAssets";
import type { ProjectDocument } from "./projectExport";
import { citationRequest, type CitationLibrary, findCitationGroups, mergeCitationLibraries, parseBibTeX, projectResourceAbsolutePath } from "./citations";

export type ProjectDiagnosticSeverity = "error" | "warning";
export type ProjectDiagnosticKind =
  | "duplicateFile"
  | "missingFile"
  | "unreadableFile"
  | "indexUnavailable"
  | "duplicateHeadingId"
  | "duplicateFootnoteId"
  | "brokenLink"
  | "unresolvedImage"
  | "unresolvedResource"
  | "missingBibliography"
  | "unreadableBibliography"
  | "missingCsl"
  | "unreadableCsl"
  | "duplicateCitationKey"
  | "missingCitation"
  | "conflictingDraft"
  | "citationFormatting";

export interface ProjectDiagnostic {
  severity: ProjectDiagnosticSeverity;
  kind: ProjectDiagnosticKind;
  path: string;
  line: number | null;
  value: string;
}

export interface ProjectWorkspaceFile {
  path: string;
  absolutePath: string;
}

interface ProjectSource {
  path: string;
  absolutePath: string;
  markdown: string;
  headings: LinkTarget["headings"];
  linesBySlug: Map<string, number | null>;
}

interface MarkdownNode {
  name: string;
  from: number;
  to: number;
  firstChild: MarkdownNode | null;
  nextSibling: MarkdownNode | null;
}

interface MarkdownDestination {
  kind: "link" | "image";
  href: string | null;
  label: string;
  line: number;
}

const kindOrder: Record<ProjectDiagnosticKind, number> = {
  duplicateFile: 0,
  missingFile: 1,
  unreadableFile: 2,
  indexUnavailable: 3,
  missingBibliography: 4,
  unreadableBibliography: 5,
  missingCsl: 6,
  unreadableCsl: 7,
  duplicateCitationKey: 8,
  duplicateHeadingId: 9,
  unresolvedImage: 10,
  unresolvedResource: 11,
  brokenLink: 12,
  duplicateFootnoteId: 13,
  missingCitation: 14,
  conflictingDraft: 15,
  citationFormatting: 16,
};

export function hasFatalProjectDiagnostics(diagnostics: ProjectDiagnostic[]): boolean {
  return diagnostics.some((diagnostic) => diagnostic.severity === "error");
}

function normalizedLabel(markdown: string, from: number, to: number): string {
  return markdown.slice(from + 1, to - 1).trim().toLowerCase().replace(/\s+/g, " ");
}

function childText(markdown: string, node: MarkdownNode, name: string): string | null {
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.name === name) return markdown.slice(child.from, child.to);
  }
  return null;
}

function markdownDestinations(source: string): MarkdownDestination[] {
  if (!source.includes("[")) return [];
  const markdown = stripFrontMatter(source);
  let offset = 0;
  let line = 1;
  // A nested image can precede its enclosing link's URL.
  function lineAt(position: number) {
    while (offset < position) if (markdown.charCodeAt(offset++) === 10) line++;
    while (offset > position) if (markdown.charCodeAt(--offset) === 10) line--;
    return line;
  }
  const definitions = new Map<string, string>();
  const tree = markdownLanguage.parser.parse(markdown);
  let cursor = tree.cursor();
  do {
    if (cursor.name !== "LinkReference") continue;
    const label = childText(markdown, cursor.node, "LinkLabel");
    const url = childText(markdown, cursor.node, "URL");
    if (label && url) {
      const normalized = label.slice(1, -1).trim().toLowerCase().replace(/\s+/g, " ");
      if (!definitions.has(normalized)) definitions.set(normalized, unwrapUrl(url));
    }
  } while (cursor.next());

  const destinations: MarkdownDestination[] = [];
  cursor = tree.cursor();
  do {
    const parent = cursor.node.parent;
    if (!parent || (parent.name !== "Link" && parent.name !== "Image")) continue;
    const kind = parent.name === "Image" ? "image" : "link";
    if (cursor.name === "URL") {
      destinations.push({ kind, href: unwrapUrl(markdown.slice(cursor.from, cursor.to)), label: "", line: lineAt(parent.from) });
    } else if (cursor.name === "LinkLabel" && childText(markdown, parent, "URL") === null) {
      const label = normalizedLabel(markdown, cursor.from, cursor.to);
      destinations.push({ kind, href: definitions.get(label) ?? null, label, line: lineAt(parent.from) });
    }
  } while (cursor.next());
  return destinations;
}

function unwrapUrl(value: string): string {
  return value.startsWith("<") && value.endsWith(">") ? value.slice(1, -1) : value;
}

function markdownDestinationHref(href: string): string | null {
  if (/^[A-Za-z]:[\\/]/.test(href) || href.startsWith("/") || href.startsWith("\\")) return null;
  if (/^[A-Za-z][A-Za-z\d+.-]*:/.test(href) || href.startsWith("//")) return null;
  const hash = href.indexOf("#");
  const beforeFragment = hash < 0 ? href : href.slice(0, hash);
  const query = beforeFragment.indexOf("?");
  const path = query < 0 ? beforeFragment : beforeFragment.slice(0, query);
  try {
    const decodedPath = decodeURIComponent(path).toLowerCase();
    return decodedPath === "" || decodedPath.endsWith(".md") || decodedPath.endsWith(".markdown")
      ? `${path}${hash < 0 ? "" : href.slice(hash)}`
      : null;
  } catch {
    return null;
  }
}

function localResourcePath(sourcePath: string, href: string): string | null | false {
  const rawPath = href.split(/[?#]/, 1)[0];
  if (!rawPath) return null;
  const windowsAbsolute = /^[A-Za-z]:[\\/]/.test(rawPath);
  if (!windowsAbsolute && (/^[A-Za-z][A-Za-z\d+.-]*:/.test(rawPath) || rawPath.startsWith("//"))) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return false;
  }
  if (windowsAbsolute || decoded.startsWith("/") || decoded.startsWith("\\")) return false;
  return absoluteSibling(sourcePath, decoded) ?? false;
}

function hasDocumentTarget(
  href: string,
  source: ProjectSource,
  targets: ReadonlyMap<string, ProjectSource>,
): boolean {
  const path = localResourcePath(source.absolutePath, href);
  if (path === false) return false;
  const target = path === null ? source : targets.get(pathKey(path));
  if (!target) return false;
  const hash = href.indexOf("#");
  if (hash === -1 || hash === href.length - 1) return true;
  try {
    const fragment = decodeURIComponent(href.slice(hash + 1)).toLocaleLowerCase();
    return typeof target.linesBySlug.get(fragment) === "number";
  } catch {
    return false;
  }
}

function duplicateIdDiagnostics(
  sources: ProjectSource[],
  kind: "duplicateHeadingId" | "duplicateFootnoteId",
  occurrences: (source: ProjectSource) => { id: string; line: number }[],
): ProjectDiagnostic[] {
  return sources.flatMap((source) => {
    const byId = new Map<string, { path: string; line: number }[]>();
    for (const occurrence of occurrences(source)) {
      const values = byId.get(occurrence.id) ?? [];
      values.push({ path: source.path, line: occurrence.line });
      byId.set(occurrence.id, values);
    }
    return [...byId].flatMap(([id, values]) => values.length < 2 ? [] : values.map((value) => ({
      severity: "warning" as const,
      kind,
      path: value.path,
      line: value.line,
      value: id,
    })));
  });
}

function sortDiagnostics(project: RuneProject, diagnostics: ProjectDiagnostic[]): ProjectDiagnostic[] {
  const order = new Map<string, number>();
  project.files.forEach((path, index) => { if (!order.has(path)) order.set(path, index); });
  return diagnostics.sort((left, right) => (order.get(left.path) ?? Number.MAX_SAFE_INTEGER) - (order.get(right.path) ?? Number.MAX_SAFE_INTEGER)
    || (left.line ?? 0) - (right.line ?? 0)
    || kindOrder[left.kind] - kindOrder[right.kind]
    || (left.value < right.value ? -1 : left.value > right.value ? 1 : 0));
}

export interface ProjectInspection {
  diagnostics: ProjectDiagnostic[];
  documents: ProjectDocument[];
  library: CitationLibrary;
  styledCitations?: CitationOutput;
}

export async function preflightProject(
  project: RuneProject,
  root: string,
  files: ProjectWorkspaceFile[],
): Promise<ProjectDiagnostic[]> {
  return (await inspectProject(project, root, files)).diagnostics;
}

export async function inspectProject(
  project: RuneProject,
  root: string,
  files: ProjectWorkspaceFile[],
  drafts: ReadonlyMap<string, string | null> = new Map(),
): Promise<ProjectInspection> {
  const diagnostics: ProjectDiagnostic[] = validateProject(project, files.map((file) => file.path)).map((issue) => ({
    severity: "error",
    kind: issue.kind === "missing" ? "missingFile" : "duplicateFile",
    path: issue.path,
    line: null,
    value: issue.path,
  }));
  const byPath = new Map(files.map((file) => [file.path, file.absolutePath]));
  const sources: ProjectSource[] = [];
  const seen = new Set<string>();

  for (const path of project.files) {
    if (seen.has(path)) continue;
    seen.add(path);
    const absolutePath = byPath.get(path);
    if (!absolutePath) continue;
    const draft = drafts.get(pathKey(absolutePath));
    if (draft === null) {
      diagnostics.push({ severity: "error", kind: "conflictingDraft", path, line: null, value: path });
      continue;
    }
    const contents = draft === undefined ? await commands.readFile(absolutePath) : { status: "ok" as const, data: draft };
    if (contents.status === "error") {
      diagnostics.push({ severity: "error", kind: "unreadableFile", path, line: null, value: path });
      continue;
    }
    const headings = parseHeadings(contents.data);
    sources.push({
      path,
      absolutePath,
      markdown: contents.data,
      headings, linesBySlug: headingLinesBySlug(headings),
    });
  }

  const libraries = [];
  const bibliography: string[] = [];
  for (const path of project.bibliography) {
    const absolutePath = projectResourceAbsolutePath(root, path);
    const exists = await commands.pathExists(absolutePath);
    if (exists.status === "error") {
      diagnostics.push({ severity: "error", kind: "unreadableBibliography", path, line: null, value: path });
      continue;
    }
    if (!exists.data) {
      diagnostics.push({ severity: "error", kind: "missingBibliography", path, line: null, value: path });
      continue;
    }
    const contents = await commands.readFile(absolutePath);
    if (contents.status === "error") {
      diagnostics.push({ severity: "error", kind: "unreadableBibliography", path, line: null, value: path });
      continue;
    }
    bibliography.push(contents.data);
    libraries.push(parseBibTeX(contents.data, path));
  }
  const library = mergeCitationLibraries(libraries);
  diagnostics.push(...library.duplicates.map((duplicate): ProjectDiagnostic => ({
    severity: "error",
    kind: "duplicateCitationKey",
    path: duplicate.sourcePath,
    line: null,
    value: duplicate.key,
  })));
  const { csl, citationLocale } = activePublishingProfile(project);
  let styleXml: string | null = null;
  if (csl) {
    const absolutePath = projectResourceAbsolutePath(root, csl);
    const exists = await commands.pathExists(absolutePath);
    if (exists.status === "error" || exists.data) {
      const contents = exists.status === "ok" && exists.data ? await commands.readFile(absolutePath) : null;
      if (contents?.status === "ok") styleXml = contents.data;
      else {
        diagnostics.push({ severity: "error", kind: "unreadableCsl", path: csl, line: null, value: csl });
      }
    } else {
      diagnostics.push({ severity: "error", kind: "missingCsl", path: csl, line: null, value: csl });
    }
  }
  const citationKeys = new Map(library.entries.map((entry) => [entry.key.toLocaleLowerCase(), entry.key]));
  const groups: StyledCitation[][] = [];
  const styled = Boolean(csl || citationLocale);
  for (const source of sources) {
    for (const group of findCitationGroups(source.markdown)) {
      if (styled) {
        const items = citationRequest(source.markdown, group, citationKeys);
        if (items) groups.push(items);
        else diagnostics.push({
          severity: "error", kind: "citationFormatting", path: source.path,
          line: group.line, value: source.markdown.slice(group.from, group.to),
        });
      }
      for (const item of group.items) {
        if (!citationKeys.has(item.key.toLocaleLowerCase())) {
          diagnostics.push({ severity: "warning", kind: "missingCitation", path: source.path, line: item.line, value: item.key });
        }
      }
    }
  }

  // 모든 원고의 link를 한 시점의 index와 대조. 제목은 검사한 본문에서 가져옴.
  const indexed = sources.length ? await commands.workspaceIndexLinkTargets(root, null) : null;
  const targets = new Map<string, ProjectSource>();
  if (indexed?.status === "error") {
    for (const { path } of sources) {
      diagnostics.push({ severity: "error", kind: "indexUnavailable", path, line: null, value: path });
    }
  } else if (indexed) {
    const selected = new Map(sources.map((source) => [pathKey(source.absolutePath), source]));
    for (const target of indexed.data) {
      const key = pathKey(target.path);
      const document = selected.get(key);
      if (document) targets.set(key, document);
    }
  }

  diagnostics.push(...duplicateIdDiagnostics(sources, "duplicateHeadingId", (source) => source.headings
    .map((heading) => ({ id: markdownHeadingSlug(heading.text), line: heading.line }))));
  diagnostics.push(...duplicateIdDiagnostics(sources, "duplicateFootnoteId", (source) => footnoteDefinitions(source.markdown)));

  for (const source of sources) {
    for (const destination of markdownDestinations(source.markdown)) {
      if (!destination.href) {
        diagnostics.push({ severity: "warning", kind: destination.kind === "image" ? "unresolvedImage" : "brokenLink", path: source.path, line: destination.line, value: destination.label });
        continue;
      }
      const documentHref = destination.kind === "link" ? markdownDestinationHref(destination.href) : null;
      if (documentHref !== null) {
        if (indexed?.status === "ok" && !hasDocumentTarget(documentHref, source, targets)) {
          diagnostics.push({ severity: "warning", kind: "brokenLink", path: source.path, line: destination.line, value: destination.href });
        }
        continue;
      }
      const imagePath = localResourcePath(source.absolutePath, destination.href);
      if (imagePath === null) continue;
      const exists = imagePath === false || !isWithinRoot(imagePath, root, isWindowsPath(root)) ? null : await commands.pathExists(imagePath);
      if (!exists || exists.status === "error" || !exists.data) {
        diagnostics.push({
          severity: "warning",
          kind: destination.kind === "image" ? "unresolvedImage" : "unresolvedResource",
          path: source.path,
          line: destination.line,
          value: destination.href,
        });
      }
    }
  }

  let styledCitations: CitationOutput | undefined;
  if (styled && !hasFatalProjectDiagnostics(diagnostics)) {
    const formatted = await commands.formatProjectCitations(styleXml, citationLocale, bibliography, groups);
    if (formatted.status === "ok") styledCitations = formatted.data;
    else diagnostics.push({
      severity: "error", kind: "citationFormatting", path: csl || project.bibliography[0] || project.files[0],
      line: null, value: formatted.error,
    });
  }
  const unique = new Map<string, ProjectDiagnostic>();
  for (const diagnostic of diagnostics) unique.set(`${diagnostic.kind}\0${diagnostic.path}\0${diagnostic.line}\0${diagnostic.value}`, diagnostic);
  return {
    diagnostics: sortDiagnostics(project, [...unique.values()]),
    documents: sources.map(({ path, absolutePath, markdown }) => ({ path, absolutePath, markdown })),
    library,
    styledCitations,
  };
}
