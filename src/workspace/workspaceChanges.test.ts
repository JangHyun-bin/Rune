import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceChangeQueue, needsTreeRescan, planWorkspaceChange, workspaceEntries, type WorkspaceChange } from "./workspaceChanges";

const { kinds } = workspaceEntries([
  { path: "/w/a.md", name: "a.md", isDir: false, children: [] },
  { path: "/w/part", name: "part", isDir: true, children: [] },
]);
function plan(entries: WorkspaceChange["entries"], rescan = false) {
  return planWorkspaceChange({ root: "/w", entries, rescan }, kinds, "/w/.rune-project.json", ["/w/part/refs.bib"]);
}

describe("workspace event reconciliation", () => {
  afterEach(() => vi.useRealTimers());

  it("skips a tree reload for atomic saves, temporary files and publication output", () => {
    expect(plan([
      { path: "/w/.rune-123", kind: "other" }, { path: "/w/a.md", kind: "markdown" },
      { path: "/w/out.html", kind: "other" },
    ])).toMatchObject({ treeChanged: false, citationsChanged: false, indexPaths: ["/w/a.md"] });
  });

  it("refreshes changed subtrees, resources and the hidden project manifest independently", () => {
    expect(plan([{ path: "/w/part", kind: "other" }])).toMatchObject({
      treeChanged: true, citationsChanged: true, indexPaths: ["/w/part"],
    });
    expect(plan([{ path: "/w/.rune-project.json", kind: "other" }])).toMatchObject({
      treeChanged: false, projectChanged: true, citationsChanged: true, indexPaths: [],
    });
    expect(plan([{ path: "/w/new.MARKDOWN", kind: "markdown" }]).treeChanged).toBe(true);
    expect(plan([{ path: "/w/a.md", kind: "other" }]).treeChanged).toBe(true);
    expect(plan([], true)).toMatchObject({
      treeChanged: true, projectChanged: true, citationsChanged: true, indexPaths: ["/w"], paths: ["/w"],
    });
  });

  it("rebuilds on a missing rename event or case-only move, but patches complete subtree moves", () => {
    const before = new Map([["/w/Part", "directory"], ["/w/Part/a.md", "markdown"]] as const);
    const after = new Map([["/w/Book", "directory"], ["/w/Book/a.md", "markdown"]] as const);
    expect(needsTreeRescan(before, after, ["/w/Book"])).toBe(true);
    expect(needsTreeRescan(before, after, ["/w/Part", "/w/Book"])).toBe(false);
    expect(needsTreeRescan(before, new Map([["/w/part", "directory"]]), ["/w/Part", "/w/part"])).toBe(true);
  });

  it("does not lose a change to the winning root or a watcher overflow", async () => {
    vi.useFakeTimers();
    const apply = vi.fn(async (_batch: WorkspaceChange) => {});
    let folder = "/w";
    const queue = createWorkspaceChangeQueue(() => folder, apply, vi.fn());
    queue.enqueue({ root: folder, entries: [{ path: "/w/a.md", kind: "other" }], rescan: false });
    const old = queue.flush();
    folder = "/b";
    queue.reset();
    queue.enqueue({ root: "/w", entries: [], rescan: true });
    queue.enqueue({ root: folder, entries: [{ path: "/bad/a.md", kind: "markdown" }], rescan: false });
    await old;
    await vi.advanceTimersByTimeAsync(300);
    expect(apply).not.toHaveBeenCalled();
    queue.enqueue({ root: folder, entries: [], rescan: true });
    await queue.flush();
    expect(apply).toHaveBeenCalledWith({ root: "/b", entries: [], rescan: true });
  });

  it("coalesces replace events, limits delay during bursts and serializes later work", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const busy = new Promise<void>((resolve) => { release = resolve; });
    const apply = vi.fn(async (_batch: WorkspaceChange) => busy);
    const queue = createWorkspaceChangeQueue(() => "/w", apply, vi.fn());
    for (let n = 0; n < 10; n++) {
      queue.enqueue({ root: "/w", entries: [{ path: "/w/a.md", kind: n === 9 ? "markdown" : "other" }], rescan: false });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(apply).toHaveBeenCalledWith({ root: "/w", entries: [{ path: "/w/a.md", kind: "markdown" }], rescan: false });
    queue.enqueue({ root: "/w", entries: [], rescan: true });
    const done = queue.flush();
    expect(apply).toHaveBeenCalledTimes(1);
    release();
    await done;
    expect(apply).toHaveBeenCalledTimes(2);
  });
});
