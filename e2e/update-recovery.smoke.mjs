import { mkdirSync, readFileSync, rmdirSync } from "node:fs";

const recovery = process.env.RUNE_WDIO_HOT_EXIT_PATH;
const draft = "update 전 초안";

describe("candidate update checkpoint", () => {
  it("keeps unsaved text through " + process.env.RUNE_EDITOR_PHASE, async () => {
    await $('html[data-wdio-ready="true"]').waitForExist();
    if (process.env.RUNE_EDITOR_PHASE === "relaunch") {
      await $('html[data-wdio-hot-exit-recovered="true"]').waitForExist();
      expect(await browser.execute(() => window.__RUNE_EDITOR_TEST__.view().state.doc.toString())).toBe(draft);
      expect(await $(".tab.active .dirty").isExisting()).toBe(true);
      return;
    }

    // A directory cannot be atomically replaced by a recovery file on any target OS.
    mkdirSync(recovery);
    const reached = await browser.execute(async (value) => {
      const api = window.__RUNE_EDITOR_TEST__;
      const view = api.view();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } });
      return api.restartForUpdate();
    }, draft);
    expect(reached).toBe(false);
    await $(".error-banner:not(.hidden)").waitForExist();
    const current = await browser.execute(() => {
      const view = window.__RUNE_EDITOR_TEST__.view();
      return [view.state.doc.toString(), Boolean(view.dom.closest("[inert]"))];
    });
    expect(current).toEqual([draft, false]);
    rmdirSync(recovery);
    expect(await browser.execute(() => window.__RUNE_EDITOR_TEST__.restartForUpdate())).toBe(true);
    expect(JSON.parse(readFileSync(recovery, "utf8")).panes[0].tabs[0].currentText).toBe(draft);
    console.log("Verified that the candidate blocks installation on recovery failure and checkpoints before retry");
  });
});
