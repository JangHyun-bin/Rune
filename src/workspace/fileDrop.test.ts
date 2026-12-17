import { describe, expect, it, vi } from "vitest";
import { hitPaneDropZone } from "./dropTargets";
import { createNativeFileOpenQueue, createTabDrag, handleNativeFileDrop } from "./fileDrop";

describe("native file open queue", () => {
  it("keeps drained startup paths ahead of a live open-file event", async () => {
    let releaseInitial!: () => void;
    const initialBlocked = new Promise<void>((resolve) => { releaseInitial = resolve; });
    const completed: string[] = [];
    const queue = createNativeFileOpenQueue(async (path) => {
      if (path.endsWith("initial.md")) await initialBlocked;
      completed.push(path);
      return true;
    });

    const live = queue.openLiveFile("C:/w/live.md");
    await Promise.resolve();
    expect(completed).toEqual([]);

    const drained = queue.drainLaunchFiles(["C:/w/initial.md", "C:/w/second.md"]);
    await Promise.resolve();
    expect(completed).toEqual([]);

    releaseInitial();
    await Promise.all([drained, live]);
    expect(completed).toEqual(["C:/w/initial.md", "C:/w/second.md", "C:/w/live.md"]);
  });

  it("continues after one native file open rejects", async () => {
    const started: string[] = [];
    const queue = createNativeFileOpenQueue(async (path) => {
      started.push(path);
      if (path.endsWith("broken.md")) throw new Error("read failed");
      return true;
    });

    await expect(queue.drainLaunchFiles(["C:/w/broken.md"])).rejects.toThrow("read failed");
    await expect(queue.openLiveFile("C:/w/later.md")).resolves.toBe(true);
    expect(started).toEqual(["C:/w/broken.md", "C:/w/later.md"]);
  });
});

describe("native file drop", () => {
  it("opens a Markdown file in the target tabbar pane", async () => {
    const openInPane = vi.fn(async () => true);

    await expect(handleNativeFileDrop({
      paths: ["C:/w/a.md"],
      target: { kind: "tabbar", paneId: "pane-1" },
      openInPane,
      splitInPane: vi.fn(),
    })).resolves.toBe(true);

    expect(openInPane).toHaveBeenCalledWith("pane-1", "C:/w/a.md");
  });

  it("opens a Markdown file in the target pane center", async () => {
    const openInPane = vi.fn(async () => true);

    await handleNativeFileDrop({
      paths: ["C:/w/a.markdown"],
      target: { kind: "pane-center", paneId: "pane-2" },
      openInPane,
      splitInPane: vi.fn(),
    });

    expect(openInPane).toHaveBeenCalledWith("pane-2", "C:/w/a.markdown");
  });

  it("splits a pane from an edge target", async () => {
    const splitInPane = vi.fn(async () => "pane-2");

    await expect(handleNativeFileDrop({
      paths: ["C:/w/a.md"],
      target: { kind: "pane-edge", paneId: "pane-1", direction: "row", side: "after" },
      openInPane: vi.fn(),
      splitInPane,
    })).resolves.toBe(true);

    expect(splitInPane).toHaveBeenCalledWith("pane-1", "C:/w/a.md", "row", "after");
  });

  it("ignores non-Markdown files and missing targets", async () => {
    const openInPane = vi.fn();
    const splitInPane = vi.fn();

    await expect(handleNativeFileDrop({
      paths: ["C:/w/a.txt"],
      target: { kind: "tabbar", paneId: "pane-1" },
      openInPane,
      splitInPane,
    })).resolves.toBe(false);
    await expect(handleNativeFileDrop({
      paths: ["C:/w/a.md"],
      target: { kind: "none", paneId: null },
      openInPane,
      splitInPane,
    })).resolves.toBe(false);

    expect(openInPane).not.toHaveBeenCalled();
    expect(splitInPane).not.toHaveBeenCalled();
  });
});

describe("internal tab drag", () => {
  const source = { paneId: "pane-1", tabId: "a", path: "/w/a.md", duplicate: false, startX: 20, startY: 10 };
  const mouseup = { clientX: 300, clientY: 300, ctrlKey: false, metaKey: false };

  function setup() {
    const preview = vi.fn();
    const hide = vi.fn();
    const drop = vi.fn(async () => true);
    const rect = { left: 0, top: 0, width: 800, height: 600 };
    const drag = createTabDrag({
      resolve: (point, last) => ({
        paneId: source.paneId,
        ...hitPaneDropZone(rect, point, { previous: last?.kind === "pane-edge" ? last : null }),
      }),
      preview, hide, drop,
    });
    return { drag, preview, hide, drop };
  }

  it("keeps the last edge preview through mouseup at the hysteresis boundary", async () => {
    const { drag, preview, hide, drop } = setup();
    drag.start(source);
    drag.move({ clientX: 240, clientY: 300 });
    drag.move(mouseup);
    const edge = { kind: "pane-edge", paneId: "pane-1", direction: "row", side: "before" };
    expect(preview).toHaveBeenLastCalledWith(edge);
    expect(await drag.end(mouseup)).toBe(true);
    expect(drop).toHaveBeenCalledWith(source, edge);
    expect(hide).toHaveBeenCalledOnce();
    expect(await drag.end(mouseup)).toBe(false);
  });

  it("accepts WebKit drags reporting zero buttons throughout but cancels a lost release", async () => {
    const { drag, drop } = setup();
    drag.start(source);
    drag.move({ clientX: 240, clientY: 300, buttons: 0 });
    expect(await drag.end(mouseup)).toBe(true);
    drag.start(source);
    drag.move({ clientX: 240, clientY: 300, buttons: 1 });
    drag.move({ clientX: 240, clientY: 300, buttons: 0 });
    expect(await drag.end(mouseup)).toBe(false);
    expect(drop).toHaveBeenCalledOnce();
  });

  it("uses the modifier at release and recomputes a changed pointer position", async () => {
    const { drag, drop } = setup();
    drag.start(source);
    drag.move({ clientX: 240, clientY: 300 });
    await drag.end({ ...mouseup, clientX: 780, metaKey: true });
    expect(drop).toHaveBeenCalledWith({ ...source, duplicate: true }, {
      kind: "pane-edge", paneId: source.paneId, direction: "row", side: "after",
    });
  });

  it("ignores clicks, untitled documents, canceled drags and its own center", async () => {
    const { drag, drop, preview } = setup();
    drag.start(source);
    drag.move({ clientX: 24, clientY: 10 });
    expect(await drag.end(mouseup)).toBe(false);
    drag.start({ ...source, path: null });
    drag.move(mouseup);
    expect(await drag.end(mouseup)).toBe(false);
    expect(preview).not.toHaveBeenCalled();
    drag.start(source);
    drag.move({ clientX: 240, clientY: 300 });
    drag.cancel();
    expect(await drag.end(mouseup)).toBe(false);
    drag.start(source);
    drag.move({ ...mouseup, clientX: 400 });
    expect(await drag.end({ ...mouseup, clientX: 400 })).toBe(false);
    expect(drop).not.toHaveBeenCalled();
  });
});
