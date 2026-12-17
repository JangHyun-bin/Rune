import { t } from "../i18n/i18n";
import type { commands, Result, Settings, StoredSettings } from "../ipc/bindings";
import { isMigratableViewWindowLayout } from "../workbench/viewWindowLayout";
import { isMigratableWorkbenchLayout, normalizeWorkbenchLayout } from "../workbench/workbenchLayout";
import { createSettingsSaveScheduler } from "./layoutSettings";
import { normalizeSavedLayouts } from "./namedLayouts";
import { parsePaneWorkspaceSnapshot } from "./panePersistence";

function losesPaneData(value: unknown): boolean {
  if (value == null) return false;
  const parsed = parsePaneWorkspaceSnapshot(value);
  return !parsed || parsed.panes.length !== (value as { panes: unknown[] }).panes.length;
}

function hasUnsupportedLayout(settings: Settings): boolean {
  const { workbenchLayout, viewWindowLayout, paneLayout, namedLayouts } = settings;
  if (workbenchLayout != null && !isMigratableWorkbenchLayout(workbenchLayout)) return true;
  if (viewWindowLayout != null && !isMigratableViewWindowLayout(viewWindowLayout, normalizeWorkbenchLayout(workbenchLayout))) return true;
  if (losesPaneData(paneLayout)) return true;
  if (namedLayouts == null) return false;
  return !Array.isArray(namedLayouts) || normalizeSavedLayouts(namedLayouts).length !== namedLayouts.length
    || namedLayouts.some((layout) => losesPaneData(layout.paneLayout));
}

export function createSettingsSession<T extends Settings>(options: {
  files: Pick<typeof commands, "saveSettings" | "preserveSettings">;
  snapshot: () => T;
  onSaved: (settings: T) => void;
  showError: (message: string) => void;
}) {
  let revision: string | null = null;
  let writable = false;
  let writes = Promise.resolve(false);

  async function start(result: Result<StoredSettings>) {
    if (result.status === "error") {
      options.showError(t("settings.paused", { msg: result.error }));
      return;
    }
    let { preservedPath } = result.data;
    // Rust keeps raw layout JSON for the frontend's versioned migrations.
    // Preserve the source bytes if any frontend parser would drop a layout.
    if (!preservedPath && result.data.revision && hasUnsupportedLayout(result.data.settings)) {
      const backup = await options.files.preserveSettings(result.data.revision);
      if (backup.status === "error") {
        options.showError(t("settings.paused", { msg: backup.error }));
        return;
      }
      preservedPath = backup.data;
    }
    if (preservedPath) options.showError(t("settings.preserved", { path: preservedPath }));
    revision = result.data.revision;
    writable = true;
  }

  function write(): Promise<boolean> {
    if (!writable) return Promise.resolve(false);
    const settings = options.snapshot();
    writes = writes.catch(() => false).then(async () => {
      if (!writable) return false;
      const result = await options.files.saveSettings(settings, revision);
      if (result.status === "error") throw new Error(result.error);
      if (result.data === null) {
        writable = false;
        throw new Error(t("settings.changed"));
      }
      revision = result.data;
      options.onSaved(settings);
      return true;
    });
    return writes;
  }

  const scheduler = createSettingsSaveScheduler(() => {
    void write().catch((error) => options.showError(t("error.save", { msg: String(error) })));
  }, 500);

  return {
    start,
    schedule: scheduler.schedule,
    saveNow: scheduler.saveNow,
    enable: scheduler.enable,
    saveForShutdown() {
      scheduler.cancel();
      return write();
    },
  };
}
