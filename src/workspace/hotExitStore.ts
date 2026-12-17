import type { HotExitSnapshot } from "./hotExit";

export function createHotExitStore(
  snapshot: () => HotExitSnapshot | null,
  save: (value: HotExitSnapshot) => Promise<void>,
  clear: () => Promise<void>,
  delay: number,
  onError: (error: unknown) => void = () => {},
  startEnabled = true,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstEdit: number | undefined;
  let pending = false;
  let enabled = startEnabled;
  let writes = Promise.resolve();

  const enqueue = (): Promise<void> => {
    pending = false;
    firstEdit = undefined;
    const value = snapshot();
    writes = writes.catch(() => {}).then(() => value ? save(value) : clear());
    return writes;
  };

  const cancelTimer = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  return {
    schedule(): void {
      pending = true;
      cancelTimer();
      if (!enabled) return;
      // 연속 입력 중에도 2초마다 복구본을 확보.
      firstEdit ??= Date.now();
      const remaining = Math.max(0, firstEdit + 2_000 - Date.now());
      timer = setTimeout(() => {
        timer = undefined;
        void enqueue().catch(onError);
      }, Math.min(delay, remaining));
    },
    flush(): Promise<void> {
      cancelTimer();
      if (!enabled) return writes;
      return pending ? enqueue() : writes;
    },
    async discard(): Promise<void> {
      if (!enabled) return;
      cancelTimer();
      pending = false;
      firstEdit = undefined;
      writes = writes.catch(() => {}).then(clear);
      await writes;
    },
    enable(flushPending = true): void {
      enabled = true;
      if (pending && flushPending) this.schedule();
      else pending = false;
    },
  };
}
