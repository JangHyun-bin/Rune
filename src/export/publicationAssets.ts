import { pathKey } from "../workspace/paths";

export interface ProjectAsset {
  token: string;
  sourcePath: string;
  relativePath: string;
}

export interface ProjectPublication {
  html: string;
  assets: ProjectAsset[];
}

export function escapeAttribute(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] as string);
}

const assetSuffixToken = "__RUNE_PROJECT_ASSET_SUFFIX__";

export function hrefParts(href: string): { path: string; fragment: string; suffix: string } | null {
  if (/^[A-Za-z]:[\\/]/.test(href) || href.startsWith("/") || href.startsWith("\\")) return null;
  if (/^[A-Za-z][A-Za-z\d+.-]*:/.test(href) || href.startsWith("//")) return null;
  const hash = href.indexOf("#");
  const beforeFragment = hash < 0 ? href : href.slice(0, hash);
  const query = beforeFragment.indexOf("?");
  try {
    return {
      path: decodeURIComponent(query < 0 ? beforeFragment : beforeFragment.slice(0, query)),
      fragment: decodeURIComponent(hash < 0 ? "" : href.slice(hash + 1)),
      suffix: href.slice(query < 0 ? (hash < 0 ? href.length : hash) : query),
    };
  } catch {
    return null;
  }
}

function safeAssetName(path: string): string {
  const name = path.replace(/\\/g, "/").split("/").pop() ?? "asset";
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "") || "asset";
}

export function absoluteSibling(sourcePath: string, relativePath: string): string | null {
  const windows = /^[A-Za-z]:[\\/]/.test(sourcePath);
  const separator = windows ? "\\" : "/";
  const normalized = sourcePath.replace(/\\/g, "/");
  const prefix = windows ? normalized.slice(0, 3) : "/";
  const base = normalized.slice(prefix.length).split("/").slice(0, -1);
  for (const part of relativePath.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (base.length === 0) return null;
      base.pop();
    } else {
      base.push(part);
    }
  }
  return windows ? `${prefix.replace("/", "\\")}${base.join(separator)}` : `${prefix}${base.join(separator)}`;
}

export function isWithinRoot(path: string, root: string | undefined, windows: boolean): boolean {
  if (!root) return true;
  const normalizedRoot = root.replace(/\\/g, "/").replace(/\/$/, "");
  const normalizedPath = path.replace(/\\/g, "/");
  const comparableRoot = windows ? normalizedRoot.toLocaleLowerCase() : normalizedRoot;
  const comparablePath = windows ? normalizedPath.toLocaleLowerCase() : normalizedPath;
  return comparablePath === comparableRoot || comparablePath.startsWith(`${comparableRoot}/`);
}

function encodedRelativeUrl(path: string): string {
  return path.split("/").map((part) => encodeURIComponent(part)).join("/");
}

function outputAssetRoot(outputPath: string): string {
  const name = outputPath.replace(/\\/g, "/").split("/").pop() ?? "publication.html";
  const stem = name.replace(/\.[^.]*$/, "") || "publication";
  return `${stem}.assets`;
}

export function materializeProjectHtml(
  publication: ProjectPublication,
  assetUrl: (asset: ProjectAsset) => string,
): string {
  let html = publication.html;
  for (const asset of publication.assets) {
    const url = escapeAttribute(assetUrl(asset));
    for (const attribute of ["src", "href"]) {
      html = html.split(`${attribute}="${asset.token}${assetSuffixToken}`).join(`${attribute}="${url}`);
    }
  }
  return html;
}

export function materializeProjectHtmlForOutput(publication: ProjectPublication, outputPath: string): string {
  const root = encodeURIComponent(outputAssetRoot(outputPath));
  return materializeProjectHtml(publication, (asset) => `${root}/${encodedRelativeUrl(asset.relativePath)}`);
}

export function createPublicationAssets() {
  const assets: ProjectAsset[] = [];
  const bySource = new Map<string, ProjectAsset>();
  return {
    assets,
    collect(sourcePath: string, suffix: string, documentIndex: number): string {
      const key = pathKey(sourcePath);
      let asset = bySource.get(key);
      if (!asset) {
        const number = assets.length + 1;
        asset = {
          token: `__RUNE_PROJECT_ASSET_${String(number).padStart(4, "0")}__`,
          sourcePath,
          relativePath: `doc-${documentIndex + 1}/asset-${number}-${safeAssetName(sourcePath)}`,
        };
        bySource.set(key, asset);
        assets.push(asset);
      }
      return `${asset.token}${assetSuffixToken}${suffix}`;
    },
  };
}

// HTML을 다른 위치에 저장해도 문서 link는 원래 대상을 가리켜야 함.
export function relativeFileUrl(outputPath: string, targetPath: string): string {
  const from = outputPath.replace(/\\/g, "/").split("/").slice(0, -1);
  const to = targetPath.replace(/\\/g, "/").split("/");
  const windows = /^[A-Za-z]:$/.test(from[0]);
  const equal = (a: string, b: string) => windows ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (windows && !equal(from[0], to[0])) return `file:///${to[0]}/${encodedRelativeUrl(to.slice(1).join("/"))}`;
  let common = 0;
  while (common < from.length && common < to.length - 1 && equal(from[common], to[common])) common++;
  return "../".repeat(from.length - common) + encodedRelativeUrl(to.slice(common).join("/"));
}
