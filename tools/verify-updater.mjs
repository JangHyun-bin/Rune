// Exercise the real 1.0.3 update banner and installer against a disposable
// loopback feed. The production bundle and the public update channel are never edited.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { remote } from "webdriverio";

const windows = process.platform === "win32";
const signed = process.argv[2] === "--signed";
assert(signed || process.argv[2] === "--ephemeral");
assert(process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_TEMP);
assert(windows || process.platform === "linux");
const temp = mkdtempSync(join(process.env.RUNNER_TEMP, "rune-upgrade-"));
const previous = resolve("tools/.out/upgrade");
const read = path => readFileSync(path, "utf8").trim();
const json = path => JSON.parse(read(path));
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const version = json("package.json").version;
const config = json(join(previous, "src-tauri/tauri.smoke.conf.json"));
const release = json("src-tauri/tauri.conf.json");
const old = json(join(previous, "src-tauri/tauri.conf.json"));
assert.equal(old.version, "1.0.3");
assert.equal(old.plugins.updater.pubkey, release.plugins.updater.pubkey);
const pkg = resolve("src-tauri/target/release/bundle", windows
  ? "nsis/Rune_" + version + "_x64-setup.exe" : "appimage/Rune_" + version + "_amd64.AppImage");
assert(existsSync(pkg));
const target = windows ? join(process.env.LOCALAPPDATA, "Rune/rune.exe") : join(temp, "Rune.AppImage");
const priorName = windows ? "Rune_1.0.3_x64-setup.exe" : "Rune_1.0.3_amd64.AppImage";
const prior = windows ? join(temp, priorName) : target;
execFileSync("curl", ["--retry", "3", "-fsSL", "https://github.com/JangHyun-bin/Rune/releases/download/v1.0.3/" + priorName, "-o", prior]);
assert.equal(digest(prior), windows ? "cc917a02bc34dc6426971f8cf253d26d4461081e133aed21072af20165ee11cb"
  : "840378b83568bccf622ed25942db919ccd7e075276f0487e81e09c1396675219");
if (windows) {
  assert(!existsSync(target), "Prior install must have been removed");
  execFileSync(prior, ["/S"], { timeout: 120_000 });
} else execFileSync("chmod", ["+x", prior]);
const before = digest(target);
const expected = windows ? null : digest(pkg);
let publicKey = release.plugins.updater.pubkey;
let signature;
if (signed) {
  signature = read(pkg + ".sig");
} else {
  // Use a test-only key that cannot sign a real Rune update.
  const key = join(temp, "ephemeral.key");
  const copy = join(temp, basename(pkg));
  const cli = resolve("node_modules/@tauri-apps/cli/tauri.js");
  const sign = args => execFileSync(process.execPath, [cli, "signer", ...args], {
    env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" }, stdio: "ignore",
  });
  try {
    sign(["generate", "--ci", "--write-keys", key]);
    publicKey = read(key + ".pub");
    writeFileSync(copy, readFileSync(pkg));
    sign(["sign", "-f", key, copy]);
    signature = read(copy + ".sig");
  } finally { rmSync(key, { force: true }); }
}

let feed;
let requests = 0;
let truncated = true;
const server = createServer((req, res) => {
  if (req.url === "/latest.json") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify(feed));
  }
  if (req.url === "/" + basename(pkg)) {
    requests++;
    if (truncated) return res.end("incomplete download");
    return createReadStream(pkg).pipe(res);
  }
  res.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + server.address().port;
const platform = windows ? "windows-x86_64" : "linux-x86_64";
const payload = { url: base + "/" + basename(pkg), signature };
feed = { version, notes: "Isolated update verification", platforms: {
  [platform]: payload, [platform + (windows ? "-nsis" : "-appimage")]: payload,
} };
config.plugins = { updater: { endpoints: [base + "/latest.json"], pubkey: publicKey, dangerousInsecureTransportProtocol: true } };
const overlay = join(temp, "probe.json");
writeFileSync(overlay, JSON.stringify(config));
const settings = join(temp, "settings.json");
const recovery = join(temp, "hot-exit.json");
writeFileSync(settings, JSON.stringify({ locale: "en", editorMode: "source", openTabs: [] }));
const debug = join(previous, "src-tauri/target/debug", windows ? "rune.exe" : "rune");
const env = {
  ...process.env, RUNE_WDIO_SETTINGS_PATH: settings, RUNE_WDIO_HOT_EXIT_PATH: recovery,
  ...(windows ? { WDIO_EMBEDDED_SERVER: "true", TAURI_WEBDRIVER_PORT: "4445" }
    : { APPIMAGE: target, APPIMAGE_EXTRACT_AND_RUN: "1", XDG_CONFIG_HOME: join(temp, "config") }),
};
async function waitFor(predicate, message, timeout = 35_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await predicate()) return;
    await delay(200);
  }
  throw Error(message);
}
async function exercise() {
  const port = windows ? 4445 : 4444;
  const processHandle = spawn(windows ? debug : join(homedir(), ".cargo/bin/tauri-driver"), [], { env, stdio: "inherit" });
  let client;
  try {
    await waitFor(async () => {
      if (processHandle.exitCode !== null) throw Error("Update client exited before WebDriver started");
      return fetch("http://127.0.0.1:" + port + "/status", { signal: AbortSignal.timeout(1500) })
        .then(res => res.ok).catch(() => false);
    }, "No WebDriver");
    client = await remote({
      hostname: "127.0.0.1", port, path: "/", logLevel: "warn",
      connectionRetryTimeout: 15_000, connectionRetryCount: 0,
      capabilities: { ...(windows ? { browserName: "tauri" } : {}), "tauri:options": { application: debug } },
    });
    assert.equal(await client.execute(() => window.__TAURI__.app.getVersion()), "1.0.3");
    const button = await client.$(".update-banner:not(.hidden) .btn-primary");
    await button.waitForDisplayed({ timeout: 20_000 });
    const count = requests;
    await client.execute(() => { setTimeout(() => document.querySelector(".update-banner .btn-primary").click(), 50); });
    await waitFor(() => requests > count, "The app did not request the updater payload");
    if (truncated) {
      await (await client.$(".error-banner:not(.hidden)")).waitForDisplayed({ timeout: 20_000 });
      assert.equal(digest(target), before);
      console.log("Verified rejection of a truncated updater download");
    } else {
      await waitFor(() => {
        try { return windows ? digest(target) !== before : digest(target) === expected; }
        catch { return false; }
      }, "No installed update", 100_000);
      console.log("Verified " + platform + " signed replacement of Rune 1.0.3 with " + version);
    }
  } finally {
    if (truncated && client) await client.deleteSession().catch(() => {});
    if (processHandle.exitCode === null) processHandle.kill();
    await delay(900);
  }
}
try {
  execFileSync(process.execPath, ["node_modules/@tauri-apps/cli/tauri.js", "build", "--debug", "--no-bundle",
    "--features", "webdriver", "--config", overlay, "--", "--locked"], {
    cwd: previous, env: { ...process.env, VITE_WDIO: "1" }, stdio: "inherit",
  });
  await exercise();
  truncated = false;
  await exercise();
  if (windows) {
    execFileSync("pwsh", ["-NoProfile", "-File", "tools/verify-installed-update.ps1"], { stdio: "inherit" });
  } else {
    assert.equal(digest(target), expected);
  }
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
