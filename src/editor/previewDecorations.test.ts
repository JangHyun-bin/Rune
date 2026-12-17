import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import { mathField } from "./math";
import { blockWidgets } from "./blockWidgets";
import { imagePreview } from "./image";

function make(doc: string, extra: Extension = mathField()): EditorState {
  return EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), extra] });
}

function widgets(state: EditorState): string[] {
  const result: string[] = [];
  for (const set of state.facet(EditorView.decorations)) {
    if (typeof set === "function") continue;
    set.between(0, state.doc.length, (from, to, deco) => {
      if (deco.spec.widget) result.push(state.doc.sliceString(from, to));
    });
  }
  return result;
}

describe("incremental preview decorations", () => {
  it("moves the selection without rescanning unchanged blocks", () => {
    const match = vi.fn((_state, name) => name === "FencedCode");
    const state = make(["text", "", "```", "one", "```", "", "tail"].join("\n"),
      blockWidgets([{ match, key: (s) => s, render: () => document.createElement("div") }]));
    expect(widgets(state)).toHaveLength(1);
    match.mockClear();
    const editing = state.update({ selection: { anchor: 11 } }).state;
    expect(widgets(editing)).toEqual([]);
    expect(widgets(editing.update({ selection: { anchor: 1 } }).state)).toEqual(widgets(state));
    expect(match).not.toHaveBeenCalled();
  });

  it("keeps the source exposed under a cursor or overlapping selection only", () => {
    const state = make("$a$ ![x](https://example.org/x.png) $b$", [mathField(), imagePreview()]);
    expect(widgets(state)).toHaveLength(3);
    expect(widgets(state.update({ selection: { anchor: 1 } }).state)).toHaveLength(2);
    expect(widgets(state.update({ selection: { anchor: 10 } }).state)).toEqual(["$a$", "$b$"]);
    expect(widgets(state.update({ selection: { anchor: 3 } }).state)).toHaveLength(3);
    expect(widgets(state.update({ selection: { anchor: 2, head: state.doc.length } }).state)).toEqual([]);
  });

  it("does not serialize untouched lines on a local edit", () => {
    const initial = make("# A\n\n" + "paragraph $a$.\n".repeat(2_000));
    const stringify = vi.spyOn(Object.getPrototypeOf(initial.doc), "toString");
    try {
      const edited = initial.update({ changes: { from: 3, insert: "한글" } }).state;
      expect(widgets(edited)).toHaveLength(2_000);
      expect(stringify).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
    }
  });

  it("matches a fresh parse through delimiter edits, line joins, code and disjoint changes", () => {
    let state = make("top\n$x$\n\n$$\nmiddle\n$$\n\n`$code$`\n$end$");
    for (const [before, after] of [
      ["top", "new line\n"], ["middle", "value"], ["$x$", "$12$"], ["12", "1+x"],
      ["$$\nvalue\n$$", "$inline$"], ["`$code$`", "$open$"], ["$end$", "end$"],
      ["$inline$", "$$a\nb$$"], ["$open$", "~~~\n$code$\n~~~"], ["$$a\nb$$", ""],
    ]) {
      const from = state.doc.toString().indexOf(before);
      expect(from).toBeGreaterThanOrEqual(0);
      state = state.update({ changes: { from, to: from + before.length, insert: after } }).state;
      expect(widgets(state)).toEqual(widgets(make(state.doc.toString())));
    }
    state = state.update({
      changes: [{ from: 0, insert: "$start$\n" }, { from: state.doc.length, insert: "$tail$" }],
      selection: EditorSelection.cursor(0),
    }).state;
    expect(widgets(state)).toEqual(widgets(make(state.doc.toString())));
  });

  it("agrees with rebuilding the preview after mixed insertions and deletions", () => {
    const tokens = ["", "$", "$$", "abc", "\n", "\n\n", " ", "\u0060", "1", "$x$", "값"];
    let seed = 1234;
    function random(limit: number): number {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    }
    let state = make("plain\n$a$ and $b$\n\n\u0060$code$\u0060\n");
    for (let step = 0; step < 240; step++) {
      const from = random(state.doc.length + 1);
      const to = Math.min(state.doc.length, from + random(4));
      const insert = tokens[random(tokens.length)];
      state = state.update({ changes: { from, to, insert }, selection: { anchor: 0 } }).state;
      expect(widgets(state), `edit ${step}`).toEqual(widgets(make(state.doc.toString())));
    }
  });
});
