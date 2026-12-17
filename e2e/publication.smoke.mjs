import { existsSync, statSync } from "node:fs";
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
      publish.click();
    });
    await browser.waitUntil(async () => {
      const error = await browser.execute(() => document.querySelector(".error-banner:not(.hidden) .eb-msg")?.textContent);
      if (error) throw Error(error);
      return existsSync(output) && statSync(output).size > 0;
    }, { timeout: 30_000, interval: 200, timeoutMsg: "Publication failed for " + format });
    expect(await browser.execute(() => document.querySelector(".error-banner:not(.hidden)") === null)).toEqual(true);
  });
});
