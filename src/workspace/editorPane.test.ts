import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEditorPane, type EditorPaneOptions } from "./editorPane";
import { createPaneWorkspace } from "./paneWorkspace";
import { createSessionLifecycle } from "./sessionLifecycle";

type Listener = (event: Event) => void;

class TestElement {
  className = "";
  children: TestElement[] = [];
  dataset: Record<string, string> = {};
  draggable = false;
  parentElement: TestElement | null = null;
  style: Record<string, string> = {};
  tagName: string;
  private attributes = new Map<string, string>();
  private listeners = new Map<string, Listener[]>();
  private text = "";

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join("");
  }

  set textContent(value: string | null) {
    this.text = value ?? "";
    this.children = [];
  }

  appendChild(child: TestElement): TestElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...children: TestElement[]): void {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    for (const child of children) this.appendChild(child);
  }

  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    this.parentElement = null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? [];
    this.listeners.set(type, listeners.filter((candidate) => candidate !== listener));
  }

  dispatchEvent(event: Event): boolean {
    Object.defineProperty(event, "target", { value: this, configurable: true });
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
    return true;
  }

  closest(selector: string): TestElement | null {
    let node: TestElement | null = this;
    while (node) {
      if (node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }

  querySelector(selector: string): TestElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): TestElement[] {
    const found: TestElement[] = [];
    const walk = (node: TestElement) => {
      if (node.matches(selector)) found.push(node);
      for (const child of node.children) walk(child);
    };
    walk(this);
    return found;
  }

  getBoundingClientRect(): Pick<DOMRect, "left" | "width"> {
    return { left: 0, width: 400 };
  }

  setPointerCapture(): void {}

  releasePointerCapture(): void {}

  private matches(selector: string): boolean {
    if (selector.startsWith(".")) {
      return this.className.split(/\s+/).includes(selector.slice(1));
    }
    return this.tagName === selector.toLowerCase();
  }
}

interface FakeDoc {
  readonly length: number;
  toString(): string;
}

interface FakeState {
  doc: FakeDoc;
  mode: string;
  onChange: (text: string) => void;
  getDocPath: () => string | null;
}

class FakeEditorView {
  dom: TestElement;
  scrollDOM: TestElement;
  state: FakeState;
  destroyed = false;

  constructor(parent: TestElement, state: FakeState) {
    this.state = state;
    this.dom = document.createElement("div") as unknown as TestElement;
    this.dom.className = "cm-editor";
    this.scrollDOM = document.createElement("div") as unknown as TestElement;
    parent.appendChild(this.dom);
  }

  focus = vi.fn();

  setState(state: FakeState): void {
    this.state = state;
  }

  dispatch(spec: { changes?: { from: number; to: number; insert: string } }): void {
    const current = this.state.doc.toString();
    const changes = spec.changes;
    if (!changes) return;
    const next = current.slice(0, changes.from) + changes.insert + current.slice(changes.to);
    this.state = createFakeState(next, this.state.onChange, this.state.mode, this.state.getDocPath);
    this.state.onChange(next);
  }

  destroy(): void {
    this.destroyed = true;
    this.dom.remove();
  }
}

function createFakeState(
  text: string,
  onChange: (text: string) => void,
  mode: string,
  getDocPath: () => string | null,
): FakeState {
  return {
    doc: {
      get length() {
        return text.length;
      },
      toString() {
        return text;
      },
    },
    mode,
    onChange,
    getDocPath,
  };
}

vi.mock("../editor/editor", () => ({
  editorState: (
    doc: string | FakeState,
    onChange: (text: string) => void,
    _extraExtensions: unknown[],
    mode: string,
    getDocPath: () => string | null,
  ) => createFakeState(typeof doc === "string" ? doc : doc.doc.toString(), onChange, mode, getDocPath),
  createEditorView: (parent: TestElement, state: FakeState) => new FakeEditorView(parent, state),
}));

function createTestDocument() {
  return {
    createElement: (tagName: string) => new TestElement(tagName),
  };
}

function dispatch(element: HTMLElement, type: string): void {
  element.dispatchEvent(new Event(type));
}

function clickTab(host: HTMLElement, index: number): void {
  const tab = Array.from(host.querySelectorAll(".tab"))[index];
  if (!tab) throw new Error(`Missing tab at index ${index}`);
  dispatch(tab as HTMLElement, "click");
}

function clickTabClose(host: HTMLElement, index: number): void {
  const close = Array.from(host.querySelectorAll(".close"))[index];
  if (!close) throw new Error(`Missing close button at index ${index}`);
  dispatch(close as HTMLElement, "click");
}

function editActiveText(pane: ReturnType<typeof createEditorPane>, text: string): void {
  pane.view.dispatch({
    changes: { from: 0, to: pane.view.state.doc.length, insert: text },
  });
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flushPromises(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

describe("editor pane", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("document", createTestDocument());
    vi.stubGlobal("window", {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      requestAnimationFrame: (fn: () => void) => globalThis.setTimeout(fn, 0),
      confirm: vi.fn(() => false),
    });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function memoryWorkspace() {
    const disk = new Map([["/w/a.md", "A"], ["/w/b.md", "B"]]);
    const readFile = vi.fn(async (path: string) => disk.has(path)
      ? { status: "ok" as const, data: disk.get(path)! }
      : { status: "error" as const, error: "missing" });
    const write = vi.fn<EditorPaneOptions["writeFileIfUnchanged"]>(async (path, expected, next) => {
      const matches = (disk.get(path) ?? null) === expected;
      if (matches) disk.set(path, next);
      return { status: "ok" as const, data: matches };
    });
    const workspace = createPaneWorkspace({
      host: document.createElement("div"), editorMode: "source",
      readFile, writeFileIfUnchanged: write,
      onActivePaneChange: vi.fn(), onActiveDocumentChange: vi.fn(), onRequestSaveSettings: vi.fn(),
    });
    return { disk, readFile, write, workspace, pane: workspace.activePane() };
  }

  it("rechecks descendants after a folder notification without touching similarly named siblings", async () => {
    const { disk, pane, workspace, readFile, write } = memoryWorkspace();
    disk.set("/w/part/a.md", "inside");
    disk.set("/w/part-2/b.md", "sibling");
    await pane.openPath("/w/part-2/b.md");
    await pane.openPath("/w/part/a.md");
    readFile.mockClear();
    editActiveText(pane, "draft");
    disk.delete("/w/part/a.md");
    await workspace.refreshFiles(["/w/part"]);
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledWith("/w/part/a.md");
    expect(pane.activeConflict()).toBe(true);
    expect(pane.activeText()).toBe("draft");
    await workspace.flushSaves();
    expect(write).not.toHaveBeenCalled();
    workspace.destroy();
  });

  it("holds autosave, manual save and flush until the affected tab resolves a conflict", async () => {
    const { disk, pane, workspace, write } = memoryWorkspace();
    await pane.openPath("/w/a.md");
    editActiveText(pane, "mine");
    disk.set("/w/a.md", "external");
    await workspace.refreshFiles(["/w/a.md"]);
    expect(pane.activeConflict()).toBe(true);
    await vi.advanceTimersByTimeAsync(900);
    await pane.saveActive();
    await workspace.flushSaves();
    expect(write).not.toHaveBeenCalled();
    expect(disk.get("/w/a.md")).toBe("external");
    expect(pane.hotExitSnapshot()?.tabs[0].currentText).toBe("mine");
    disk.set("/w/a.md", "newer");
    await pane.resolveConflict("keep");
    expect(disk.get("/w/a.md")).toBe("newer");
    expect(pane.activeConflict()).toBe(true);
    await pane.resolveConflict("keep");
    expect(disk.get("/w/a.md")).toBe("mine");
    expect(pane.activeDirty()).toBe(false);
    workspace.destroy();
  });

  it("protects against missed watcher events and deletion, including Save As to the same path", async () => {
    const { disk, pane, workspace } = memoryWorkspace();
    await pane.openPath("/w/a.md");
    editActiveText(pane, "mine");
    disk.set("/w/a.md", "external");
    await pane.saveActiveAs("/w/a.md", "external");
    expect(pane.activeConflict()).toBe(true);
    expect(disk.get("/w/a.md")).toBe("external");
    await pane.resolveConflict("reload");
    expect(pane.activeText()).toBe("external");
    expect(pane.activeDirty()).toBe(false);
    editActiveText(pane, "after deletion");
    disk.delete("/w/a.md");
    await vi.advanceTimersByTimeAsync(800);
    expect(pane.activeConflict()).toBe(true);
    expect(disk.has("/w/a.md")).toBe(false);
    await pane.resolveConflict("keep");
    expect(disk.get("/w/a.md")).toBe("after deletion");
    workspace.destroy();
  });

  it("does not apply a delayed disk read to a new active tab or a newer edit", async () => {
    const { readFile, pane, workspace } = memoryWorkspace();
    await pane.openPath("/w/b.md");
    await pane.openPath("/w/a.md");
    const delayed = deferred<{ status: "ok"; data: string }>();
    readFile.mockImplementationOnce(() => delayed.promise);
    const refresh = workspace.refreshFiles(["/w/a.md"]);
    pane.switchTo(pane.nthTabId(1)!);
    editActiveText(pane, "unsaved B");
    delayed.resolve({ status: "ok", data: "external A" });
    await refresh;
    expect(pane.activeText()).toBe("unsaved B");
    expect(pane.activeDirty()).toBe(true);
    pane.switchTo(pane.nthTabId(2)!);
    expect(pane.activeText()).toBe("external A");
    editActiveText(pane, "mine");
    await workspace.refreshFiles(["/w/a.md"]);
    expect(pane.activeConflict()).toBe(true);
    const reload = pane.resolveConflict("reload");
    editActiveText(pane, "newer");
    await reload;
    expect(pane.activeText()).toBe("newer");
    expect(pane.activeConflict()).toBe(true);
    workspace.destroy();
  });

  it("retains edits made after a rename was applied while its rewritten link was being read", async () => {
    const { pane, workspace, readFile, write } = memoryWorkspace();
    await pane.openPath("/w/a.md");
    const latest = deferred<{ status: "ok"; data: string }>();
    readFile.mockImplementationOnce(() => latest.promise);
    const refresh = pane.reconcilePathChange({
      pathChanges: [{ from: "/w/a.md", to: "/w/new.md" }],
      edits: [{ path: "/w/a.md", resultingPath: "/w/new.md", replacements: [] }],
    });
    editActiveText(pane, "after rename");
    latest.resolve({ status: "ok", data: "[link](new.md)" });
    await refresh;
    await vi.advanceTimersByTimeAsync(900);
    expect(pane.activePath()).toBe("/w/new.md");
    expect(pane.activeText()).toBe("after rename");
    expect(pane.activeConflict()).toBe(true);
    expect(write).not.toHaveBeenCalled();
    workspace.destroy();
  });

  it("updates clean peers and preserves conflicting drafts when both panes edit the same path", async () => {
    const { disk, pane, workspace } = memoryWorkspace();
    await pane.openPath("/w/a.md");
    await workspace.splitActivePaneAndOpen("/w/a.md", "row", "after");
    const peer = workspace.activePane();
    editActiveText(pane, "first");
    await pane.saveActive();
    expect(peer.activeText()).toBe("first");
    expect(peer.activeDirty()).toBe(false);
    editActiveText(peer, "second");
    editActiveText(pane, "third");
    await pane.saveActive();
    await workspace.flushSaves();
    expect(peer.activeText()).toBe("second");
    expect(peer.activeConflict()).toBe(true);
    expect(disk.get("/w/a.md")).toBe("third");
    expect(workspace.hotExitSnapshot("/w")?.panes[0].tabs[0].currentText).toBe("second");
    workspace.destroy();
  });

  it("preserves recovery text on I/O errors and does not retry a stale Save As", async () => {
    const { disk, pane, workspace, write } = memoryWorkspace();
    await pane.openPath("/w/a.md");
    editActiveText(pane, "mine");
    write.mockResolvedValueOnce({ status: "error", error: "no space" });
    await pane.saveActive();
    expect(pane.activeDirty()).toBe(true);
    expect(pane.hotExitSnapshot()?.tabs[0].currentText).toBe("mine");
    expect(await pane.saveActiveAs("/w/b.md", "old B")).toMatchObject({ status: "error" });
    expect(pane.activePath()).toBe("/w/a.md");
    expect(disk.get("/w/b.md")).toBe("B");
    workspace.destroy();
  });

  it("opens the Save As destination once even when the request arrives during the write", async () => {
    const { disk, pane, workspace, write } = memoryWorkspace();
    const pending = deferred<{ status: "ok"; data: true }>();
    await pane.openPath("/w/a.md");
    const original = pane.activeTabId();
    editActiveText(pane, "new B");
    write.mockImplementationOnce(() => pending.promise);
    const writing = pane.saveActiveAs("/w/b.md", "B");
    const opening = pane.openPath("/w/b.md");
    await flushPromises();
    disk.set("/w/b.md", "new B");
    pending.resolve({ status: "ok", data: true });
    await Promise.all([opening, writing]);
    expect(pane.tabsSnapshot().openTabs).toEqual(["/w/b.md"]);
    expect(pane.activeTabId()).toBe(original);
    expect(pane.activeText()).toBe("new B");
    expect(disk.get("/w/a.md")).toBe("A");
    workspace.destroy();
  });

  function dragFrom(pane: ReturnType<typeof createEditorPane>, duplicate = false) {
    return {
      paneId: pane.id, tabId: pane.activeTabId()!, path: pane.activePath(),
      duplicate, startX: 0, startY: 0,
    };
  }
  const edge = { kind: "pane-edge", paneId: "pane-1", direction: "row", side: "after" } as const;

  it("does not reuse an occupied pane id after an older split fails late", async () => {
    const { workspace, readFile } = memoryWorkspace();
    const pending = deferred<{ status: "error"; error: string }>();
    readFile.mockReturnValueOnce(pending.promise);
    const failed = workspace.splitActivePaneAndOpen("/w/missing.md", "row", "after");
    const winner = await workspace.splitActivePaneAndOpen("/w/a.md", "row", "after");
    editActiveText(workspace.activePane(), "kept draft");
    pending.resolve({ status: "error", error: "missing" });
    expect(await failed).toBeNull();
    await workspace.splitActivePaneAndOpen("/w/b.md", "row", "after");
    await workspace.splitActivePaneAndOpen("/w/a.md", "column", "after");
    const ids = workspace.snapshot().panes.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    workspace.setActivePane(winner!);
    expect(workspace.activePane().activeText()).toBe("kept draft");
    workspace.destroy();
  });

  it.each(["open", "split"])("cancels a delayed %s when the drop destination closes", async (action) => {
    const { workspace, readFile } = memoryWorkspace();
    await workspace.openPathInActivePane("/w/a.md");
    await workspace.splitActivePaneAndOpen("/w/b.md", "row", "after");
    const target = workspace.activePane();
    const pending = deferred<{ status: "ok"; data: string }>();
    readFile.mockReturnValueOnce(pending.promise);
    const opening = action === "open"
      ? workspace.openPathInPane(target.id, "/w/a.md")
      : workspace.splitPaneAndOpen(target.id, "/w/a.md", "column", "after");
    target.closeTab(target.activeTabId()!);
    pending.resolve({ status: "ok", data: "A" });
    expect(await opening).toBe(action === "open" ? false : null);
    expect(workspace.activePane().id).toBe("pane-1");
    expect(workspace.snapshot().panes.map(({ id }) => id)).toEqual(["pane-1"]);
    workspace.destroy();
  });

  it("moves the only dirty tab into a split without reopening disk or removing the split", async () => {
    const { pane, workspace, disk, readFile, write } = memoryWorkspace();
    await pane.openPath("/w/a.md");
    editActiveText(pane, "unsaved A");
    const payload = dragFrom(pane);
    expect(await workspace.dropTab(payload, edge)).toBe(true);
    expect(workspace.snapshot().panes.map((item) => item.openTabs)).toEqual([[], ["/w/a.md"]]);
    expect(pane.activePath()).toBeNull();
    expect(pane.activeText()).toBe("");
    const moved = workspace.activePane();
    expect(moved.activeTabId()).toBe(payload.tabId);
    expect(moved.activeText()).toBe("unsaved A");
    expect(moved.activeDirty()).toBe(true);
    expect(readFile).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
    editActiveText(moved, "after move");
    expect(pane.activeDirty()).toBe(false);
    expect(workspace.hotExitSnapshot("/w")?.panes[0].id).toBe(moved.id);
    await vi.advanceTimersByTimeAsync(801);
    expect(disk.get("/w/a.md")).toBe("after move");
    expect(write).toHaveBeenCalledOnce();
    workspace.destroy();
  });

  it("duplicates the current draft with distinct tab ids and refuses a conflicting center drop", async () => {
    const { pane, workspace, disk } = memoryWorkspace();
    await pane.openPath("/w/a.md");
    editActiveText(pane, "draft");
    expect(await workspace.dropTab(dragFrom(pane, true), edge)).toBe(true);
    const duplicate = workspace.activePane();
    expect(duplicate.activeTabId()).not.toBe(pane.activeTabId());
    expect(duplicate.activeText()).toBe("draft");
    expect(workspace.drafts().get(pane.activePath()!)).toBe("draft");
    editActiveText(duplicate, "another");
    expect(workspace.drafts().get(pane.activePath()!)).toBeNull();
    expect(await workspace.dropTab(dragFrom(pane), { kind: "pane-center", paneId: duplicate.id })).toBe(false);
    expect(pane.activeText()).toBe("draft");
    expect(duplicate.activeText()).toBe("another");
    expect(disk.get("/w/a.md")).toBe("A");
    workspace.destroy();
  });

  it("moves an inactive tab to another pane, preserving its unresolved external conflict", async () => {
    const { pane, workspace, disk } = memoryWorkspace();
    await pane.openPath("/w/a.md");
    editActiveText(pane, "my A");
    disk.set("/w/a.md", "their A");
    await workspace.refreshFiles(["/w/a.md"]);
    const payload = dragFrom(pane);
    pane.newDoc();
    editActiveText(pane, "untitled");
    const other = await workspace.splitActivePaneAndOpen("/w/b.md", "row", "before");
    expect(await workspace.dropTab(payload, { kind: "pane-center", paneId: other! })).toBe(true);
    expect(pane.activeText()).toBe("untitled");
    expect(workspace.activePane().activeConflict()).toBe(true);
    expect(workspace.activePane().activeText()).toBe("my A");
    await workspace.flushSaves();
    expect(disk.get("/w/a.md")).toBe("their A");
    workspace.destroy();
  });

  it("waits for an in-flight save and rejects stale drags without changing layout", async () => {
    const { pane, workspace, write } = memoryWorkspace();
    await pane.openPath("/w/a.md");
    const payload = dragFrom(pane);
    const pending = deferred<{ status: "ok"; data: true }>();
    write.mockImplementationOnce(() => pending.promise);
    editActiveText(pane, "saving");
    const saving = pane.saveActive();
    const moving = workspace.dropTab(payload, edge);
    expect(workspace.snapshot().panes).toHaveLength(1);
    pending.resolve({ status: "ok", data: true });
    await saving;
    expect(await moving).toBe(true);
    expect(workspace.activePane().activeDirty()).toBe(false);
    expect(await workspace.dropTab(payload, edge)).toBe(false);
    expect(workspace.snapshot().panes).toHaveLength(2);
    workspace.destroy();
  });

  it("opens a path into a pane and reports active path", async () => {
    const host = document.createElement("div");
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: `# ${path}` })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await expect(pane.openPath("/w/a.md")).resolves.toBe(true);

    expect(pane.activePath()).toBe("/w/a.md");
    expect(host.querySelector(".pane-tabbar")).not.toBeNull();
    expect(host.querySelector(".pane-editor")).not.toBeNull();

    pane.destroy();
  });

  it("returns false on read errors without changing the active tab", async () => {
    const host = document.createElement("div");
    const onRequestSaveSettings = vi.fn();
    const readFile = vi.fn(async (path: string) => {
      if (path === "/w/missing.md") return { status: "error" as const, error: "missing" };
      return { status: "ok" as const, data: `# ${path}` };
    });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile,
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings,
    });

    await pane.openPath("/w/a.md");
    onRequestSaveSettings.mockClear();

    await expect(pane.openPath("/w/missing.md")).resolves.toBe(false);

    expect(pane.activePath()).toBe("/w/a.md");
    expect(pane.tabsSnapshot()).toEqual({ openTabs: ["/w/a.md"], activePath: "/w/a.md" });
    expect(onRequestSaveSettings).not.toHaveBeenCalled();

    consoleError.mockRestore();
    pane.destroy();
  });

  it("returns saved tabs in snapshots and excludes untitled tabs", async () => {
    const host = document.createElement("div");
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: `# ${path}` })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await pane.openPath("/w/a.md");
    await pane.openPath("/w/b.md");
    pane.newDoc();

    expect(pane.tabsSnapshot()).toEqual({
      openTabs: ["/w/a.md", "/w/b.md"],
      activePath: null,
    });

    pane.destroy();
  });

  it("notifies when the pane root or editor becomes active", () => {
    const host = document.createElement("div");
    const onActiveChange = vi.fn();
    const pane = createEditorPane({
      id: "pane-9",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: path })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange,
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    dispatch(pane.root, "mousedown");
    dispatch(pane.view.dom, "focusin");

    expect(onActiveChange).toHaveBeenCalledTimes(2);
    expect(onActiveChange).toHaveBeenNthCalledWith(1, "pane-9");
    expect(onActiveChange).toHaveBeenNthCalledWith(2, "pane-9");

    pane.destroy();
  });

  it("saves the active path text and clears dirty state", async () => {
    const host = document.createElement("div");
    const writeFileIfUnchanged = vi.fn(async () => ({ status: "ok" as const, data: true }));
    const onDirtyChange = vi.fn();
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async () => ({ status: "ok" as const, data: "# Old" })),
      writeFileIfUnchanged,
      onActiveChange: vi.fn(),
      onDirtyChange,
      onRequestSaveSettings: vi.fn(),
    });

    await pane.openPath("/w/a.md");
    editActiveText(pane, "# Edited");

    expect(pane.activeDirty()).toBe(true);
    expect(onDirtyChange).toHaveBeenCalledWith("pane-1");

    await pane.saveActive();

    expect(writeFileIfUnchanged).toHaveBeenCalledWith("/w/a.md", "# Old", "# Edited");
    expect(pane.activeDirty()).toBe(false);

    pane.destroy();
  });

  it("keeps a delayed save bound to the tab that started it", async () => {
    const host = document.createElement("div");
    const pendingWrite = deferred<{ status: "ok"; data: true }>();
    const writeFileIfUnchanged = vi.fn(() => pendingWrite.promise);
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: `# ${path}` })),
      writeFileIfUnchanged,
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await pane.openPath("/w/a.md");
    await pane.openPath("/w/b.md");
    clickTab(host, 0);
    editActiveText(pane, "# A edited");

    const save = pane.saveActive();
    clickTab(host, 1);
    pendingWrite.resolve({ status: "ok", data: true });
    await save;

    expect(writeFileIfUnchanged).toHaveBeenCalledWith("/w/a.md", "# /w/a.md", "# A edited");
    expect(pane.activePath()).toBe("/w/b.md");
    expect(pane.activeText()).toBe("# /w/b.md");
    expect(pane.activeDirty()).toBe(false);

    clickTab(host, 0);
    expect(pane.activePath()).toBe("/w/a.md");
    expect(pane.activeText()).toBe("# A edited");
    expect(pane.activeDirty()).toBe(false);

    pane.destroy();
  });

  it("serializes overlapping saves for the same tab", async () => {
    const host = document.createElement("div");
    const firstWrite = deferred<{ status: "ok"; data: true }>();
    const secondWrite = deferred<{ status: "ok"; data: true }>();
    const onRequestSaveSettings = vi.fn();
    const writeFileIfUnchanged = vi.fn((_path: string, _expected: string | null, contents: string) => {
      if (contents === "# v1") return firstWrite.promise;
      if (contents === "# v2") return secondWrite.promise;
      throw new Error(`Unexpected save text: ${contents}`);
    });
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async () => ({ status: "ok" as const, data: "# Old" })),
      writeFileIfUnchanged,
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings,
    });

    await pane.openPath("/w/a.md");
    onRequestSaveSettings.mockClear();

    editActiveText(pane, "# v1");
    const firstSave = pane.saveActive();
    editActiveText(pane, "# v2");
    const secondSave = pane.saveActive();

    expect(writeFileIfUnchanged).toHaveBeenNthCalledWith(1, "/w/a.md", "# Old", "# v1");
    expect(writeFileIfUnchanged).toHaveBeenCalledTimes(1);
    expect(pane.activeDirty()).toBe(true);

    firstWrite.resolve({ status: "ok", data: true });
    await Promise.resolve();

    expect(writeFileIfUnchanged).toHaveBeenNthCalledWith(2, "/w/a.md", "# v1", "# v2");
    expect(pane.activeText()).toBe("# v2");
    expect(pane.activeDirty()).toBe(true);
    expect(onRequestSaveSettings).not.toHaveBeenCalled();

    secondWrite.resolve({ status: "ok", data: true });
    await Promise.all([firstSave, secondSave]);

    expect(pane.activeText()).toBe("# v2");
    expect(pane.activeDirty()).toBe(false);
    expect(onRequestSaveSettings).toHaveBeenCalledTimes(1);

    pane.destroy();
  });

  it("preserves an undo while a refused save is checking the newer disk version", async () => {
    const { workspace, pane, readFile, write } = memoryWorkspace();
    await pane.openPath("/w/a.md");
    editActiveText(pane, "in flight");
    write.mockResolvedValueOnce({ status: "ok", data: false });
    const external = deferred<{ status: "ok"; data: string }>();
    readFile.mockImplementationOnce(() => external.promise);
    const saving = pane.saveActive();
    await Promise.resolve();
    editActiveText(pane, "A");
    external.resolve({ status: "ok", data: "external" });
    await saving;
    expect(pane.activeText()).toBe("A");
    expect(pane.activeConflict()).toBe(true);
    expect(pane.hotExitSnapshot()?.tabs[0].currentText).toBe("A");
    await workspace.flushSaves();
    expect(write).toHaveBeenCalledOnce();
    workspace.destroy();
  });

  it("persists an undo to the original text while the previous write is pending", async () => {
    const first = deferred<{ status: "ok"; data: true }>();
    const writes: string[] = [];
    const pane = createEditorPane({
      id: "pane-1", host: document.createElement("div"), editorMode: "source",
      readFile: async () => ({ status: "ok", data: "original" }),
      writeFileIfUnchanged: async (_path, _expected, text) => {
        writes.push(text);
        if (writes.length === 1) return first.promise;
        return { status: "ok", data: true };
      },
      onActiveChange: vi.fn(), onDirtyChange: vi.fn(), onRequestSaveSettings: vi.fn(),
    });
    await pane.openPath("/w/a.md");
    editActiveText(pane, "in-flight");
    const saving = pane.saveActive();
    editActiveText(pane, "original");
    const snapshot = pane.hotExitSnapshot();
    first.resolve({ status: "ok", data: true });
    await saving;
    await pane.flushSaves();
    expect(writes).toEqual(["in-flight", "original"]);
    expect(snapshot?.tabs[0].currentText).toBe("original");
    expect(pane.activeDirty()).toBe(false);
    expect(pane.hotExitSnapshot()).toBeNull();
    pane.destroy();
  });

  it("autosaves the tab that changed after switching away", async () => {
    const host = document.createElement("div");
    const writeFileIfUnchanged = vi.fn(async () => ({ status: "ok" as const, data: true }));
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: `# ${path}` })),
      writeFileIfUnchanged,
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await pane.openPath("/w/a.md");
    await pane.openPath("/w/b.md");
    clickTab(host, 0);
    editActiveText(pane, "# A autosaved");
    clickTab(host, 1);

    await vi.advanceTimersByTimeAsync(800);
    await Promise.resolve();

    expect(writeFileIfUnchanged).toHaveBeenCalledTimes(1);
    expect(writeFileIfUnchanged).toHaveBeenCalledWith("/w/a.md", "# /w/a.md", "# A autosaved");
    expect(pane.activePath()).toBe("/w/b.md");

    clickTab(host, 0);
    expect(pane.activeDirty()).toBe(false);

    pane.destroy();
  });

  it("does not write clean tabs on save", async () => {
    const host = document.createElement("div");
    const writeFileIfUnchanged = vi.fn(async () => ({ status: "ok" as const, data: true }));
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async () => ({ status: "ok" as const, data: "# Clean" })),
      writeFileIfUnchanged,
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await pane.openPath("/w/a.md");
    await pane.saveActive();

    expect(writeFileIfUnchanged).not.toHaveBeenCalled();

    pane.destroy();
  });

  it("exposes pane-local tab navigation and close-other helpers", async () => {
    const host = document.createElement("div");
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: `# ${path}` })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await pane.openPath("/w/a.md");
    const first = pane.activeTabId();
    await pane.openPath("/w/b.md");
    const second = pane.activeTabId();
    await pane.openPath("/w/c.md");
    const third = pane.activeTabId();

    expect(pane.nthTabId(1)).toBe(first);
    expect(pane.nthTabId(2)).toBe(second);
    expect(pane.prevTabId()).toBe(second);
    expect(pane.nextTabId()).toBe(first);
    expect(pane.tabInfo(second!)).toMatchObject({ id: second, path: "/w/b.md", dirty: false, active: false });

    pane.closeOtherTabs(second!);

    expect(pane.tabsSnapshot()).toEqual({ openTabs: ["/w/b.md"], activePath: "/w/b.md" });
    expect(pane.activeTabId()).toBe(second);
    expect(pane.tabInfo(first!)).toBeNull();
    expect(pane.tabInfo(third!)).toBeNull();

    pane.destroy();
  });

  it("reports a dirty inactive tab", async () => {
    const host = document.createElement("div");
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: `# ${path}` })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await pane.openPath("/w/a.md");
    editActiveText(pane, "changed");
    await pane.openPath("/w/b.md");

    expect(pane.activeDirty()).toBe(false);
    expect(pane.hasDirtyTabs()).toBe(true);
    expect(pane.dirtyPaths()).toEqual(["/w/a.md"]);

    pane.destroy();
  });

  it("keeps an untitled tab dirty after pending saves are flushed", async () => {
    const host = document.createElement("div");
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async () => ({ status: "ok" as const, data: "" })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    editActiveText(pane, "unsaved");
    await pane.flushSaves();

    expect(pane.hasDirtyTabs()).toBe(true);
    pane.destroy();
  });

  it("remaps moved tabs and reloads clean rewritten documents", async () => {
    const host = document.createElement("div");
    const files = new Map([
      ["/w/old.md", "# Old"],
      ["/w/links.md", "[old](old.md)"],
    ]);
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => files.has(path)
        ? ({ status: "ok" as const, data: files.get(path)! })
        : ({ status: "error" as const, error: "missing" })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });
    await pane.openPath("/w/old.md");
    await pane.openPath("/w/links.md");
    files.delete("/w/old.md");
    files.set("/w/new.md", "# Old");
    files.set("/w/links.md", "[old](new.md)");

    await pane.reconcilePathChange({
      pathChanges: [{ from: "/w/old.md", to: "/w/new.md" }],
      edits: [{ path: "/w/links.md", resultingPath: "/w/links.md", replacements: [] }],
    });

    expect(pane.tabsSnapshot()).toEqual({
      openTabs: ["/w/new.md", "/w/links.md"],
      activePath: "/w/links.md",
    });
    expect(pane.activeText()).toBe("[old](new.md)");
    expect(pane.hasDirtyTabs()).toBe(false);
    pane.destroy();
  });

  it("saves an untitled active tab to a chosen path", async () => {
    const host = document.createElement("div");
    const writeFileIfUnchanged = vi.fn(async () => ({ status: "ok" as const, data: true }));
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: `# ${path}` })),
      writeFileIfUnchanged,
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    editActiveText(pane, "# Draft");
    await expect(pane.saveActiveAs("/w/draft.md")).resolves.toEqual({ status: "ok", data: null });

    expect(writeFileIfUnchanged).toHaveBeenCalledWith("/w/draft.md", null, "# Draft");
    expect(pane.activePath()).toBe("/w/draft.md");
    expect(pane.activeDirty()).toBe(false);
    expect(pane.tabsSnapshot()).toEqual({ openTabs: ["/w/draft.md"], activePath: "/w/draft.md" });

    pane.destroy();
  });

  it("keeps save-as completion bound to the captured tab after switching tabs", async () => {
    const host = document.createElement("div");
    const pendingWrite = deferred<{ status: "ok"; data: true }>();
    const writeFileIfUnchanged = vi.fn(() => pendingWrite.promise);
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: `# ${path}` })),
      writeFileIfUnchanged,
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    editActiveText(pane, "# Draft");
    const saveAs = pane.saveActiveAs("/w/draft.md");
    pane.newDoc();
    editActiveText(pane, "# Other");

    pendingWrite.resolve({ status: "ok", data: true });
    await saveAs;

    expect(writeFileIfUnchanged).toHaveBeenCalledWith("/w/draft.md", null, "# Draft");
    expect(pane.activePath()).toBeNull();
    expect(pane.activeText()).toBe("# Other");

    clickTab(host, 0);
    expect(pane.activePath()).toBe("/w/draft.md");
    expect(pane.activeText()).toBe("# Draft");
    expect(pane.activeDirty()).toBe(false);

    pane.destroy();
  });

  it("queues save-as behind an in-flight autosave for the same tab", async () => {
    const host = document.createElement("div");
    const autosaveWrite = deferred<{ status: "ok"; data: true }>();
    const saveAsWrite = deferred<{ status: "ok"; data: true }>();
    const writeFileIfUnchanged = vi.fn((path: string, _expected: string | null, contents: string) => {
      if (path === "/w/a.md" && contents === "# Autosave") return autosaveWrite.promise;
      if (path === "/w/b.md" && contents === "# Autosave") return saveAsWrite.promise;
      throw new Error(`Unexpected write: ${path} ${contents}`);
    });
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async () => ({ status: "ok" as const, data: "# Old" })),
      writeFileIfUnchanged,
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await pane.openPath("/w/a.md");
    editActiveText(pane, "# Autosave");

    await vi.advanceTimersByTimeAsync(800);
    expect(writeFileIfUnchanged).toHaveBeenCalledTimes(1);
    expect(writeFileIfUnchanged).toHaveBeenNthCalledWith(1, "/w/a.md", "# Old", "# Autosave");

    const saveAs = pane.saveActiveAs("/w/b.md");
    await Promise.resolve();
    expect(writeFileIfUnchanged).toHaveBeenCalledTimes(1);

    autosaveWrite.resolve({ status: "ok", data: true });
    await flushPromises();

    expect(writeFileIfUnchanged).toHaveBeenCalledTimes(2);
    expect(writeFileIfUnchanged).toHaveBeenNthCalledWith(2, "/w/b.md", null, "# Autosave");

    saveAsWrite.resolve({ status: "ok", data: true });
    await saveAs;

    expect(pane.activePath()).toBe("/w/b.md");
    expect(pane.activeText()).toBe("# Autosave");
    expect(pane.activeDirty()).toBe(false);

    pane.destroy();
  });

  it("forwards pane-local tab context menus", async () => {
    const host = document.createElement("div");
    const onTabContextMenu = vi.fn();
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: `# ${path}` })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
      onTabContextMenu,
    });

    await pane.openPath("/w/a.md");
    const tabId = pane.activeTabId();
    const event = new Event("contextmenu");
    Object.defineProperty(event, "clientX", { value: 10 });
    Object.defineProperty(event, "clientY", { value: 20 });
    const tab = host.querySelector(".tab");
    if (!tab) throw new Error("Missing tab");
    tab.dispatchEvent(event);

    expect(onTabContextMenu).toHaveBeenCalledWith("pane-1", tabId, 10, 20);

    pane.destroy();
  });

  it("vetoes closing dirty tabs", async () => {
    const host = document.createElement("div");
    const canCloseDirtyTab = vi.fn(() => false);
    const onRequestSaveSettings = vi.fn();
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async () => ({ status: "ok" as const, data: "# Old" })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings,
      canCloseDirtyTab,
    });

    await pane.openPath("/w/a.md");
    onRequestSaveSettings.mockClear();
    editActiveText(pane, "# Dirty");
    clickTabClose(host, 0);

    expect(canCloseDirtyTab).toHaveBeenCalledWith("pane-1", expect.any(String));
    expect(pane.activePath()).toBe("/w/a.md");
    expect(pane.activeText()).toBe("# Dirty");
    expect(pane.activeDirty()).toBe(true);
    expect(host.querySelectorAll(".tab")).toHaveLength(1);
    expect(onRequestSaveSettings).not.toHaveBeenCalled();

    pane.destroy();
  });

  it("snapshots only dirty file and untitled tabs for Hot Exit", async () => {
    const host = document.createElement("div");
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async () => ({ status: "ok" as const, data: "# Saved" })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await pane.openPath("/w/a.md");
    editActiveText(pane, "# Recovered file");
    pane.newDoc();
    editActiveText(pane, "Recovered untitled");

    expect(pane.hotExitSnapshot()).toEqual({
      id: "pane-1",
      tabs: [
        { path: "/w/a.md", savedText: "# Saved", currentText: "# Recovered file", active: false },
        { path: null, savedText: "", currentText: "Recovered untitled", active: true },
      ],
    });

    pane.destroy();
  });

  it("restores an externally conflicted file as untitled without changing disk", async () => {
    const host = document.createElement("div");
    const writeFileIfUnchanged = vi.fn(async () => ({ status: "ok" as const, data: true }));
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile: vi.fn(async () => ({ status: "ok" as const, data: "# External edit" })),
      writeFileIfUnchanged,
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await pane.restoreHotExit({
      id: "pane-1",
      tabs: [{
        path: "/w/a.md",
        savedText: "# Saved",
        currentText: "# Recovered file",
        active: true,
      }],
    });

    expect(pane.tabsSnapshot().openTabs).toEqual(["/w/a.md"]);
    expect(host.querySelectorAll(".tab")).toHaveLength(2);
    expect(pane.activePath()).toBeNull();
    expect(pane.activeText()).toBe("# Recovered file");
    expect(pane.activeDirty()).toBe(true);
    expect(writeFileIfUnchanged).not.toHaveBeenCalled();

    pane.destroy();
  });

  it("defers a close during a slow startup read until the early draft can be confirmed", async () => {
    const { workspace, pane, readFile } = memoryWorkspace();
    const layout = workspace.snapshot();
    layout.panes[0].openTabs = ["/w/a.md"];
    editActiveText(pane, "early draft");
    const pending = deferred<{ status: "ok"; data: string }>();
    readFile.mockImplementationOnce(() => pending.promise);
    const confirmDiscard = vi.fn(async () => false);
    const destroy = vi.fn();
    const session = createSessionLifecycle({
      panes: workspace, revision: () => 0, confirmDiscard, destroy,
      recovery: { schedule: vi.fn(), flush: vi.fn(), discard: vi.fn(), isPaused: () => false },
      windows: () => null, setInert: vi.fn(), saveSettings: vi.fn(), showError: vi.fn(),
    });
    session.beginRestore();
    const restoring = workspace.restore(layout);
    const event = { preventDefault: vi.fn() };
    await session.close(event);
    await session.close(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(confirmDiscard).not.toHaveBeenCalled();
    pending.resolve({ status: "ok", data: "A" });
    await restoring;
    await session.markRestored();
    expect(confirmDiscard).toHaveBeenCalledOnce();
    expect(destroy).not.toHaveBeenCalled();
    expect(workspace.activePane().activeText()).toBe("early draft");
    workspace.destroy();
  });

  it("keeps edits typed while loading the initial workspace alongside a previous crash draft", async () => {
    const { workspace, pane, write } = memoryWorkspace();
    const layout = workspace.snapshot();
    layout.panes[0].openTabs = ["/w/a.md"];
    editActiveText(pane, "typed before startup finished");
    await workspace.restore(layout);
    await workspace.restoreHotExit({
      version: 1, activePaneId: "pane-1", workspaceRoot: "/w",
      panes: [{ id: "pane-1", tabs: [{ path: null, savedText: "", currentText: "previous draft", active: true }] }],
    });
    expect(workspace.activePane().tabsSnapshot().openTabs).toEqual(["/w/a.md"]);
    expect(workspace.hotExitSnapshot("/w")?.panes[0].tabs.map((tab) => tab.currentText))
      .toEqual(["typed before startup finished", "previous draft"]);
    expect(write).not.toHaveBeenCalled();
    await workspace.restore(layout, { discardDrafts: true });
    expect(workspace.hasDirtyTabs()).toBe(false);
    workspace.destroy();
  });

  it("keeps both drafts when missing pane settings send two versions to the same pane", async () => {
    const { workspace, pane, disk } = memoryWorkspace();
    const snapshot = (id: string, currentText: string) => ({
      id, tabs: [{ path: "/w/a.md", savedText: "A", currentText, active: true }],
    });
    await workspace.restoreHotExit({
      version: 1, activePaneId: "pane-1", workspaceRoot: "/w",
      panes: [snapshot("pane-1", "first draft"), snapshot("pane-7", "second draft")],
    });
    expect(pane.hotExitSnapshot()?.tabs.map(({ currentText }) => currentText))
      .toEqual(["first draft", "second draft"]);
    expect(pane.hotExitSnapshot()?.tabs[1].path).toBeNull();
    expect(disk.get("/w/a.md")).toBe("A");
    workspace.destroy();
  });

  it("restores an unchanged file in place from one disk-base read", async () => {
    const host = document.createElement("div");
    const readFile = vi.fn(async () => ({ status: "ok" as const, data: "# Saved" }));
    const writeFileIfUnchanged = vi.fn(async () => ({ status: "ok" as const, data: true }));
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "source",
      readFile,
      writeFileIfUnchanged,
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });

    await pane.restoreHotExit({
      id: "pane-1",
      tabs: [{
        path: "/w/a.md",
        savedText: "# Saved",
        currentText: "# Recovered file",
        active: true,
      }],
    });

    expect(readFile).toHaveBeenCalledTimes(1);
    expect(pane.activePath()).toBe("/w/a.md");
    expect(pane.activeText()).toBe("# Recovered file");
    expect(pane.activeDirty()).toBe(true);
    expect(writeFileIfUnchanged).not.toHaveBeenCalled();

    pane.destroy();
  });

  it("uses pane-local split layout instead of relying on global editor CSS", () => {
    const host = document.createElement("div");
    const pane = createEditorPane({
      id: "pane-1",
      host,
      editorMode: "split",
      readFile: vi.fn(async (path: string) => ({ status: "ok" as const, data: path })),
      writeFileIfUnchanged: vi.fn(async () => ({ status: "ok" as const, data: true })),
      onActiveChange: vi.fn(),
      onDirtyChange: vi.fn(),
      onRequestSaveSettings: vi.fn(),
    });
    const editorHost = host.querySelector(".pane-editor") as unknown as TestElement;

    expect(editorHost.style.display).toBe("grid");
    expect(editorHost.style.gridTemplateColumns).toContain("6px");
    expect(host.querySelector(".split-resizer")).not.toBeNull();

    pane.setEditorMode("source");

    expect(editorHost.style.display).toBe("");
    expect(host.querySelector(".split-resizer")).toBeNull();

    pane.destroy();
  });
});
