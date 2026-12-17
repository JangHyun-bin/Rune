import { describe, expect, it, vi } from "vitest";
import { createSessionLifecycle } from "./sessionLifecycle";

function fixture(restored = true) {
  const calls: string[] = [];
  const step = (name: string) => vi.fn(async () => { calls.push(name); });
  const windows = { prepareForShutdown: step("prepare"), cancelShutdown: vi.fn() };
  let revision = 0;
  const options = {
    panes: { flushSaves: step("flush"), hasDirtyTabs: vi.fn(() => true) },
    recovery: { schedule: vi.fn(), flush: step("recover"), discard: step("discard"), isPaused: vi.fn(() => false) },
    revision: () => revision, windows: () => windows,
    setInert: vi.fn(), saveSettings: step("settings"), destroy: step("destroy"), showError: vi.fn(),
    confirmDiscard: vi.fn(async () => { calls.push("approve"); return true; }),
  };
  const event = { preventDefault: vi.fn() };
  const session = createSessionLifecycle(options);
  if (restored) session.markRestored();
  return { ...options, ...session, ...windows, event, calls, edit: () => { revision++; } };
}

describe("session lifecycle", () => {
  it("checkpoints drafts before installing an update and prevents a competing close", async () => {
    const f = fixture();
    const install = vi.fn(async () => {
      f.calls.push("install");
      await f.close(f.event);
    });
    await f.restart(install);
    expect(f.calls).toEqual(["flush", "prepare", "settings", "recover", "install"]);
    expect(f.confirmDiscard).not.toHaveBeenCalled();
    expect(f.recovery.discard).not.toHaveBeenCalled();
    expect(f.destroy).not.toHaveBeenCalled();
    expect(f.event.preventDefault).toHaveBeenCalledOnce();
  });

  it.each(["paused", "failed", "edited"])("keeps the app open if update recovery is %s", async (reason) => {
    const f = fixture();
    const install = vi.fn(async () => {});
    if (reason === "paused") f.recovery.isPaused.mockReturnValue(true);
    if (reason === "failed") f.recovery.flush.mockRejectedValueOnce(new Error("disk full"));
    if (reason === "edited") f.recovery.flush.mockImplementationOnce(async () => f.edit());
    await f.restart(install);
    expect(install).not.toHaveBeenCalled();
    expect(f.showError).toHaveBeenCalledOnce();
    expect(f.setInert).toHaveBeenLastCalledWith(false);
    expect(f.recovery.discard).not.toHaveBeenCalled();
    expect(f.cancelShutdown).toHaveBeenCalledOnce();
    f.recovery.isPaused.mockReturnValue(false);
    await f.restart(install);
    expect(install).toHaveBeenCalledOnce();
  });

  it("prevents overlapping close/blur and only discards after settings persist", async () => {
    const f = fixture();
    await Promise.all([f.close(f.event), f.close(f.event), f.blur()]);
    expect(f.calls).toEqual(["flush", "approve", "prepare", "settings", "discard", "destroy"]);
    expect(f.event.preventDefault).toHaveBeenCalledTimes(2);
    expect(f.setInert).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("keeps drafts after cancellation and allows a later clean close", async () => {
    const f = fixture();
    f.confirmDiscard.mockResolvedValueOnce(false);
    await f.close(f.event);
    expect(f.calls).toEqual(["flush"]);
    expect(f.setInert).not.toHaveBeenCalled();
    f.panes.hasDirtyTabs.mockReturnValue(false);
    await f.close(f.event);
    expect(f.calls).toEqual(["flush", "flush", "prepare", "settings", "discard", "destroy"]);
  });

  it("rechecks the approved revision after a confirmation and after discard", async () => {
    const f = fixture();
    f.confirmDiscard.mockImplementationOnce(async () => { f.edit(); return true; });
    await f.close(f.event);
    expect(f.calls).toEqual(["flush", "recover"]);
    f.recovery.discard.mockImplementationOnce(async () => f.edit());
    await f.close(f.event);
    expect(f.destroy).not.toHaveBeenCalled();
    expect(f.recovery.schedule).toHaveBeenCalledTimes(2);
    expect(f.showError).toHaveBeenCalledTimes(2);
    expect(f.setInert).toHaveBeenLastCalledWith(false);
  });

  it.each(["settings", "discard", "destroy"])("retains the draft and retries after %s fails", async (where) => {
    const f = fixture();
    const error = new Error(where);
    ({ settings: f.saveSettings, discard: f.recovery.discard, destroy: f.destroy })[where].mockRejectedValueOnce(error);
    await f.close(f.event);
    if (where === "settings") expect(f.recovery.discard).not.toHaveBeenCalled();
    expect(f.cancelShutdown).toHaveBeenCalledOnce();
    expect(f.showError).toHaveBeenCalledWith(error);
    expect(f.setInert).toHaveBeenLastCalledWith(false);
    expect(f.calls.at(-1)).toBe("recover");
    await f.close(f.event);
    expect(f.calls.at(-1)).toBe("destroy");
  });

  it("does not discard a prior session when closing before restore or during a pending restore", async () => {
    const f = fixture(false);
    f.panes.hasDirtyTabs.mockReturnValueOnce(false);
    await f.close(f.event);
    expect(f.event.preventDefault).not.toHaveBeenCalled();
    f.confirmDiscard.mockImplementationOnce(async () => { f.markRestored(); return true; });
    await f.close(f.event);
    expect(f.recovery.discard).not.toHaveBeenCalled();
    expect(f.destroy).not.toHaveBeenCalled();
  });

  it("drops a queued close after failed startup and lets the user try again", async () => {
    const f = fixture(false);
    f.beginRestore();
    await f.close(f.event);
    f.restoreFailed();
    expect(f.calls).toEqual([]);
    await f.close(f.event);
    expect(f.calls).toEqual(["flush", "approve", "destroy"]);
  });

  it("checkpoints even if a blur write fails", async () => {
    const f = fixture();
    f.panes.flushSaves.mockRejectedValueOnce(new Error("disk"));
    await f.blur();
    expect(f.showError).toHaveBeenCalledOnce();
    expect(f.recovery.schedule).toHaveBeenCalledOnce();
    expect(f.recovery.flush).toHaveBeenCalledOnce();
  });
});
