import type { FileNode } from "../ipc/bindings";
import { isSameOrDescendant, isWindowsPath, samePath } from "./paths";

type EntryKind = "markdown" | "directory" | "other";
export interface WorkspaceChange {
  root: string;
  entries: { path: string; kind: EntryKind }[];
  rescan: boolean;
}

export function workspaceEntries(nodes: FileNode[]) {
  const files: { name: string; path: string }[] = [];
  const kinds = new Map<string, EntryKind>();
  function walk(children: FileNode[]) {
    for (const node of children) {
      kinds.set(node.path, node.isDir ? "directory" : "markdown");
      if (node.isDir) walk(node.children);
      else files.push({ name: node.name, path: node.path });
    }
  }
  walk(nodes);
  return { files, kinds };
}

export function planWorkspaceChange(
  batch: WorkspaceChange,
  kinds: ReadonlyMap<string, EntryKind>,
  manifest: string,
  resources: string[],
) {
  const paths = batch.rescan ? [batch.root] : batch.entries.map((entry) => entry.path);
  const touches = (resource: string) => paths.some((path) => isSameOrDescendant(resource, path));
  const projectChanged = touches(manifest);
  let treeChanged = batch.rescan;
  const indexPaths: string[] = [];
  if (!batch.rescan) {
    for (const { path, kind } of batch.entries) {
      // Preserve the spelling of case-only Windows renames in the tree.
      const before = kinds.get(path) ?? "other";
      if (before === "other" && kind === "other") continue;
      if (before !== kind || kind === "directory") treeChanged = true;
      indexPaths.push(path);
    }
  }
  return {
    paths, treeChanged, projectChanged,
    indexPaths: batch.rescan ? [batch.root] : indexPaths,
    citationsChanged: projectChanged || resources.some(touches),
  };
}

// Some watchers report only one end of a move. On a case-insensitive volume
// both spellings can still be opened, so patching them separately duplicates
// the document. Re-read the directory listing when the diff is ambiguous.
export function needsTreeRescan(
  previous: ReadonlyMap<string, EntryKind>,
  current: ReadonlyMap<string, EntryKind>,
  paths: string[],
): boolean {
  const changed = new Set(paths);
  const covered = (path: string) => {
    const windows = isWindowsPath(path);
    for (;;) {
      if (changed.has(path)) return true;
      const end = Math.max(path.lastIndexOf("/"), windows ? path.lastIndexOf("\\") : -1);
      if (end < 0) return false;
      path = path.slice(0, end);
    }
  };
  const removed = new Set<string>();
  for (const path of previous.keys()) {
    if (current.has(path)) continue;
    if (!covered(path)) return true;
    removed.add(path.toLowerCase());
  }
  for (const path of current.keys()) {
    if (previous.has(path)) continue;
    if (removed.has(path.toLowerCase()) || !covered(path)) return true;
  }
  return false;
}

export function createWorkspaceChangeQueue(
  root: () => string | null,
  apply: (change: WorkspaceChange) => Promise<void>,
  onError: (error: unknown) => void,
) {
  const pending = new Map<string, EntryKind>();
  let rescan = false;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = 0;
  let writes = Promise.resolve();

  function reset() {
    generation++;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    pending.clear();
    rescan = false;
  }

  function flush(): Promise<void> {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const folder = root();
    if (!folder || (!rescan && !pending.size)) return writes;
    const current = generation;
    const batch = { root: folder, rescan, entries: Array.from(pending, ([path, kind]) => ({ path, kind })) };
    pending.clear();
    rescan = false;
    writes = writes.then(async () => {
      if (current === generation && samePath(root() ?? "", folder)) await apply(batch);
    }).catch(onError);
    return writes;
  }

  function enqueue(change: WorkspaceChange) {
    const folder = root();
    if (!folder || !samePath(change.root, folder)) return;
    rescan ||= change.rescan;
    for (const { path, kind } of change.entries) {
      if (isSameOrDescendant(path, folder)) pending.set(path, kind);
    }
    if (!pending.size && !rescan) return;
    if (timer === undefined) started = Date.now();
    else clearTimeout(timer);
    timer = setTimeout(() => void flush(), Math.min(250, Math.max(0, started + 1000 - Date.now())));
  }

  return { enqueue, flush, reset };
}
