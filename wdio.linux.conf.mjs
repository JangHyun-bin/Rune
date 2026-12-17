import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, realpathSync, rmSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const binary = process.env.RUNE_WDIO_BINARY ?? join(root, "src-tauri", "target", "debug", "rune");
let driver;
let ownerDir;

export const config = {
  hostname: "127.0.0.1",
  port: 4444,
  specs: ["./e2e/workbench.smoke.mjs"],
  maxInstances: 1,
  capabilities: [{ "tauri:options": { application: binary } }],
  logLevel: "warn",
  framework: "jasmine",
  reporters: ["spec"],
  waitforTimeout: 15_000,
  connectionRetryTimeout: 90_000,
  connectionRetryCount: 2,
  jasmineOpts: { defaultTimeoutInterval: 90_000 },
  beforeSession() {
    ownerDir = mkdtempSync(join(tmpdir(), "rune-driver-"));
    driver = spawn(join(homedir(), ".cargo", "bin", "tauri-driver"), [], {
      stdio: "inherit",
      env: { ...process.env, RUNE_WDIO_PID_PATH: join(ownerDir, "pid") },
    });
  },
  afterTest() {
    const pid = Number(readFileSync(join(ownerDir, "pid"), "utf8"));
    if (!Number.isSafeInteger(pid) || pid < 2 || realpathSync("/proc/" + pid + "/exe") !== realpathSync(binary)) {
      throw new Error("Cannot identify the Rune test process");
    }
    process.kill(pid, "SIGKILL");
  },
  async afterSession() {
    if (ownerDir) rmSync(ownerDir, { recursive: true, force: true });
    if (!driver || driver.exitCode !== null) return;
    driver.kill();
    await once(driver, "exit");
  },
};
