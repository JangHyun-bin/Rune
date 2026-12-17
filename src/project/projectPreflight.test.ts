import { beforeEach, describe, expect, it, vi } from "vitest";
import { activePublishingProfile, createProject } from "./project";

const formatProjectCitations = vi.hoisted(() => vi.fn());
const readFile = vi.hoisted(() => vi.fn());
const pathExists = vi.hoisted(() => vi.fn());
const workspaceIndexLinkTargets = vi.hoisted(() => vi.fn());
vi.mock("../ipc/bindings", () => ({ commands: { formatProjectCitations, readFile, pathExists, workspaceIndexLinkTargets } }));

import { buildProjectPublication } from "./projectExport";
import { hasFatalProjectDiagnostics, inspectProject, preflightProject } from "./projectPreflight";

const files = [
  { path: "a.md", absolutePath: "C:\\book\\a.md" },
  { path: "locked.md", absolutePath: "C:\\book\\locked.md" },
  { path: "b.md", absolutePath: "C:\\book\\b.md" },
];

const targets = [
  { path: "C:\\book\\a.md", relativePath: "a.md", href: "a.md", name: "a.md", title: "A", headings: [{ text: "Shared", level: 1, line: 1 }] },
  { path: "C:\\book\\b.md", relativePath: "b.md", href: "b.md", name: "b.md", title: "B", headings: [{ text: "Shared", level: 1, line: 1 }] },
];

beforeEach(() => {
  readFile.mockReset();
  formatProjectCitations.mockReset();
  pathExists.mockReset();
  workspaceIndexLinkTargets.mockReset();
  pathExists.mockResolvedValue({ status: "ok", data: true });
  workspaceIndexLinkTargets.mockResolvedValue({ status: "ok", data: targets });
});

describe("project preflight", () => {
  it("validates Setext headings and nested links without counting YAML links or losing line numbers", async () => {
    const markdown = [
      "---", "title: '[ignored](ghost.md)'", "---", "",
      "Section one", "===", "[local](#section-one)", "[again](#section-one)",
      "[a link with", "![cover](cover.png)](missing.md)", "[last](#absent)",
    ].join("\r\n");
    readFile.mockResolvedValue({ status: "ok", data: markdown });
    const diagnostics = await preflightProject(createProject("Book", ["a.md"]), "C:\\book", files);
    expect(diagnostics.map(({ line, value }) => [line, value])).toEqual([[9, "missing.md"], [11, "#absent"]]);
  });

  it("uses a single workspace snapshot for nested links, with the inspected headings from each draft", async () => {
    const selected = [
      { path: "part/a.md", absolutePath: "/book/part/a.md" },
      { path: "appendix/notes.md", absolutePath: "/book/appendix/notes.md" },
    ];
    workspaceIndexLinkTargets.mockResolvedValue({
      status: "ok",
      data: selected.map(({ path, absolutePath }) => ({
        path: absolutePath, relativePath: path, href: path, name: path, title: path, headings: [],
      })),
    });
    const drafts = new Map([
      [selected[0].absolutePath, "# Opening\n[Next](../appendix/notes.md?print#new)\n[Same](#opening)"],
      [selected[1].absolutePath, "# New\n[Back](../part/a.md#opening)\n[Old](../part/a.md#stale)"],
    ]);
    const project = createProject("Book", selected.map((file) => file.path));
    const checked = await inspectProject(project, "/book", selected, drafts);
    expect(checked.diagnostics).toMatchObject([{ kind: "brokenLink", path: "appendix/notes.md", value: "../part/a.md#stale" }]);
    expect(workspaceIndexLinkTargets).toHaveBeenCalledExactlyOnceWith("/book", null);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("reports duplicate, missing, and unreadable project files as deterministic fatal diagnostics", async () => {
    readFile.mockImplementation(async (path: string) => path.endsWith("locked.md")
      ? { status: "error", error: "access denied" }
      : { status: "ok", data: "# A" });
    const project = createProject("Book", ["a.md", "missing.md", "locked.md", "a.md"]);

    const diagnostics = await preflightProject(project, "C:\\book", files);

    expect(diagnostics).toEqual([
      { severity: "error", kind: "duplicateFile", path: "a.md", line: null, value: "a.md" },
      { severity: "error", kind: "missingFile", path: "missing.md", line: null, value: "missing.md" },
      { severity: "error", kind: "unreadableFile", path: "locked.md", line: null, value: "locked.md" },
    ]);
    expect(hasFatalProjectDiagnostics(diagnostics)).toBe(true);
  });

  it("namespaces IDs across documents while reporting broken links and unresolved relative images", async () => {
    const markdown = new Map([
      ["C:\\book\\a.md", "# Shared\n![local](assets/missing.png)\n[missing](gone.md)\n[ref broken][lost]\n\n[lost]: absent.markdown\n[^note]: one"],
      ["C:\\book\\b.md", "# Shared\n![remote](https://example.com/cover.png)\n![ref][cover]\n\n[cover]: assets/also-missing.png\n[^note]: two"],
    ]);
    readFile.mockImplementation(async (path: string) => ({ status: "ok", data: markdown.get(path) }));
    pathExists.mockResolvedValue({ status: "ok", data: false });
    const project = createProject("Book", ["a.md", "b.md"]);

    const diagnostics = await preflightProject(project, "C:\\book", files);

    expect(diagnostics).toEqual([
      { severity: "warning", kind: "unresolvedImage", path: "a.md", line: 2, value: "assets/missing.png" },
      { severity: "warning", kind: "brokenLink", path: "a.md", line: 3, value: "gone.md" },
      { severity: "warning", kind: "brokenLink", path: "a.md", line: 4, value: "absent.markdown" },
      { severity: "warning", kind: "unresolvedImage", path: "b.md", line: 3, value: "assets/also-missing.png" },
    ]);
    expect(hasFatalProjectDiagnostics(diagnostics)).toBe(false);
  });

  it("reports missing local linked assets on Windows and POSIX paths", async () => {
    const fixtures = [
      { root: "C:\\book", file: { path: "a.md", absolutePath: "C:\\book\\a.md" }, target: targets[0] },
      { root: "/book", file: { path: "a.md", absolutePath: "/book/a.md" }, target: { ...targets[0], path: "/book/a.md" } },
    ];
    readFile.mockResolvedValue({ status: "ok", data: "[Guide](assets/missing.pdf?download=1#page=2)" });
    pathExists.mockResolvedValue({ status: "ok", data: false });

    for (const fixture of fixtures) {
      workspaceIndexLinkTargets.mockResolvedValue({ status: "ok", data: [fixture.target] });

      await expect(preflightProject(createProject("Book", ["a.md"]), fixture.root, [fixture.file])).resolves.toEqual([
        { severity: "warning", kind: "unresolvedResource", path: "a.md", line: 1, value: "assets/missing.pdf?download=1#page=2" },
      ]);
    }
  });

  it("uses the first duplicate normalized reference definition", async () => {
    readFile.mockResolvedValue({ status: "ok", data: "[Guide][manual]\n\n[manual]: assets/missing.pdf\n[MANUAL]: assets/present.pdf" });
    pathExists.mockImplementation(async (path: string) => ({ status: "ok", data: !path.endsWith("missing.pdf") }));

    await expect(preflightProject(createProject("Book", ["a.md"]), "C:\\book", files)).resolves.toEqual([
      { severity: "warning", kind: "unresolvedResource", path: "a.md", line: 1, value: "assets/missing.pdf" },
    ]);
  });

  it("resolves query-suffixed Markdown destinations before checking resources", async () => {
    readFile.mockImplementation(async (path: string) => ({ status: "ok", data: path.endsWith("a.md") ? "[Chapter](b.md?download=1)" : "# Chapter" }));

    await expect(preflightProject(createProject("Book", ["a.md", "b.md"]), "C:\\book", files)).resolves.toEqual([]);
    expect(pathExists).not.toHaveBeenCalled();
  });

  it("reports invalid headings in percent-encoded Markdown destinations", async () => {
    readFile.mockImplementation(async (path: string) => ({ status: "ok", data: path.endsWith("a.md") ? "[Missing](b%2Emd#missing)" : "# Present" }));

    await expect(preflightProject(createProject("Book", ["a.md", "b.md"]), "C:\\book", files)).resolves.toEqual([
      { severity: "warning", kind: "brokenLink", path: "a.md", line: 1, value: "b%2Emd#missing" },
    ]);
    expect(pathExists).not.toHaveBeenCalled();
  });

  it("reports duplicate heading and footnote IDs within one document", async () => {
    readFile.mockResolvedValue({ status: "ok", data: "# Same\n# Same\n[^note]: One\n[^note]: Two" });

    const diagnostics = await preflightProject(createProject("Book", ["a.md"]), "C:\\book", files);

    expect(diagnostics).toEqual([
      { severity: "warning", kind: "duplicateHeadingId", path: "a.md", line: 1, value: "same" },
      { severity: "warning", kind: "duplicateHeadingId", path: "a.md", line: 2, value: "same" },
      { severity: "warning", kind: "duplicateFootnoteId", path: "a.md", line: 3, value: "note" },
      { severity: "warning", kind: "duplicateFootnoteId", path: "a.md", line: 4, value: "note" },
    ]);
  });

  it("counts only definitions that the publisher uses, retaining source line numbers", async () => {
    readFile.mockResolvedValue({ status: "ok", data: [
      "---", "[^note]: hidden", "---", "~~~", "[^note]: sample", "~~~",
      "[^note]: First", "[^note]: Second",
    ].join("\r\n") });
    const diagnostics = await preflightProject(createProject("Book", ["a.md"]), "C:\\book", files);
    expect(diagnostics.map(({ kind, line }) => [kind, line])).toEqual([
      ["duplicateFootnoteId", 7], ["duplicateFootnoteId", 8],
    ]);
  });

  it("reports links to workspace documents excluded from the project", async () => {
    readFile.mockResolvedValue({ status: "ok", data: "[Excluded](b.md)" });

    const diagnostics = await preflightProject(createProject("Book", ["a.md"]), "C:\\book", files);

    expect(diagnostics).toEqual([
      { severity: "warning", kind: "brokenLink", path: "a.md", line: 1, value: "b.md" },
    ]);
  });

  it("treats an unavailable Workspace Index as fatal instead of silently skipping link validation", async () => {
    readFile.mockResolvedValue({ status: "ok", data: "[target](other.md)\n![cover](missing.png)" });
    pathExists.mockResolvedValue({ status: "ok", data: false });
    workspaceIndexLinkTargets.mockResolvedValue({ status: "error", error: "index unavailable" });

    const diagnostics = await preflightProject(createProject("Book", ["a.md"]), "C:\\book", files);

    expect(diagnostics).toEqual([
      { severity: "error", kind: "indexUnavailable", path: "a.md", line: null, value: "a.md" },
      { severity: "warning", kind: "unresolvedImage", path: "a.md", line: 2, value: "missing.png" },
    ]);
  });

  it("uses the selected document contents for heading links even when the index snapshot is stale", async () => {
    readFile.mockImplementation(async (path: string) => ({
      status: "ok",
      data: path.endsWith("a.md") ? "[Fresh](b.md#fresh)" : "# Fresh",
    }));
    workspaceIndexLinkTargets.mockResolvedValue({
      status: "ok",
      data: targets.map((target) => ({ ...target, headings: [] })),
    });

    const diagnostics = await preflightProject(createProject("Book", ["a.md", "b.md"]), "C:\\book", files);

    expect(diagnostics).toEqual([]);
  });

  it("accepts an existing percent-encoded relative image after stripping query and fragment", async () => {
    readFile.mockResolvedValue({ status: "ok", data: "![Cover](assets/My%20Cover.png?raw=1#preview)" });

    const diagnostics = await preflightProject(createProject("Book", ["a.md"]), "C:\\book", files);

    expect(diagnostics).toEqual([]);
    expect(pathExists).toHaveBeenCalledWith("C:\\book\\assets\\My Cover.png");
  });

  it("does not publish relative images that escape the workspace root", async () => {
    readFile.mockResolvedValue({ status: "ok", data: "![Secret](../secret.png)" });

    const diagnostics = await preflightProject(createProject("Book", ["a.md"]), "C:\\book", files);

    expect(diagnostics).toEqual([
      { severity: "warning", kind: "unresolvedImage", path: "a.md", line: 1, value: "../secret.png" },
    ]);
    expect(pathExists).not.toHaveBeenCalled();
  });

  it("treats missing bibliography and CSL resources as fatal", async () => {
    const project = createProject("Book", ["a.md"]);
    project.bibliography = ["references/missing.bib"];
    activePublishingProfile(project).csl = "styles/missing.csl";
    readFile.mockResolvedValue({ status: "ok", data: "Text [@gone]." });
    pathExists.mockImplementation(async (path: string) => ({
      status: "ok",
      data: path.endsWith("a.md"),
    }));

    const diagnostics = await preflightProject(project, "C:\\book", files);

    expect(diagnostics).toEqual([
      { severity: "warning", kind: "missingCitation", path: "a.md", line: 1, value: "gone" },
      { severity: "error", kind: "missingBibliography", path: "references/missing.bib", line: null, value: "references/missing.bib" },
      { severity: "error", kind: "missingCsl", path: "styles/missing.csl", line: null, value: "styles/missing.csl" },
    ]);
    expect(hasFatalProjectDiagnostics(diagnostics)).toBe(true);
  });

  it("reports unreadable resources, duplicate keys, and document citations absent from the library", async () => {
    const project = createProject("Book", ["a.md", "b.md"]);
    project.bibliography = ["one.bib", "two.bib", "locked.bib"];
    activePublishingProfile(project).csl = "style.csl";
    readFile.mockImplementation(async (path: string) => {
      if (path.endsWith("a.md")) return { status: "ok", data: "Known [@same]. Missing [@gone]." };
      if (path.endsWith("b.md")) return { status: "ok", data: "Again [@same]." };
      if (path.endsWith("one.bib")) return { status: "ok", data: "@book{same, title={First}, year={2024}}" };
      if (path.endsWith("two.bib")) return { status: "ok", data: "@article{Same, title={Second}}" };
      if (path.endsWith("locked.bib")) return { status: "error", error: "denied" };
      if (path.endsWith("style.csl")) return { status: "error", error: "denied" };
      return { status: "error", error: "unexpected" };
    });

    const diagnostics = await preflightProject(project, "C:\\book", files);

    expect(diagnostics).toEqual([
      { severity: "warning", kind: "missingCitation", path: "a.md", line: 1, value: "gone" },
      { severity: "error", kind: "unreadableBibliography", path: "locked.bib", line: null, value: "locked.bib" },
      { severity: "error", kind: "unreadableCsl", path: "style.csl", line: null, value: "style.csl" },
      { severity: "error", kind: "duplicateCitationKey", path: "two.bib", line: null, value: "Same" },
    ]);
  });

  it("uses a single snapshot of unsaved documents, resources and project-wide citation order", async () => {
    const project = createProject("Book", ["b.md", "a.md"]);
    project.bibliography = ["refs.bib"];
    Object.assign(activePublishingProfile(project), { csl: "custom.csl", citationLocale: "fr-FR" });
    const bib = "@book{Han, title={Title}, year={2025}}";
    readFile.mockImplementation(async (path: string) => ({
      status: "ok", data: path.endsWith("refs.bib") ? bib : path.endsWith(".csl") ? "<style/>" : "old",
    }));
    const drafts = new Map([
      ["c:/book/b.md", "# Current\r\n[see @han, pp. 2–4]"],
      ["c:/book/a.md", "Second [@Han]. Literal [!rune-cite-1]."],
    ]);
    formatProjectCitations.mockResolvedValue({ status: "ok", data: {
      citations: ["(1 et 2–4)", "(ibid.)"],
      references: [{ key: "Han", html: "<i>Title</i>" }],
      hangingIndent: true, notes: false,
    } });
    const checked = await inspectProject(project, "C:\\book", files, drafts);
    drafts.set("c:/book/b.md", "after");
    expect(checked.diagnostics).toEqual([]);
    expect(formatProjectCitations).toHaveBeenCalledWith("<style/>", "fr-FR", [bib], [
      [{ key: "Han", page: "2–4", suppressAuthor: false }], [{ key: "Han", suppressAuthor: false }],
    ]);
    const { html } = await buildProjectPublication(project, checked.documents, {
      citationLibrary: checked.library, styledCitations: checked.styledCitations,
    });
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(html).toContain("Current");
    expect(html).toContain('see <a href="#rune-reference-Han">(1 et 2–4)</a>');
    expect(html).toContain('Second <a href="#rune-reference-Han">(ibid.)</a>');
    expect(html).toContain("Literal [!rune-cite-1]");
    expect(html).toContain('id="rune-reference-Han"><i>Title</i>');
    expect(html).not.toContain("@han");
  });

  it("keeps an empty draft and blocks conflicting versions instead of falling back to disk", async () => {
    const project = createProject("Book", ["a.md", "b.md"]);
    const checked = await inspectProject(project, "C:\\book", files,
      new Map([["c:/book/a.md", ""], ["c:/book/b.md", null]]));
    expect(checked.documents.map(({ markdown }) => markdown)).toEqual([""]);
    expect(checked.diagnostics).toEqual([
      { severity: "error", kind: "conflictingDraft", path: "b.md", line: null, value: "b.md" },
    ]);
    expect(readFile).not.toHaveBeenCalled();
  });

  it("requires successful formatting for a configured locale even without a custom style", async () => {
    const project = createProject("Book", ["a.md"]);
    activePublishingProfile(project).citationLocale = "zz-ZZ";
    readFile.mockResolvedValue({ status: "ok", data: "Text" });
    formatProjectCitations.mockResolvedValue({ status: "error", error: "Unknown locale" });
    const checked = await inspectProject(project, "C:\\book", files);
    expect(formatProjectCitations).toHaveBeenCalledWith(null, "zz-ZZ", [], []);
    expect(checked.diagnostics).toMatchObject([{ severity: "error", kind: "citationFormatting", value: "Unknown locale" }]);
    await expect(buildProjectPublication(project, checked.documents)).rejects.toThrow("Citation style");
  });
});
