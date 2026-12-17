import { t } from "../i18n/i18n";
import type { EditorState, Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { PathChangePlan } from "../ipc/bindings";
import { editorState, createEditorView, type EditorMode, type EditorText } from "../editor/editor";
import { mountSplitPreview, type SplitPreview } from "../editor/splitPreview";
import { isSameOrDescendant, pathKey, samePath } from "./paths";
import { mountTabBar, type TabDragPayload } from "./tabBar";
import { resolveHotExitTab, type HotExitPaneSnapshot } from "./hotExit";
import {
  activeTab,
  closeTab as closeTabModel,
  duplicateTab,
  emptyTabs,
  newUntitled,
  nextTabId as nextTabIdModel,
  nthTabId as nthTabIdModel,
  openOrFocus,
  prevTabId as prevTabIdModel,
  setActive,
  tabDirty,
  updateActiveText,
  type Tab,
  type TabsState,
} from "./tabs";

export interface CommandResult<T> {
  status: "ok";
  data: T;
}

export interface CommandError {
  status: "error";
  error: string;
}

export interface EditorPaneOptions {
  id: string;
  host: HTMLElement;
  editorMode: EditorMode;
  extraExtensions?: (getDocPath: () => string | null) => Extension[];
  initialSplitRatio?: number;
  readFile: (path: string) => Promise<CommandResult<string> | CommandError>;
  writeFileIfUnchanged: (path: string, expected: string | null, contents: string) => Promise<CommandResult<boolean> | CommandError>;
  onSaved?: (path: string, text: string) => void;
  onActiveChange: (paneId: string) => void;
  onDirtyChange: (paneId: string) => void;
  onTextChange?: (paneId: string, dirtyChanged: boolean) => void;
  onRequestSaveSettings: () => void;
  onReadError?: (message: string) => void;
  onSaveError?: (message: string) => void;
  onSplitRatioChange?: (ratio: number) => void;
  onTabContextMenu?: (paneId: string, tabId: string, x: number, y: number) => void;
  onTabDragStart?: (payload: TabDragPayload) => void;
  canCloseDirtyTab?: (paneId: string, tabId: string) => boolean;
  onEmptyPane?: (paneId: string) => boolean;
}

export interface EditorPane {
  id: string;
  root: HTMLElement;
  view: EditorView;
  openPath(path: string): Promise<boolean>;
  newDoc(): void;
  switchTo(tabId: string): void;
  closeTab(tabId: string): void;
  pendingSave(tabId: string): Promise<void> | undefined;
  transferTabTo(target: EditorPane, payload: TabDragPayload, keepPane: boolean): boolean;
  acceptTab(tab: Tab, state?: EditorState): boolean;
  closeOtherTabs(keepId: string): void;
  activeTabId(): string | null;
  nextTabId(): string | null;
  prevTabId(): string | null;
  nthTabId(n: number): string | null;
  tabInfo(tabId: string): { id: string; path: string | null; dirty: boolean; active: boolean } | null;
  activePath(): string | null;
  activeText(): string;
  activeDirty(): boolean;
  activeConflict(): boolean;
  resolveConflict(choice: "keep" | "reload"): Promise<void>;
  refreshFiles(paths: string[]): Promise<void>;
  observeSave(path: string, text: string): void;
  fileTab(path: string): Tab | undefined;
  hasDirtyTabs(): boolean;
  dirtyPaths(): string[];
  hotExitSnapshot(): HotExitPaneSnapshot | null;
  restoreHotExit(snapshot: HotExitPaneSnapshot): Promise<void>;
  reconcilePathChange(change: Pick<PathChangePlan, "pathChanges" | "edits">): Promise<void>;
  tabsSnapshot(): { openTabs: string[]; activePath: string | null };
  setEditorMode(mode: EditorMode): void;
  refreshWritingModes(): void;
  saveActive(): Promise<void>;
  saveActiveAs(path: string, expectedContents?: string | null): Promise<CommandResult<null> | CommandError | null>;
  replaceActiveText(text: string, options?: { markSaved?: boolean }): void;
  flushSaves(): Promise<void>;
  setSplitRatio(ratio: number): void;
  splitRatio(): number;
  destroy(): void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function createEditorPane(options: EditorPaneOptions): EditorPane {
  const { id } = options;
  let editorMode = options.editorMode;
  let tabs: TabsState = newUntitled(emptyTabs());
  const states = new Map<string, EditorState>();

  const root = document.createElement("div");
  root.className = "editor-pane-root";
  root.dataset.paneId = id;

  const tabbarHost = document.createElement("div");
  tabbarHost.className = "pane-tabbar";

  const editorHost = document.createElement("div");
  editorHost.className = "pane-editor";

  root.appendChild(tabbarHost);
  root.appendChild(editorHost);
  options.host.appendChild(root);

  let view: EditorView | null = null;
  let destroyed = false;
  let sourceHost = document.createElement("div");
  let splitPreview: SplitPreview | null = null;
  let splitResizerCleanup: (() => void) | null = null;
  let splitSourceRatio = clamp(options.initialSplitRatio ?? 0.5, 0.12, 0.88);
  const autosaveTimers = new Map<string, number>();
  const saveQueues = new Map<string, Promise<void>>();
  const saveAsTargets = new Map<string, Promise<unknown>>();

  const tabBar = mountTabBar(tabbarHost, {
    paneId: id,
    onSelect: switchTo,
    onClose: closeTab,
    onContextMenu: (tabId, x, y) => options.onTabContextMenu?.(id, tabId, x, y),
    onTabDragStart: (payload) => options.onTabDragStart?.(payload),
  });

  root.addEventListener("mousedown", () => options.onActiveChange(id));

  function currentView(): EditorView {
    if (!view) throw new Error("Editor pane view has not been initialized");
    return view;
  }

  function activePath(): string | null {
    return activeTab(tabs)?.path ?? null;
  }

  function activeText(): string {
    return view?.state.doc.toString() ?? activeTab(tabs)?.currentText.toString() ?? "";
  }

  function activeDirty(): boolean {
    const tab = activeTab(tabs);
    return tab ? tabDirty(tab) : false;
  }

  function fileTab(path: string): Tab | undefined {
    return tabs.tabs.find((tab) => tab.path !== null && samePath(tab.path, path));
  }

  function replaceTab(tab: Tab): void {
    tabs = { ...tabs, tabs: tabs.tabs.map((item) => item.id === tab.id ? tab : item) };
  }

  function hasDirtyTabs(): boolean {
    return tabs.tabs.some(tabDirty);
  }

  function dirtyPaths(): string[] {
    return tabs.tabs.filter(tabDirty).flatMap((tab) => tab.path ? [tab.path] : []);
  }

  async function reconcilePathChange(
    change: Pick<PathChangePlan, "pathChanges" | "edits">,
  ): Promise<void> {
    stashActiveState();
    for (const tab of tabs.tabs) {
      if (!tab.path) continue;
      const moved = change.pathChanges.find((item) => samePath(item.from, tab.path!));
      if (moved) replaceTab({ ...tab, path: moved.to });
    }
    renderTabs();
    await refreshFiles(change.edits.map((edit) => edit.resultingPath));
    options.onDirtyChange(id);
    options.onRequestSaveSettings();
  }

  function activeTabId(): string | null {
    return tabs.activeId;
  }

  function tabInfo(tabId: string): { id: string; path: string | null; dirty: boolean; active: boolean } | null {
    const tab = tabs.tabs.find((candidate) => candidate.id === tabId);
    if (!tab) return null;
    return { id: tab.id, path: tab.path, dirty: tabDirty(tab), active: tab.id === tabs.activeId };
  }

  function hasOnlyCleanUntitledTab(): boolean {
    const tab = tabs.tabs[0];
    return tabs.tabs.length === 1 && !!tab && tab.path === null && !tabDirty(tab);
  }

  function createState(doc: string | EditorState, tabId = tabs.activeId, initialPath: string | null = null): EditorState {
    const getDocPath = () => tabs.tabs.find((tab) => tab.id === tabId)?.path ?? initialPath;
    return editorState(doc, onChange, options.extraExtensions?.(getDocPath) ?? [], editorMode, getDocPath);
  }

  function renderTabs(): void {
    tabBar.render(tabs);
  }

  function bindSplitPreviewScroll(): void {
    if (splitPreview && view) splitPreview.bindSourceScroller(view.scrollDOM);
  }

  function syncSplitPreview(text?: EditorText): void {
    splitPreview?.update(text ?? activeText());
  }

  function applySplitLayout(): void {
    editorHost.style.display = "grid";
    editorHost.style.gridTemplateColumns = `minmax(96px, ${splitSourceRatio.toFixed(3)}fr) 6px minmax(96px, ${(1 - splitSourceRatio).toFixed(3)}fr)`;
    editorHost.style.minWidth = "0";
    editorHost.style.minHeight = "0";
  }

  function setSplitRatio(ratio: number): void {
    splitSourceRatio = clamp(ratio, 0.12, 0.88);
    if (editorMode === "split") applySplitLayout();
  }

  function splitRatio(): number {
    return splitSourceRatio;
  }

  function clearSplitLayout(): void {
    splitResizerCleanup?.();
    splitResizerCleanup = null;
    editorHost.style.display = "";
    editorHost.style.gridTemplateColumns = "";
    editorHost.style.minWidth = "";
    editorHost.style.minHeight = "";
  }

  function mountLocalSplitResizer(handle: HTMLElement): () => void {
    let dragging = false;
    let moved = false;

    const removeDragListeners = () => {
      handle.removeEventListener("pointermove", onPointerMove);
      handle.removeEventListener("pointerup", onPointerDone);
      handle.removeEventListener("pointercancel", onPointerDone);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!dragging) return;
      const rect = editorHost.getBoundingClientRect();
      if (rect.width <= 0) return;
      moved = true;
      splitSourceRatio = clamp((event.clientX - rect.left) / rect.width, 0.12, 0.88);
      applySplitLayout();
    };

    const onPointerDone = (event: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      handle.releasePointerCapture?.(event.pointerId);
      removeDragListeners();
      if (moved) options.onSplitRatioChange?.(splitSourceRatio);
    };

    const onPointerDown = (event: PointerEvent) => {
      event.preventDefault();
      dragging = true;
      moved = false;
      handle.setPointerCapture?.(event.pointerId);
      handle.addEventListener("pointermove", onPointerMove);
      handle.addEventListener("pointerup", onPointerDone);
      handle.addEventListener("pointercancel", onPointerDone);
    };

    handle.addEventListener("pointerdown", onPointerDown);
    return () => {
      dragging = false;
      removeDragListeners();
      handle.removeEventListener("pointerdown", onPointerDown);
    };
  }

  function rebuildEditorLayout(): void {
    clearSplitLayout();
    splitPreview?.destroy();
    splitPreview = null;

    editorHost.className = editorMode === "split" ? "pane-editor editor-split" : "pane-editor";
    editorHost.replaceChildren();

    sourceHost = document.createElement("div");
    sourceHost.className = editorMode === "split" ? "editor-pane split-source" : "editor-pane";
    editorHost.appendChild(sourceHost);
    if (view) sourceHost.appendChild(view.dom);

    if (editorMode === "split") {
      applySplitLayout();
      const resizer = document.createElement("div");
      resizer.className = "split-resizer";
      resizer.setAttribute("role", "separator");
      resizer.setAttribute("aria-orientation", "vertical");
      resizer.setAttribute("aria-label", "Resize split preview");
      resizer.style.cursor = "col-resize";
      resizer.style.minWidth = "0";
      resizer.style.minHeight = "0";
      editorHost.appendChild(resizer);
      splitResizerCleanup = mountLocalSplitResizer(resizer);
      splitPreview = mountSplitPreview(editorHost);
      bindSplitPreviewScroll();
      syncSplitPreview();
    }
  }

  function stashActiveState(): void {
    if (!tabs.activeId || !view) return;
    const activeId = tabs.activeId;
    states.set(activeId, view.state);
  }

  function showActive(): void {
    const tab = activeTab(tabs);
    if (!tab || !view) return;

    let state = states.get(tab.id);
    if (!state) {
      state = createState(tab.currentText.toString());
      states.set(tab.id, state);
    }
    view.setState(state);
    bindSplitPreviewScroll();
    syncSplitPreview();
    renderTabs();
  }

  function onChange(text: EditorText): void {
    const activeId = tabs.activeId;
    if (!activeId) return;
    const wasDirty = activeDirty();
    tabs = updateActiveText(tabs, text);
    if (view) states.set(activeId, view.state);
    scheduleAutosave(activeId);
    syncSplitPreview(text);
    const dirtyChanged = wasDirty !== activeDirty();
    if (dirtyChanged) renderTabs();
    if (options.onTextChange) options.onTextChange(id, dirtyChanged);
    else options.onDirtyChange(id);
  }

  function clearAutosave(tabId: string): void {
    const timer = autosaveTimers.get(tabId);
    if (timer === undefined) return;
    window.clearTimeout(timer);
    autosaveTimers.delete(tabId);
  }

  function scheduleAutosave(tabId: string): void {
    clearAutosave(tabId);
    const tab = tabs.tabs.find((item) => item.id === tabId);
    if (!tab?.path || tab.externalText !== undefined) return;
    const timer = window.setTimeout(() => {
      autosaveTimers.delete(tabId);
      void saveTabIfDirty(tabId);
    }, 800);
    autosaveTimers.set(tabId, timer);
  }

  function clearAllAutosaves(): void {
    for (const timer of autosaveTimers.values()) window.clearTimeout(timer);
    autosaveTimers.clear();
  }

  async function enqueueTabSave<T>(tabId: string, task: () => Promise<T>): Promise<T> {
    const previous = saveQueues.get(tabId);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const next = (previous ?? Promise.resolve()).catch(() => {}).then(() => gate);
    saveQueues.set(tabId, next);

    if (previous) await previous.catch(() => {});
    try {
      return await task();
    } finally {
      release();
      if (saveQueues.get(tabId) === next) saveQueues.delete(tabId);
    }
  }

  async function openPath(path: string): Promise<boolean> {
    const key = pathKey(path);
    const saving = saveAsTargets.get(key);
    if (saving) await saving;
    if (destroyed) return false;
    const existing = fileTab(path);
    if (existing) {
      switchTo(existing.id);
      return true;
    }

    const result = await options.readFile(path);
    if (destroyed) return false;
    // 읽는 사이 Save As가 시작됐다면 그 결과로 열린 tab을 사용.
    if (saveAsTargets.has(key) || fileTab(path)) return openPath(path);
    if (result.status === "error") {
      console.error(result.error);
      options.onReadError?.(result.error);
      return false;
    }

    stashActiveState();
    if (hasOnlyCleanUntitledTab()) {
      states.delete(tabs.tabs[0].id);
      tabs = emptyTabs();
    }
    tabs = openOrFocus(tabs, path, result.data);
    showActive();
    options.onDirtyChange(id);
    options.onRequestSaveSettings();
    return true;
  }

  function newDoc(): void {
    stashActiveState();
    tabs = newUntitled(tabs);
    showActive();
    options.onDirtyChange(id);
    options.onRequestSaveSettings();
  }

  function switchTo(tabId: string): void {
    if (tabs.activeId === tabId) return;
    if (!tabs.tabs.some((tab) => tab.id === tabId)) return;

    stashActiveState();
    tabs = setActive(tabs, tabId);
    showActive();
    options.onActiveChange(id);
    options.onRequestSaveSettings();
  }

  function closeTab(tabId: string): void {
    if (tabs.activeId === tabId) stashActiveState();
    const closing = tabs.tabs.find((tab) => tab.id === tabId);
    if (!closing) return;
    if (tabDirty(closing) && !canCloseDirtyTab(tabId)) return;

    removeTab(tabId, false);
  }

  function acceptTab(tab: Tab, state?: EditorState): boolean {
    if (!tab.path || fileTab(tab.path) || saveAsTargets.has(pathKey(tab.path))) return false;
    stashActiveState();
    const nextState = createState(state ?? tab.currentText.toString(), tab.id, tab.path);
    if (hasOnlyCleanUntitledTab()) {
      states.delete(tabs.tabs[0].id);
      tabs = emptyTabs();
    }
    tabs = { tabs: [...tabs.tabs, tab], activeId: tab.id };
    states.set(tab.id, nextState);
    showActive();
    if (tabDirty(tab)) scheduleAutosave(tab.id);
    return true;
  }

  function transferTabTo(target: EditorPane, payload: TabDragPayload, keepPane: boolean): boolean {
    const tab = tabs.tabs.find((item) => item.id === payload.tabId);
    if (!tab?.path || tab.path !== payload.path || saveQueues.has(tab.id) || target.id === id) return false;
    stashActiveState();
    if (!target.acceptTab(payload.duplicate ? duplicateTab(tab) : tab, states.get(tab.id))) return false;
    if (!payload.duplicate) removeTab(tab.id, keepPane);
    return true;
  }

  function removeTab(tabId: string, keepPane: boolean): void {
    if (tabs.activeId !== tabId) stashActiveState();
    clearAutosave(tabId);
    states.delete(tabId);
    tabs = closeTabModel(tabs, tabId);
    if (!tabs.activeId) {
      if (!keepPane && options.onEmptyPane?.(id)) return;
      tabs = newUntitled(tabs);
    }
    showActive();
    options.onDirtyChange(id);
    options.onRequestSaveSettings();
  }

  function closeOtherTabs(keepId: string): void {
    for (const tab of [...tabs.tabs]) {
      if (tab.id !== keepId) closeTab(tab.id);
    }
  }

  function tabsSnapshot(): { openTabs: string[]; activePath: string | null } {
    const openTabs = tabs.tabs
      .map((tab) => tab.path)
      .filter((path): path is string => path !== null);
    return { openTabs, activePath: activePath() };
  }

  function hotExitSnapshot(): HotExitPaneSnapshot | null {
    stashActiveState();
    const dirtyTabs = tabs.tabs
      .filter(tabDirty)
      .map((tab) => ({
        path: tab.path,
        savedText: tab.savedText,
        currentText: tab.currentText.toString(),
        active: tab.id === tabs.activeId,
      }));
    return dirtyTabs.length > 0 ? { id, tabs: dirtyTabs } : null;
  }

  function restoreRecoveredUntitled(text: string): string | null {
    if (!hasOnlyCleanUntitledTab()) newDoc();
    replaceActiveText(text);
    return tabs.activeId;
  }

  function restoreFileContents(path: string, savedText: string, currentText: string): string | null {
    stashActiveState();
    if (hasOnlyCleanUntitledTab()) {
      states.delete(tabs.tabs[0].id);
      tabs = emptyTabs();
    }
    tabs = openOrFocus(tabs, path, savedText);
    const tabId = tabs.activeId;
    if (!tabId) return null;
    tabs = {
      ...tabs,
      tabs: tabs.tabs.map((tab) => tab.id === tabId
        ? { ...tab, savedText, currentText }
        : tab),
    };
    states.delete(tabId);
    showActive();
    options.onDirtyChange(id);
    options.onRequestSaveSettings();
    return tabId;
  }

  async function restoreHotExit(snapshot: HotExitPaneSnapshot): Promise<void> {
    let recoveredActiveId: string | null = null;
    for (const tab of snapshot.tabs) {
      let diskText: string | null = null;
      const resolved = await resolveHotExitTab(tab, async (path) => {
        const result = await options.readFile(path);
        diskText = result.status === "ok" ? result.data : null;
        return diskText;
      });

      let recoveredId: string | null;
      const prior = tab.path ? fileTab(tab.path) : undefined;
      if (prior && tabDirty(prior)) {
        // 복구할 pane이 없어 같은 pane으로 모인 경우 먼저 복구한 원고를 보존.
        recoveredId = prior.currentText.toString() === tab.currentText
          ? prior.id : restoreRecoveredUntitled(tab.currentText);
      } else if (resolved.kind === "file") {
        recoveredId = restoreFileContents(resolved.path, resolved.savedText, resolved.currentText);
      } else if (resolved.kind === "alreadySaved") {
        recoveredId = restoreFileContents(resolved.path, resolved.currentText, resolved.currentText);
      } else {
        if (resolved.recoveredFrom && diskText !== null) {
          restoreFileContents(resolved.recoveredFrom, diskText, diskText);
        }
        recoveredId = restoreRecoveredUntitled(resolved.currentText);
      }
      if (resolved.active) recoveredActiveId = recoveredId;
    }
    if (recoveredActiveId) switchTo(recoveredActiveId);
  }

  function setEditorMode(mode: EditorMode): void {
    if (editorMode === mode) return;

    stashActiveState();
    editorMode = mode;
    for (const [tabId, state] of states) states.set(tabId, createState(state, tabId));
    showActive();
    rebuildEditorLayout();
    renderTabs();
    options.onDirtyChange(id);
  }

  function canCloseDirtyTab(tabId: string): boolean {
    if (options.canCloseDirtyTab) return options.canCloseDirtyTab(id, tabId);
    const confirmClose = window.confirm;
    if (typeof confirmClose !== "function") return false;
    return confirmClose("Close unsaved tab?");
  }

  function acceptDisk(tab: Tab, disk: string | null, reason: "watch" | "reload" | "refused" = "watch"): void {
    const reload = reason === "reload";
    if (disk === tab.savedText && tab.externalText === undefined && !reload) return;
    const local = tab.currentText.toString();
    const conflict = disk === null || (!reload && disk !== local && disk !== tab.savedText
      && (reason === "refused" || tabDirty(tab)));
    const text = conflict || (!reload && disk === tab.savedText) ? local : disk;
    const next: Tab = {
      ...tab,
      savedText: conflict ? tab.savedText : disk,
      currentText: text,
      externalText: conflict ? disk : undefined,
    };
    if (next.externalText === tab.externalText && text === local && next.savedText === tab.savedText) return;
    replaceTab(next);
    if (conflict || !tabDirty(next)) clearAutosave(tab.id);
    else scheduleAutosave(tab.id);
    if (text !== local) {
      states.delete(tab.id);
      if (tabs.activeId === tab.id) showActive();
    }
    renderTabs();
    options.onDirtyChange(id);
  }

  function observeSave(path: string, text: string): void {
    const tab = fileTab(path);
    if (tab && tab.pendingText === undefined) acceptDisk(tab, text);
  }

  async function refreshFiles(paths: string[]): Promise<void> {
    const affected = tabs.tabs.filter((tab) => tab.path && paths.some((path) => isSameOrDescendant(tab.path!, path)));
    await Promise.all(affected.map(({ id: tabId, path }) => enqueueTabSave(tabId, async () => {
      const before = fileTab(path!);
      if (before?.id !== tabId) return;
      const result = await options.readFile(path!);
      const tab = fileTab(path!);
      if (tab?.id !== tabId || tab.savedText !== before.savedText) return;
      acceptDisk(tab, result.status === "ok" ? result.data : null);
    })));
  }

  async function resolveConflict(choice: "keep" | "reload"): Promise<void> {
    const tab = activeTab(tabs);
    if (!tab?.path || tab.externalText === undefined) return;
    const path = tab.path;
    await enqueueTabSave(tab.id, async () => {
      if (fileTab(path) !== tab) return;
      if (choice === "keep") {
        await saveDirtyUntilClean(tab.id, true);
        return;
      }
      const result = await options.readFile(path);
      if (fileTab(path) !== tab) return;
      if (result.status === "error") options.onReadError?.(result.error);
      else acceptDisk(tab, result.data, "reload");
    });
    options.onDirtyChange(id);
  }

  async function saveDirtyUntilClean(tabId: string, keep = false): Promise<void> {
    while (true) {
      const tab = tabs.tabs.find((candidate) => candidate.id === tabId);
      if (!tab?.path || !tabDirty(tab) || (tab.externalText !== undefined && !keep)) return;
      const path = tab.path;
      const text = tab.currentText.toString();
      const expected = tab.externalText !== undefined ? tab.externalText : tab.savedText;
      keep = false;
      replaceTab({ ...tab, pendingText: text });
      const result = await options.writeFileIfUnchanged(path, expected, text);
      const current = tabs.tabs.find((candidate) => candidate.id === tabId && candidate.path === path);
      if (result.status === "ok" && result.data) options.onSaved?.(path, text);
      if (!current) return;
      const next = { ...current, pendingText: undefined };
      replaceTab(next);
      if (result.status === "error") {
        options.onSaveError?.(result.error);
        renderTabs();
        options.onDirtyChange(id);
        return;
      }
      if (!result.data) {
        const disk = await options.readFile(path);
        const latest = fileTab(path);
        if (latest?.id === tabId) {
          acceptDisk(latest, disk.status === "ok" ? disk.data : null, "refused");
          if (disk.status === "ok" && disk.data === latest.savedText && tabDirty(latest)) scheduleAutosave(tabId);
        }
        return;
      }

      // 쓰기 도중 undo한 경우에도 실제로 저장된 본문이 다음 비교 기준.
      replaceTab({ ...next, savedText: text, externalText: undefined });
      renderTabs();
      options.onDirtyChange(id);
      if (next.currentText.toString() === text) options.onRequestSaveSettings();
    }
  }

  async function saveTabIfDirty(tabId: string): Promise<void> {
    clearAutosave(tabId);
    await enqueueTabSave(tabId, () => saveDirtyUntilClean(tabId));
  }

  async function saveActive(): Promise<void> {
    const activeId = tabs.activeId;
    if (!activeId) return;
    stashActiveState();
    await saveTabIfDirty(activeId);
  }

  async function saveActiveAs(path: string, expectedContents: string | null = null): Promise<CommandResult<null> | CommandError | null> {
    const tab = activeTab(tabs);
    if (!tab) return null;
    if (tab.path && samePath(tab.path, path)) {
      await saveActive();
      return null;
    }
    const key = pathKey(path);
    if (fileTab(path) || saveAsTargets.has(key)) return { status: "error", error: t("error.destinationOpen") };
    clearAutosave(tab.id);
    const writing = enqueueTabSave<CommandResult<null> | CommandError | null>(tab.id, async () => {
      const before = tabs.tabs.find((item) => item.id === tab.id);
      if (!before || before.path !== tab.path) return null;
      const text = before.currentText.toString();
      const result = await options.writeFileIfUnchanged(path, expectedContents, text);
      if (result.status === "error") return result;
      if (!result.data) return { status: "error", error: t("error.destinationChanged") };
      options.onSaved?.(path, text);
      const current = tabs.tabs.find((item) => item.id === tab.id);
      if (!current || current.path !== tab.path) return null;
      replaceTab({ ...current, path, savedText: text, externalText: undefined });
      renderTabs();
      options.onDirtyChange(id);
      options.onRequestSaveSettings();
      await saveDirtyUntilClean(tab.id);
      return { status: "ok", data: null };
    });
    saveAsTargets.set(key, writing);
    try {
      return await writing;
    } finally {
      saveAsTargets.delete(key);
    }
  }

  function replaceActiveText(text: string, replaceOptions: { markSaved?: boolean } = {}): void {
    const activeId = tabs.activeId;
    if (!activeId || !view) return;
    const tab = activeTab(tabs);
    if (!tab) return;

    const nextTab = {
      ...tab,
      currentText: text,
      savedText: replaceOptions.markSaved ? text : tab.savedText,
      externalText: replaceOptions.markSaved ? undefined : tab.externalText,
    };
    tabs = {
      ...tabs,
      tabs: tabs.tabs.map((candidate) => (candidate.id === activeId ? nextTab : candidate)),
    };
    const state = createState(text);
    states.set(activeId, state);
    view.setState(state);
    if (replaceOptions.markSaved) clearAutosave(activeId);
    bindSplitPreviewScroll();
    syncSplitPreview(text);
    renderTabs();
    options.onDirtyChange(id);
    options.onRequestSaveSettings();
  }

  async function flushSaves(): Promise<void> {
    const tabIds = tabs.tabs.map((tab) => tab.id);
    for (const tabId of tabIds) clearAutosave(tabId);
    await Promise.all(tabIds.map((tabId) => saveTabIfDirty(tabId)));
  }

  function destroy(): void {
    destroyed = true;
    clearAllAutosaves();
    splitResizerCleanup?.();
    splitResizerCleanup = null;
    splitPreview?.destroy();
    splitPreview = null;
    view?.destroy();
    root.remove();
  }

  rebuildEditorLayout();
  const initialText = activeTab(tabs)?.currentText.toString() ?? "";
  view = createEditorView(sourceHost, createState(initialText));
  view.dom.addEventListener("focusin", () => options.onActiveChange(id));
  if (tabs.activeId) states.set(tabs.activeId, view.state);
  bindSplitPreviewScroll();
  syncSplitPreview();
  renderTabs();

  return {
    id,
    root,
    get view() {
      return currentView();
    },
    openPath,
    newDoc,
    switchTo,
    closeTab,
    pendingSave: (tabId) => saveQueues.get(tabId),
    transferTabTo,
    acceptTab,
    closeOtherTabs,
    activeTabId,
    nextTabId() {
      return nextTabIdModel(tabs);
    },
    prevTabId() {
      return prevTabIdModel(tabs);
    },
    nthTabId(n) {
      return nthTabIdModel(tabs, n);
    },
    tabInfo,
    activePath,
    activeText,
    activeDirty,
    activeConflict: () => activeTab(tabs)?.externalText !== undefined,
    resolveConflict,
    refreshFiles,
    observeSave,
    fileTab,
    hasDirtyTabs,
    dirtyPaths,
    hotExitSnapshot,
    restoreHotExit,
    reconcilePathChange,
    tabsSnapshot,
    setEditorMode,
    refreshWritingModes() {
      currentView().dispatch({});
    },
    saveActive,
    saveActiveAs,
    replaceActiveText,
    flushSaves,
    setSplitRatio,
    splitRatio,
    destroy,
  };
}
