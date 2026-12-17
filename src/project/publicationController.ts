import { convertFileSrc, isTauri } from "@tauri-apps/api/core";
import { printHtmlDocument, showHtmlPreview } from "../export/exportDoc";
import { t as tr } from "../i18n/i18n";
import { commands } from "../ipc/bindings";
import { samePath } from "../workspace/paths";
import { activePublishingProfile, parseProject, serializeProject, type PublishingProfile, type RuneProject } from "./project";
import {
  buildProjectPublication, materializeProjectHtml, materializeProjectHtmlForOutput,
  projectOutputPath, type ProjectPublication,
} from "./projectExport";
import { projectResourceAbsolutePath } from "./citations";
import { projectRelativePath } from "./projectPaths";
import { hasFatalProjectDiagnostics, inspectProject, type ProjectInspection } from "./projectPreflight";

interface CheckedProject {
  root: string;
  source: string;
  project: RuneProject;
  inspection: ProjectInspection;
  manifestSource: string | null;
  generation: number;
}

function previewPublicationHtml(publication: ProjectPublication): string {
  return materializeProjectHtml(publication, (asset) => isTauri()
    ? convertFileSrc(asset.sourcePath)
    : encodeURI(`file:///${asset.sourcePath.replace(/\\/g, "/")}`));
}

export function createPublicationController(options: {
  folder: () => string | null;
  files: () => readonly { path: string }[];
  drafts: () => ReadonlyMap<string, string | null>;
  showError: (message: string) => void;
}) {
  let checked: CheckedProject | null = null;
  let generation = 0;

  function invalidate() {
    generation++;
    checked = null;
  }

  function assertCurrent(root: string, request: number) {
    if (request !== generation || !samePath(options.folder() ?? "", root)) {
      throw new Error("Workspace or project changed during publication");
    }
  }

  async function preflightCurrentProject(input: RuneProject, manifestSource: string | null, expectedRoot: string) {
    invalidate();
    const request = generation;
    const root = options.folder();
    if (!root || !samePath(root, expectedRoot)) throw new Error(tr("project.manifestConflict"));
    // 별도 창을 거치면 객체가 다시 생성되므로 직렬화한 설정과 root로 대조.
    const source = serializeProject(input);
    const project = parseProject(source);
    const files = options.files().map(({ path }) => ({ path: projectRelativePath(root, path), absolutePath: path }));
    const inspection = await inspectProject(project, root, files, options.drafts());
    assertCurrent(root, request);
    if (!hasFatalProjectDiagnostics(inspection.diagnostics)) {
      checked = { root, source, project, inspection, manifestSource, generation: request };
    }
    return inspection.diagnostics;
  }

  async function render(input: RuneProject, profileId: string, preview: boolean) {
    if (!checked || checked.source !== serializeProject(input) || checked.project.publishing.activeProfileId !== profileId) {
      throw new Error("Project changed after preflight");
    }
    // Only the inspected settings may select a destination or output format.
    const { project, root, inspection, manifestSource, generation: request } = checked;
    checked = null;
    assertCurrent(root, request);
    const profile = activePublishingProfile(project);
    const { documents, library, styledCitations } = inspection;
    const publication = await buildProjectPublication(project, documents, {
      forPandoc: !preview && (profile.format === "docx" || profile.format === "epub"),
      workspaceRoot: root,
      theme: profile.theme,
      pageSize: profile.pageSize,
      margins: profile.margins,
      pageBreakDocuments: profile.pageBreakDocuments,
      tableOfContents: profile.tableOfContents,
      tableOfContentsDepth: profile.tableOfContentsDepth,
      metadata: profile.metadata,
      citationLibrary: library,
      styledCitations,
    });
    assertCurrent(root, request);
    const protectedPaths = [
      ...documents.map((document) => document.absolutePath!),
      ...project.bibliography.map((path) => projectResourceAbsolutePath(root, path)),
      ...project.publishing.profiles.filter(({ csl }) => csl).map(({ csl }) => projectResourceAbsolutePath(root, csl)),
    ];
    return { root, request, title: project.title, profile, publication, protectedPaths, manifestSource };
  }

  async function previewProject(project: RuneProject, selected: PublishingProfile): Promise<void> {
    try {
      const { title, publication } = await render(project, selected.id, true);
      showHtmlPreview(previewPublicationHtml(publication), tr("project.previewTitle", { title }), tr("project.close"));
    } catch (error) {
      options.showError(tr("project.exportError"));
      throw error;
    }
  }

  async function publishProject(project: RuneProject, selected: PublishingProfile): Promise<boolean> {
    try {
      const { root, request, title, profile, publication, protectedPaths, manifestSource } = await render(project, selected.id, false);
      if (profile.format === "pdf") {
        await printHtmlDocument(previewPublicationHtml(publication), title);
        return true;
      }
      const outputPath = projectOutputPath(root, profile.outputDirectory, title, profile.format);
      const contents = materializeProjectHtmlForOutput(publication, outputPath);
      const assets = publication.assets.map(({ sourcePath, relativePath }) => ({ sourcePath, relativePath }));
      if (profile.format !== "html") {
        const available = await commands.pandocAvailable();
        if (available.status === "error") throw new Error(available.error);
        if (!available.data) throw new Error(tr("project.pandocUnavailable"));
      }
      assertCurrent(root, request);
      const output = [root, outputPath, contents, assets, protectedPaths, manifestSource] as const;
      const result = profile.format === "html"
        ? await commands.publishProjectHtml(...output)
        : await commands.publishProjectExternal(...output, profile.format === "docx"
          ? { pageSize: profile.pageSize, margins: profile.margins } : null);
      if (result.status === "error") {
        throw new Error(result.error === "PROJECT_MANIFEST_CONFLICT" ? tr("project.manifestConflict") : result.error);
      }
      return true;
    } catch (error) {
      options.showError(tr("project.publishError", { msg: error instanceof Error ? error.message : String(error) }));
      return false;
    }
  }

  return { preflightCurrentProject, previewProject, publishProject, invalidate };
}
