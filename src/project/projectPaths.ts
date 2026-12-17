import { isWindowsPath } from "../workspace/paths";
import { normalizeProjectPath } from "./project";

export function projectManifestPath(root: string): string {
  const separator = root.includes("\\") ? "\\" : "/";
  return `${root.replace(/[\\/]$/, "")}${separator}.rune-project.json`;
}

export function workspaceRelativePath(root: string, absolutePath: string): string {
  const normalizedRoot = root.replace(/\\/g, "/").replace(/\/$/, "");
  const normalizedPath = absolutePath.replace(/\\/g, "/");
  const windowsPath = isWindowsPath(root);
  const comparableRoot = windowsPath ? normalizedRoot.toLowerCase() : normalizedRoot;
  const comparablePath = windowsPath ? normalizedPath.toLowerCase() : normalizedPath;
  const prefix = `${comparableRoot}/`;
  if (!comparablePath.startsWith(prefix)) throw new Error(`Project file is outside workspace: ${absolutePath}`);
  return normalizedPath.slice(normalizedRoot.length + 1);
}

export function projectRelativePath(root: string, absolutePath: string): string {
  return normalizeProjectPath(workspaceRelativePath(root, absolutePath));
}
