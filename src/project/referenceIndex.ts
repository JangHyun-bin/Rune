import type { Result } from "../ipc/bindings";
import { pathKey } from "../workspace/paths";
import { findCitationGroups, type CitationGroup } from "./citations";

export interface ReferenceSource {
  path: string;
  groups: CitationGroup[];
}

// References 전용. 출판은 검사 시점에 모든 원문을 새로 읽음.
export function createReferenceIndex(read: (path: string) => Promise<Result<string>>) {
  const cached = new Map<string, Promise<CitationGroup[]>>();

  function fromDisk(path: string): Promise<CitationGroup[]> {
    const key = pathKey(path);
    const existing = cached.get(key);
    if (existing) return existing;
    const pending = read(path).then((result) => {
      if (result.status === "error") throw new Error(result.error);
      return findCitationGroups(result.data);
    }).catch((error) => {
      if (cached.get(key) === pending) cached.delete(key);
      throw error;
    });
    cached.set(key, pending);
    return pending;
  }

  return {
    async load(
      files: { path: string; absolutePath: string }[],
      drafts: ReadonlyMap<string, string | null>,
    ): Promise<ReferenceSource[]> {
      return Promise.all(files.map(async ({ path, absolutePath }) => {
        const draft = drafts.get(pathKey(absolutePath));
        if (draft === null) throw new Error(`Conflicting drafts: ${path}`);
        const groups = draft === undefined ? await fromDisk(absolutePath) : findCitationGroups(draft);
        return { path, groups };
      }));
    },
    invalidate(paths?: string[]) {
      if (!paths?.length) {
        cached.clear();
        return;
      }
      for (const path of paths) {
        const key = pathKey(path);
        cached.delete(key);
        const prefix = key.replace(/[\\/]$/, "") + "/";
        for (const candidate of cached.keys()) if (candidate.startsWith(prefix)) cached.delete(candidate);
      }
    },
  };
}
