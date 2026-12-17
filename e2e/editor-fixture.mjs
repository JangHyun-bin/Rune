import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const linux = process.platform === "linux";
const binary = process.env.RUNE_WDIO_BINARY ?? join(root, "src-tauri", "target", "debug", process.platform === "win32" ? "rune.exe" : "rune");

const driverPort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.on("error", reject);
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

export async function withEditorFixture(run) {
  if (!existsSync(binary)) throw new Error("Build the Rune smoke app with the webdriver feature first.");
  const state = realpathSync(mkdtempSync(join(tmpdir(), "rune-editor-")));
  const folder = join(state, "Book");
  const source = join(folder, "chapter.md");
  const settings = join(state, "settings.json");
  const recovery = join(state, "hot-exit.json");
  mkdirSync(folder);
  writeFileSync(settings, JSON.stringify({
    locale: "en", editorMode: "source", lastFolder: folder, openTabs: [source],
  }));
  const launch = async (spec, phase, app = binary) => {
    if (!existsSync(app)) throw new Error("Missing fixture binary: " + app);
    const config = linux && process.env.RUNE_EMBEDDED_DESKTOP !== "1" ? "wdio.linux.conf.mjs" : "wdio.editor.conf.mjs";
    const child = spawnSync(process.execPath, [
      join(root, "node_modules", "@wdio", "cli", "bin", "wdio.js"),
      "run", config, "--spec", join(root, "e2e", spec),
    ], {
      cwd: root, stdio: "inherit",
      env: {
        ...process.env, RUNE_WDIO_STATE_DIR: state, RUNE_WDIO_SETTINGS_PATH: settings,
        RUNE_WDIO_HOT_EXIT_PATH: recovery, RUNE_EDITOR_PHASE: phase,
        RUNE_WDIO_BINARY: app, RUNE_WDIO_PORT: String(await driverPort()),
      },
    });
    if (child.error || child.status !== 0) throw child.error ?? new Error("Editor run failed during " + phase);
  };
  try {
    await run({ folder, source, state, settings, recovery, launch });
  } finally {
    rmSync(state, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
}
