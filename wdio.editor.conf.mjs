import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

// Launch only the fixture process. Ending it without a close request exercises
// crash recovery, including a real second launch with the same isolated data.
const binary = process.env.RUNE_WDIO_BINARY;
const port = Number(process.env.RUNE_WDIO_PORT);
let child;

async function stopApp() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

export const config = {
  hostname: "127.0.0.1",
  port,
  path: "/",
  specs: ["./e2e/editor.smoke.mjs"],
  maxInstances: 1,
  capabilities: [{ browserName: "tauri", "tauri:options": { application: binary } }],
  logLevel: "warn",
  framework: "jasmine",
  reporters: ["spec"],
  waitforTimeout: 15_000,
  connectionRetryTimeout: 90_000,
  connectionRetryCount: 1,
  jasmineOpts: { defaultTimeoutInterval: 90_000 },
  async beforeSession() {
    if (!binary || !port || !process.env.RUNE_WDIO_STATE_DIR) throw Error("Start this spec through the fixture runner.");
    child = spawn(binary, [], {
      env: { ...process.env, TAURI_WEBDRIVER_PORT: String(port), WDIO_EMBEDDED_SERVER: "true" },
      stdio: "inherit",
    });
    try {
      await once(child, "spawn");
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && child.exitCode === null) {
        const ready = await fetch("http://127.0.0.1:" + port + "/status", { signal: AbortSignal.timeout(1000) }).catch(() => null);
        if (ready?.ok && (await ready.json()).value?.ready) return;
        await delay(100);
      }
      throw new Error("Rune WebDriver did not become ready");
    } catch (error) {
      await stopApp();
      throw error;
    }
  },
  afterSession: stopApp,
};
