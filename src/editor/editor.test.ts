import { describe, expect, it, vi } from "vitest";
import { undoDepth } from "@codemirror/commands";
import { editorFileSnapshot, editorFileText, editorState } from "./editor";

describe("editor state transfer", () => {
  it("captures the old revision before a later edit and serializes its CRLF text once", () => {
    const state = editorState("one\r\ntwo\r\n", vi.fn(), [], "source");
    const read = vi.spyOn(state.doc, "sliceString");
    const snapshot = editorFileSnapshot(state);
    expect(snapshot.length).toBe(10);
    expect(read).not.toHaveBeenCalled();
    const later = state.update({ changes: { from: 0, insert: "new " } }).state;
    read.mockClear();
    expect(snapshot.toString()).toBe("one\r\ntwo\r\n");
    expect(snapshot.toString()).toBe("one\r\ntwo\r\n");
    expect(read).toHaveBeenCalledTimes(1);
    expect(editorFileText(later)).toBe("new one\r\ntwo\r\n");
  });

  it.each(["\n", "\r\n", "\r"])("preserves %j line endings across editing and transfer", (eol) => {
    const state = editorState(`one${eol}two${eol}`, vi.fn(), [], "source");
    expect(state.doc.line(2).from).toBe(4);
    const edited = state.update({ changes: { from: 4, insert: "new\n" } }).state;
    const moved = editorState(edited, vi.fn(), [], "split");
    expect(editorFileText(moved)).toBe(["one", "new", "two", ""].join(eol));
  });

  it("preserves undo history, selection and text across pane and mode changes", () => {
    const state = editorState("abc", vi.fn(), [], "source");
    const edited = state.update({ changes: { from: 3, insert: "def" }, selection: { anchor: 2 } }).state;
    const moved = editorState(edited, vi.fn(), [], "split", () => "/w/a.md");
    const preview = editorState(moved, vi.fn(), [], "preview");
    expect(preview.doc.toString()).toBe("abcdef");
    expect(preview.selection.main.head).toBe(2);
    expect(undoDepth(preview)).toBe(1);
  });
});
