import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const path = join(process.env.RUNE_WDIO_STATE_DIR, "Book", "chapter.md");
const key = (...keys) => execFileSync("xdotool", ["key", "--clearmodifiers", "--delay", "110", ...keys]);
const text = () => browser.execute(() => window.__RUNE_EDITOR_TEST__.view().state.doc.toString());
const focus = () => browser.execute(() => window.__RUNE_EDITOR_TEST__.view().focus());

describe("IBus Hangul input", () => {
  it("composes, switches tabs, undoes and saves Korean input", async () => {
    await $('html[data-wdio-ready="true"]').waitForExist();
    await browser.execute(async () => {
      await window.__RUNE_DOCKING_RELEASE_GATE__.focus();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", ctrlKey: true }));
      const view = window.__RUNE_EDITOR_TEST__.view();
      view.focus();
      window.imeEvents = [];
      for (const type of ["compositionstart", "compositionupdate", "compositionend"]) {
        view.contentDOM.addEventListener(type, e => {
          if (e.isTrusted) window.imeEvents.push([e.type, e.data]);
        });
      }
    });
    expect(await text()).toBe("");
    await browser.pause(450);
    execFileSync("ibus", ["engine", "hangul"]);
    await browser.pause(350);
    key("g", "k", "s", "r", "m", "f");
    await browser.pause(350);
    console.log("IBus preedit", await text(), await browser.execute(() => window.imeEvents));
    key("space");
    await browser.waitUntil(async () => await text() === "한글 ", { timeoutMsg: "No Hangul commit" });
    const events = await browser.execute(() => window.imeEvents);
    // IBus may keep preedit inside GTK. Verify the trusted WebKit commits and
    // their exact text, whether or not GTK also delivers compositionstart.
    expect(events.filter(([type]) => type === "compositionend").map(([, value]) => value)).toEqual(["한", "글"]);
    await browser.waitUntil(() => readFileSync(path, "utf8") === "한글 ");
    key("g", "k", "s");
    await browser.pause(1000);
    expect(readFileSync(path, "utf8")).toBe("한글 ");
    key("ctrl+Tab");
    await browser.waitUntil(async () => await text() === "second", { timeoutMsg: "Unable to change tab while composing" });
    key("ctrl+Tab");
    await browser.waitUntil(async () => await text() === "한글 한", { timeoutMsg: "Lost composed text after tab switch" });
    await focus();
    key("ctrl+z");
    await browser.waitUntil(async () => (await text()) !== "한글 한", { timeoutMsg: "Undo did not affect the committed syllable" });
    key("ctrl+y");
    await browser.waitUntil(async () => await text() === "한글 한" && readFileSync(path, "utf8") === "한글 한",
      { timeoutMsg: "Redo or autosave changed the composed text" });
    const commits = await browser.execute(() => window.imeEvents.filter(([type]) => type === "compositionend").map(([, value]) => value));
    expect(commits).toEqual(["한", "글", "한"]);
    console.log("Verified native Hangul composition and autosave", commits);
  });
});
