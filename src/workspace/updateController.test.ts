import { beforeEach, describe, expect, it, vi } from "vitest";
import { createUpdateController } from "./updateController";

const api = vi.hoisted(() => ({ check: vi.fn(), relaunch: vi.fn(), openUrl: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => api);
vi.mock("@tauri-apps/plugin-process", () => api);
vi.mock("@tauri-apps/plugin-opener", () => api);

function setup(manualInstall = false) {
  const calls: string[] = [];
  const step = (name: string) => vi.fn(async () => { calls.push(name); });
  const update = { version: "2.0.0", download: step("download"), install: step("install"), close: step("close") };
  api.check.mockResolvedValue(update);
  api.relaunch.mockImplementation(step("relaunch"));
  api.openUrl.mockResolvedValue(undefined);
  const banner = { showAuto: vi.fn(), showManual: vi.fn(), setDownloading: vi.fn(), hide: vi.fn() };
  const settings = { setUpdateStatus: vi.fn(), close: vi.fn() };
  const restart = vi.fn(async (install: () => Promise<void>) => {
    calls.push("checkpoint");
    await install();
  });
  const showError = vi.fn();
  const run = createUpdateController({ banner, settings, restart, showError, manualInstall });
  return { update, calls, banner, settings, restart, showError, run };
}

describe("application update", () => {
  beforeEach(() => vi.resetAllMocks());

  it("downloads while editing is available, then saves before installation and restart", async () => {
    const { run, calls, banner } = setup();
    await run(false);
    const install = banner.showAuto.mock.calls[0][1];
    await Promise.all([install(), install(), run(true)]);
    expect(calls).toEqual(["download", "checkpoint", "install", "relaunch", "close"]);
    expect(api.check).toHaveBeenCalledOnce();
  });

  it("releases a download without installing when recovery prevents a restart", async () => {
    const { run, restart, calls, banner } = setup();
    restart.mockResolvedValueOnce(undefined);
    await run(false);
    await banner.showAuto.mock.calls[0][1]();
    expect(calls).toEqual(["download", "close"]);
    expect(banner.hide).toHaveBeenCalled();
  });

  it.each(["download", "install"])("can check again after a failed %s", async (operation) => {
    const { run, update, banner, showError } = setup();
    update[operation].mockRejectedValueOnce(new Error("I/O"));
    await run(false);
    await banner.showAuto.mock.calls[0][1]();
    expect(showError).toHaveBeenCalledOnce();
    expect(api.relaunch).not.toHaveBeenCalled();
    expect(update.close).toHaveBeenCalledOnce();
    await run(true);
    expect(api.check).toHaveBeenCalledTimes(2);
  });

  it("releases the resource when deferred and rejects stale install callbacks", async () => {
    const { run, banner, calls } = setup();
    await run(true);
    const [, install, later] = banner.showAuto.mock.calls[0];
    await later();
    await install();
    expect(calls).toEqual(["close"]);
  });

  it("only opens the release page for manual installation", async () => {
    const { run, banner, calls, settings } = setup(true);
    await run(true);
    expect(settings.close).toHaveBeenCalledOnce();
    await banner.showManual.mock.calls[0][1]();
    expect(api.openUrl).toHaveBeenCalledWith("https://github.com/JangHyun-bin/Rune/releases/latest");
    expect(calls).toEqual(["close"]);
  });
});
