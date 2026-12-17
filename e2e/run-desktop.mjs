import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withEditorFixture } from "./editor-fixture.mjs";

const suite = process.argv[2];
assert(process.env.GITHUB_ACTIONS === "true" && process.env.DISPLAY === ":91");
if (suite === "storage") {
  for (const reason of ["readonly", "full"]) {
    await withEditorFixture(async ({ folder, settings, recovery, launch }) => {
      const dir = reason === "full" ? mkdtempSync(join(process.env.RUNE_SMALL_FS, "book-")) : folder;
      const path = join(dir, "locked.md");
      const original = "original\r\n";
      writeFileSync(path, original);
      writeFileSync(settings, JSON.stringify({ locale: "en", editorMode: "source", lastFolder: dir, openTabs: [path] }));
      try {
        if (reason === "readonly") chmodSync(path, 0o444);
        else {
          // Consume only the isolated 2 MiB tmpfs. The recovery store stays writable.
          assert.throws(() => writeFileSync(join(dir, ".fill"), Buffer.alloc(3 * 1024 * 1024)), { code: "ENOSPC" });
        }
        await launch("storage.smoke.mjs", reason);
        assert.equal(readFileSync(path, "utf8"), original);
        assert.match(readFileSync(recovery, "utf8"), /unsaved/);
        if (reason === "readonly") chmodSync(path, 0o600);
        else rmSync(join(dir, ".fill"));
        await launch("storage.smoke.mjs", "retry");
        assert.equal(readFileSync(path, "utf8"), "unsaved 한글\r\n");
        assert(!existsSync(recovery));
      } finally {
        if (reason === "full") rmSync(dir, { recursive: true, force: true });
      }
    });
  }
} else if (suite === "ime") {
  await withEditorFixture(async ({ folder, source, settings, launch }) => {
    const second = join(folder, "second.md");
    writeFileSync(source, "");
    writeFileSync(second, "second");
    writeFileSync(settings, JSON.stringify({ locale: "en", editorMode: "source", lastFolder: folder, openTabs: [source, second] }));
    await launch("ime.smoke.mjs", suite);
    assert.equal(readFileSync(second, "utf8"), "second");
  });
} else if (suite === "docking") {
  await withEditorFixture(async ({ settings, recovery, launch }) => {
    writeFileSync(settings, JSON.stringify({ locale: "en" }));
    await launch("workbench.smoke.mjs", "tearoff");
    assert.equal(JSON.parse(readFileSync(settings, "utf8")).viewWindowLayout.windows.length, 1);
    await launch("workbench.docking.smoke.mjs", "redock");
    assert.equal(JSON.parse(readFileSync(settings, "utf8")).viewWindowLayout.windows.length, 0);
    assert.match(readFileSync(recovery, "utf8"), /RC dirty buffer sentinel/);
    await launch("workbench.restore.smoke.mjs", "restart");
  });
} else if (suite === "checkout") {
  await withEditorFixture(async ({ source, launch }) => {
    writeFileSync(source, "# Original");
    await launch("workspace-git.smoke.mjs", suite);
  });
} else if (suite === "stress") {
  await withEditorFixture(async ({ folder, settings, launch }) => {
    const openTabs = Array.from({ length: 24 }, (_, i) => join(folder, i + ".md"));
    openTabs.forEach((path, i) => writeFileSync(path, "# Chapter " + i + "\n" + "가나다 Rune **text**\n".repeat(1500)));
    writeFileSync(settings, JSON.stringify({ locale: "en", editorMode: "preview", lastFolder: folder, openTabs }));
    await launch("stress.smoke.mjs", suite);
  });
} else throw new Error("Unknown desktop suite " + suite);
