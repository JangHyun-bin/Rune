import type { LinkTarget } from "../ipc/bindings";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { autocompletion, type CompletionContext, type CompletionSource } from "@codemirror/autocomplete";
import { forceLinting, linter, type Diagnostic } from "@codemirror/lint";
import type { Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { isWindowsPath, samePath } from "../workspace/paths";
import { parseHeadings } from "./outline";

export type MarkdownLinkResolution =
  | { kind: "resolved"; path: string; line: number | null }
  | { kind: "missing" | "ambiguous" | "invalid" | "ignored" };

export interface MarkdownLinkCompletion {
  label: string;
  apply: string;
  detail: string;
}

export interface MarkdownLinkCompletionResult {
  from: number;
  options: MarkdownLinkCompletion[];
}

export interface MarkdownLinkDiagnostic {
  from: number;
  to: number;
  href: string;
  kind: "missing" | "ambiguous" | "invalid";
}

export interface MarkdownLinkExtensionOptions {
  getTargets: () => LinkTarget[];
  getCurrentPath: () => string | null;
  diagnosticMessage: (kind: MarkdownLinkDiagnostic["kind"], href: string) => string;
  openLink: (path: string, line: number | null) => void;
  completionSources?: CompletionSource[];
}

export function markdownHeadingSlug(text: string): string {
  return text
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{Letter}\p{Number}\p{Mark}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

function activeTarget(markdown: string, path: string): LinkTarget {
  const headings = parseHeadings(markdown);
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  return {
    path,
    relativePath: name,
    href: name,
    name,
    title: headings.find((heading) => heading.level === 1)?.text ?? name.replace(/\.(md|markdown)$/i, ""),
    headings,
  };
}

function normalizeRelativePath(path: string): string {
  const normalized: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && normalized.length && normalized[normalized.length - 1] !== "..") {
      normalized.pop();
    } else {
      normalized.push(part);
    }
  }
  return normalized.join("/");
}

function matchesTarget(target: LinkTarget, normalizedPath: string | null, currentPath: string | null): boolean {
  if (normalizedPath === null) return currentPath !== null && samePath(target.path, currentPath);
  const relative = normalizeRelativePath(target.href);
  return isWindowsPath(target.path)
    ? relative.toLowerCase() === normalizedPath.toLowerCase()
    : relative === normalizedPath;
}

// A lint pass can visit hundreds of links to the same document. Index paths
// once per pass, then only compute slugs for documents referenced by a fragment.
function createResolver(targets: LinkTarget[], currentPath: string | null, currentMarkdown: string | null) {
  const posix = new Map<string, LinkTarget | null>();
  const windows = new Map<string, LinkTarget | null>();
  const slugs = new Map<LinkTarget, Map<string, number | null>>();
  let active: LinkTarget | null | undefined;
  for (const target of targets) {
    if (currentPath && samePath(target.path, currentPath)) active = active === undefined ? target : null;
    const key = normalizeRelativePath(target.href);
    const win = isWindowsPath(target.path);
    const index = win ? windows : posix;
    const name = win ? key.toLowerCase() : key;
    index.set(name, index.has(name) ? null : target);
  }

  function lookup(path: string) {
    const exact = posix.get(path);
    const folded = windows.get(path.toLowerCase());
    if (exact === undefined) return folded;
    return folded === undefined ? exact : null;
  }

  let draft: LinkTarget | undefined;
  return (href: string): MarkdownLinkResolution => {
    if (/^[a-z]:[\\/]/i.test(href) || (href.startsWith("/") && !href.startsWith("//"))) {
      return { kind: "invalid" };
    }
    if (/^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith("//")) return { kind: "ignored" };
    const [rawPath, rawFragment] = href.split("#", 2);
    let path: string;
    let fragment: string;
    try {
      path = decodeURIComponent(rawPath.split("?", 1)[0]);
      fragment = decodeURIComponent(rawFragment ?? "");
    } catch {
      return { kind: "invalid" };
    }
    const normalizedPath = path ? normalizeRelativePath(path) : null;
    let target = normalizedPath === null ? active : lookup(normalizedPath);
    if (target === null) return { kind: "ambiguous" };
    if (currentPath && currentMarkdown !== null && (target ? samePath(target.path, currentPath) : !path)) {
      draft ??= activeTarget(currentMarkdown, currentPath);
      target = draft;
    }
    if (!target) return { kind: "missing" };
    if (!fragment) return { kind: "resolved", path: target.path, line: null };
    let lines = slugs.get(target);
    if (!lines) {
      lines = new Map();
      for (const heading of target.headings) {
        const slug = markdownHeadingSlug(heading.text);
        lines.set(slug, lines.has(slug) ? null : heading.line);
      }
      slugs.set(target, lines);
    }
    const line = lines.get(fragment.toLocaleLowerCase());
    if (line === undefined) return { kind: "missing" };
    if (line === null) return { kind: "ambiguous" };
    return { kind: "resolved", path: target.path, line };
  };
}

export function resolveMarkdownHref(
  href: string,
  targets: LinkTarget[],
  currentPath: string | null = null,
  currentMarkdown: string | null = null,
): MarkdownLinkResolution {
  return createResolver(targets, currentPath, currentMarkdown)(href);
}

export function markdownLinkCompletions(
  text: string,
  position: number,
  targets: LinkTarget[],
  currentPath: string | null,
): MarkdownLinkCompletionResult | null {
  return completeLink(text.slice(0, position), position, targets, currentPath, () => text);
}

function completeLink(
  before: string,
  position: number,
  targets: LinkTarget[],
  currentPath: string | null,
  getText: () => string,
): MarkdownLinkCompletionResult | null {
  const match = /\]\(<?([^\s)>]*)$/.exec(before);
  if (!match) return null;
  const value = match[1];
  const hash = value.indexOf("#");
  if (hash < 0) {
    return {
      from: position - value.length,
      options: targets
        .filter((target) => currentPath === null || !samePath(target.path, currentPath))
        .map((target) => ({
          label: target.href,
          apply: target.href.replace(/[ %?#()]/g, (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase()),
          detail: target.title,
        })),
    };
  }
  let path: string;
  try {
    path = decodeURIComponent(value.slice(0, hash).split("?", 1)[0]);
  } catch {
    return { from: position, options: [] };
  }
  const normalizedPath = path ? normalizeRelativePath(path) : null;
  const indexedTarget = targets.find((target) => matchesTarget(target, normalizedPath, currentPath));
  const target = indexedTarget && currentPath !== null && samePath(indexedTarget.path, currentPath)
    ? activeTarget(getText(), currentPath)
    : indexedTarget ?? (!path && currentPath ? activeTarget(getText(), currentPath) : undefined);
  if (!target) return { from: position, options: [] };
  return {
    from: position - (value.length - hash - 1),
    options: target.headings.map((heading) => ({
      label: heading.text,
      apply: markdownHeadingSlug(heading.text),
      detail: `H${heading.level} · L${heading.line}`,
    })),
  };
}

function isDocumentHref(href: string): boolean {
  const path = href.split(/[?#]/, 1)[0].replace(/^<|>$/g, "").toLocaleLowerCase();
  return path === "" || path.endsWith(".md") || path.endsWith(".markdown");
}

export function markdownLinkDiagnostics(
  markdown: string,
  targets: LinkTarget[],
  currentPath: string | null,
): MarkdownLinkDiagnostic[] {
  if (!markdown.includes("](")) return [];
  let resolve: ReturnType<typeof createResolver> | undefined;
  const diagnostics: MarkdownLinkDiagnostic[] = [];
  const cursor = markdownLanguage.parser.parse(markdown).cursor();
  do {
    if (cursor.name !== "URL" || cursor.node.parent?.name !== "Link") continue;
    const raw = markdown.slice(cursor.from, cursor.to);
    const href = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
    if (!isDocumentHref(href)) continue;
    resolve ??= createResolver(targets, currentPath, markdown);
    const resolution = resolve(href);
    if (resolution.kind === "missing" || resolution.kind === "ambiguous" || resolution.kind === "invalid") {
      diagnostics.push({ from: cursor.from, to: cursor.to, href, kind: resolution.kind });
    }
  } while (cursor.next());
  return diagnostics;
}

export function markdownHrefAt(markdown: string, position: number): string | null {
  if (!markdown.includes("](")) return null;
  const cursor = markdownLanguage.parser.parse(markdown).cursor();
  do {
    const parent = cursor.node.parent;
    if (cursor.name !== "URL" || parent?.name !== "Link" || position < parent.from || position > parent.to) {
      continue;
    }
    const raw = markdown.slice(cursor.from, cursor.to);
    return raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
  } while (cursor.next());
  return null;
}

export function markdownLinkExtensions(options: MarkdownLinkExtensionOptions): Extension[] {
  const openAt = (view: EditorView, position: number): boolean => {
    const text = view.state.doc.toString();
    const href = markdownHrefAt(text, position);
    if (!href) return false;
    const resolution = resolveMarkdownHref(
      href,
      options.getTargets(),
      options.getCurrentPath(),
      text,
    );
    if (resolution.kind !== "resolved") return false;
    options.openLink(resolution.path, resolution.line);
    return true;
  };
  const complete = (context: CompletionContext) => {
    const { doc } = context.state;
    const result = completeLink(
      doc.sliceString(doc.lineAt(context.pos).from, context.pos),
      context.pos,
      options.getTargets(),
      options.getCurrentPath(),
      () => doc.toString(),
    );
    if (!result) return null;
    return {
      from: result.from,
      options: result.options.map((item) => ({ ...item, type: item.detail.startsWith("H") ? "text" : "file" })),
    };
  };
  return [
    autocompletion({ override: [complete, ...(options.completionSources ?? [])] }),
    keymap.of([{ key: "Mod-Enter", run: (view) => openAt(view, view.state.selection.main.head) }]),
    EditorView.domEventHandlers({
      click(event, view) {
        if (!event.ctrlKey && !event.metaKey) return false;
        const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (position === null || !openAt(view, position)) return false;
        event.preventDefault();
        return true;
      },
    }),
    linter((view): Diagnostic[] => markdownLinkDiagnostics(
      view.state.doc.toString(),
      options.getTargets(),
      options.getCurrentPath(),
    ).map((diagnostic) => ({
      from: diagnostic.from,
      to: diagnostic.to,
      severity: diagnostic.kind === "invalid" ? "error" : "warning",
      message: options.diagnosticMessage(diagnostic.kind, diagnostic.href),
    }))),
  ];
}

export function refreshMarkdownLinkDiagnostics(view: EditorView): void {
  forceLinting(view);
}
