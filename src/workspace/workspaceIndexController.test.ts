import { describe, expect, it, vi } from "vitest";
import { createWorkspaceIndexController } from "./workspaceIndexController";

const ok = <T>(data: T) => ({ status: "ok" as const, data });
const error = { status: "error", error: "unavailable" };
const links = (text: string, path = "/book/a.md") => ok([{
  path, href: "a.md", name: "a.md", relativePath: "a.md", title: text,
  headings: [{ text, line: 2, level: 1 }],
}]);

function fixture() {
  const state = { root: "/book", path: "/book/a.md" };
  const options = {
    folder: () => state.root, activePath: () => state.path,
    onIndexChanged: vi.fn(), onLinksChanged: vi.fn(), onError: vi.fn(),
    commands: {
      rebuildWorkspaceIndex: vi.fn().mockResolvedValue(ok({ documents: 1, bytes: 9 })),
      updateWorkspaceIndex: vi.fn().mockResolvedValue(ok({ documents: 1, bytes: 9 })),
      workspaceIndexLinkTargets: vi.fn().mockResolvedValue(links("Alpha")),
      workspaceIndexHeadings: vi.fn().mockResolvedValue(error),
      readFile: vi.fn().mockResolvedValue(ok("# Fallback")),
    },
  };
  return { ...options, state, index: createWorkspaceIndexController(options) };
}

describe("workspace index controller", () => {
  it("shares one consistent heading and link snapshot for sibling documents", async () => {
    const { commands, index, state } = fixture();
    await index.refresh(state.root, []);
    await index.refreshLinkTargets("/book/b.md");
    expect(index.headings()).toEqual([{ path: state.path, name: "a.md", text: "Alpha", line: 2, level: 1 }]);
    expect(index.linkTargetsFor("/book/b.md")).toEqual(links("Alpha").data);
    expect(commands.workspaceIndexHeadings).not.toHaveBeenCalled();
    expect(commands.workspaceIndexLinkTargets).toHaveBeenCalledTimes(1);
    await Promise.all([index.refreshLinkTargets("/book/sub/b.md"), index.refreshLinkTargets("/book/sub/c.md")]);
    expect(commands.workspaceIndexLinkTargets).toHaveBeenCalledTimes(2);
    commands.workspaceIndexLinkTargets.mockResolvedValue(links("Renamed"));
    await index.refresh(state.root, [], "committed");
    expect(index.headings()[0].text).toBe("Renamed");
    expect(index.linkTargetsFor("/book/sub/c.md")).toEqual([]);
    expect(commands.rebuildWorkspaceIndex).toHaveBeenCalledTimes(1);
  });

  it("discards late requests even when a folder is reopened under the same name", async () => {
    const { commands, index, state, onIndexChanged } = fixture();
    let finish!: (value: typeof error) => void;
    commands.updateWorkspaceIndex.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const stale = index.refresh(state.root, [], [state.path]);
    index.reset();
    await index.refresh(state.root, []);
    finish(error);
    await stale;
    expect(commands.rebuildWorkspaceIndex).toHaveBeenCalledTimes(1);
    expect(commands.readFile).not.toHaveBeenCalled();
    expect(onIndexChanged).toHaveBeenCalledOnce();
  });

  it("cannot repopulate a newer cache with relative links fetched before an edit", async () => {
    const { commands, index, state } = fixture();
    await index.refresh(state.root, []);
    let finish!: (result: ReturnType<typeof links>) => void;
    commands.workspaceIndexLinkTargets.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    state.path = "/book/sub/c.md";
    const stale = index.refreshLinkTargets(state.path);
    commands.workspaceIndexLinkTargets.mockResolvedValue(links("New"));
    await index.refresh(state.root, [], [state.path]);
    finish(links("Old"));
    await stale;
    expect(index.linkTargetsFor(state.path)[0].title).toBe("New");
    expect(index.headings()[0].text).toBe("New");
  });

  it("rebuilds after a failed patch and removes stale targets if both fail", async () => {
    const { commands, state, index, onError } = fixture();
    await index.refresh(state.root, []);
    commands.updateWorkspaceIndex.mockResolvedValue(error);
    commands.rebuildWorkspaceIndex.mockResolvedValue(error);
    await index.refresh(state.root, [{ name: "a.md", path: state.path }], [state.path]);
    expect(commands.rebuildWorkspaceIndex).toHaveBeenCalledTimes(2);
    expect(index.headings()[0].text).toBe("Fallback");
    expect(index.linkTargetsFor(state.path)).toEqual([]);
    expect(onError).toHaveBeenCalledWith("unavailable");
  });

  it("stops fallback reads after a workspace switch", async () => {
    const { commands, state, index, onError } = fixture();
    commands.rebuildWorkspaceIndex.mockResolvedValue(error);
    const files = Array.from({ length: 50 }, (_, i) => ({ name: i + ".md", path: "/book/" + i + ".md" }));
    commands.readFile.mockImplementationOnce(() => {
      state.root = "/other";
      return Promise.resolve(ok("# Old"));
    });
    await index.refresh(state.root, files);
    expect(index.headings()).toEqual([]);
    expect(commands.readFile.mock.calls.length).toBeLessThan(files.length);
    expect(onError).not.toHaveBeenCalled();
  });
});
