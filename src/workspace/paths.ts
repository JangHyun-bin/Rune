/** Parent directory of a file path (handles both / and \\). Null if there is
 *  no parent segment (no separator, a root-level child like "/a.md", or a
 *  Windows drive-root child like "C:\\a.md"). */
export function parentDir(p: string): string | null {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  if (i <= 0) return null;
  if (i === 2 && p[1] === ":") return null; // Windows drive-root child, e.g. C:\a.md
  return p.slice(0, i);
}

/** Windows drive·UNC 경로에만 대소문자와 구분자 정규화를 적용. */
export function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]{2}/.test(path);
}

export function pathKey(path: string): string {
  return isWindowsPath(path)
    ? path.replace(/\\/g, "/").toLowerCase()
    : path;
}

export function samePath(left: string, right: string): boolean {
  return pathKey(left) === pathKey(right);
}

/** Compare whole path components, including a workspace at a drive root. */
export function isSameOrDescendant(path: string, ancestor: string): boolean {
  if (!path || !ancestor) return false;
  const key = pathKey(path);
  const parent = pathKey(ancestor).replace(/\/+$/, "");
  return key === parent || key.startsWith(parent + "/");
}

export function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}
