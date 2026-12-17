import { t } from "../i18n/i18n";
import {
  activePublishingProfile,
  addPublishingProfile,
  createProject,
  deletePublishingProfile,
  markPublishingSuccessful,
  moveProjectFile,
  parseProject,
  replacePublishingProfile,
  serializeProject,
  setActivePublishingProfile,
  setProjectFileIncluded,
  updateProjectTitle,
  validateProject,
  type PublishingProfile,
  type RuneProject,
} from "../project/project";
import { loadProjectManifest, saveProjectManifest } from "../project/projectManifest";
import { hasFatalProjectDiagnostics, type ProjectDiagnostic } from "../project/projectPreflight";
import { projectManifestPath, projectRelativePath, workspaceRelativePath } from "../project/projectPaths";
import { promptModal } from "./promptModal";

export interface ProjectChoice {
  path: string;
  included: boolean;
  missing: boolean;
}

export interface ProjectMove { planId: string; source: string; destination: string; }

export interface ProjectPanel {
  refresh(root: string | null, files: { path: string }[], move?: ProjectMove): Promise<void>;
  focus(): void;
  publishAgain(): Promise<void>;
  relabel(): void;
  dispose(): void;
}

type ProfileNamePrompt = (title: string, value?: string) => Promise<string | null>;

function movePaths(project: RuneProject, root: string, move: ProjectMove): RuneProject {
  const from = workspaceRelativePath(root, move.source);
  const to = workspaceRelativePath(root, move.destination);
  const remap = (path: string) => path === from || path.startsWith(from + "/") ? to + path.slice(from.length) : path;
  return {
    ...project,
    files: project.files.map(remap),
    bibliography: project.bibliography.map(remap),
    publishing: {
      ...project.publishing,
      profiles: project.publishing.profiles.map((profile) => ({
        ...profile, csl: remap(profile.csl), outputDirectory: remap(profile.outputDirectory),
      })),
    },
  };
}

export function buildProjectChoices(project: RuneProject, availableFiles: string[]): ProjectChoice[] {
  const available = new Set(availableFiles);
  const selected = new Set(project.files);
  return [
    ...project.files.filter((path, index) => project.files.indexOf(path) === index)
      .map((path) => ({ path, included: true, missing: !available.has(path) })),
    ...availableFiles.filter((path) => !selected.has(path)).sort((a, b) => a.localeCompare(b))
      .map((path) => ({ path, included: false, missing: false })),
  ];
}

function folderName(path: string): string {
  return path.replace(/[\\/]$/, "").split(/[\\/]/).pop() || "Project";
}

export function mountProjectPanel(
  host: HTMLElement,
  onPreflight: (project: RuneProject, manifestSource: string | null, root: string) => Promise<ProjectDiagnostic[]>,
  onPreview: (project: RuneProject, profile: PublishingProfile) => Promise<void>,
  onPublish: (project: RuneProject, profile: PublishingProfile) => Promise<boolean>,
  requestProfileName: ProfileNamePrompt = (title, value) => promptModal({ title, value }),
): ProjectPanel {
  host.className = "project-panel";
  let root: string | null = null;
  let availableFiles: string[] = [];
  let project: RuneProject | null = null;
  let state: "noFolder" | "loading" | "ready" | "invalid" = "noFolder";
  let message = "";
  let diagnostics: ProjectDiagnostic[] = [];
  let manifestSource: string | null = null;
  let lastMoveId: string | undefined;
  let load = 0;
  let operation = 0;
  let titleInput: HTMLInputElement | null = null;
  let diagnosticList: HTMLElement | null = null;
  let statusElement: HTMLParagraphElement | null = null;

  const button = (label: string, action: () => void, text = label): HTMLButtonElement => {
    const element = document.createElement("button");
    element.type = "button";
    element.className = "btn btn-secondary project-action";
    element.textContent = text;
    element.setAttribute("aria-label", label);
    element.addEventListener("click", action);
    return element;
  };

  const currentProject = (): RuneProject | null => {
    if (!project) return null;
    try {
      const value = updateProjectTitle(project, titleInput?.value ?? project.title);
      parseProject(serializeProject(value));
      return value;
    } catch {
      message = t("project.invalidSettings");
      draw();
      return null;
    }
  };

  const clearFeedback = (): void => {
    operation++;
    diagnostics = [];
    message = "";
    diagnosticList?.replaceChildren();
    if (statusElement) statusElement.textContent = "";
  };

  const projectFromDisk = (source: string | null) =>
    source === null ? createProject(folderName(root!)) : parseProject(source);

  // A filesystem event may arrive late or be coalesced with a checkout.
  // Recheck before acting, and never replace settings the user is editing.
  const checkManifest = async (current: () => boolean): Promise<boolean> => {
    const previous = manifestSource;
    const result = await loadProjectManifest(projectManifestPath(root!));
    if (!current() || previous !== manifestSource || !project) return false;
    if (result.status === "ok" && result.source === previous) return true;
    clearFeedback();
    let edited = true;
    try {
      edited = serializeProject(project) !== serializeProject(projectFromDisk(previous));
    } catch { /* Incomplete input is also a local edit. */ }
    if (edited || result.status === "error") {
      message = t(result.status === "error" ? "project.preflightError" : "project.manifestConflict");
    } else {
      try {
        project = projectFromDisk(result.source);
        manifestSource = result.source;
        message = t("project.manifestReloaded");
      } catch {
        project = null;
        state = "invalid";
      }
    }
    draw();
    return false;
  };

  const persistProject = async (value: RuneProject, successMessage: string): Promise<boolean> => {
    const request = ++operation;
    const result = await saveProjectManifest(projectManifestPath(root!), value, manifestSource);
    if (request !== operation) return false;
    if (result.status === "saved") {
      manifestSource = result.source;
      project = value;
      message = successMessage;
      draw();
      return true;
    }
    message = t(result.status === "conflict" ? "project.manifestConflict" : "project.saveError");
    draw();
    return false;
  };

  const saveProject = async (): Promise<void> => {
    const value = currentProject();
    if (!value) return;
    const issues = validateProject(value, availableFiles);
    if (issues.length || value.files.length === 0) {
      message = issues.length ? t("project.invalidFiles") : t("project.noFiles");
      draw();
      return;
    }
    await persistProject(value, t("project.saved"));
  };

  const runPreflight = async (
    action?: (value: RuneProject, profile: PublishingProfile) => Promise<boolean | void>,
    profileId?: string,
    rememberSuccess = false,
  ): Promise<void> => {
    if (!project || !root) return;
    const request = ++operation;
    if (!await checkManifest(() => request === operation)) return;
    let value = currentProject();
    if (!value) return;
    if (profileId) value = setActivePublishingProfile(value, profileId);
    if (value.files.length === 0) {
      message = t("project.noFiles");
      diagnostics = [];
      draw();
      return;
    }
    const profile = activePublishingProfile(value);
    project = value;
    message = "";
    diagnostics = [];
    draw();
    try {
      const nextDiagnostics = await onPreflight(value, manifestSource, root);
      if (request !== operation) return;
      diagnostics = nextDiagnostics;
      const fatal = hasFatalProjectDiagnostics(diagnostics);
      message = fatal ? t("project.publishBlocked") : diagnostics.length === 0 ? t("project.diagnosticsClean") : "";
      draw();
      if (fatal || !action || !await checkManifest(() => request === operation)) return;
      const completed = await action(value, profile);
      if (request !== operation) return;
      if (completed === false) {
        message = t("project.publishFailed");
        draw();
        return;
      }
      if (!rememberSuccess) return;
      const published = markPublishingSuccessful(value, profile.id);
      await persistProject(published, t("project.published", { profile: profile.name }));
    } catch {
      if (request !== operation) return;
      message = t(action ? "project.exportError" : "project.preflightError");
      draw();
    }
  };

  const updateProfile = (change: (profile: PublishingProfile) => PublishingProfile): void => {
    if (!project) return;
    try {
      project = replacePublishingProfile(project, change(activePublishingProfile(project)));
      clearFeedback();
      draw();
    } catch {
      message = t("project.invalidSettings");
      draw();
    }
  };

  const editProfileName = async (mode: "new" | "rename" | "duplicate"): Promise<void> => {
    if (!project) return;
    const current = activePublishingProfile(project);
    const value = await requestProfileName(t(`project.profile.${mode}`), mode === "new" ? "" : current.name);
    if (!value?.trim() || !project) return;
    try {
      if (mode === "rename") project = replacePublishingProfile(project, { ...current, name: value.trim() });
      else project = addPublishingProfile(project, value, mode === "duplicate" ? current : undefined);
      clearFeedback();
      draw();
    } catch {
      message = t("project.invalidSettings");
      draw();
    }
  };

  const labeled = (labelText: string, control: HTMLElement): HTMLElement => {
    const label = document.createElement("label");
    label.className = "project-profile-field";
    const text = document.createElement("span");
    text.textContent = labelText;
    label.append(text, control);
    return label;
  };

  const select = (value: string, choices: { value: string; label: string }[], change: (value: string) => void): HTMLSelectElement => {
    const element = document.createElement("select");
    for (const choice of choices) {
      const option = document.createElement("option");
      option.value = choice.value;
      option.textContent = choice.label;
      element.appendChild(option);
    }
    element.value = value;
    element.addEventListener("change", () => change(element.value));
    return element;
  };

  const textInput = (value: string, change: (value: string) => void, type = "text"): HTMLInputElement => {
    const element = document.createElement("input");
    element.type = type;
    element.value = value;
    element.addEventListener("change", () => change(element.value));
    return element;
  };

  const checkbox = (checked: boolean, change: (checked: boolean) => void): HTMLInputElement => {
    const element = document.createElement("input");
    element.type = "checkbox";
    element.checked = checked;
    element.addEventListener("change", () => change(element.checked));
    return element;
  };

  const drawProfile = (): HTMLElement => {
    const container = document.createElement("section");
    container.className = "project-profile";
    const profile = activePublishingProfile(project!);
    const header = document.createElement("div");
    header.className = "project-profile-header";
    const picker = select(project!.publishing.activeProfileId, project!.publishing.profiles.map((item) => ({ value: item.id, label: item.name })), (id) => {
      project = setActivePublishingProfile(project!, id);
      clearFeedback();
      draw();
    });
    picker.setAttribute("aria-label", t("project.profile"));
    const profileActions = document.createElement("span");
    profileActions.className = "project-profile-actions";
    const remove = button(t("project.profile.delete"), () => {
      project = deletePublishingProfile(project!, profile.id);
      clearFeedback();
      draw();
    }, "−");
    remove.disabled = project!.publishing.profiles.length === 1;
    profileActions.append(
      button(t("project.profile.new"), () => { void editProfileName("new"); }, "+"),
      button(t("project.profile.rename"), () => { void editProfileName("rename"); }, "✎"),
      button(t("project.profile.duplicate"), () => { void editProfileName("duplicate"); }, "⧉"),
      remove,
    );
    header.append(picker, profileActions);

    const fields = document.createElement("div");
    fields.className = "project-profile-fields";
    fields.append(
      labeled(t("project.profile.format"), select(profile.format, [
        { value: "html", label: "HTML" }, { value: "pdf", label: "PDF" },
        { value: "docx", label: "DOCX" }, { value: "epub", label: "EPUB" },
      ], (value) => updateProfile((item) => ({ ...item, format: value as PublishingProfile["format"] })))),
      labeled(t("project.profile.outputDirectory"), textInput(profile.outputDirectory, (value) => updateProfile((item) => ({ ...item, outputDirectory: value })))),
      labeled(t("project.profile.theme"), select(profile.theme, [
        { value: "default", label: t("project.profile.theme.default") }, { value: "serif", label: t("project.profile.theme.serif") },
      ], (value) => updateProfile((item) => ({ ...item, theme: value as PublishingProfile["theme"] })))),
      labeled(t("project.profile.pageSize"), select(profile.pageSize, [
        { value: "A4", label: "A4" }, { value: "Letter", label: "Letter" },
      ], (value) => updateProfile((item) => ({ ...item, pageSize: value as PublishingProfile["pageSize"] })))),
      labeled(t("project.profile.toc"), checkbox(profile.tableOfContents, (checked) => updateProfile((item) => ({ ...item, tableOfContents: checked })))),
      labeled(t("project.profile.tocDepth"), textInput(String(profile.tableOfContentsDepth), (value) => updateProfile((item) => ({ ...item, tableOfContentsDepth: Number(value) })), "number")),
      labeled(t("project.profile.pageBreak"), checkbox(profile.pageBreakDocuments, (checked) => updateProfile((item) => ({ ...item, pageBreakDocuments: checked })))),
      labeled(t("project.profile.csl"), textInput(profile.csl, (value) => updateProfile((item) => ({ ...item, csl: value })))),
      labeled(t("project.profile.citationLocale"), textInput(profile.citationLocale, (value) => updateProfile((item) => ({ ...item, citationLocale: value })))),
      labeled(t("project.profile.author"), textInput(profile.metadata.author, (value) => updateProfile((item) => ({ ...item, metadata: { ...item.metadata, author: value } })))),
      labeled(t("project.profile.subject"), textInput(profile.metadata.subject, (value) => updateProfile((item) => ({ ...item, metadata: { ...item.metadata, subject: value } })))),
    );
    const margins = document.createElement("div");
    margins.className = "project-profile-margins";
    for (const side of ["top", "right", "bottom", "left"] as const) {
      margins.append(labeled(t(`project.profile.margin.${side}`), textInput(String(profile.margins[side]), (value) => updateProfile((item) => ({
        ...item,
        margins: { ...item.margins, [side]: Number(value) },
      })), "number")));
    }
    fields.appendChild(margins);
    container.append(header, fields);
    return container;
  };

  const draw = (): void => {
    host.replaceChildren();
    titleInput = null;
    diagnosticList = null;
    statusElement = null;
    if (state !== "ready" || !project) {
      const empty = document.createElement("p");
      empty.className = "project-empty";
      empty.textContent = t(state === "noFolder" ? "project.noFolder" : state === "invalid" ? "project.invalid" : "project.loading");
      host.appendChild(empty);
      return;
    }

    const title = document.createElement("input");
    title.type = "text";
    title.className = "project-title";
    title.value = project.title;
    title.placeholder = t("project.title");
    title.setAttribute("aria-label", t("project.title"));
    title.addEventListener("input", () => { project = { ...project!, title: title.value }; clearFeedback(); });
    titleInput = title;

    const actions = document.createElement("div");
    actions.className = "project-actions";
    actions.append(
      button(t("project.save"), () => { void saveProject(); }),
      button(t("project.preflight"), () => { void runPreflight(); }),
      button(t("project.preview"), () => { void runPreflight(async (value, profile) => onPreview(value, profile)); }),
      button(t("project.publish"), () => { void runPreflight(onPublish, undefined, true); }),
      button(t("project.publishAgain"), () => { void panel.publishAgain(); }),
    );

    const list = document.createElement("div");
    list.className = "project-files";
    for (const choice of buildProjectChoices(project, availableFiles)) {
      const row = document.createElement("div");
      row.className = `project-file${choice.missing ? " missing" : ""}`;
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = choice.included;
      check.setAttribute("aria-label", choice.path);
      check.addEventListener("change", () => {
        project = setProjectFileIncluded(project!, choice.path, check.checked);
        clearFeedback();
        draw();
      });
      const label = document.createElement("span");
      label.textContent = choice.missing ? `${choice.path} · ${t("project.missing")}` : choice.path;
      row.append(check, label);
      if (choice.included) {
        const controls = document.createElement("span");
        controls.className = "project-file-order";
        controls.append(
          button(t("project.moveUp"), () => { project = moveProjectFile(project!, choice.path, -1); clearFeedback(); draw(); }, "↑"),
          button(t("project.moveDown"), () => { project = moveProjectFile(project!, choice.path, 1); clearFeedback(); draw(); }, "↓"),
        );
        row.appendChild(controls);
      }
      list.appendChild(row);
    }

    diagnosticList = document.createElement("div");
    diagnosticList.className = "project-diagnostics";
    diagnosticList.setAttribute("role", "list");
    diagnosticList.setAttribute("aria-label", t("project.diagnostics"));
    for (const diagnostic of diagnostics) {
      const item = document.createElement("div");
      item.className = `project-diagnostic ${diagnostic.severity}`;
      item.setAttribute("role", "listitem");
      const location = document.createElement("strong");
      location.textContent = diagnostic.line === null
        ? diagnostic.path
        : `${diagnostic.path} · ${t("pathChange.line", { line: diagnostic.line })}`;
      const detail = document.createElement("span");
      detail.textContent = `${t(`project.${diagnostic.severity}`)} · ${t(`project.diagnostic.${diagnostic.kind}`, { value: diagnostic.value })}`;
      item.append(location, detail);
      diagnosticList.appendChild(item);
    }

    const status = document.createElement("p");
    status.className = "project-status";
    status.textContent = message;
    status.setAttribute("aria-live", "polite");
    statusElement = status;
    const bibliography = textInput(project.bibliography.join(", "), (value) => {
      project = { ...project!, bibliography: value.split(",").map((path) => path.trim()).filter(Boolean) };
      clearFeedback();
      draw();
    });
    bibliography.placeholder = "references.bib";
    const hint = document.createElement("p");
    hint.className = "project-publish-hint";
    hint.textContent = t("project.publishHint");
    const profile = activePublishingProfile(project);
    if (project.bibliography.length || profile.csl || profile.citationLocale) {
      hint.textContent += " " + t("project.citationHint");
    }
    host.append(title, labeled(t("project.bibliography"), bibliography), drawProfile(), hint, actions, list, diagnosticList, status);
  };

  const panel: ProjectPanel = {
    async refresh(nextRoot, files, move) {
      const moved = move && move.planId !== lastMoveId;
      lastMoveId = move?.planId;
      if (root && root === nextRoot && state === "ready" && project) {
        const nextFiles = files.map((file) => projectRelativePath(nextRoot, file.path));
        const sameFiles = availableFiles.length === nextFiles.length && availableFiles.every((file, i) => file === nextFiles[i]);
        availableFiles = nextFiles;
        if (!moved) {
          const request = ++load;
          if (await checkManifest(() => request === load) && !sameFiles) draw();
          return;
        } else {
          load++;
          clearFeedback();
          project = movePaths(project, root, move);
          const previous = manifestSource;
          if (previous !== null) {
            const result = await loadProjectManifest(projectManifestPath(root));
            if (root !== nextRoot || manifestSource !== previous || lastMoveId !== move.planId) return;
            try {
              // 화면의 미저장 설정은 유지. 확인한 경로 변경 외에 다른 차이가 있으면 저장 시 충돌 처리.
              const expected = movePaths(parseProject(previous), root, move);
              if (result.status === "ok" && result.source !== null
                  && serializeProject(parseProject(result.source)) === serializeProject(expected)) {
                manifestSource = result.source;
              } else message = t("project.manifestConflict");
            } catch { message = t("project.manifestConflict"); }
          }
        }
        draw();
        return;
      }
      const request = ++load;
      root = nextRoot;
      operation++;
      diagnostics = [];
      manifestSource = null;
      if (!root) {
        availableFiles = [];
        project = null;
        state = "noFolder";
        draw();
        return;
      }
      state = "loading";
      draw();
      availableFiles = files.map((file) => projectRelativePath(root!, file.path));
      const result = await loadProjectManifest(projectManifestPath(root));
      if (request !== load) return;
      try {
        if (result.status === "error") throw new Error("Project manifest unavailable");
        manifestSource = result.source;
        project = projectFromDisk(result.source);
        state = "ready";
        message = "";
      } catch {
        project = null;
        state = "invalid";
      }
      draw();
    },
    focus() { titleInput?.focus(); },
    async publishAgain() {
      const id = project?.publishing.lastSuccessfulProfileId;
      if (!id) {
        message = t("project.noPreviousPublish");
        draw();
        return;
      }
      await runPreflight(onPublish, id, true);
    },
    relabel: draw,
    dispose() { load++; operation++; host.replaceChildren(); },
  };
  return panel;
}
