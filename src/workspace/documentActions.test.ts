import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDocumentActions } from "./documentActions";
import type { EditorPane } from "./editorPane";

const dialog = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn() }));
const commands = vi.hoisted(() => ({ readFile: vi.fn(), pathExists: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => dialog);
vi.mock("../ipc/bindings", () => ({ commands }));

function fixture() {
  const state = { path: null as string | null, id: "tab-1", folder: null as string | null };
  const pane = {
    activeTabId: () => state.id,
    activePath: () => state.path,
    saveActive: vi.fn().mockResolvedValue(undefined),
    saveActiveAs: vi.fn().mockResolvedValue({ status: "ok", data: null }),
  };
  const panes = {
    activePane: () => pane as unknown as EditorPane,
    hasOpenPath: vi.fn(() => false),
    openPathInActivePane: vi.fn().mockResolvedValue(true),
    openPathInPane: vi.fn().mockResolvedValue(true),
    splitPaneAndOpen: vi.fn().mockResolvedValue("pane-2"),
  };
  const options = {
    panes: () => panes,
    folder: () => state.folder,
    loadFolder: vi.fn(async (dir: string) => { state.folder = dir; }),
    refresh: vi.fn(), scheduleSettings: vi.fn(() => state.folder), showError: vi.fn(),
  };
  return { ...createDocumentActions(options), ...options, ...pane, ...panes, state };
}

describe("document actions", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    dialog.save.mockResolvedValue("/notes/destination.md");
    commands.pathExists.mockResolvedValue({ status: "ok", data: true });
    commands.readFile.mockResolvedValue({ status: "ok", data: "existing" });
  });

  it("passes the observed disk revision to Save As for an untitled tab", async () => {
    const f = fixture();
    await f.doSave();
    expect(f.saveActiveAs).toHaveBeenCalledExactlyOnceWith("/notes/destination.md", "existing");
    commands.pathExists.mockResolvedValueOnce({ status: "ok", data: false });
    await f.doSaveAs();
    expect(f.saveActiveAs).toHaveBeenLastCalledWith("/notes/destination.md", null);
    expect(commands.readFile).toHaveBeenCalledOnce();
  });

  it("does not save a different or renamed tab after the dialog or disk read", async () => {
    const f = fixture();
    dialog.save.mockImplementationOnce(async () => {
      f.state.path = "/notes/renamed.md";
      return "/notes/destination.md";
    });
    await f.doSaveAs();
    expect(commands.pathExists).not.toHaveBeenCalled();
    commands.readFile.mockImplementationOnce(async () => {
      f.state.id = "tab-2";
      return { status: "ok", data: "earlier" };
    });
    await f.doSaveAs();
    expect(f.saveActiveAs).not.toHaveBeenCalled();
  });

  it("rejects a destination another pane opened while checking the file", async () => {
    const f = fixture();
    f.hasOpenPath.mockReturnValueOnce(false).mockReturnValueOnce(true);
    await f.doSaveAs();
    expect(f.saveActiveAs).not.toHaveBeenCalled();
    expect(f.showError).toHaveBeenCalledOnce();
  });

  it("uses normal save for the same Windows path and never reads another revision", async () => {
    const f = fixture();
    f.state.path = "C:\\Notes\\a.md";
    dialog.save.mockResolvedValueOnce("c:/notes/A.md");
    await f.doSaveAs();
    expect(f.saveActive).toHaveBeenCalledOnce();
    expect(commands.pathExists).not.toHaveBeenCalled();
  });

  it("captures the parent of a dropped file before persisting and leaves failed splits alone", async () => {
    const f = fixture();
    await f.openDroppedPathInPane("pane-1", "/notes/file.md");
    expect(f.scheduleSettings).toHaveReturnedWith("/notes");
    f.splitPaneAndOpen.mockResolvedValueOnce(null);
    expect(await f.splitDroppedPathInPane("pane-1", "/other/b.md", "row", "after")).toBe(false);
    expect(f.refresh).toHaveBeenCalledOnce();
    expect(f.scheduleSettings).toHaveBeenCalledOnce();
  });
});
