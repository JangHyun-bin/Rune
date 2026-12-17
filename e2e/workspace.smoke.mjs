import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const state = process.env.RUNE_WDIO_STATE_DIR;
const folder = join(state, "Book");
const part = join(folder, "Part");
const entry = join(part, "entry.MARKDOWN");

async function waitForWorkspace(predicate, message) {
  let latest;
  try {
    await browser.waitUntil(async () => {
      latest = await browser.execute(() => {
        const editor = window.__RUNE_EDITOR_TEST__;
        return { ...editor.workspace(), text: editor.view().state.doc.toString() };
      });
      return predicate(latest);
    }, { timeout: 15_000, interval: 100, timeoutMsg: message });
  } catch (error) {
    throw Error(message + " " + JSON.stringify(latest), { cause: error });
  }
}

describe("external workspace changes", () => {
  it("keeps the visible tree, open draft, headings and link targets consistent", async () => {
    await $('html[data-wdio-ready="true"]').waitForExist();
    await waitForWorkspace((s) => s.paths.length === 2 && s.targets.includes("Initial"), "Initial index");
    const tmp = join(part, ".rune-write");
    writeFileSync(tmp, "# Replaced\n");
    renameSync(tmp, entry);
    await waitForWorkspace((s) => s.text === "# Replaced\n" && s.targets.includes("Replaced")
      && s.headings.includes("Replaced") && !s.headings.includes("Initial"), "Atomic replacement");

    const extra = join(part, "new.md");
    writeFileSync(extra, "# Added");
    writeFileSync(extra, "# Latest");
    await waitForWorkspace((s) => s.paths.length === 3 && s.headings.includes("Latest")
      && s.targets.includes("Latest") && !s.targets.includes("Added"), "Burst of external edits");

    await browser.execute(() => {
      const view = window.__RUNE_EDITOR_TEST__.view();
      view.dispatch({ changes: { from: 0, insert: "Unpublished " } });
    });
    const renamed = join(folder, "Renamed");
    renameSync(part, renamed);
    await waitForWorkspace((s) => s.conflict && s.text.startsWith("Unpublished ")
      && s.paths.length === 3 && s.paths.filter((p) => p.includes("Renamed")).length === 2
      && s.targets.includes("Replaced") && s.targets.includes("Latest"), "Parent folder rename");
    expect(readFileSync(join(renamed, "entry.MARKDOWN"), "utf8")).toBe("# Replaced\n");
    rmSync(renamed, { recursive: true });
    await waitForWorkspace((s) => s.paths.length === 1 && s.headings.join() === "Home"
      && s.targets.join() === "Home" && s.conflict && s.text.startsWith("Unpublished "), "Directory deletion");
    expect(existsSync(entry)).toBe(false);
    const recovery = join(state, "hot-exit.json");
    await browser.waitUntil(() => existsSync(recovery) && readFileSync(recovery, "utf8").includes("Unpublished "),
      { timeout: 10_000, interval: 100, timeoutMsg: "Recovery snapshot did not keep the deleted draft" });
  });
});
