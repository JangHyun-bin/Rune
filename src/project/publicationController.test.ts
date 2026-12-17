import { beforeEach, describe, expect, it, vi } from "vitest";
import { activePublishingProfile, createProject, parseProject, serializeProject } from "./project";
import { createPublicationController } from "./publicationController";

const commands = vi.hoisted(() => ({
  workspaceIndexLinkTargets: vi.fn(),
  publishProjectHtml: vi.fn(),
  publishProjectExternal: vi.fn(),
  pandocAvailable: vi.fn(),
  readFile: vi.fn(),
  pathExists: vi.fn(),
  formatProjectCitations: vi.fn(),
}));
vi.mock("../ipc/bindings", () => ({ commands }));

const targets = { status: "ok", data: [] };
beforeEach(() => {
  vi.resetAllMocks();
  commands.workspaceIndexLinkTargets.mockResolvedValue(targets);
  commands.publishProjectHtml.mockResolvedValue({ status: "ok" });
});

function fixture() {
  const project = createProject("Book", ["a.md"]);
  const drafts = new Map<string, string | null>([["/book/a.md", "# Checked draft"]]);
  const showError = vi.fn();
  const controller = createPublicationController({
    folder: () => "/book", files: () => [{ path: "/book/a.md" }], drafts: () => drafts, showError,
  });
  return { project, drafts, showError, ...controller };
}

describe("publication controller", () => {
  it("protects bibliography and citation styles inside a previous HTML asset directory", async () => {
    const { project, preflightCurrentProject, publishProject } = fixture();
    project.bibliography = ["exports/Book.assets/refs.bib"];
    const profile = activePublishingProfile(project);
    profile.csl = "exports/Book.assets/custom.csl";
    project.publishing.profiles.push({ ...profile, id: "other", csl: "exports/Book.assets/other.csl" });
    commands.pathExists.mockResolvedValue({ status: "ok", data: true });
    commands.readFile.mockImplementation(async (path: string) => ({
      status: "ok", data: path.endsWith(".bib") ? "@book{Han, title={Text}}" : "<style/>",
    }));
    commands.formatProjectCitations.mockResolvedValue({ status: "ok", data: {
      citations: [], references: [], hangingIndent: false, notes: false,
    } });
    expect(await preflightCurrentProject(project, null, "/book")).toEqual([]);
    expect(await publishProject(project, profile)).toBe(true);
    expect(commands.publishProjectHtml.mock.calls[0][4]).toEqual([
      "/book/a.md", "/book/exports/Book.assets/refs.bib",
      "/book/exports/Book.assets/custom.csl", "/book/exports/Book.assets/other.csl",
    ]);
  });

  it("uses the inspected draft and profile exactly once across detached view messages", async () => {
    const { project, drafts, preflightCurrentProject, publishProject } = fixture();
    expect(await preflightCurrentProject(project, null, "/book")).toEqual([]);
    drafts.set("/book/a.md", "# Later draft");
    const detached = parseProject(serializeProject(project));
    const selection = { ...activePublishingProfile(detached), outputDirectory: "other" };
    expect(await publishProject(detached, selection)).toBe(true);
    expect(commands.publishProjectHtml).toHaveBeenCalledExactlyOnceWith(
      "/book", "/book/exports/Book.html", expect.stringContaining("Checked draft"), [], ["/book/a.md"], null,
    );
    expect(commands.publishProjectHtml.mock.calls[0][2]).not.toContain("Later draft");
    expect(await publishProject(detached, selection)).toBe(false);
    expect(commands.publishProjectHtml).toHaveBeenCalledTimes(1);
  });

  it("pins the source manifest even for a locally edited project and rejects detached stale roots", async () => {
    const { project, preflightCurrentProject, publishProject, showError } = fixture();
    await expect(preflightCurrentProject(project, null, "/elsewhere")).rejects.toThrow();
    const original = serializeProject(project);
    project.title = "Local";
    expect(await preflightCurrentProject(project, original, "/book")).toEqual([]);
    commands.publishProjectHtml.mockResolvedValue({ status: "error", error: "PROJECT_MANIFEST_CONFLICT" });
    expect(await publishProject(project, activePublishingProfile(project))).toBe(false);
    expect(commands.publishProjectHtml.mock.calls[0][5]).toBe(original);
    expect(showError).toHaveBeenCalledWith(expect.stringContaining("changed outside Rune"));
  });

  it("rejects changed settings and conflicting drafts", async () => {
    const { project, drafts, preflightCurrentProject, publishProject } = fixture();
    await preflightCurrentProject(project, null, "/book");
    const profile = activePublishingProfile(project);
    profile.outputDirectory = "other";
    expect(await publishProject(project, profile)).toBe(false);
    drafts.set("/book/a.md", null);
    expect(await preflightCurrentProject(project, null, "/book")).toMatchObject([{ kind: "conflictingDraft" }]);
    expect(await publishProject(project, profile)).toBe(false);
    expect(commands.publishProjectHtml).not.toHaveBeenCalled();
  });

  it("ignores late preflights without replacing a newer checked draft", async () => {
    const { project, drafts, preflightCurrentProject, publishProject } = fixture();
    let finish!: (value: typeof targets) => void;
    commands.workspaceIndexLinkTargets.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const stale = preflightCurrentProject(project, null, "/book");
    drafts.set("/book/a.md", "# Newer draft");
    await preflightCurrentProject(project, null, "/book");
    finish(targets);
    await expect(stale).rejects.toThrow(/changed/);
    expect(await publishProject(project, activePublishingProfile(project))).toBe(true);
    expect(commands.publishProjectHtml.mock.calls[0][2]).toContain("Newer draft");
  });

  it("does not write when the workspace changes during the converter check", async () => {
    const { project, preflightCurrentProject, publishProject, invalidate, showError } = fixture();
    const profile = activePublishingProfile(project);
    profile.format = "docx";
    commands.pandocAvailable.mockImplementation(async () => {
      invalidate();
      return { status: "ok", data: true };
    });
    await preflightCurrentProject(project, null, "/book");
    expect(await publishProject(project, profile)).toBe(false);
    expect(commands.pandocAvailable).toHaveBeenCalledOnce();
    expect(commands.publishProjectExternal).not.toHaveBeenCalled();
    expect(showError).toHaveBeenCalledWith(expect.stringContaining("changed during publication"));
  });

  it.each(["docx", "epub"] as const)("uses the inspected page settings only for Word (%s)", async (format) => {
    const { project, preflightCurrentProject, publishProject } = fixture();
    const profile = activePublishingProfile(project);
    profile.format = format;
    profile.pageSize = "Letter";
    profile.margins = { top: 15.5, right: 20, bottom: 16, left: 19 };
    commands.pandocAvailable.mockResolvedValue({ status: "ok", data: true });
    commands.publishProjectExternal.mockResolvedValue({ status: "ok" });
    await preflightCurrentProject(project, null, "/book");
    expect(await publishProject(project, { ...profile, pageSize: "A4" })).toBe(true);
    expect(commands.publishProjectExternal.mock.calls[0][6]).toEqual(
      format === "docx" ? { pageSize: "Letter", margins: profile.margins } : null,
    );
  });
});
