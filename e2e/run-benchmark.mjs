import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { platform, arch } from "node:os";
import { withEditorFixture } from "./editor-fixture.mjs";

function manuscript(mib) {
  const paragraph = "A paragraph about a river and the light through the trees. " +
    "한글과 English를 함께 쓰는 원고. **강조**와 *기울임*을 포함한 여러 줄의 본문.\n";
  const section = [
    "## Measurements", paragraph.repeat(14), "Inline $E=mc^2$ and `x + y`.", "",
    "| name | value |", "| --- | ---: |", "| Rune | 3.14 |", "",
    "```ts", "const formula = '$code$';", "```", "", paragraph.repeat(14), "",
  ].join("\n");
  const prefix = "# Bench\n\n";
  const bytes = mib * 1024 * 1024;
  const remaining = bytes - Buffer.byteLength(prefix);
  const copies = Math.floor(remaining / Buffer.byteLength(section));
  const padding = remaining - copies * Buffer.byteLength(section);
  return prefix + section.repeat(copies) + "x".repeat(padding);
}

const sizes = (process.env.RUNE_BENCH_MIB ?? "1,5,10").split(",").map(Number);
const modes = (process.env.RUNE_BENCH_MODES ?? "source,preview").split(",");
const report = { platform: platform(), arch: arch(), results: [] };
for (const mib of sizes) {
  if (!Number.isSafeInteger(mib) || mib < 1 || mib > 32) throw Error("Use integer sizes from 1 to 32 MiB.");
  for (const editorMode of modes) {
    if (!["source", "preview", "split"].includes(editorMode)) throw Error("Invalid editor mode.");
    await withEditorFixture(async ({ source, state, settings, launch }) => {
      const initial = manuscript(mib);
      writeFileSync(source, initial);
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), editorMode }));
      await launch("editor.bench.mjs", editorMode);
      const sample = JSON.parse(readFileSync(join(state, "metrics.json"), "utf8"));
      const final = readFileSync(source, "utf8");
      if (initial.slice(0, 7) + "글".repeat(sample.insertions) + initial.slice(7) !== final) {
        throw Error("Autosaved manuscript differs from the benchmark edits.");
      }
      const result = { mib, editorMode, ...sample };
      report.results.push(result);
      console.log("RUNE_BENCH", JSON.stringify(result));
      if (process.env.RUNE_BENCH_REPORT) writeFileSync(process.env.RUNE_BENCH_REPORT, JSON.stringify(report, null, 2) + "\n");
    });
  }
}
