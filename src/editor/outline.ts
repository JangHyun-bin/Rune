import type { Text } from "@codemirror/state";
import MarkdownIt from "markdown-it";

export interface HeadingItem {
  level: number;
  line: number;
  text: string;
}

export interface OutlineNode extends HeadingItem {
  children: OutlineNode[];
}

export function markdownHeadingSlug(text: string): string {
  return text
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{Letter}\p{Number}\p{Mark}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

export function headingLinesBySlug(headings: HeadingItem[]): Map<string, number | null> {
  const lines = new Map<string, number | null>();
  for (const heading of headings) {
    const slug = markdownHeadingSlug(heading.text);
    lines.set(slug, lines.has(slug) ? null : heading.line);
  }
  return lines;
}

export function stripFrontMatter(source: string): string {
  const hasBom = source.charCodeAt(0) === 0xfeff;
  const body = hasBom ? source.slice(1) : source;
  if (!body.startsWith("---")) return body;
  const lines = body.split(/\r?\n/);
  if (!/^---[ \t]*$/.test(lines[0] ?? "")) return body;

  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)[ \t]*$/.test(lines[i])) {
      return "\n".repeat(i + 1) + lines.slice(i + 1).join("\n");
    }
  }
  return body;
}

// Only tokenize blocks. Keep the inline Markdown source used for publication IDs.
const blocks = new MarkdownIt({ html: false });

export function parseHeadings(markdown: string): HeadingItem[] {
  const source = stripFrontMatter(markdown);
  if (!source.includes("#") && !source.includes("=") && !source.includes("-")) return [];
  const tokens: ReturnType<typeof blocks.parse> = [];
  blocks.block.parse(source.replace(/\r\n?/g, "\n"), blocks, {}, tokens);
  const headings: HeadingItem[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const { type, map, tag } = tokens[i];
    if (type !== "heading_open" || !map) continue;
    const text = tokens[i + 1]?.content;
    if (text) headings.push({ level: Number(tag.slice(1)), line: map[0] + 1, text });
  }
  return headings;
}

const outlines = new WeakMap<Text, HeadingItem[]>();
export function documentHeadings(doc: Text): HeadingItem[] {
  const existing = outlines.get(doc);
  if (existing) return existing;
  const headings = parseHeadings(doc.toString());
  outlines.set(doc, headings);
  return headings;
}

export function headingLineAt(items: HeadingItem[], line: number): number {
  let start = 0, end = items.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (items[middle].line <= line) start = middle + 1;
    else end = middle;
  }
  return start > 0 ? items[start - 1].line : -1;
}

export function buildOutlineTree(items: HeadingItem[]): OutlineNode[] {
  const roots: OutlineNode[] = [];
  const stack: OutlineNode[] = [];

  for (const item of items) {
    const node: OutlineNode = { ...item, children: [] };
    while (stack.length > 0 && stack[stack.length - 1].level >= node.level) stack.pop();
    const parent = stack[stack.length - 1];
    (parent?.children ?? roots).push(node);
    stack.push(node);
  }

  return roots;
}

export function filterOutlineTree(nodes: OutlineNode[], query: string): OutlineNode[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return nodes;

  return nodes.flatMap((node) => {
    const children = filterOutlineTree(node.children, needle);
    return node.text.toLocaleLowerCase().includes(needle) || children.length > 0
      ? [{ ...node, children }]
      : [];
  });
}
