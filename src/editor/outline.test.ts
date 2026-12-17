import { describe, expect, it } from "vitest";
import { Text } from "@codemirror/state";
import { buildOutlineTree, documentHeadings, filterOutlineTree, headingLineAt, parseHeadings } from "./outline";
import fixture from "../../fixtures/markdown/headings.json";
import { mdRender } from "../export/render";

describe("parseHeadings", () => {
  it("reuses an immutable outline and selects the nearest preceding heading", () => {
    const doc = Text.of(["", "# One", "", "## Two", "", "end"]);
    const headings = documentHeadings(doc);
    expect(documentHeadings(doc)).toBe(headings);
    expect([1, 2, 3, 4, 5, 6].map((n) => headingLineAt(headings, n))).toEqual([-1, 2, 2, 4, 4, 4]);
    const edited = doc.replace(0, 0, Text.of(["# New", ""]));
    expect(documentHeadings(edited).map(({ line }) => line)).toEqual([1, 3, 5]);
    expect(headingLineAt([], 1)).toBe(-1);
  });

  it("agrees with publication and the workspace index on source headings and lines", () => {
    for (const markdown of [fixture.markdown, fixture.markdown.replace(/\n/g, "\r\n")]) {
      const rendered: { text: string; level: number }[] = [];
      mdRender(markdown, { idPrefix: "chapter-", onHeading: ({ text, level }) => rendered.push({ text, level }) });
      expect(rendered).toEqual(fixture.expected.map(({ text, level }) => ({ text, level })));
      expect(parseHeadings(markdown)).toEqual(fixture.expected);
    }
  });

  it("parses ATX headings with levels and line numbers", () => {
    expect(parseHeadings("# One\ntext\n### Three ###")).toEqual([
      { level: 1, line: 1, text: "One" },
      { level: 3, line: 3, text: "Three" },
    ]);
  });

  it("ignores headings inside fenced code blocks", () => {
    expect(parseHeadings("```md\n# Nope\n```\n## Yes")).toEqual([
      { level: 2, line: 4, text: "Yes" },
    ]);
  });
});

describe("buildOutlineTree", () => {
  it("nests headings under the nearest preceding lower-level heading", () => {
    expect(buildOutlineTree([
      { level: 1, line: 1, text: "One" },
      { level: 3, line: 2, text: "Deep" },
      { level: 2, line: 3, text: "Two" },
      { level: 1, line: 4, text: "Next" },
    ])).toEqual([
      {
        level: 1,
        line: 1,
        text: "One",
        children: [
          { level: 3, line: 2, text: "Deep", children: [] },
          { level: 2, line: 3, text: "Two", children: [] },
        ],
      },
      { level: 1, line: 4, text: "Next", children: [] },
    ]);
  });
});

describe("filterOutlineTree", () => {
  it("keeps matching headings and their ancestor path", () => {
    const tree = buildOutlineTree([
      { level: 1, line: 1, text: "Chapter" },
      { level: 2, line: 2, text: "Background" },
      { level: 3, line: 3, text: "Network Model" },
      { level: 2, line: 4, text: "Results" },
    ]);

    expect(filterOutlineTree(tree, "network")).toEqual([
      {
        level: 1,
        line: 1,
        text: "Chapter",
        children: [{
          level: 2,
          line: 2,
          text: "Background",
          children: [{ level: 3, line: 3, text: "Network Model", children: [] }],
        }],
      },
    ]);
  });
});
