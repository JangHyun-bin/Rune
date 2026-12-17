import "../theme/fonts";
import { EditorState, Facet, StateEffect, type Extension } from "@codemirror/state";
import { EditorView, keymap, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { editorTheme } from "../theme/editorTheme";
import { livePreview } from "./livePreview";
import { codeHighlightStyle } from "./highlightStyle";
import { blockWidgets } from "./blockWidgets";
import { horizontalRuleSpec } from "./horizontalRule";
import { mermaidSpec } from "./mermaid";
import { tableSpec } from "./table";
import { mathField } from "./math";
import { getDocPath as defaultGetDocPath } from "./docContext";
import { imagePasteFor, type ImagePasteContext } from "./paste";
import { imagePreview } from "./image";
import { markdownShortcutKeymap } from "./markdownCommands";

export type EditorMode = "preview" | "source" | "split";
export type EditorDocPathProvider = ImagePasteContext["getDocPath"];

// CodeMirror의 위치는 LF 기준. 저장할 문자열에만 원고의 줄바꿈을 적용.
const lineEnding = Facet.define<string, string>({ combine: (values) => values[0] ?? "\n" });

// Capture the immutable Text, never a live view or the undo history. A tab
// can decide most dirty transitions from the on-disk length alone.
export interface EditorText {
  readonly length: number;
  toString(): string;
}

export function editorFileSnapshot(state: EditorState): EditorText {
  const doc = state.doc;
  const separator = state.facet(lineEnding);
  let value: string | undefined;
  return {
    length: doc.length + (doc.lines - 1) * (separator.length - 1),
    toString: () => value ??= doc.sliceString(0, undefined, separator),
  };
}

export function editorFileText(state: EditorState): string {
  return editorFileSnapshot(state).toString();
}

function modeExtensions(mode: EditorMode, getDocPath: EditorDocPathProvider): Extension[] {
  if (mode === "source" || mode === "split") return [];
  return [
    livePreview,
    blockWidgets([horizontalRuleSpec, mermaidSpec, tableSpec]),
    mathField(),
    imagePreview({ getDocPath }),
  ];
}

/** 탭별 EditorState를 만든다. 내용이 바뀌면 onChange(text)를 호출한다. extraExtensions로 추가 확장 주입 가능. */
export function editorState(
  doc: string | EditorState,
  onChange: (text: EditorText) => void,
  extraExtensions: Extension[] = [],
  mode: EditorMode = "preview",
  getDocPath: EditorDocPathProvider = defaultGetDocPath,
): EditorState {
  const imagePasteExtension = imagePasteFor({ getDocPath });
  const separator = typeof doc === "string" ? doc.match(/\r\n?|\n/)?.[0] ?? "\n" : doc.facet(lineEnding);
  const extensions: Extension[] = [
    lineEnding.of(separator),
    history(),
    drawSelection(),
    markdownShortcutKeymap(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    markdown({ base: markdownLanguage, codeLanguages: languages }),
    editorTheme(),
    EditorView.lineWrapping,
    syntaxHighlighting(codeHighlightStyle),
    ...modeExtensions(mode, getDocPath),
    imagePasteExtension,
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange(editorFileSnapshot(u.state));
    }),
    ...extraExtensions,
  ];
  // pane·mode가 바뀌어도 기존 selection과 history를 유지하고 listener만 새 pane에 연결.
  return typeof doc === "string"
    ? EditorState.create({ doc, extensions })
    : doc.update({ effects: StateEffect.reconfigure.of(extensions) }).state;
}

/** EditorState를 parent에 마운트한 EditorView를 만든다. */
export function createEditorView(parent: HTMLElement, state: EditorState): EditorView {
  return new EditorView({ state, parent });
}

/** 마운트하고, 내용이 바뀔 때마다 onChange(text)를 호출한다. extraExtensions로 추가 확장 주입 가능. */
export function createEditor(
  parent: HTMLElement,
  doc: string,
  onChange: (text: string) => void,
  extraExtensions: Extension[] = [],
  mode: EditorMode = "preview",
  getDocPath: EditorDocPathProvider = defaultGetDocPath,
): EditorView {
  return createEditorView(parent, editorState(doc, (text) => onChange(text.toString()), extraExtensions, mode, getDocPath));
}

/** 에디터 전체 내용을 text로 교체(파일 열기 시). */
export function setEditorText(view: EditorView, text: string): void {
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}
