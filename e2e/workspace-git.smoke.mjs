import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const folder = join(process.env.RUNE_WDIO_STATE_DIR, "Book");
const source = join(folder, "chapter.md");
const git = (...args) => execFileSync("git", ["-C", folder, "-c", "user.name=Rune QA", "-c", "user.email=qa@example.invalid", ...args],
  { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
const n = 150;
const names = prefix => Array.from({ length: n }, (_, i) => prefix + i);

async function checkIndex(part, title, conflict = false) {
  const paths = [source, ...names(part).map(name => join(folder, part, name + ".md"))].sort();
  const headings = [title, ...names(part)].sort();
  const same = (a, b) => a.length === b.length && a.sort().every((s, i) => s === b[i]);
  let last;
  try {
    await browser.waitUntil(async () => {
      last = await browser.execute(() => {
        const api = window.__RUNE_EDITOR_TEST__;
        return { ...api.workspace(), text: api.view().state.doc.toString() };
      });
      return last.conflict === conflict && last.text === (conflict ? "draft" : "# " + title)
        && same(last.paths, paths) && same(last.headings, headings) && same(last.targets, headings);
    }, { timeout: 20_000, interval: 200, timeoutMsg: "Inconsistent index after checkout of " + part });
  } catch (error) {
    console.log("Last snapshot", JSON.stringify(last));
    throw error;
  }
}
function populate(part, title) {
  const dir = join(folder, part);
  mkdirSync(dir);
  for (const name of names(part)) writeFileSync(join(dir, name + ".md"), "# " + name);
  writeFileSync(source, "# " + title);
  git("add", ".");
  git("commit", "-qm", part);
}

describe("checkout and bulk updates", () => {
  it("reconciles the tree, link targets and open tabs without overwriting an intervening edit", async () => {
    await $('html[data-wdio-ready="true"]').waitForExist();
    git("init", "-q", "-b", "one");
    populate("First", "Original");
    await checkIndex("First", "Original");
    git("switch", "-qc", "two");
    rmSync(join(folder, "First"), { recursive: true });
    populate("Second", "Changed");
    await checkIndex("Second", "Changed");
    for (const branch of ["one", "two", "one"]) git("switch", "-q", branch);
    await checkIndex("First", "Original");
    // Hold a dirty buffer while an external atomic replace invalidates its saved revision.
    await browser.execute(() => {
      const view = window.__RUNE_EDITOR_TEST__.view();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "draft" } });
    });
    writeFileSync(source + ".new", "# External");
    renameSync(source + ".new", source);
    await checkIndex("First", "External", true);
    git("restore", "chapter.md");
    git("switch", "-q", "two");
    await checkIndex("Second", "Changed", true);
    await browser.pause(1100);
    expect(readFileSync(source, "utf8")).toBe("# Changed");
    expect(readFileSync(process.env.RUNE_WDIO_HOT_EXIT_PATH, "utf8")).toContain("draft");
    console.log("Verified checkout across 150 deletions, 150 additions, dirty conflict and external replacement");
  });

  it("uses the new chapter order when checkout changes only the project manifest", async () => {
    const manifest = join(folder, ".rune-project.json");
    const save = (title, files) => {
      writeFileSync(manifest, JSON.stringify({ version: 1, title, files }));
      git("add", ".rune-project.json");
      git("commit", "-qm", title);
    };
    const files = ["Second/Second0.md", "Second/Second1.md"];
    save("First order", files);
    git("switch", "-qc", "reverse");
    save("Reversed", [...files].reverse());
    git("switch", "-q", "two");
    await browser.execute(() => window.__RUNE_EDITOR_TEST__.openProject());
    const title = () => browser.execute(() => document.querySelector(".project-title")?.value);
    await browser.waitUntil(async () => await title() === "First order");
    git("switch", "-q", "reverse");
    await browser.waitUntil(async () => await title() === "Reversed");
    await browser.execute(() => {
      [...document.querySelectorAll(".project-actions button")].find((item) => item.textContent === "Publish").click();
    });
    const output = join(folder, "exports", "Reversed.html");
    await browser.waitUntil(() => existsSync(output));
    const published = readFileSync(output, "utf8");
    expect(published.indexOf("Second1")).toBeGreaterThan(-1);
    expect(published.indexOf("Second0")).toBeGreaterThan(published.indexOf("Second1"));
    expect(existsSync(join(folder, "exports", "First order.html"))).toBe(false);
    console.log("Verified publication order after manifest-only checkout");
  });
});
