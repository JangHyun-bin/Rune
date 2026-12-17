import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { strict as assert } from "node:assert";

const { values } = parseArgs({ options: {
  tag: { type: "string" },
  "windows-config": { type: "boolean" },
  "package-check": { type: "boolean" },
} });
const read = path => readFileSync(path, "utf8");
const json = path => JSON.parse(read(path));
const field = (block, key) => block?.match(new RegExp('^' + key + '\\s*=\\s*"([^"]+)"', "m"))?.[1];

const { name, version } = json("package.json");
const lock = json("package-lock.json");
const cargo = read("src-tauri/Cargo.toml").split(/^\[/m).find(block => block.startsWith("package]"));
const locked = read("src-tauri/Cargo.lock").split(/^\[\[package\]\]/m)
  .filter(block => field(block, "name") === name);
assert.equal(field(cargo, "name"), name, "Cargo package name");
assert.equal(locked.length, 1, "Expected one Rune package in Cargo.lock");
for (const [path, value] of Object.entries({
  "package-lock.json": lock.version,
  "package-lock.json root package": lock.packages[""].version,
  "src-tauri/tauri.conf.json": json("src-tauri/tauri.conf.json").version,
  "src-tauri/Cargo.toml": field(cargo, "version"),
  "src-tauri/Cargo.lock": field(locked[0], "version"),
})) {
  assert.equal(value, version, path + " must match package.json");
}
if (values.tag !== undefined) assert.equal(values.tag, "v" + version, "Release tag must match package.json");

// Keep the same ProductVersion for the unsigned package check and the signed updater release.
const parts = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.([1-9]\d*))?$/.exec(version);
assert(parts, "Expected a stable version or a numbered release candidate");
const numbers = parts.slice(1).map(part => Number(part ?? 0));
assert(numbers.every((n, i) => n <= (i < 2 ? 255 : 65535)), "MSI version component out of range");
const wix = { version: numbers.join(".") };
console.log("Rune", version, "MSI ProductVersion", wix.version);

if (values["package-check"] || values["windows-config"]) {
  const dryRun = values["package-check"];
  assert(!(dryRun && values["windows-config"]), "Cannot combine package check and release configs");
  const bundle = { windows: { wix } };
  if (dryRun) {
    bundle.createUpdaterArtifacts = false;
    if (process.platform === "darwin") bundle.macOS = { signingIdentity: "-" };
  }
  const path = dryRun ? "runner-tauri-package-check.conf.json" : "runner-tauri-windows.conf.json";
  writeFileSync(path, JSON.stringify({ bundle }) + "\n");
}
