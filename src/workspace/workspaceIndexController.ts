import type { commands, LinkTarget } from "../ipc/bindings";
import { collectWorkspaceHeadings, type WorkspaceHeading } from "./commandPalette";
import { pathKey, samePath } from "./paths";

type IndexCommands = Pick<typeof commands,
  "updateWorkspaceIndex" | "rebuildWorkspaceIndex" | "workspaceIndexHeadings" | "workspaceIndexLinkTargets" | "readFile"
>;

export function createWorkspaceIndexController(options: {
  commands: IndexCommands;
  folder: () => string | null;
  activePath: () => string | null;
  onLinksChanged: () => void;
  onIndexChanged: () => void;
  onError: (error: string) => void;
}) {
  const { commands } = options;
  let generation = 0;
  let ready = false;
  let headings: WorkspaceHeading[] = [];
  const targets = new Map<string, LinkTarget[]>();
  const loads = new Map<string, Promise<void>>();

  // Rust resolves href against the source directory, independent of the file name.
  function directoryKey(path: string | null): string {
    const root = options.folder() ?? "";
    if (!path) return pathKey(root).replace(/\/$/, "");
    const key = pathKey(path);
    const end = key.lastIndexOf("/");
    return end < 0 ? pathKey(root) : key.slice(0, end);
  }

  function reset() {
    generation++;
    ready = false;
    headings = [];
    targets.clear();
    loads.clear();
  }

  function linkTargetsFor(path: string | null): LinkTarget[] {
    return targets.get(directoryKey(path)) ?? [];
  }

  function refreshLinkTargets(path: string | null): Promise<void> {
    const root = options.folder();
    const key = directoryKey(path);
    if (!root || !ready || targets.has(key)) return Promise.resolve();
    const pending = loads.get(key);
    if (pending) return pending;
    const request = generation;
    const load = commands.workspaceIndexLinkTargets(root, path).then((result) => {
      if (result.status === "error" || request !== generation || !samePath(options.folder() ?? "", root)) return;
      targets.set(key, result.data);
      if (directoryKey(options.activePath()) === key) options.onLinksChanged();
    }).finally(() => {
      if (loads.get(key) === load) loads.delete(key);
    });
    loads.set(key, load);
    return load;
  }

  async function refresh(
    root: string,
    files: { name: string; path: string }[],
    change: "rebuild" | "committed" | string[] = "rebuild",
  ) {
    if (!samePath(options.folder() ?? "", root)) return;
    const request = ++generation;
    ready = false;
    const current = () => request === generation && samePath(options.folder() ?? "", root);
    let indexed = change === "committed" ? null : change === "rebuild"
      ? await commands.rebuildWorkspaceIndex(root)
      : await commands.updateWorkspaceIndex(root, change);
    if (!current()) return;
    if (indexed?.status === "error" && Array.isArray(change)) {
      indexed = await commands.rebuildWorkspaceIndex(root);
      if (!current()) return;
    }

    // One index read provides both the palette and the current directory's links.
    const path = options.activePath();
    const links = indexed?.status === "error" ? null : await commands.workspaceIndexLinkTargets(root, path);
    if (!current()) return;
    let next: WorkspaceHeading[] = [];
    if (links?.status === "ok") {
      next = links.data.flatMap(({ name, path, headings }) => headings.map((heading) => ({ ...heading, name, path })));
    } else {
      const result = links ? await commands.workspaceIndexHeadings(root) : null;
      if (!current()) return;
      if (result?.status === "ok") next = result.data;
      else {
        // Bound concurrent disk reads, and stop as soon as another folder wins.
        for (let i = 0; i < files.length; i += 16) {
          const group = await collectWorkspaceHeadings(files.slice(i, i + 16), async (path) => {
            const file = await commands.readFile(path);
            return file.status === "ok" ? file.data : null;
          });
          if (!current()) return;
          next.push(...group);
        }
      }
    }
    targets.clear();
    loads.clear();
    headings = next;
    ready = indexed?.status !== "error";
    if (links?.status === "ok") targets.set(directoryKey(path), links.data);
    if (indexed?.status === "error") options.onError(indexed.error);
    if (links?.status === "error") options.onError(links.error);
    options.onIndexChanged();
    const active = options.activePath();
    if (directoryKey(active) === directoryKey(path)) options.onLinksChanged();
    else void refreshLinkTargets(active);
  }

  return { reset, refresh, linkTargetsFor, refreshLinkTargets, headings: () => headings };
}
