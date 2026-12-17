import { existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const format = process.env.RUNE_EDITOR_PHASE;
const output = join(process.env.RUNE_WDIO_STATE_DIR, "Book", "exports", "Rune sample." + format);

describe("publication golden fixture", () => {
  it("publishes the multilingual project as " + format, async () => {
    await $('html[data-wdio-ready="true"]').waitForExist();
    await browser.execute(() => window.__RUNE_EDITOR_TEST__.openProject());
    await $(".project-actions").waitForExist();
    await browser.execute(() => {
      const publish = [...document.querySelectorAll(".project-actions button")].find((b) => b.textContent === "Publish");
      setTimeout(() => publish.click(), 0);
    });
    if (format === "pdf") {
      // The GTK modal blocks WebKit commands until the native dialog closes.
      try {
        execFileSync("bash", ["tools/linux-desktop-print.sh"], { stdio: "inherit", timeout: 50_000 });
      } catch (error) {
        console.log("Printing state", await browser.execute(() => ({
          error: document.querySelector(".error-banner:not(.hidden)")?.textContent,
          panel: document.querySelector(".project-actions")?.parentElement?.innerText?.slice(-700),
          frames: Array.from(document.querySelectorAll("iframe"), frame => [frame.title, frame.contentDocument.readyState]),
        })));
        throw error;
      }
      return;
    }
    await browser.waitUntil(async () => {
      const error = await browser.execute(() => document.querySelector(".error-banner:not(.hidden) .eb-msg")?.textContent);
      if (error) throw Error(error);
      return existsSync(output) && statSync(output).size > 0;
    }, { timeout: 30_000, interval: 200, timeoutMsg: "Publication failed for " + format });
    expect(await browser.execute(() => document.querySelector(".error-banner:not(.hidden)") === null)).toEqual(true);
  });
});
