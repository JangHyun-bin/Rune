import MarkdownIt from "markdown-it";
import katexPlugin from "@vscode/markdown-it-katex";
import hljs from "highlight.js";
import { markdownHeadingSlug } from "../editor/markdownLinks";

// PluginSimple: (md: MarkdownIt) => void
type PluginSimple = (md: MarkdownIt) => void;

export interface RenderedHeading {
  id: string;
  level: number;
  text: string;
}

interface FootnoteDefinition {
  label: string;
  id: string;
  content: string;
}

interface RuneRenderEnv extends RenderOptions {
  definitions?: { id: string; line: number }[];
  footnotesByLabel?: Map<string, FootnoteDefinition>;
  footnoteOrder?: string[];
  footnoteNumbers?: Map<string, number>;
  footnoteRefCounts?: Map<string, number>;
  footnoteBackrefs?: Map<string, string[]>;
  headingCounts?: Map<string, number>;
  headingIds?: Set<string>;
}

export interface RenderOptions {
  onHeading?: (heading: RenderedHeading) => void;
  forPandoc?: boolean;
  idPrefix?: string;
  citationHtml?: ReadonlyMap<string, { html: string; source: string }>;
  rewriteHref?: (href: string, kind: "link" | "image") => string;
}

// @vscode/markdown-it-katex is a CJS module; when imported as ESM the default
// export is the module namespace object ({ __esModule: true, default: fn }).
// We unwrap to get the actual plugin function.
const katexPluginFn = (
  typeof (katexPlugin as unknown as { default: unknown }).default === "function"
    ? (katexPlugin as unknown as { default: PluginSimple }).default
    : (katexPlugin as unknown as PluginSimple)
) as PluginSimple;

const md: MarkdownIt = new MarkdownIt({
  html: false,
  linkify: true,
  highlight: (str: string, lang: string): string => {
    if (lang && lang !== "mermaid" && hljs.getLanguage(lang)) {
      try {
        return `<pre class="hljs"><code>${hljs.highlight(str, { language: lang }).value}</code></pre>`;
      } catch {
        /* fall through */
      }
    }
    if (lang === "mermaid")
      return `<pre class="mermaid-src">${md.utils.escapeHtml(str)}</pre>`;
    return `<pre class="hljs"><code>${md.utils.escapeHtml(str)}</code></pre>`;
  },
}).use(katexPluginFn);

md.use(calloutPlugin);
md.use(footnoteRefPlugin);
installProjectRenderRules(md);

/** 동기 마크다운→HTML (테스트/단순 미리보기용; mermaid 미처리). */
export function mdRender(s: string, options: RenderOptions = {}): string {
  const env = createRenderEnv(options);
  return appendFootnotes(md.render(stripFrontMatter(s), env), env);
}

let mermaidReady = false;
/** 전체 본문 HTML. mermaid 코드블록은 SVG로 비동기 치환. (브라우저 전용) */
export async function renderBody(markdown: string, options: RenderOptions = {}): Promise<string> {
  let html = mdRender(markdown, options);
  const re = /<pre class="mermaid-src">([\s\S]*?)<\/pre>/g;
  const matches = [...html.matchAll(re)];
  if (matches.length > 0) {
    const mermaid = (await import("mermaid")).default;
    if (!mermaidReady) {
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", htmlLabels: false });
      mermaidReady = true;
    }
    let seq = 0;
    for (const m of matches) {
      const code = decodeEntities(m[1]);
      try {
        const renderId = `exp-${(options.idPrefix ?? "").replace(/[^A-Za-z0-9_-]/g, "-")}${seq++}`;
        const { svg } = await mermaid.render(renderId, code);
        // Pandoc's HTML reader lowercases SVG attributes such as viewBox.
        const diagram = options.forPandoc ? embeddedDiagram(svg) : svg;
        html = html.replace(m[0], () => `<div class="mermaid">${diagram}</div>`);
      } catch {
        html = html.replace(m[0], `<pre>${m[1]}</pre>`);
      }
    }
  }
  return html;
}

function embeddedDiagram(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return `<img alt="Mermaid" src="data:image/svg+xml;base64,${btoa(binary)}">`;
}

function decodeEntities(s: string): string {
  const el = document.createElement("textarea");
  el.innerHTML = s;
  return el.value;
}

function stripFrontMatter(source: string): string {
  const hasBom = source.charCodeAt(0) === 0xfeff;
  const body = hasBom ? source.slice(1) : source;
  if (!body.startsWith("---")) return source;
  const lines = body.split(/\r?\n/);
  if (!/^---[ \t]*$/.test(lines[0] ?? "")) return source;

  for (let i = 1; i < lines.length; i++) {
    if (/^(---|\.\.\.)[ \t]*$/.test(lines[i])) {
      return "\n".repeat(i + 1) + lines.slice(i + 1).join("\n");
    }
  }
  return source;
}

export function footnoteDefinitions(source: string): { id: string; line: number }[] {
  if (!source.includes("[^")) return [];
  const definitions: { id: string; line: number }[] = [];
  md.block.parse(stripFrontMatter(source).replace(/\r\n?/g, "\n"), md, { definitions }, []);
  return definitions;
}

function createRenderEnv(options: RenderOptions): RuneRenderEnv {
  return {
    ...options,
    footnotesByLabel: new Map(),
    footnoteOrder: [],
    footnoteNumbers: new Map(),
    footnoteRefCounts: new Map(),
    footnoteBackrefs: new Map(),
    headingCounts: new Map(),
    headingIds: new Set(),
  };
}

function scopedId(env: RuneRenderEnv, id: string): string {
  return `${env.idPrefix ?? ""}${id}`;
}

function appendFootnotes(html: string, env: RuneRenderEnv): string {
  const order = env.footnoteOrder ?? [];
  const footnotes = env.footnotesByLabel;
  if (!footnotes || order.length === 0) return html;

  const items = order
    .map((label) => {
      const footnote = footnotes.get(label);
      if (!footnote) return "";
      const body = md.renderInline(footnote.content, createRenderEnv({
        idPrefix: env.idPrefix,
        citationHtml: env.citationHtml,
        rewriteHref: env.rewriteHref,
      }));
      if (env.forPandoc) return `<div class="rune-note" id="fn-${scopedId(env, footnote.id)}">${body}</div>`;
      const backrefs = env.footnoteBackrefs?.get(label) ?? [`fnref-${scopedId(env, footnote.id)}`];
      const links = backrefs
        .map((refId, index) => `<a role="doc-backlink" class="footnote-backref" href="#${refId}" aria-label="Back to reference ${index + 1}">&#8617;</a>`)
        .join(" ");
      return `<li id="fn-${scopedId(env, footnote.id)}">${body} ${links}</li>`;
    })
    .filter(Boolean)
    .join("\n");

  if (!items) return html;
  if (env.forPandoc) return html + items;
  return `${html}<section class="footnotes" role="doc-endnotes">\n<ol>\n${items}\n</ol>\n</section>\n`;
}

export function markdownFootnoteId(label: string): string {
  const normalized = label.trim().replace(/\s+/g, "-");
  const safe = normalized.replace(/[^A-Za-z0-9_-]/g, (char) => `-${char.charCodeAt(0).toString(16)}-`);
  return safe || "note";
}

function calloutPlugin(markdownIt: MarkdownIt): void {
  markdownIt.core.ruler.after("block", "rune_callouts", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length - 2; i++) {
      const open = tokens[i];
      const paragraph = tokens[i + 1];
      const inline = tokens[i + 2];
      if (open.type !== "blockquote_open" || paragraph.type !== "paragraph_open" || inline.type !== "inline") continue;

      const match = inline.content.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*([^\n]*)(?:\n|$)/i);
      if (!match) continue;

      const kind = match[1].toLowerCase();
      const title = match[2].trim() || titleCase(kind);
      open.attrJoin("class", `callout callout-${kind}`);
      open.attrSet("data-callout-title", title);
      inline.content = inline.content.slice(match[0].length);
    }
  });
}

function footnoteRefPlugin(markdownIt: MarkdownIt): void {
  // Let MarkdownIt consume code blocks before considering footnote definitions.
  markdownIt.block.ruler.before("reference", "rune_footnote_definition", (state, start, end, silent) => {
    if (state.sCount[start] - state.blkIndent >= 4) return false;
    const from = state.bMarks[start] + state.tShift[start];
    if (!state.src.startsWith("[^", from)) return false;
    const match = /^\[\^([^\]]+)\]:[ \t]*(.*)$/.exec(state.src.slice(from, state.eMarks[start]));
    const label = match?.[1].trim();
    if (!match || !label) return false;
    if (silent) return true;

    const env = state.env as RuneRenderEnv;
    const id = markdownFootnoteId(label);
    let next = start + 1;
    while (next < end && state.sCount[next] >= state.blkIndent + 4) next++;
    const continuation = state.getLines(start + 1, next, state.blkIndent + 4, false);
    const content = (match[2] + "\n" + continuation).trim();
    env.footnotesByLabel?.set(label, { label, id, content });
    env.definitions?.push({ id, line: start + 1 });
    state.line = next;
    return true;
  }, { alt: ["paragraph"] });

  markdownIt.inline.ruler.after("emphasis", "rune_footnote_ref", (state, silent) => {
    if (state.src.charCodeAt(state.pos) !== 0x5b || state.src.charCodeAt(state.pos + 1) !== 0x5e) return false;

    const end = state.src.indexOf("]", state.pos + 2);
    if (end < 0) return false;

    const label = state.src.slice(state.pos + 2, end).trim();
    if (!label) return false;

    if (!silent) {
      const token = state.push("rune_footnote_ref", "sup", 0);
      token.content = label;
      token.meta = { label };
    }
    state.pos = end + 1;
    return true;
  });

  markdownIt.renderer.rules.rune_footnote_ref = (tokens, idx, _options, env) => {
    const label = String(tokens[idx].meta?.label ?? "");
    const renderEnv = env as RuneRenderEnv;
    const footnote = renderEnv.footnotesByLabel?.get(label);
    if (!footnote) return markdownIt.utils.escapeHtml(`[^${label}]`);

    let number = renderEnv.footnoteNumbers?.get(label);
    if (!number) {
      renderEnv.footnoteOrder?.push(label);
      number = renderEnv.footnoteOrder?.length ?? 1;
      renderEnv.footnoteNumbers?.set(label, number);
    }

    const refCount = (renderEnv.footnoteRefCounts?.get(label) ?? 0) + 1;
    renderEnv.footnoteRefCounts?.set(label, refCount);
    const scopedFootnoteId = scopedId(renderEnv, footnote.id);
    if (renderEnv.forPandoc) return `<a class="rune-noteref" href="#fn-${scopedFootnoteId}">${number}</a>`;
    const refId = refCount === 1 ? `fnref-${scopedFootnoteId}` : `fnref-${scopedFootnoteId}-${refCount}`;
    const backrefs = renderEnv.footnoteBackrefs?.get(label) ?? [];
    backrefs.push(refId);
    renderEnv.footnoteBackrefs?.set(label, backrefs);

    return `<sup class="footnote-ref" id="${refId}"><a role="doc-noteref" href="#fn-${scopedFootnoteId}">${number}</a></sup>`;
  };
}

function installProjectRenderRules(markdownIt: MarkdownIt): void {
  markdownIt.inline.ruler.before("link", "rune_citation", (state, silent) => {
    const citations = (state.env as RuneRenderEnv).citationHtml;
    if (!citations || !state.src.startsWith("[!rune-cite-", state.pos)) return false;
    const end = state.src.indexOf("]", state.pos);
    if (end < 0) return false;
    const citation = citations.get(state.src.slice(state.pos, end + 1));
    if (!citation) return false;
    if (!silent) state.push("rune_citation", "", 0).content = citation.html;
    state.pos = end + 1;
    return true;
  });
  markdownIt.renderer.rules.rune_citation = (tokens, idx) => tokens[idx].content;

  const defaultHeadingOpen = markdownIt.renderer.rules.heading_open
    ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  const defaultLinkOpen = markdownIt.renderer.rules.link_open
    ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));
  const defaultImage = markdownIt.renderer.rules.image
    ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

  markdownIt.renderer.rules.heading_open = (tokens, idx, options, env, self) => {
    const renderEnv = env as RuneRenderEnv;
    if (renderEnv.idPrefix !== undefined) {
      const heading = (tokens[idx + 1]?.content ?? "").replace(/\[!rune-cite-\d+\]/g,
        (match) => renderEnv.citationHtml?.get(match)?.source ?? match);
      const base = markdownHeadingSlug(heading) || "section";
      let count = (renderEnv.headingCounts?.get(base) ?? 0) + 1;
      let id = scopedId(renderEnv, count === 1 ? base : `${base}-${count}`);
      while (renderEnv.headingIds?.has(id)) id = scopedId(renderEnv, `${base}-${++count}`);
      renderEnv.headingCounts?.set(base, count);
      renderEnv.headingIds?.add(id);
      tokens[idx].attrSet("id", id);
      renderEnv.onHeading?.({ id, level: Number(tokens[idx].tag.slice(1)), text: heading });
    }
    return defaultHeadingOpen(tokens, idx, options, env, self);
  };

  markdownIt.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    rewriteTokenAttribute(tokens[idx], "href", "link", env as RuneRenderEnv);
    return defaultLinkOpen(tokens, idx, options, env, self);
  };

  markdownIt.renderer.rules.image = (tokens, idx, options, env, self) => {
    rewriteTokenAttribute(tokens[idx], "src", "image", env as RuneRenderEnv);
    return defaultImage(tokens, idx, options, env, self);
  };
}

function rewriteTokenAttribute(
  token: { attrGet(name: string): string | null; attrSet(name: string, value: string): void },
  attribute: "href" | "src",
  kind: "link" | "image",
  env: RuneRenderEnv,
): void {
  const href = token.attrGet(attribute);
  if (href !== null && env.rewriteHref) token.attrSet(attribute, env.rewriteHref(href, kind));
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
}
