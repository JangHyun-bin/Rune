import { t } from "../i18n/i18n";
import type { PaneWorkspace } from "./paneWorkspace";

export function createSessionLifecycle(options: {
  panes: Pick<PaneWorkspace, "flushSaves" | "hasDirtyTabs">;
  revision: () => number;
  recovery: { schedule(): void; flush(): Promise<void>; discard(): Promise<void> };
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
    await options.recovery.flush().catch(options.showError);
  }

  async function blur() {
    if (closing) return;
    try {
      await options.panes.flushSaves();
    } catch (error) {
      options.showError(error);
    }
    if (!closing) await checkpoint();
  }

  async function close(event: { preventDefault(): void }) {
    if (!closing && !restored && !options.panes.hasDirtyTabs()) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    const restoredAtClose = restored;
    try {
      await options.panes.flushSaves();
      const revision = options.revision();
      const checkEdits = () => {
        if (options.revision() !== revision || restoredAtClose !== restored) throw new Error(t("error.closeEdited"));
      };
      if (options.panes.hasDirtyTabs() && !(await options.confirmDiscard())) {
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
        await options.recovery.discard();
        checkEdits();
      }
      await options.destroy();
    } catch (error) {
      options.setInert(false);
      options.windows()?.cancelShutdown();
      options.showError(error);
      // A failed destroy or a late edit can follow a successful discard.
      try { await checkpoint(); }
      finally { closing = false; }
    }
  }

  return { close, blur, markRestored: () => { restored = true; } };
}
