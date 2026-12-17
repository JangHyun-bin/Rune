import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { withEditorFixture } from "./editor-fixture.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = join(root, "fixtures", "publication");
const python = process.platform === "win32" ? "python" : "python3";
await withEditorFixture(async ({ folder, settings, launch }) => {
  const source = join(folder, "intro.md");
  const project = JSON.parse(readFileSync(join(fixture, "project.json"), "utf8"));
  writeFileSync(settings, JSON.stringify({ locale: "en", editorMode: "source", lastFolder: folder, openTabs: [source] }));
  for (const name of [...project.files, "compact.csl", "sources.bib"]) copyFileSync(join(fixture, name), join(folder, name));
  mkdirSync(join(folder, "art"));
  copyFileSync(join(root, "src-tauri", "icons", "32x32.png"), join(folder, "art", "cover A.png"));
  const print = process.env.RUNE_GTK_PRINT === "1";
  if (print && (process.env.GITHUB_ACTIONS !== "true" || process.env.DISPLAY !== ":91")) throw Error("An isolated print desktop is required");
  if (print) project.publishing.profiles[0].pageSize = process.env.RUNE_PRINT_PAPER;
  for (const format of print ? ["pdf"] : ["html", "docx", "epub"]) {
    project.publishing.profiles[0].format = format;
    writeFileSync(join(folder, ".rune-project.json"), JSON.stringify(project));
    await launch("publication.smoke.mjs", format);
  }
  if (print) return;
  const output = join(folder, "exports");
  try {
    execFileSync(python, [join(root, "tools/verify-publication.py"), output], { stdio: "inherit" });
  } finally {
    if (process.env.RUNE_GOLDEN_REPORT_DIR) {
      const copy = mkdtempSync(join(process.env.RUNE_GOLDEN_REPORT_DIR, "publication-"));
      cpSync(output, copy, { recursive: true });
      console.log("Publication copies", copy);
    }
  }
});
