import type { TabsState, Tab } from "./tabs";
import { tabDirty } from "./tabs";
import { t } from "../i18n/i18n";

const DEFAULT_PANE_ID = "pane-1";

export interface TabDragPayload {
  paneId: string;
  tabId: string;
  path: string | null;
  duplicate: boolean;
  startX: number;
  startY: number;
}

export interface TabBarHandlers {
  paneId?: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onContextMenu: (id: string, x: number, y: number) => void;
  onTabDragStart?: (payload: TabDragPayload) => void;
}

export function mountTabBar(
  el: HTMLElement,
  handlers: TabBarHandlers,
): { render: (s: TabsState) => void } {
  const paneId = handlers.paneId ?? DEFAULT_PANE_ID;
  el.dataset.paneId = paneId;

  function title(tabItem: Tab): string {
    if (!tabItem.path) return t("doc.untitled");
    const i = Math.max(tabItem.path.lastIndexOf("/"), tabItem.path.lastIndexOf("\\"));
    return i >= 0 ? tabItem.path.slice(i + 1) : tabItem.path;
  }
  return {
    render(s) {
      el.replaceChildren();
      for (const tabItem of s.tabs) {
        const tab = document.createElement("div");
        tab.className = "tab" + (tabItem.id === s.activeId ? " active" : "");
        tab.addEventListener("click", (e) => {
          if (!(e.target as HTMLElement).closest(".close")) handlers.onSelect(tabItem.id);
        });
        tab.addEventListener("contextmenu", (e) => {
          e.preventDefault();
          handlers.onContextMenu(tabItem.id, e.clientX, e.clientY);
        });
        // Mouse-based, not HTML5 draggable: Windows requires dragDropEnabled:false
        // in tauri.conf.json for native HTML5 drag-and-drop to fire at all, and this
        // app can't set that without breaking OS file drag-in (see fileDrop.ts). See
        // editorDrop.ts's mousemove/mouseup handling for the rest of the drag session.
        tab.addEventListener("mousedown", (event) => {
          const mouseEvent = event as MouseEvent;
          if (mouseEvent.button !== 0) return;
          if ((event.target as HTMLElement).closest(".close")) return;
          // Belt-and-suspenders alongside styles.css's user-select/-webkit-user-drag:
          // none — without this, WebKit (macOS) can start an implicit native
          // text-selection-drag on the label text that hijacks the pointer session
          // before editorDrop.ts's window "mouseup" ever fires.
          event.preventDefault();
          handlers.onTabDragStart?.({
            paneId,
            tabId: tabItem.id,
            path: tabItem.path,
            duplicate: mouseEvent.ctrlKey || mouseEvent.metaKey,
            startX: mouseEvent.clientX,
            startY: mouseEvent.clientY,
          });
        });
        if (tabDirty(tabItem)) {
          const dot = document.createElement("span");
          dot.className = "dirty";
          dot.textContent = "●";
          tab.appendChild(dot);
        }
        const label = document.createElement("span");
        label.className = "label";
        label.textContent = title(tabItem);
        tab.appendChild(label);
        const close = document.createElement("span");
        close.className = "close";
        close.textContent = "×";
        close.addEventListener("click", (e) => { e.stopPropagation(); handlers.onClose(tabItem.id); });
        tab.appendChild(close);
        el.appendChild(tab);
      }
    },
  };
}
