import type { Text } from "@codemirror/state";

/** 공백으로 구분된 단어 수. 빈 문자열과 공백뿐인 문자열은 0. */
export function countWords(text: string): number {
  const words = /\S+/g;
  let count = 0;
  while (words.test(text)) count++;
  return count;
}

// CodeMirror shares immutable subtrees across edits. Their boundaries are
// always line breaks, so each child's count can be reused independently.
const counts = new WeakMap<Text, number>();
export function countDocumentWords(doc: Text): number {
  const previous = counts.get(doc);
  if (previous !== undefined) return previous;
  const count = doc.children
    ? doc.children.reduce((sum, child) => sum + countDocumentWords(child), 0)
    : countWords(doc.toString());
  counts.set(doc, count);
  return count;
}
