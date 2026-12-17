import { syntaxTree } from "@codemirror/language";
import { StateField, type EditorState, type Extension } from "@codemirror/state";
import { type DecorationSet, EditorView } from "@codemirror/view";
import { selectionInsideSource } from "./previewWidget";

interface PreviewDecorations {
  all: DecorationSet;
  visible: DecorationSet;
}

// Selection changes should only reveal the source under the new selection.
// A background Markdown parse can finish without an edit or a cursor move.
export function previewDecorations(build: (state: EditorState) => DecorationSet, atomic = false): Extension {
  function visible(state: EditorState, all: DecorationSet): PreviewDecorations {
    const ranges = state.selection.ranges;
    return {
      all,
      visible: all.update({
        filterFrom: ranges[0].from,
        filterTo: ranges[ranges.length - 1].to,
        filter: (from, to) => !selectionInsideSource(state, from, to),
      }),
    };
  }

  return StateField.define<PreviewDecorations>({
    create: (state) => visible(state, build(state)),
    update: (value, tr) => {
      if (tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState)) {
        return visible(tr.state, build(tr.state));
      }
      return tr.selection ? visible(tr.state, value.all) : value;
    },
    provide: (field) => [
      EditorView.decorations.from(field, (value) => value.visible),
      atomic ? EditorView.atomicRanges.of((view) => view.state.field(field).visible) : [],
    ],
  });
}
