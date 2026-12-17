import katex from "katex";
import { type EditorState, type Extension, type Range, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, WidgetType } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { isInlineMath } from "./mathSpan";
import { previewDecorations } from "./previewDecorations";
import { makePreviewWidgetInert } from "./previewWidget";

class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly block: boolean) { super(); }
  eq(o: MathWidget) { return o.tex === this.tex && o.block === this.block; }
  toDOM() {
    const el = document.createElement(this.block ? "div" : "span");
    el.className = this.block ? "cm-math-block" : "cm-math-inline";
    try {
      el.innerHTML = katex.renderToString(this.tex, { displayMode: this.block, throwOnError: false });
    } catch {
      el.textContent = this.tex;
    }
    return makePreviewWidgetInert(el);
  }
  ignoreEvent() { return true; }
}

const BLOCK_RE = /\$\$([^$]+?)\$\$/g;
const INLINE_RE = /(?<!\$)\$([^$\n]+?)\$(?!\$)/g;

interface FormulaIndex {
  formulas: DecorationSet;
  hasDoubleDollar: boolean;
}

function scan(text: string, offset: number): Range<Decoration>[] {
  const result: Range<Decoration>[] = [];
  for (const pattern of [BLOCK_RE, INLINE_RE]) {
    const block = pattern === BLOCK_RE;
    for (const match of text.matchAll(pattern)) {
      if (!block && !isInlineMath(match[1])) continue;
      const from = offset + match.index!;
      const widget = new MathWidget(match[1].trim(), block);
      result.push(Decoration.replace({ widget, block }).range(from, from + match[0].length));
    }
  }
  return result;
}

function indexFormulas(state: EditorState): FormulaIndex {
  const text = state.doc.toString();
  return { formulas: Decoration.set(scan(text, 0), true), hasDoubleDollar: text.includes("$$") };
}

const formulaIndex = StateField.define<FormulaIndex>({
  create: indexFormulas,
  update(value, tr) {
    if (!tr.docChanged) return value;
    let first = tr.newDoc.length, last = 0;
    tr.changes.iterChangedRanges((_from, _to, start, end) => {
      first = Math.min(first, start);
      last = Math.max(last, end);
    });
    const from = tr.newDoc.lineAt(first).from;
    const to = tr.newDoc.lineAt(last).to;
    const text = tr.newDoc.sliceString(from, to);
    const mapped = value.formulas.map(tr.changes);
    if (value.hasDoubleDollar || text.includes("$$")) {
      // A changed delimiter can pair with a distant line. Edits inside an
      // existing display equation must update its rendered contents as well.
      let rescan = text.includes("$");
      tr.changes.iterChangedRanges((start, end) => {
        const before = tr.startState.doc;
        const left = before.lineAt(start).from, right = before.lineAt(end).to;
        if (before.sliceString(left, right).includes("$")) rescan = true;
        value.formulas.between(start, end, () => { rescan = true; });
      });
      return rescan ? indexFormulas(tr.state) : { ...value, formulas: mapped };
    }
    return {
      formulas: mapped.update({
        filterFrom: from, filterTo: to,
        filter: (start, end) => end <= from || start >= to,
        add: scan(text, from),
      }),
      hasDoubleDollar: false,
    };
  },
});

function outsideCode(state: EditorState): DecorationSet {
  const { formulas } = state.field(formulaIndex);
  if (!formulas.size) return formulas;
  const code: { from: number; to: number }[] = [];
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name === "InlineCode" || node.name === "FencedCode" || node.name === "CodeBlock") {
        code.push({ from: node.from, to: node.to });
        return false;
      }
    },
  });
  if (!code.length) return formulas;
  // RangeSet layers can be visited out of order, so binary-search code spans.
  return formulas.update({ filter: (from, to) => {
    let lo = 0, hi = code.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (code[mid].to <= from) lo = mid + 1;
      else hi = mid;
    }
    return lo === code.length || code[lo].from >= to;
  } });
}

export function mathField(): Extension {
  return [formulaIndex, previewDecorations(outsideCode, true)];
}
