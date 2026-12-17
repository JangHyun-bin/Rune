import { describe, expect, it, vi } from "vitest";
import type { commands } from "../ipc/bindings";
import type { HotExitSnapshot } from "./hotExit";
import { createRecoverySession } from "./recoverySession";

const draft: HotExitSnapshot = {
  version: 1, workspaceRoot: null, activePaneId: "pane-1",
  panes: [{ id: "pane-1", tabs: [{ path: null, currentText: "draft", savedText: "", active: true }] }],
};

function setup() {
  const files = {
    preserveHotExit: vi.fn<typeof commands.preserveHotExit>(async (_revision: string) => ({ status: "ok" as const, data: "/isolated/copy.json" })),
    saveHotExit: vi.fn<typeof commands.saveHotExit>(async (_value: HotExitSnapshot, _revision: string | null) => ({ status: "ok" as const, data: "next" })),
    clearHotExit: vi.fn<typeof commands.clearHotExit>(async (_revision: string) => ({ status: "ok" as const, data: true })),
  };
  const options = {
    files, restore: vi.fn(async (_value: HotExitSnapshot) => {}),
    snapshot: vi.fn((): HotExitSnapshot | null => draft),
    onPaused: vi.fn(), onPreserved: vi.fn(), onError: vi.fn(),
  };
  const session = createRecoverySession(options);
  return { session, ...options, ...files };
}

describe("recovery session", () => {
  it("starts fresh without deleting an unobserved file on close", async () => {
    const { session, clearHotExit, saveHotExit } = setup();
    expect(await session.start({ status: "ok", data: null })).toBe(false);
    await session.discard();
    expect(clearHotExit).not.toHaveBeenCalled();
    session.schedule();
    await session.flush();
    expect(saveHotExit).toHaveBeenCalledWith(draft, null);
  });

  it.each([null, { version: 2 }, { ...draft, panes: [null] }])("archives unreadable or incompatible data first", async (snapshot) => {
    const { session, restore, preserveHotExit, onPreserved, saveHotExit, clearHotExit } = setup();
    expect(await session.start({ status: "ok", data: { revision: "old", snapshot } })).toBe(false);
    expect(restore).not.toHaveBeenCalled();
    expect(preserveHotExit).toHaveBeenCalledWith("old");
    expect(onPreserved).toHaveBeenCalledWith("/isolated/copy.json");
    session.schedule();
    await session.flush();
    expect(saveHotExit).toHaveBeenCalledWith(draft, "old");
    await session.discard();
    expect(clearHotExit).toHaveBeenCalledWith("next");
  });

  it.each(["load", "preserve"])("disables all recovery writes after a %s error", async (where) => {
    const { session, preserveHotExit, saveHotExit, clearHotExit, onPaused } = setup();
    const failure = { status: "error" as const, error: "permission denied" };
    if (where === "preserve") {
      preserveHotExit.mockResolvedValueOnce(failure);
    }
    await session.start(where === "load" ? failure : { status: "ok", data: { revision: "old", snapshot: null } });
    session.schedule();
    await session.flush();
    await session.discard();
    expect(onPaused).toHaveBeenCalledWith("permission denied");
    expect(session.isPaused()).toBe(true);
    expect(saveHotExit).not.toHaveBeenCalled();
    expect(clearHotExit).not.toHaveBeenCalled();
  });

  it("keeps the old revision after a failed write and retries safely", async () => {
    const { session, saveHotExit, onError, restore, clearHotExit } = setup();
    saveHotExit.mockResolvedValueOnce({ status: "error", error: "no space" });
    expect(await session.start({ status: "ok", data: { revision: "previous", snapshot: draft } })).toBe(true);
    expect(restore).toHaveBeenCalledWith(draft);
    expect(onError).toHaveBeenCalledOnce();
    session.schedule();
    await session.flush();
    expect(saveHotExit).toHaveBeenLastCalledWith(draft, "previous");
    await session.discard();
    expect(clearHotExit).toHaveBeenCalledWith("next");
  });

  it("never clears or replaces a snapshot another process wrote", async () => {
    const { session, clearHotExit, saveHotExit, onPaused, snapshot } = setup();
    snapshot.mockReturnValue(null);
    clearHotExit.mockResolvedValueOnce({ status: "ok", data: false });
    await session.start({ status: "ok", data: { revision: "old", snapshot: draft } });
    expect(onPaused).toHaveBeenCalledOnce();
    snapshot.mockReturnValue(draft);
    session.schedule();
    await session.flush();
    await session.discard();
    expect(clearHotExit).toHaveBeenCalledOnce();
    expect(saveHotExit).not.toHaveBeenCalled();
  });
});
