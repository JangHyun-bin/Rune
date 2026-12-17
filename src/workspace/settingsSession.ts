import { t } from "../i18n/i18n";
import type { commands, Result, Settings, StoredSettings } from "../ipc/bindings";
import { createSettingsSaveScheduler } from "./layoutSettings";

export function createSettingsSession<T extends Settings>(options: {
  files: Pick<typeof commands, "saveSettings">;
  snapshot: () => T;
  onSaved: (settings: T) => void;
  showError: (message: string) => void;
}) {
  let revision: string | null = null;
  let writable = false;
  let writes = Promise.resolve(false);

  function start(result: Result<StoredSettings>) {
    if (result.status === "error") {
      options.showError(t("settings.paused", { msg: result.error }));
      return;
    }
    const { preservedPath } = result.data;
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
