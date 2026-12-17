import { globSync, readFileSync } from "node:fs";
import { strict as assert } from "node:assert";

const scripts = globSync("dist/**/*.js");
assert(scripts.length, "Missing production JavaScript");
for (const path of scripts) {
  assert.doesNotMatch(
    readFileSync(path, "utf8"),
    /__RUNE_(EDITOR_TEST|DOCKING_RELEASE_GATE|NATIVE_DOCK_DRAG)__/,
    "Test-only controls in " + path,
  );
}
console.log("Checked", scripts.length, "production scripts for WebDriver controls");
