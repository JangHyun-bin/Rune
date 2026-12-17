import { firstMarkdownPath } from "./dropTargets";
import type { SplitDirection } from "./paneLayout";
import type { TabDragPayload } from "./tabBar";

export type ResolvedDropTarget =
  | { kind: "tabbar"; paneId: string }
  | { kind: "pane-center"; paneId: string }
  | { kind: "pane-edge"; paneId: string; direction: SplitDirection; side: "before" | "after" }
  | { kind: "none"; paneId: null };

export function createNativeFileOpenQueue(openPath: (path: string) => Promise<boolean>) {
  let tail: Promise<unknown> = Promise.resolve();
  let releaseLaunch!: () => void;
  // Hold live events until all paths drained by takeLaunchFile() are ahead of them.
  const launchQueued = new Promise<void>((resolve) => { releaseLaunch = resolve; });
  const enqueue = (path: string) => {
    const opened = tail.then(() => openPath(path));
    tail = opened.catch(() => {});
    return opened;
  };
  return {
    drainLaunchFiles: (paths: string[]) => {
      const drained = Promise.all(paths.map(enqueue));
      releaseLaunch();
      return drained;
    },
    openLiveFile: (path: string) => launchQueued.then(() => enqueue(path)),
  };
}

export async function handleNativeFileDrop(args: {
  paths: string[];
  target: ResolvedDropTarget;
  openInPane: (paneId: string, path: string) => Promise<boolean | void>;
  splitInPane: (
    paneId: string,
    path: string,
    direction: SplitDirection,
    side: "before" | "after",
  ) => Promise<string | null | boolean | void>;
}): Promise<boolean> {
  const path = firstMarkdownPath(args.paths);
  if (!path || args.target.kind === "none") return false;

  if (args.target.kind === "pane-edge") {
    const result = await args.splitInPane(args.target.paneId, path, args.target.direction, args.target.side);
    return result !== false && result !== null;
  }

  const result = await args.openInPane(args.target.paneId, path);
  return result !== false;
}

type DragPoint = Pick<MouseEvent, "clientX" | "clientY">;

export function createTabDrag(options: {
  resolve: (point: { x: number; y: number }, previous: ResolvedDropTarget | null) => ResolvedDropTarget;
  preview: (target: ResolvedDropTarget) => void;
  hide: () => void;
  drop: (payload: TabDragPayload, target: ResolvedDropTarget) => Promise<boolean>;
}) {
  let source: TabDragPayload | null = null;
  let previous: ResolvedDropTarget | null = null;
  let sawPrimaryButton = false;

  function cancel(): void {
    if (source) options.hide();
    source = null;
    previous = null;
    sawPrimaryButton = false;
  }

  function targetAt(event: DragPoint): ResolvedDropTarget {
    const target = options.resolve({ x: event.clientX, y: event.clientY }, previous);
    if (target.kind !== "pane-edge" && target.paneId === source?.paneId) return { kind: "none", paneId: null };
    return target;
  }

  return {
    start(payload: TabDragPayload) {
      cancel();
      if (payload.path) source = payload;
    },
    move(event: DragPoint & { buttons?: number }) {
      if (!source) return;
      // AppKit에서 전달한 drag도 WKWebView가 처음부터 buttons=0으로 보고할 수 있음.
      if (event.buttons !== undefined) {
        if (event.buttons & 1) sawPrimaryButton = true;
        else if (sawPrimaryButton || event.buttons !== 0) { cancel(); return; }
      }
      if (!previous && Math.hypot(event.clientX - source.startX, event.clientY - source.startY) < 6) return;
      previous = targetAt(event);
      options.preview(previous);
    },
    async end(event: DragPoint & Pick<MouseEvent, "ctrlKey" | "metaKey">): Promise<boolean> {
      if (!source || !previous) { cancel(); return false; }
      const payload = { ...source, duplicate: event.ctrlKey || event.metaKey };
      // mouseup까지 마지막 overlay의 경계 여유를 적용한 다음 drag 종료.
      const target = targetAt(event);
      cancel();
      return target.kind !== "none" && options.drop(payload, target);
    },
    cancel,
  };
}
