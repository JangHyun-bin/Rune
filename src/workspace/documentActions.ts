import { open, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { exportHtml, exportPdf } from "../export/exportDoc";
import { t } from "../i18n/i18n";
import { commands } from "../ipc/bindings";
import type { PaneWorkspace } from "./paneWorkspace";
import { baseName, parentDir, samePath } from "./paths";

type DocumentPanes = Pick<PaneWorkspace,
  "activePane" | "hasOpenPath" | "openPathInActivePane" | "openPathInPane" | "splitPaneAndOpen"
>;

export function createDocumentActions(options: {
  panes: () => DocumentPanes;
  folder: () => string | null;
  loadFolder: (dir: string) => Promise<void>;
  refresh: () => void;
  scheduleSettings: () => void;
  showError: (message: string) => void;
}) {
  const active = () => options.panes().activePane();
  const saveError = (msg: string) => options.showError(t("error.save", { msg }));

  function changed() {
    options.refresh();
    options.scheduleSettings();
  }

  async function opened(path: string, action: Promise<boolean | string | null>): Promise<boolean> {
    if (!await action) return false;
    // Load a loose file's parent before capturing lastFolder in settings.
    const dir = !options.folder() && parentDir(path);
    if (dir) await options.loadFolder(dir).catch(() => {});
    changed();
    return true;
  }

  function openPath(path: string) {
    return opened(path, options.panes().openPathInActivePane(path));
  }
  function openDroppedPathInPane(pane: string, path: string) {
    return opened(path, options.panes().openPathInPane(pane, path));
  }
  function splitDroppedPathInPane(pane: string, path: string, direction: "row" | "column", side: "before" | "after") {
    return opened(path, options.panes().splitPaneAndOpen(pane, path, direction, side));
  }

  async function openFile() {
    const selected = await open({ multiple: false, filters: [{ name: "Markdown", extensions: ["md", "markdown"] }] });
    if (typeof selected === "string") await openPath(selected);
  }

  async function doSave() {
    const pane = active();
    if (!pane.activeTabId()) return;
    if (!pane.activePath()) return doSaveAs();
    await pane.saveActive();
    options.refresh();
  }

  async function doSaveAs(): Promise<void> {
    const pane = active();
    const id = pane.activeTabId();
    if (!id) return;
    const path = pane.activePath();
    const current = () => pane === active() && pane.activeTabId() === id && pane.activePath() === path;
    const chosen = await save({ filters: [{ name: "Markdown", extensions: ["md"] }] });
    if (typeof chosen !== "string" || !current()) return;
    if (path && samePath(path, chosen)) return doSave();
    if (options.panes().hasOpenPath(chosen)) return saveError(t("save.alreadyOpen"));
    const exists = await commands.pathExists(chosen);
    if (!current()) return;
    if (exists.status === "error") return saveError(exists.error);
    const disk = exists.data ? await commands.readFile(chosen) : null;
    if (!current()) return;
    if (disk?.status === "error") return saveError(disk.error);
    if (options.panes().hasOpenPath(chosen)) return saveError(t("save.alreadyOpen"));
    const result = await pane.saveActiveAs(chosen, disk?.data ?? null);
    if (!result) return;
    if (result.status === "error") return saveError(result.error);
    changed();
  }

  async function exportActive(format: "html" | "pdf") {
    const pane = active();
    const path = pane.activePath();
    const title = path ? baseName(path).replace(/\.(md|markdown)$/i, "") : "untitled";
    try {
      if (format === "html") await exportHtml(pane.activeText(), title, path, options.folder());
      else await exportPdf(pane.activeText(), title, path);
    } catch (error) {
      options.showError(t("project.publishError", { msg: error instanceof Error ? error.message : String(error) }));
    }
  }

  return {
    openPath, openDroppedPathInPane, splitDroppedPathInPane, openFile, doSave, doSaveAs, exportActive,
    newDoc() { active().newDoc(); changed(); },
    requestClose(id: string) { active().closeTab(id); changed(); },
    closeOthers(id: string) { active().closeOtherTabs(id); changed(); },
    revealActive() {
      const path = active().activePath();
      if (path) void revealItemInDir(path);
    },
  };
}
