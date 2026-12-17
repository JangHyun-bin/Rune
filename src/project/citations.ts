import { markdownLanguage } from "@codemirror/lang-markdown";
import type { StyledCitation } from "../ipc/bindings";

export interface CitationEntry {
  key: string;
  type: string;
  fields: Record<string, string>;
  sourcePath: string;
}

export interface DuplicateCitationKey {
  key: string;
  sourcePath: string;
}

export interface CitationItem {
  key: string;
  suppressAuthor: boolean;
  from: number;
  to: number;
  line: number;
}

export interface CitationGroup {
  from: number;
  to: number;
  line: number;
  items: CitationItem[];
}

export interface CitationLibrary {
  entries: CitationEntry[];
  duplicates: DuplicateCitationKey[];
}

function closingDelimiter(source: string, open: number): number {
  const opening = source[open];
  const closing = opening === "{" ? "}" : ")";
  let depth = 1;
  let braces = 0;
  let quoted = false;
  for (let index = open + 1; index < source.length; index++) {
    const character = source[index];
    if (character === '"' && source[index - 1] !== "\\") quoted = !quoted;
    if (quoted) continue;
    if (opening === "{") {
      if (character === opening) depth++;
      else if (character === closing && --depth === 0) return index;
    } else if (character === "{") braces++;
    else if (character === "}") braces--;
    else if (braces === 0 && character === opening) depth++;
    else if (braces === 0 && character === closing && --depth === 0) return index;
  }
  return -1;
}

function topLevelComma(source: string, start = 0): number {
  let braces = 0;
  let quoted = false;
  for (let index = start; index < source.length; index++) {
    const character = source[index];
    if (character === '"' && source[index - 1] !== "\\") quoted = !quoted;
    if (quoted) continue;
    if (character === "{") braces++;
    else if (character === "}") braces--;
    else if (character === "," && braces === 0) return index;
  }
  return source.length;
}

function fieldValue(source: string, start: number): { value: string; end: number } {
  let index = start;
  while (/\s/.test(source[index] ?? "")) index++;
  const opening = source[index];
  if (opening === "{" || opening === '"') {
    const closing = opening === "{" ? "}" : '"';
    let depth = opening === "{" ? 1 : 0;
    const from = ++index;
    for (; index < source.length; index++) {
      const character = source[index];
      if (opening === "{" && character === "{") depth++;
      else if (opening === "{" && character === "}" && --depth === 0) break;
      else if (opening === '"' && character === closing && source[index - 1] !== "\\") break;
    }
    return { value: source.slice(from, index).trim().replace(/\s+/g, " "), end: index + 1 };
  }
  const end = topLevelComma(source, index);
  return { value: source.slice(index, end).trim(), end };
}

function parseFields(source: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let index = 0;
  while (index < source.length) {
    while (/[\s,]/.test(source[index] ?? "")) index++;
    const match = source.slice(index).match(/^([A-Za-z][\w-]*)\s*=/);
    if (!match) break;
    index += match[0].length;
    const parsed = fieldValue(source, index);
    fields[match[1].toLowerCase()] = parsed.value;
    index = parsed.end;
  }
  return fields;
}

export function parseBibTeX(source: string, sourcePath = ""): CitationLibrary {
  const entries: CitationEntry[] = [];
  const duplicates: DuplicateCitationKey[] = [];
  const keys = new Set<string>();
  const header = /@([A-Za-z]+)\s*([({])/g;
  for (let match = header.exec(source); match; match = header.exec(source)) {
    const open = header.lastIndex - 1;
    const close = closingDelimiter(source, open);
    if (close < 0) break;
    header.lastIndex = close + 1;
    const type = match[1].toLowerCase();
    if (type === "comment" || type === "preamble" || type === "string") continue;
    const body = source.slice(open + 1, close);
    const comma = topLevelComma(body);
    if (comma === body.length) continue;
    const key = body.slice(0, comma).trim();
    if (!key) continue;
    const normalizedKey = key.toLocaleLowerCase();
    if (keys.has(normalizedKey)) {
      duplicates.push({ key, sourcePath });
      continue;
    }
    keys.add(normalizedKey);
    entries.push({ key, type, fields: parseFields(body.slice(comma + 1)), sourcePath });
  }
  return { entries, duplicates };
}

export function mergeCitationLibraries(libraries: CitationLibrary[]): CitationLibrary {
  const entries: CitationEntry[] = [];
  const duplicates: DuplicateCitationKey[] = [];
  const keys = new Set<string>();
  for (const library of libraries) {
    duplicates.push(...library.duplicates);
    for (const entry of library.entries) {
      const key = entry.key.toLocaleLowerCase();
      if (keys.has(key)) duplicates.push({ key: entry.key, sourcePath: entry.sourcePath });
      else {
        keys.add(key);
        entries.push(entry);
      }
    }
  }
  return { entries, duplicates };
}

export function projectResourceAbsolutePath(root: string, relativePath: string): string {
  const separator = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[\\/]$/, "")}${separator}${relativePath.replace(/[\\/]/g, separator)}`;
}

export function findCitationGroups(markdown: string): CitationGroup[] {
  if (!markdown.includes("@") || !markdown.includes("[")) return [];
  const groups: CitationGroup[] = [];
  const metadata = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?^(?:---|\.\.\.)[ \t]*\r?$/m.exec(markdown);
  const metadataEnd = metadata?.index === 0 ? metadata[0].length : 0;
  const math = markdown.matchAll(/\$\$[^$]+?\$\$|(?<!\$)\$[^$\n]+?\$(?!\$)/g);
  let span = math.next().value;
  let line = 1;
  let offset = 0;
  const tree = markdownLanguage.parser.parse(markdown);
  const cursor = tree.cursor();
  do {
    if (cursor.name !== "Link" || cursor.from < metadataEnd) continue;
    const { from, to, node } = cursor;
    if (node.getChild("URL") || node.getChild("LinkLabel") || node.parent?.name === "Image") continue;
    const source = markdown.slice(from, to);
    if (!/^\[[^\[\]\r\n]*@[^\[\]\r\n]*\]$/.test(source)) continue;
    while (span && span.index! + span[0].length <= from) span = math.next().value;
    if (span && span.index! < from) continue;
    for (; offset < from; offset++) if (markdown[offset] === "\n") line++;
    const items: CitationItem[] = [];
    for (const match of source.matchAll(/(-?)@([A-Za-z0-9][\w:.#$%&+?<>~/.-]*)/g)) {
      if (!/[\s[;,(]/.test(source[match.index! - 1])) continue;
      const start = from + match.index!;
      items.push({
        key: match[2],
        suppressAuthor: match[1] === "-",
        from: start,
        to: start + match[0].length,
        line,
      });
    }
    if (items.length) groups.push({ from, to, line, items });
  } while (cursor.next());
  return groups;
}

// CSL에 전달할 수 없는 locator나 중간 수식어를 조용히 버리지 않도록 검사.
export function citationRequest(markdown: string, group: CitationGroup, keys: ReadonlyMap<string, string>): StyledCitation[] | null {
  const result: StyledCitation[] = [];
  for (const [index, item] of group.items.entries()) {
    const next = group.items[index + 1];
    let suffix = markdown.slice(item.to, next?.from ?? group.to - 1).trim();
    if (next) {
      if (!suffix.endsWith(";")) return null;
      suffix = suffix.slice(0, -1).trim();
    }
    const page = suffix.match(/^,\s*(?:pp?\.\s*)?(\d[\d\s,–—-]*)$/i)?.[1]?.trim();
    if (suffix && !page) return null;
    result.push({
      key: keys.get(item.key.toLocaleLowerCase()) ?? item.key,
      suppressAuthor: item.suppressAuthor,
      ...(page && { page }),
    });
  }
  return result;
}

function authors(entry: CitationEntry): string[] {
  return (entry.fields.author ?? "").split(/\s+and\s+/i).map((author) => author.trim()).filter(Boolean);
}

function familyName(author: string): string {
  if (author.includes(",")) return author.split(",", 1)[0].trim();
  const parts = author.split(/\s+/);
  return parts[parts.length - 1] ?? author;
}

export function citationLabel(entry: CitationEntry): string {
  const names = authors(entry).map(familyName);
  const author = names.length > 2 ? `${names[0]} et al.` : names.join(" & ");
  const year = entry.fields.year?.trim();
  return [author || entry.fields.title || entry.key, year].filter(Boolean).join(", ");
}

export function referenceText(entry: CitationEntry): string {
  const author = entry.fields.author?.trim();
  const year = entry.fields.year?.trim();
  const title = entry.fields.title?.trim();
  return `${author || entry.key}${year ? ` (${year})` : ""}${title ? `. ${title}` : ""}.`;
}

export function citationReferenceId(key: string): string {
  const safe = key.replace(/[^A-Za-z0-9_-]/g, (character) => `-${character.charCodeAt(0).toString(16)}-`);
  return `rune-reference-${safe || "entry"}`;
}
