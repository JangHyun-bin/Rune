import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { openUrl } from "@tauri-apps/plugin-opener";
import { t } from "../i18n/i18n";
import type { SettingsPanel } from "./settingsPanel";
import type { UpdatePanel } from "./updatePanel";

const releases = "https://github.com/JangHyun-bin/Rune/releases/latest";

export function createUpdateController(options: {
  banner: UpdatePanel;
  settings: Pick<SettingsPanel, "setUpdateStatus" | "close">;
  manualInstall: boolean;
  restart: (install: () => Promise<void>) => Promise<void>;
  showError: (message: string) => void;
}) {
  const { banner, settings } = options;
  let busy = false;
  let pending: Update | null = null;

  function dismiss(update: Update) {
    if (update !== pending) return;
    pending = null;
    void update.close().catch(console.warn);
  }

  async function install(update: Update) {
    if (busy || update !== pending) return;
    busy = true;
    pending = null;
    banner.setDownloading();
    try {
      await update.download();
      await options.restart(async () => {
        try {
          await update.install();
          await relaunch();
        } catch {
          throw new Error(t("update.installFailed"));
        }
      });
    } catch {
      options.showError(t("update.installFailed"));
    } finally {
      banner.hide();
      busy = false;
      await update.close().catch(console.warn);
    }
  }

  return async function checkForUpdates(manual: boolean) {
    if (busy) return;
    busy = true;
    try {
      const update = await check();
      if (pending) dismiss(pending);
      if (!update) {
        banner.hide();
        if (manual) settings.setUpdateStatus(t("update.upToDate"));
        return;
      }
      if (manual) {
        settings.setUpdateStatus("");
        settings.close();
      }
      if (options.manualInstall) {
        banner.showManual(update.version, () => void openUrl(releases).catch(() => options.showError(t("update.failed"))));
        await update.close().catch(console.warn);
      } else {
        pending = update;
        banner.showAuto(update.version, () => install(update), () => dismiss(update));
      }
    } catch {
      if (manual) settings.setUpdateStatus(t("update.failed"));
    } finally {
      busy = false;
    }
  };
}
