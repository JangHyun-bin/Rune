import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

// Include WebKit children. Report RSS as an observation, since shared pages can count more than once.
function processTreeKiB() {
  const rows = execFileSync("ps", ["-e", "-o", "pid=,ppid=,rss=,comm="], { encoding: "utf8" })
    .trim().split("\n").map(row => row.trim().split(/\s+/));
  const binary = realpathSync(process.env.RUNE_WDIO_BINARY);
  const roots = rows.filter(([pid]) => {
    try { return realpathSync("/proc/" + pid + "/exe") === binary; } catch { return false; }
  });
  if (roots.length !== 1) throw Error("Expected a single live test process");
  const memory = pid => rows.filter(row => row[1] === pid).reduce((sum, row) => sum + Number(row[2]) + memory(row[0]), 0);
  return Number(roots[0][2]) + memory(roots[0][0]);
}

describe("sustained editing", () => {
  it("keeps every edit in the expected tab and on disk", async () => {
    await $('html[data-wdio-ready="true"]').waitForExist();
    const folder = join(process.env.RUNE_WDIO_STATE_DIR, "Book");
    const files = Array.from({ length: 24 }, (_, i) => join(folder, i + ".md"));
    const expected = files.map(path => readFileSync(path, "utf8"));
    const started = Date.now();
    const duration = Number(process.env.RUNE_STRESS_SECONDS);
    if (!Number.isFinite(duration) || duration < 60) throw Error("Missing sustained stress duration");
    let batch = 0;
    const measurements = [];
    const record = () => {
      const sample = { seconds: Math.round((Date.now() - started) / 1000), edits: batch * files.length * 4, processTreeKiB: processTreeKiB() };
      measurements.push(sample);
      console.log("RUNE_STRESS " + JSON.stringify(sample));
    };
    record();
    while (Date.now() - started < duration * 1000) {
      const suffix = " 한글" + batch;
      const report = await browser.execute(async (paths, suffix) => {
        const api = window.__RUNE_EDITOR_TEST__;
        for (const path of paths) {
          if (path !== api.path()) return { error: "Active tab mismatch " + api.path() };
          const view = api.view();
          for (let j = 0; j < 4; j++) {
            view.dispatch({ changes: { from: view.state.doc.length, insert: suffix }, userEvent: "input.type" });
          }
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", ctrlKey: true }));
          await new Promise(resolve => setTimeout(resolve, 65));
        }
        return {
          editors: document.querySelectorAll(".editor-pane-root .cm-editor").length,
          tabs: document.querySelectorAll(".tab").length,
          error: document.querySelector(".error-banner:not(.hidden) .eb-msg")?.textContent ?? null,
        };
      }, files, suffix);
      if (report.error || report.editors !== 1 || report.tabs !== files.length) throw Error(JSON.stringify(report));
      for (let i = 0; i < expected.length; i++) expected[i] += suffix.repeat(4);
      batch++;
      if ((Date.now() - started) / 1000 - measurements.at(-1).seconds >= 20) record();
    }
    await browser.waitUntil(() => files.every((file, i) => readFileSync(file, "utf8") === expected[i]),
      { timeout: 30_000, interval: 500, timeoutMsg: "Autosaves diverged from typed text" });
    record();
    console.log("Verified exact UTF-8 content after " + batch * files.length + " tab switches");
  });
});
