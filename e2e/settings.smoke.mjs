import { readFileSync, writeFileSync } from "node:fs";

describe("settings recovery", () => {
  it("preserves unreadable bytes before saving and protects external changes on shutdown", async () => {
    await $('html[data-wdio-ready="true"]').waitForExist();
    await $('html[data-wdio-saved-window-count]').waitForExist();
    expect(await $(".error-banner .eb-msg").getText()).toContain("settings-unrecognized-");
    const path = process.env.RUNE_WDIO_SETTINGS_PATH;
    expect(JSON.parse(readFileSync(path, "utf8")).openTabs).toEqual([]);
    await browser.execute(() => document.querySelector(".error-banner button").click());
    writeFileSync(path, '{"theme":"dark","changedExternally":true}');
    await browser.execute(() => window.dispatchEvent(new CustomEvent("rune:wdio-save-shutdown-layout")));
    await $(".error-banner:not(.hidden)").waitForExist();
    expect(await browser.execute(() => document.documentElement.dataset.wdioShutdownSaved === "true")).toBe(false);
  });
});
