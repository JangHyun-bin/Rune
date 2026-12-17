import { afterEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../ipc/bindings";
import { createSettingsSession } from "./settingsSession";

function fixture() {
  const saveSettings = vi.fn().mockResolvedValue({ status: "ok", data: "new" });
  const showError = vi.fn();
  const onSaved = vi.fn();
  const snapshot = vi.fn(() => ({ theme: "light" } as Settings));
  const session = createSettingsSession({ files: { saveSettings }, snapshot, onSaved, showError });
  const loaded = { status: "ok" as const, data: { revision: "old", settings: snapshot(), preservedPath: null } };
  return { ...session, loaded, showError, onSaved, saveSettings, snapshot };
}

describe("settings session", () => {
  afterEach(() => vi.useRealTimers());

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
