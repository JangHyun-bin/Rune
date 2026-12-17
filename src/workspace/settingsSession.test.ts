import { afterEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../ipc/bindings";
import { createSettingsSession } from "./settingsSession";

function fixture() {
  const saveSettings = vi.fn().mockResolvedValue({ status: "ok", data: "new" });
  const preserveSettings = vi.fn().mockResolvedValue({ status: "ok", data: "/copy.json" });
  const showError = vi.fn();
  const onSaved = vi.fn();
  const snapshot = vi.fn(() => ({ theme: "light" } as Settings));
  const session = createSettingsSession({ files: { saveSettings, preserveSettings }, snapshot, onSaved, showError });
  const loaded = { status: "ok" as const, data: { revision: "old", settings: snapshot(), preservedPath: null } };
  return { ...session, loaded, showError, onSaved, saveSettings, preserveSettings, snapshot };
}

describe("settings session", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    { workbenchLayout: { version: 7 } },
    { workbenchLayout: { version: 2, views: [] } },
    { viewWindowLayout: { version: 99, sessionState: "clean", windows: [] } },
    { viewWindowLayout: { version: 2, sessionState: "clean", windows: [{}] } },
    { namedLayouts: [{ version: 4 }] },
    { paneLayout: { version: 1, panes: [], root: { type: "pane", paneId: "pane-1" } } },
  ])("preserves unsupported nested settings before normalizing %o", async (partial) => {
    const f = fixture();
    Object.assign(f.loaded.data.settings, partial);
    await f.start(f.loaded);
    expect(f.preserveSettings).toHaveBeenCalledExactlyOnceWith("old");
    expect(f.showError).toHaveBeenCalledWith(expect.stringContaining("/copy.json"));
    expect(await f.saveForShutdown()).toBe(true);
  });

  it("blocks even a final save when the original settings cannot be preserved", async () => {
    const f = fixture();
    f.loaded.data.settings.viewWindowLayout = { version: 99 };
    f.preserveSettings.mockResolvedValueOnce({ status: "error", error: "disk full" });
    await f.start(f.loaded);
    f.enable();
    expect(await f.saveForShutdown()).toBe(false);
    expect(f.showError).toHaveBeenCalledWith(expect.stringContaining("disk full"));
    expect(f.saveSettings).not.toHaveBeenCalled();
  });

  it("does not back up valid or already preserved settings again", async () => {
    for (const preservedPath of [null, "/previous.json"]) {
      const f = fixture();
      f.loaded.data.settings.viewWindowLayout = preservedPath
        ? { version: 99 } : { version: 2, sessionState: "clean", windows: [] };
      await f.start({ status: "ok", data: { ...f.loaded.data, preservedPath } });
      expect(f.preserveSettings).not.toHaveBeenCalled();
    }
  });

  it("queues the final snapshot after running writes and cancels the old debounce", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.start(f.loaded);
    let finish!: () => void;
    f.saveSettings.mockReturnValueOnce(new Promise((resolve) => {
      finish = () => resolve({ status: "ok", data: "middle" });
    }));
    f.saveNow();
    expect(f.saveSettings).not.toHaveBeenCalled();
    f.enable();
    await vi.advanceTimersByTimeAsync(0);
    f.snapshot.mockReturnValue({ theme: "dark" } as Settings);
    f.schedule();
    const final = f.saveForShutdown();
    await vi.advanceTimersByTimeAsync(800);
    expect(f.saveSettings).toHaveBeenCalledExactlyOnceWith({ theme: "light" }, "old");
    finish();
    expect(await final).toBe(true);
    await vi.advanceTimersByTimeAsync(800);
    expect(f.saveSettings).toHaveBeenCalledTimes(2);
    expect(f.saveSettings).toHaveBeenLastCalledWith({ theme: "dark" }, "middle");
  });

  it("pauses writes on load failure, including shutdown", async () => {
    const f = fixture();
    f.start({ status: "error", error: "denied" });
    f.enable();
    f.saveNow();
    expect(await f.saveForShutdown()).toBe(false);
    expect(f.showError).toHaveBeenCalledWith(expect.stringContaining("denied"));
    expect(f.saveSettings).not.toHaveBeenCalled();
  });

  it("reports a backup and stops queued saves after an external change", async () => {
    const f = fixture();
    f.start({ status: "ok", data: { ...f.loaded.data, preservedPath: "/copy.json" } });
    expect(f.showError).toHaveBeenCalledWith(expect.stringContaining("/copy.json"));
    f.saveSettings.mockResolvedValueOnce({ status: "ok", data: null });
    f.enable();
    f.saveNow();
    expect(await f.saveForShutdown()).toBe(false);
    expect(f.showError).toHaveBeenCalledTimes(2);
    expect(f.saveSettings).toHaveBeenCalledOnce();
    expect(f.onSaved).not.toHaveBeenCalled();
  });

  it("retries a transient error with the last successful revision", async () => {
    const f = fixture();
    f.start(f.loaded);
    f.saveSettings.mockResolvedValueOnce({ status: "error", error: "disk" });
    await expect(f.saveForShutdown()).rejects.toThrow("disk");
    expect(await f.saveForShutdown()).toBe(true);
    expect(f.saveSettings).toHaveBeenLastCalledWith({ theme: "light" }, "old");
    expect(f.onSaved).toHaveBeenCalledOnce();
  });
});
