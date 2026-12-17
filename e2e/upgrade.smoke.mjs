import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const legacy = process.env.RUNE_EDITOR_PHASE === "legacy";
const state = process.env.RUNE_WDIO_STATE_DIR;
const recovery = join(state, "hot-exit.json");
const settings = join(state, "settings.json");
const draft = "Rune 1.0.3 unsaved draft";
const read = path => JSON.parse(readFileSync(path, "utf8"));

describe("upgrade from 1.0.3", () => {
  it(legacy ? "writes settings and an untitled draft before a hard exit" : "recovers the old editing session", async () => {
    await $('html[data-wdio-ready="true"]').waitForExist();
    const version = await browser.execute(() => window.__TAURI__.app.getVersion());
    if (legacy) {
      expect(version).toBe("1.0.3");
      await browser.execute(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "n", ctrlKey: true })));
      await $('.cm-content[contenteditable="true"]').setValue(draft);
      await browser.waitUntil(() => existsSync(recovery) && read(recovery).panes.some(p => p.tabs.some(t => t.path === null && t.currentText === draft))
        && read(settings).paneLayout?.panes[0].openTabs.length === 2, { timeoutMsg: "Missing old session" });
      return;
    }
    expect(version).toBe(JSON.parse(readFileSync("package.json", "utf8")).version);
    await $('html[data-wdio-hot-exit-recovered="true"]').waitForExist();
    const saved = await browser.execute(() => {
      const api = window.__RUNE_EDITOR_TEST__;
      const current = () => [api.path(), api.view().state.doc.toString()];
      const restored = [current()];
      for (const key of ["1", "2", "3"]) {
        window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true }));
        restored.push(current());
      }
      return restored;
    });
    expect(saved).toEqual([[null, draft], [join(state, "Book", "chapter.md"), "# Original\n"],
      [join(state, "Book", "한글.md"), "External revision"], [null, draft]]);
    const previous = read(settings);
    expect(previous.theme).toBe("light");
    expect(previous.editorMode).toBe("source");
    expect(previous.lastFolder).toBe(join(state, "Book"));
    expect(previous.locale).toBe("en");
    expect(await $(".tab.active .dirty").isExisting()).toBe(true);
    console.log("Verified 1.0.3 to " + version + " recovery, tabs, locale, workspace and external edits");
  });
});
