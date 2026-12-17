import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { withEditorFixture } from "./editor-fixture.mjs";

await withEditorFixture(async ({ folder, source, state, recovery, launch }) => {
  mkdirSync(join(folder, "Part"));
  writeFileSync(source, "# Original\r\n\r\n[More](Part/other.MARKDOWN)\r\n");
  writeFileSync(join(folder, "Part", "other.MARKDOWN"), "[Chapter](../chapter.md)");
  writeFileSync(join(folder, ".rune-project.json"), JSON.stringify({
    version: 1, title: "Example", files: ["chapter.md", "Part/other.MARKDOWN"],
  }));
  const incompatible = JSON.stringify({ version: 19, draft: "Keep this version intact." });
  writeFileSync(recovery, incompatible);

  await launch("editor.smoke.mjs", "edit");
  const copies = readdirSync(state).filter((name) => name.startsWith("hot-exit-unrecognized-"));
  assert.equal(copies.length, 1);
  assert.equal(readFileSync(join(state, copies[0]), "utf8"), incompatible);
  assert.equal(readFileSync(source, "utf8"), "# External\r\n");
  const pending = JSON.parse(readFileSync(recovery, "utf8"));
  assert.ok(pending.panes.some((pane) => pane.tabs.some((tab) => tab.currentText.includes("Local draft"))));
  await launch("editor.smoke.mjs", "restore");
  assert.equal(readFileSync(source, "utf8"), "# External\r\n");
  assert.equal(readFileSync(join(state, copies[0]), "utf8"), incompatible);
});

await withEditorFixture(async ({ folder, source, settings, launch }) => {
  const part = join(folder, "Part");
  const entry = join(part, "entry.MARKDOWN");
  mkdirSync(part);
  writeFileSync(source, "# Home\n");
  writeFileSync(entry, "# Initial\n");
  writeFileSync(settings, JSON.stringify({ locale: "en", editorMode: "source", lastFolder: folder, openTabs: [entry] }));
  await launch("workspace.smoke.mjs", "external-files");
});

for (const original of [
  Buffer.from([0xff, 0xfe, 0x31]),
  Buffer.from('{ "locale": "en", "theme": "light", "viewWindowLayout": { "version": 99 }, "workbenchLayout": { "version": 7 } }\n'),
]) await withEditorFixture(async ({ settings, state, launch }) => {
  writeFileSync(settings, original);
  await launch("settings.smoke.mjs", "settings");
  const copies = readdirSync(state).filter((name) => name.startsWith("settings-unrecognized-"));
  assert.equal(copies.length, 1);
  assert.deepEqual(readFileSync(join(state, copies[0])), original);
  assert.equal(readFileSync(settings, "utf8"), '{"theme":"dark","changedExternally":true}');
});

await withEditorFixture(async ({ settings, recovery, launch }) => {
  writeFileSync(settings, JSON.stringify({ locale: "en", editorMode: "source", openTabs: [] }));
  await launch("update-recovery.smoke.mjs", "checkpoint");
  const snapshot = JSON.parse(readFileSync(recovery, "utf8"));
  assert.equal(snapshot.panes[0].tabs[0].path, null);
  assert.equal(snapshot.panes[0].tabs[0].currentText, "update 전 초안");
  await launch("update-recovery.smoke.mjs", "relaunch");
});

if (process.env.RUNE_LEGACY_BINARY) {
  await withEditorFixture(async ({ folder, settings, source, recovery, launch }) => {
    const other = join(folder, "한글.md");
    writeFileSync(source, "# Original\r\n");
    writeFileSync(other, "Before upgrade");
    writeFileSync(settings, JSON.stringify({
      theme: "light", locale: "en", editorMode: "source", lastFolder: folder, openTabs: [source, other],
    }));
    await launch("upgrade.smoke.mjs", "legacy", process.env.RUNE_LEGACY_BINARY);
    const snapshot = JSON.parse(readFileSync(recovery, "utf8"));
    assert.equal(snapshot.version, 1);
    writeFileSync(other, "External revision");
    await launch("upgrade.smoke.mjs", "upgrade");
    assert.equal(readFileSync(source, "utf8"), "# Original\r\n");
    assert.equal(readFileSync(other, "utf8"), "External revision");
    assert.deepEqual(JSON.parse(readFileSync(recovery, "utf8")).panes, snapshot.panes);
    await launch("upgrade.smoke.mjs", "reopen");
  });
}
