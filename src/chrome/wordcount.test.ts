import { describe, it, expect } from "vitest";
import { Text } from "@codemirror/state";
import { countDocumentWords, countWords } from "./wordcount";

describe("countWords", () => {
  it("empty string is 0", () => expect(countWords("")).toBe(0));
  it("whitespace only is 0", () => expect(countWords("   \n\t ")).toBe(0));
  it("counts space-separated words", () => expect(countWords("hello world")).toBe(2));
  it("collapses multiple spaces/newlines", () => expect(countWords("a   b\n\nc")).toBe(3));
  it("counts CJK runs as words too", () => expect(countWords("안녕 세계")).toBe(2));
  it("keeps counts exact across shared text nodes, joins, splits and Unicode spaces", () => {
    let doc = Text.of(Array.from({ length: 500 }, (_, i) => "  hello\t한글\u00a0" + i));
    const initial = doc;
    expect(countDocumentWords(doc)).toBe(1500);
    for (let i = 0; i < 120; i++) {
      const from = (i * 457) % doc.length;
      const inserted = ["", "a b", "\n", "단어\n\nmore", "　", "\uFEFF"][i % 6];
      doc = doc.replace(from, Math.min(doc.length, from + i % 19), Text.of(inserted.split("\n")));
      expect(countDocumentWords(doc)).toBe(doc.toString().trim().split(/\s+/).length);
    }
    expect(countDocumentWords(initial)).toBe(1500);
  });
});
