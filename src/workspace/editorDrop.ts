import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { dropZoneRect, firstMarkdownPath, hitPaneDropZone, physicalToCssPoint } from "./dropTargets";
import { createTabDrag, handleNativeFileDrop, type ResolvedDropTarget } from "./fileDrop";
import type { PaneWorkspace } from "./paneWorkspace";

function elementForPane(selector: string, paneId: string): HTMLElement | null {
  return Array.from(document.querySelectorAll<HTMLElement>(selector))
    .find((element) => element.dataset.paneId === paneId) ?? null;
}
function resolveDropTarget(point: { x: number; y: number }, last: ResolvedDropTarget | null): ResolvedDropTarget {
  const element = document.elementFromPoint(point.x, point.y);
  const tabbar = element?.closest<HTMLElement>(".pane-tabbar");
  if (tabbar?.dataset.paneId) return { kind: "tabbar", paneId: tabbar.dataset.paneId };

  const pane = element?.closest<HTMLElement>(".editor-pane-root");
  if (!pane?.dataset.paneId) return { kind: "none", paneId: null };
  const previous = last?.kind === "pane-edge" && last.paneId === pane.dataset.paneId
    ? {
        kind: "pane-edge" as const,
        direction: last.direction,
        side: last.side,
      }
    : null;
  return { paneId: pane.dataset.paneId, ...hitPaneDropZone(pane.getBoundingClientRect(), point, { previous }) };
}

type EditorDropOptions = Pick<Parameters<typeof handleNativeFileDrop>[0], "openInPane" | "splitInPane"> & {
  dropTab: PaneWorkspace["dropTab"];
  onError: (error: unknown) => void;
};

export function mountEditorDrop(options: EditorDropOptions) {
  const dropOverlay = document.createElement("div");
  dropOverlay.className = "drop-overlay hidden";
  document.body.appendChild(dropOverlay);

  let nativeDragHasMarkdown = false;
  let nativeDragPreviousTarget: ResolvedDropTarget | null = null;
  function setDropOverlayRect(rect: { left: number; top: number; width: number; height: number }, kind: string): void {
    dropOverlay.dataset.kind = kind;
    dropOverlay.style.left = `${rect.left}px`;
    dropOverlay.style.top = `${rect.top}px`;
    dropOverlay.style.width = `${rect.width}px`;
    dropOverlay.style.height = `${rect.height}px`;
    dropOverlay.classList.remove("hidden");
  }
  function hideDropOverlay(): void {
    dropOverlay.classList.add("hidden");
  }
  function showDropOverlay(target: ResolvedDropTarget): void {
    if (target.kind === "none") {
      hideDropOverlay();
      return;
    }

    if (target.kind === "tabbar") {
      const tabbar = elementForPane(".pane-tabbar", target.paneId);
      if (!tabbar) { hideDropOverlay(); return; }
      setDropOverlayRect(tabbar.getBoundingClientRect(), "tabbar");
      return;
    }

    const pane = elementForPane(".editor-pane-root", target.paneId);
    if (!pane) { hideDropOverlay(); return; }
    const rect = pane.getBoundingClientRect();
    setDropOverlayRect(dropZoneRect(rect, target), target.kind);
  }

  function bindNativeFileDrop(): void {
    if (!isTauri()) return;
    try {
      void getCurrentWebview().onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "leave") {
          nativeDragHasMarkdown = false;
          nativeDragPreviousTarget = null;
          hideDropOverlay();
          return;
        }

        if (payload.type === "enter" || payload.type === "drop") {
          nativeDragHasMarkdown = firstMarkdownPath(payload.paths) !== null;
        }
        if (!nativeDragHasMarkdown) {
          nativeDragPreviousTarget = null;
          hideDropOverlay();
          return;
        }

        const point = physicalToCssPoint(payload.position, window.devicePixelRatio);
        const target = resolveDropTarget(point, nativeDragPreviousTarget);
        if (payload.type === "drop") {
          nativeDragHasMarkdown = false;
          nativeDragPreviousTarget = null;
          hideDropOverlay();
          void handleNativeFileDrop({
            paths: payload.paths,
            target,
            openInPane: options.openInPane,
            splitInPane: options.splitInPane,
          }).catch(options.onError);
          return;
        }
        nativeDragPreviousTarget = target;
        showDropOverlay(target);
      }).catch((error) => console.warn(error));
    } catch (error) {
      console.warn(error);
    }
  }
  // OS file drop은 Tauri가 처리. 내부 tab drag는 WebView의 mouse event만 사용.
  const tabDrag = createTabDrag({
    resolve: resolveDropTarget,
    preview: showDropOverlay,
    hide: hideDropOverlay,
    drop: options.dropTab,
  });
  window.addEventListener("mousedown", tabDrag.cancel, true);
  window.addEventListener("pointercancel", tabDrag.cancel, true);
  window.addEventListener("mousemove", tabDrag.move, true);
  window.addEventListener("mouseup", (event) => {
    if (event.button === 0) void tabDrag.end(event).catch(options.onError);
  }, true);
  window.addEventListener("blur", tabDrag.cancel);
  window.addEventListener("keydown", (event) => { if (event.key === "Escape") tabDrag.cancel(); });

  bindNativeFileDrop();
  return { start: tabDrag.start };
}
