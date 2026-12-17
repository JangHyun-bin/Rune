import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const state = process.env.RUNE_WDIO_STATE_DIR;
const source = join(state, "Book", "chapter.md");
const mode = process.env.RUNE_EDITOR_PHASE;
const burst = process.env.RUNE_BENCH_CADENCE === "burst";
function summary(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const pct = (q) => Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(2));
  return { p50: pct(0.5), p95: pct(0.95), max: pct(1) };
}

describe("editor benchmark", () => {
  it("measures CodeMirror transactions and frame intervals in " + mode, async () => {
    const bytes = statSync(source).size;
    await $('html[data-wdio-ready="true"]').waitForExist({ timeout: 45_000 });
    expect(await browser.execute(() => document.documentElement.dataset.editorMode)).toBe(mode);
    await browser.execute(() => {
      document.body.inert = true;
      window.__RUNE_EDITOR_TEST__.view().contentDOM.blur();
    });
    await browser.pause(700);
    await browser.execute((burst) => {
      if (window.runeBenchmarkRunning) return;
      window.runeBenchmarkRunning = true;
      async function measure() {
        const view = window.__RUNE_EDITOR_TEST__.view();
        if (view.state.doc.line(1).text !== "# Bench") throw Error("Unexpected document");
        const frame = () => {
          // A hidden WebKit window suspends requestAnimationFrame. Still measure
          // dispatch and skip intervals without two actual frame callbacks.
          if (burst || document.hidden) return null;
          return new Promise((resolve) => {
            const timer = setTimeout(() => resolve(null), 1000);
            requestAnimationFrame(() => { clearTimeout(timer); resolve(performance.now()); });
          });
        };
        const warmup = 6;
        const count = 48;
        const dispatch = [], intervals = [], selection = [];
        view.dispatch({ selection: { anchor: 7 } });
        let previous = await frame();
        for (let i = 0; i < warmup + count; i++) {
          const start = performance.now();
          view.dispatch({ changes: { from: 7 + i, insert: "글" }, selection: { anchor: 8 + i }, userEvent: "input.type" });
          const elapsed = performance.now() - start;
          const now = await frame();
          if (i >= warmup) {
            dispatch.push(elapsed);
            if (now !== null && previous !== null) intervals.push(now - previous);
          }
          previous = now;
        }
        for (let i = 0; i < count; i++) {
          const start = performance.now();
          view.dispatch({ selection: { anchor: 7 + i }, userEvent: "select" });
          selection.push(performance.now() - start);
        }
        return { dispatch, intervals, selection, insertions: count + warmup, lines: view.state.doc.lines };
      }
      void measure().then(
        (data) => { window.runeBenchmarkResult = data; },
        (error) => { window.runeBenchmarkResult = { failure: String(error) + " " + error.stack }; },
      );
    }, burst);
    const sample = await browser.waitUntil(() => browser.execute(() => window.runeBenchmarkResult ?? null),
      { interval: 500, timeout: 60_000, timeoutMsg: "No benchmark result" });
    if (sample.failure) throw Error(sample.failure);
    await browser.waitUntil(() => statSync(source).size === bytes + sample.insertions * Buffer.byteLength("글"),
      { timeout: 30_000, timeoutMsg: "Large manuscript did not autosave" });
    writeFileSync(join(state, "metrics.json"), JSON.stringify({
      bytes, lines: sample.lines, count: sample.dispatch.length, insertions: sample.insertions,
      cadence: burst ? "burst" : "frame",
      dispatchMs: summary(sample.dispatch), selectionMs: summary(sample.selection),
      frames: sample.intervals.length, frameIntervalMs: sample.intervals.length ? summary(sample.intervals) : null,
    }));
  });
});
