import { t } from "../i18n/i18n";
import type { PaneWorkspace } from "./paneWorkspace";

export function createSessionLifecycle(options: {
  panes: Pick<PaneWorkspace, "flushSaves" | "hasDirtyTabs">;
  revision: () => number;
  recovery: { schedule(): void; flush(): Promise<void>; discard(): Promise<void>; isPaused(): boolean };
  windows: () => { prepareForShutdown(): Promise<void>; cancelShutdown(): void } | null;
  confirmDiscard: () => Promise<boolean>;
  setInert: (value: boolean) => void;
  saveSettings: () => Promise<unknown>;
  destroy: () => Promise<void>;
  showError: (error: unknown) => void;
}) {
  let restored = false;
  let closing = false;

  async function checkpoint() {
    options.recovery.schedule();
    await options.recovery.flush();
  }

  async function blur() {
    if (closing) return;
    try {
      await options.panes.flushSaves();
    } catch (error) {
      options.showError(error);
    }
    if (!closing) await checkpoint().catch(options.showError);
  }

  async function close(event: { preventDefault(): void }) {
    if (!closing && !restored && !options.panes.hasDirtyTabs()) return;
    event.preventDefault();
    if (!closing) await shutdown();
  }

  async function restart(install: () => Promise<void>) {
    if (!closing && restored) await shutdown(install);
  }

  async function shutdown(install?: () => Promise<void>) {
    closing = true;
    const restoredAtClose = restored;
    try {
      await options.panes.flushSaves();
      const revision = options.revision();
      const checkEdits = () => {
        if (options.revision() !== revision || restoredAtClose !== restored) throw new Error(t("error.closeEdited"));
      };
      if (!install && options.panes.hasDirtyTabs() && !(await options.confirmDiscard())) {
        closing = false;
        return;
      }
      checkEdits();
      options.setInert(true);
      if (restoredAtClose) {
        await options.windows()?.prepareForShutdown();
        checkEdits();
        await options.saveSettings();
        checkEdits();
        if (install) {
          // The installer may terminate Rune before a close event can run.
          await checkpoint();
          if (options.recovery.isPaused() && options.panes.hasDirtyTabs()) {
            throw new Error(t("recovery.paused", { msg: t("update.installFailed") }));
          }
        } else {
          await options.recovery.discard();
        }
        checkEdits();
      }
      if (install) await install();
      else await options.destroy();
    } catch (error) {
      options.setInert(false);
      options.windows()?.cancelShutdown();
      options.showError(error);
      // A failed destroy or a late edit can follow a successful discard.
      try { await checkpoint().catch(options.showError); }
      finally { closing = false; }
    }
  }

  return { close, restart, blur, markRestored: () => { restored = true; } };
}
