import { existsSync, readFileSync } from "node:fs";

const phase = process.env.RUNE_EDITOR_PHASE;
const recovery = process.env.RUNE_WDIO_HOT_EXIT_PATH;
describe("atomic save and recovery", () => {
  it("retains the draft through " + phase, async () => {
    await $('html[data-wdio-ready="true"]').waitForExist();
    const path = await browser.execute(() => window.__RUNE_EDITOR_TEST__.path());
    const draft = "unsaved 한글\n";
    if (phase === "retry") {
      await $('html[data-wdio-hot-exit-recovered="true"]').waitForExist();
      expect(await browser.execute(() => window.__RUNE_EDITOR_TEST__.view().state.doc.toString())).toBe(draft);
      await browser.execute(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true })));
      await browser.waitUntil(() => readFileSync(path, "utf8") === "unsaved 한글\r\n" && !existsSync(recovery),
        { timeoutMsg: "Retry did not save and clear the recovered draft" });
      return;
    }
    await browser.execute((draft) => {
      const view = window.__RUNE_EDITOR_TEST__.view();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: draft } });
    }, draft);
    const error = await $(".error-banner:not(.hidden) .eb-msg");
    await error.waitForDisplayed();
    expect(await error.getText()).toContain(phase === "readonly" ? "Read-only" : "No space left");
    expect(await $(".tab.active .dirty").isExisting()).toBe(true);
    await browser.waitUntil(() => existsSync(recovery) && readFileSync(recovery, "utf8").includes("unsaved"));
  });
});
