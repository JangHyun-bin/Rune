import { t } from "../i18n/i18n";
import type { commands, Result, StoredRecovery } from "../ipc/bindings";
import { parseHotExitSnapshot, type HotExitSnapshot } from "./hotExit";
import { createHotExitStore } from "./hotExitStore";

type RecoveryFiles = Pick<typeof commands, "saveHotExit" | "clearHotExit" | "preserveHotExit">;

export function createRecoverySession(options: {
  files: RecoveryFiles;
  snapshot: () => HotExitSnapshot | null;
  restore: (snapshot: HotExitSnapshot) => Promise<void>;
  onPreserved: (path: string) => void;
  onPaused: (reason: string) => void;
  onError: (error: unknown) => void;
}) {
  let revision: string | null = null;
  let paused = false;
  function pause(reason: string) {
    paused = true;
    options.onPaused(reason);
    return false;
  }

  const store = createHotExitStore(
    options.snapshot,
    async (value) => {
      if (paused) return;
      const result = await options.files.saveHotExit(value, revision);
      if (result.status === "error") throw new Error(result.error);
      revision = result.data;
    },
    async () => {
      if (paused || revision === null) return;
      const result = await options.files.clearHotExit(revision);
      if (result.status === "error") throw new Error(result.error);
      if (!result.data) pause(t("recovery.changed"));
      else revision = null;
    },
    250,
    options.onError,
    false,
  );

  return {
    isPaused: () => paused,
    schedule: store.schedule,
    flush: store.flush,
    discard: store.discard,
    async start(loaded: Result<StoredRecovery | null>): Promise<boolean> {
      if (loaded.status === "error") return pause(loaded.error);
      const record = loaded.data;
      const recovery = record && parseHotExitSnapshot(record.snapshot);
      if (record) {
        revision = record.revision;
        if (recovery) {
          await options.restore(recovery);
        } else {
          const preserved = await options.files.preserveHotExit(revision);
          if (preserved.status === "error") return pause(preserved.error);
          options.onPreserved(preserved.data);
        }
      }
      store.enable(false);
      if (recovery) {
        store.schedule();
        await store.flush().catch(options.onError);
      }
      return recovery !== null;
    },
  };
}
