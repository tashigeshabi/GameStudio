import { migratedMediaModel, type MediaMigrationState } from "../media/media-model-migration.js";
import { mapConcurrent } from "../../utils/map-concurrent.js";
import { PREVIEW_SETTING_KEYS, previewSettings, validatePreviewSettings } from "../../../shared/preview/preview-settings.js";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isPreviewViewport, MEDIA_MODEL_USAGES } from "../../../shared/contracts/contracts.js";
import { hasGamePage, withRename, type GameRename } from "../../../shared/contracts/publish-v1.js";
import { parseProjectAppearance } from "../../../shared/project/project-appearance.js";
import type { MediaModelDefaults, MediaModelUsage, ProjectAppearance, ProjectCoverMode, ProjectCoverState, ProjectRunSettings, ProjectState, ProjectType, PublicationState } from "../../../shared/contracts/contracts.js";
import { defaultProjectName } from "../../../shared/project/project-names.js";
import { buildsWebPreview, isProjectType, isWebRuntimeProjectType, projectEngaged } from "../../../shared/project/project-runtime.js";
import { projectAssetAt, readProjectAssets, registerProjectAsset, removeProjectAssets, renameProjectAssets } from "./project-assets.js";
import type { ProjectAsset } from "../../../shared/project/project-assets.js";
import { getWorkspaceMedia, resolveWorkspaceDirectory, resolveWorkspaceEntry } from "./workspace.js";
import { legacyLibrary, type LegacyLibrary } from "./legacy-story-assets.js";
import { isProjectPackageManager } from "../../services/package-manager.js";
import { removeCanvasAssetReferences, renameCanvasDocumentLinks } from "../canvas/canvas-workspace.js";
import { canvasViewStorage } from "../canvas/canvas-views.js";
import { writeAudioCompanions } from "../media/audio-files.js";
import type { AudioAssetData } from "../../../shared/media/audio.js";
import { ProjectCovers } from "./project-covers.js";
import { PROJECT_SETTING_KEYS, projectSettingKind, type ProjectArchiveSettings, type ProjectSettings } from "../../../shared/project/project-archive.js";
import { PROJECT_FILE_NAME } from "../../../shared/project/project-file.js";
import { attachUnreal } from "../engines/unreal/unreal.service.js";
import { readProjectFile } from "./project-plugins.js";
import { AGENT_ATTACHMENTS_DIRECTORY, ASSET_PREVIEWS_DIRECTORY, CONVERSATION_REFERENCES_DIRECTORY, PROJECT_DATA_DIRECTORY, PROJECT_MEDIA_DIRECTORY, PROJECT_LOCAL_DIRECTORY, PROJECT_PLUGINS_DIRECTORY } from "../../../shared/project/project-layout.js";
import { migrateProjectLayout, realFolders } from "./project-layout.js";
import { ProjectAssetError, type SettingsSource, ProjectWorkspaceError, settingsUnknown, type ProjectMetadata, type MetadataChanges } from "./project.types.js";
import { pathsOverlap, isProjectId, isDirectory, isRunnableStartupWorkspace, isValidStartupDirectory, normalizeStartupDirectory, normalizeStartupScript, normalizePreviewPath, resolvePreviewWorkspace, ensureDirectory, exists } from "./project.workspace.js";
import { readProject, readFolderType, fileTypeOf, readFolderSettings, parseMetadata, mayPreviewOnWeb, nameFolderType, validMediaModelDefaults, validMediaGenerationOff, typeFromFile, withAppearance, metadataFor, writeProject } from "./project.repository.js";

export { ProjectWorkspaceError, ProjectSettingsUnknownError, ProjectAssetError, type PreviewWorkspaceStatus } from "./project.types.js";
export { resolvePreviewWorkspace, previewWorkspaceStatus, resolveStartupDirectory } from "./project.workspace.js";
export { projectFolderType } from "./project.repository.js";

const PROJECT_LOAD_CONCURRENCY = 8;

// 导入时先在项目目录旁的临时目录中组装项目，再移到目标位置。
const IMPORT_STAGING_PREFIX = ".import-";

export function workspaceEntryName(value: string): string {
  const name = value.trim();
  if (!name || name === "." || name === ".." || /[\\/<>:"|?*\x00-\x1f]/.test(name) || name.endsWith(".")) throw new ProjectAssetError("Invalid file or folder name", 400);
  return name;
}

function assertEditableWorkspacePath(value: string): void {
  const normalized = value.replaceAll("\\", "/");
  // 文件浏览器只展示 OhMyGame 目录中的项目插件。媒体文件和对话中发送的图片显示在项目素材中。
  const plugin = normalized.startsWith(`${PROJECT_PLUGINS_DIRECTORY}/`);
  const media = [CONVERSATION_REFERENCES_DIRECTORY, PROJECT_MEDIA_DIRECTORY].find((folder) => normalized.startsWith(`${folder}/`));
  const parts = (plugin ? normalized.slice(PROJECT_PLUGINS_DIRECTORY.length + 1) : media ? normalized.slice(media.length + 1) : normalized).split("/");
  if (parts.some((part) => [".git", ".data", PROJECT_DATA_DIRECTORY].includes(part))) throw new ProjectAssetError("Internal project files cannot be changed here", 400);
  if (!plugin && parts[0] === "canvas") throw new ProjectAssetError("Manage Canvas documents and boards in Design", 409);
}

/** 媒体文件（如 3D 模型）的缩略图。 */
type MediaPreview = { bytes: Uint8Array; extension: "png" | "jpg" };

export class ProjectManager {
  readonly #projects = new Map<string, ProjectState>();
  readonly #metadataWrites = new Map<string, Promise<unknown>>();
  /** 各项目当前设置的存放位置，参见 `writeProject`。 */
  readonly #settings = new Map<string, SettingsSource>();
  readonly #covers = new ProjectCovers();
  /** 按顺序处理新增操作，避免并发时选中相同的名称。 */
  readonly #mediaWrites = new Map<string, Promise<unknown>>();
  readonly #workspaceWrites = new Map<string, Promise<unknown>>();
  readonly #projectsDirectory: string;
  readonly #locationFile: string;
  readonly #removedDirectory: string;
  #location?: string;

  /** 检测已安装的插件能否将该目录识别为对应的引擎项目。若能识别，在此创建通用项目时默认关闭网页预览。 */
  recognizesEngine?: (folder: string) => Promise<boolean>;

  /** 在项目中保存生成的素材或添加媒体文件后触发。 */
  onAssetAdded?: (project: ProjectState, asset: { path: string; origin: "generated" | "imported"; prompt?: string }) => void;

  readonly #legacyLibrary: LegacyLibrary;

  constructor(
    dataDirectory: string,
    private readonly onListChange?: () => void,
    private readonly mediaMigrations: MediaMigrationState = {},
    private readonly onStored?: (id: string, project?: ProjectState) => void,
  ) {
    this.#legacyLibrary = legacyLibrary(dataDirectory);
    this.#projectsDirectory = path.join(dataDirectory, "projects");
    this.#locationFile = path.join(dataDirectory, "project-location.json");
    this.#removedDirectory = path.join(dataDirectory, "removed-projects");
  }

  /** 「设置 → 通用 → 项目位置」指定默认父目录。未单独选择目录的新项目各占一个子目录。未设置时使用应用自身的存储空间。 */
  get location(): string | undefined {
    return this.#location;
  }

  /** 未设置项目位置时使用的默认目录。 */
  get storage(): string {
    return this.#projectsDirectory;
  }

  async setLocation(location: string | undefined): Promise<void> {
    const next = location === undefined ? undefined : await this.#validateLocation(location);
    await writeFile(this.#locationFile, `${JSON.stringify({ version: 1, ...(next ? { location: next } : {}) }, null, 2)}\n`);
    this.#location = next;
  }

  async #loadLocation(): Promise<void> {
    try {
      const stored = JSON.parse(await readFile(this.#locationFile, "utf8")) as { version?: unknown; location?: unknown };
      this.#location = stored.version === 1 && typeof stored.location === "string" && path.isAbsolute(stored.location) ? stored.location : undefined;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    }
  }

  async #validateLocation(location: string): Promise<string> {
    if (!path.isAbsolute(location)) throw new ProjectWorkspaceError("The project location must be an absolute path");
    let resolved: string;
    try {
      const entry = await lstat(location);
      if (!entry.isDirectory()) throw new Error("not a directory");
      resolved = await realpath(location);
    } catch {
      throw new ProjectWorkspaceError("The project location is not an available folder");
    }
    if (path.parse(resolved).root === resolved) throw new ProjectWorkspaceError("The filesystem root cannot be the project location");
    // 比较实际路径，避免符号链接（如 macOS 的 /var）掩盖路径重叠。
    const storage = await realpath(this.#projectsDirectory).catch(() => this.#projectsDirectory);
    if (pathsOverlap(resolved, storage) || pathsOverlap(resolved, this.#projectsDirectory)) throw new ProjectWorkspaceError("OhMyGame's project storage cannot be the project location");
    return resolved;
  }

  /** 在项目位置创建以项目名称命名的空目录。 */
  async #newFolderIn(location: string, name: string): Promise<string> {
    const base = folderName(name);
    for (let attempt = 1; attempt <= 100; attempt += 1) {
      const folder = path.join(location, attempt === 1 ? base : `${base} ${attempt}`);
      try {
        await mkdir(folder);
        return folder;
      } catch (cause) {
        const code = (cause as NodeJS.ErrnoException).code;
        if (code === "EEXIST") continue;
        if (code === "ENOENT") throw new ProjectWorkspaceError(`The project location ${location} is not available; choose another in Settings → General`);
        throw cause;
      }
    }
    throw new ProjectWorkspaceError(`Could not find a free folder name for “${name}” in ${location}`);
  }

  async load(onError?: (projectDirectory: string, cause: unknown) => void): Promise<void> {
    await mkdir(this.#projectsDirectory, { recursive: true });
    await this.#loadLocation();
    const entries = await readdir(this.#projectsDirectory, { withFileTypes: true });
    // 崩溃可能留下数 GB 的导入临时文件。后台清理以免拖慢启动，新导入会使用不同的目录名。
    for (const entry of entries.filter((item) => item.name.startsWith(IMPORT_STAGING_PREFIX))) {
      void rm(path.join(this.#projectsDirectory, entry.name), { recursive: true, force: true }).catch(() => {});
    }
    const projects = await mapConcurrent(
      entries.filter((entry) => entry.isDirectory() && isProjectId(entry.name)),
      PROJECT_LOAD_CONCURRENCY,
      async (entry) => {
        const projectDirectory = path.join(this.#projectsDirectory, entry.name);
        try {
          const read = await readProject(projectDirectory, entry.name, (await lstat(projectDirectory)).mtime.toISOString(), this.#legacyLibrary);
          const { metadata } = read;
          const migrated = this.#migrateMediaDefaults(metadata);
          const workspacePath = metadata.workspacePath ?? path.join(projectDirectory, "workspace");
          const workspaceAvailable = await isDirectory(workspacePath);
          if (workspaceAvailable) {
            await this.#covers.migrate(projectDirectory, path.join(workspacePath, PROJECT_DATA_DIRECTORY)).catch((cause: unknown) => onError?.(projectDirectory, cause));
            await migrateProjectLayout(workspacePath).catch((cause: unknown) => onError?.(projectDirectory, cause));
          }
          // 如果可以的话，正在等待目录的设置现在转到它。
          const source = read.rewrite || read.settings === "pending" || migrated
            ? await this.#writeProject(projectDirectory, workspacePath, metadata, read.settings)
            : read.settings;
          if (migrated && source === "unknown") throw settingsUnknown();
          this.#settings.set(entry.name, source);
          const project = projectState(
            workspacePath,
            metadata,
            await isRunnableStartupWorkspace({ ...metadata, workspacePath }),
            projectDirectory,
            workspaceAvailable,
          );
          if (workspaceAvailable) await attachUnreal(project);
          return project;
        } catch (cause) {
          onError?.(projectDirectory, cause);
          return undefined;
        }
      },
    );
    for (const project of projects) {
      if (project) this.#projects.set(project.id, project);
    }
  }

  async create(name?: string, type: ProjectType = "web-game", selectedWorkspacePath?: string, pluginType?: ProjectState["pluginType"], nativeEngine = false, parentDirectory?: string): Promise<ProjectState> {
    const id = randomUUID();
    const projectDirectory = path.join(this.#projectsDirectory, id);
    const destination = parentDirectory ? await this.#validateLocation(parentDirectory) : this.#location;
    if (selectedWorkspacePath === undefined && destination) {
      selectedWorkspacePath = await this.#newFolderIn(destination, name?.trim() || defaultProjectName(type));
    }
    const hasExternalWorkspace = selectedWorkspacePath !== undefined;
    const workspacePath = selectedWorkspacePath !== undefined
      ? await this.#validateExternalWorkspace(selectedWorkspacePath)
      : path.join(projectDirectory, "workspace");
    const updatedAt = new Date().toISOString();
    // 目录是它的 `ohmygame.json` 名称的类型，以及一个在带回它的名称和设置之前曾经是项目的目录。
    if (hasExternalWorkspace) await readFolderType(workspacePath, this.#legacyLibrary, fileTypeOf({ type, pluginType }));
    const found = hasExternalWorkspace ? await readFolderSettings(workspacePath) : undefined;
    const kept = typeof found === "object" ? found : undefined;
    const metadata: ProjectMetadata = {
      ...(kept ? parseMetadata({ ...kept, version: 1, id, updatedAt }, id, updatedAt).metadata : {}),
      version: 1,
      id,
      name: name?.trim() || kept?.name || defaultProjectName(type),
      nameSource: name?.trim() || kept ? "manual" : "default",
      type,
      ...(pluginType ? { pluginType } : {}),
      ...(type === "general" ? { webPreviewEnabled: nativeEngine ? false : kept?.webPreviewEnabled ?? (pluginType ? pluginType.preview === "web" : !hasExternalWorkspace || await mayPreviewOnWeb(workspacePath, this.recognizesEngine)) } : {}),
      updatedAt,
      ...(hasExternalWorkspace ? { workspacePath } : {}),
    };
    await mkdir(projectDirectory, { recursive: true });
    if (!hasExternalWorkspace) {
      await mkdir(workspacePath, { recursive: true });
    }
    await migrateProjectLayout(workspacePath);
    // 一个空目录会保留到其类型或示例填充为止；然后 `storeSettings`，或者下一次更改会写它们。
    const empty = !(await readdir(workspacePath)).some((item) => item !== ".DS_Store");
    // 已经有文件的目录来自其它地方，所以要到被启动时才会运行。插件的工作区是插件构建器自己的目录。
    if (hasExternalWorkspace && !empty && type !== "plugin") metadata.origin = "opened";
    this.#settings.set(id, await this.#writeProject(projectDirectory, workspacePath, metadata, found === "unreadable" ? "unknown" : "pending", !empty));
    // 应用本身的类型从一开始就被命名，所以第一个回合的快照已经持有文件。一个插件的型号被它的插件命名，插件将它的版本贴在那里。
    if (!metadata.pluginType) await nameFolderType(workspacePath, metadata);
    const project = projectState(workspacePath, metadata, await isRunnableStartupWorkspace({ ...metadata, workspacePath }), projectDirectory, true);
    if (hasExternalWorkspace) await attachUnreal(project);
    this.#projects.set(id, project);
    this.onStored?.(project.id, project);
    this.onListChange?.();
    return project;
  }

  list(): ProjectState[] {
    return [...this.#projects.values()]
      .map((project, index) => ({ project, index }))
      .sort((left, right) => right.project.updatedAt.localeCompare(left.project.updatedAt) || right.index - left.index)
      .map(({ project }) => project);
  }

  get(id: string): ProjectState | undefined { return this.#projects.get(id); }

  async rename(id: string, name: string): Promise<ProjectState> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    const normalized = name.trim();
    if (!normalized) throw new Error("Project name must not be empty");
    await this.#save(project, { name: normalized, nameSource: "manual", updatedAt: new Date().toISOString() });
    return project;
  }

  async nameAutomatically(id: string, name: string): Promise<ProjectState | undefined> {
    const project = this.#projects.get(id);
    const normalized = name.trim();
    if (!project || !normalized) return undefined;
    const saved = await this.#save(project, { name: normalized, nameSource: "ai" });
    return saved ? project : undefined;
  }

  async setRunSettings(id: string, input: ProjectRunSettings): Promise<ProjectState> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    if (!isWebRuntimeProjectType(project.type) && !buildsWebPreview(project)) throw new ProjectWorkspaceError("Run settings require a Web Game or General Game project");

    if (project.type !== "general" && input.webPreviewEnabled !== undefined) throw new ProjectWorkspaceError("Only General Game projects have a Web preview switch");
    if (input.webPreviewEnabled !== undefined && typeof input.webPreviewEnabled !== "boolean") throw new ProjectWorkspaceError("Web preview enabled must be a boolean");
    try { validatePreviewSettings(input); } catch (cause) { throw new ProjectWorkspaceError((cause as Error).message); }
    const webPreviewEnabled = project.type === "general" ? input.webPreviewEnabled ?? project.webPreviewEnabled ?? false : true;
    if (webPreviewEnabled && project.pluginType?.preview === "native") throw new ProjectWorkspaceError("This project uses its plugin preview");
    if (!isValidStartupDirectory(input.startupDirectory)) throw new ProjectWorkspaceError("Startup directory must be a relative path inside the project workspace");
    const startupDirectory = normalizeStartupDirectory(input.startupDirectory) ?? ".";
    const startupScript = normalizeStartupScript(input.startupScript);
    if (!startupScript) throw new ProjectWorkspaceError("Startup script must be a package.json script name");
    const previewPath = normalizePreviewPath(input.previewPath);
    if (previewPath === undefined) throw new ProjectWorkspaceError("Preview route must be a local path");
    const previewViewport = input.previewViewport;
    if (!isPreviewViewport(previewViewport)) throw new ProjectWorkspaceError("Preview device preset is not supported");
    const packageManager = input.packageManager;
    if (packageManager !== undefined && !isProjectPackageManager(packageManager)) {
      throw new ProjectWorkspaceError("Package manager is not supported");
    }
    const status = webPreviewEnabled
      ? await resolvePreviewWorkspace({ workspacePath: project.workspacePath, startupDirectory, startupScript, ...previewSettings(input) })
      : undefined;

    const configuredDirectory = status?.relativePath ?? startupDirectory;

    await this.#save(project, {
      ...Object.fromEntries(PREVIEW_SETTING_KEYS.map((key) => [key, input[key]])),
      startupDirectory: configuredDirectory === "." ? undefined : configuredDirectory,
      startupScript: startupScript === "dev" ? undefined : startupScript,
      packageManager,
      previewPath: previewPath === "/" ? undefined : previewPath,
      previewViewport: previewViewport === "fit" ? undefined : previewViewport,
      ...(project.type === "general" ? { webPreviewEnabled } : {}),
      updatedAt: new Date().toISOString(),
    });
    if (project.type === "general" && (!webPreviewEnabled || ["waiting", "stopped"].includes(project.preview.status))) {
      // 为何之前没有开始可能不是现在的原因。
      project.preview = { ...project.preview, status: status?.runnable ? "stopped" : "waiting", issue: status?.issue };
    }
    return project;
  }

  /** 一种是沿着全球设置，设定到模型，或者关闭： `off` 名称是关闭的种类。 */
  async setMediaModelDefaults(id: string, defaults: MediaModelDefaults, off: readonly MediaModelUsage[] = []): Promise<ProjectState> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    if (!validMediaModelDefaults(defaults) || !validMediaGenerationOff(off) || off.some((usage) => defaults[usage])) throw new Error("Invalid generation model defaults");
    await this.#save(project, {
      mediaModelDefaults: Object.keys(defaults).length ? structuredClone(defaults) : undefined,
      mediaGenerationOff: off.length ? MEDIA_MODEL_USAGES.filter((usage) => off.includes(usage)) : undefined,
      updatedAt: new Date().toISOString(),
    });
    return project;
  }

  /**
   * 用于项目的插件类型，在项目文件移到另一个版本的插件之后，通用游戏的Web预览会遵循该类型。
   */
  async setPluginType(id: string, pluginType: NonNullable<ProjectState["pluginType"]>): Promise<ProjectState> {
    const project = this.#projects.get(id);
    if (!project) throw new ProjectWorkspaceError("Project not found");
    const current = project.pluginType;
    if (current?.id === pluginType.id && current.plugin === pluginType.plugin && current.preview === pluginType.preview) return project;
    await this.#save(project, { pluginType, ...(project.type === "general" ? { webPreviewEnabled: pluginType.preview === "web" } : {}) });
    return project;
  }

  async duplicate(id: string): Promise<ProjectState> {
    const source = this.#projects.get(id);
    if (!source) throw new Error(`Project not found: ${id}`);
    await this.readySettings(id);
    const duplicateId = randomUUID();
    const duplicateDirectory = path.join(this.#projectsDirectory, duplicateId);
    const updatedAt = new Date().toISOString();
    const metadata: ProjectMetadata = {
      version: 1,
      id: duplicateId,
      name: `${source.name} copy`,
      nameSource: "manual",
      type: source.type,
      ...(source.pluginType ? { pluginType: source.pluginType } : {}),
      ...(source.type === "general" ? { webPreviewEnabled: source.webPreviewEnabled ?? false } : {}),
      updatedAt,
      ...previewSettings(source),
      ...(source.startupDirectory ? { startupDirectory: source.startupDirectory } : {}),
      ...(source.startupScript ? { startupScript: source.startupScript } : {}),
      ...(source.packageManager ? { packageManager: source.packageManager } : {}),
      ...(source.previewPath ? { previewPath: source.previewPath } : {}),
      ...(source.previewViewport ? { previewViewport: source.previewViewport } : {}),
      ...(source.mediaModelDefaults ? { mediaModelDefaults: structuredClone(source.mediaModelDefaults) } : {}),
      ...(source.mediaGenerationOff ? { mediaGenerationOff: [...source.mediaGenerationOff] } : {}),
      ...(source.appearance ? { appearance: structuredClone(source.appearance) } : {}),
      // 其他地方的项目副本在项目之前就已分发。
      ...(source.origin ? { origin: source.origin } : {}),
      ...(source.engagedAt ? { engagedAt: source.engagedAt } : {}),
    };
    try {
      await cp(source.workspacePath, path.join(duplicateDirectory, "workspace"), {
        recursive: true,
        errorOnExist: true,
        filter: (sourcePath) => {
          const relative = path.relative(source.workspacePath, sourcePath).replaceAll(path.sep, "/");
          return path.basename(sourcePath) !== "node_modules" && relative !== AGENT_ATTACHMENTS_DIRECTORY;
        },
      });
      this.#settings.set(duplicateId, await this.#writeProject(duplicateDirectory, path.join(duplicateDirectory, "workspace"), metadata, "pending"));
    } catch (error) {
      await rm(duplicateDirectory, { recursive: true, force: true });
      throw error;
    }
    const workspacePath = path.join(duplicateDirectory, "workspace");
    const project = projectState(workspacePath, metadata, await isRunnableStartupWorkspace({ ...metadata, workspacePath }), duplicateDirectory, true);
    await attachUnreal(project);
    this.#projects.set(project.id, project);
    this.onStored?.(project.id, project);
    this.onListChange?.();
    return project;
  }

  /** 一个导入文件的目录，其大小与项目相同。 */
  async createImportStaging(): Promise<string> {
    await mkdir(this.#projectsDirectory, { recursive: true });
    return mkdtemp(path.join(this.#projectsDirectory, IMPORT_STAGING_PREFIX));
  }

  /**
   * 围绕一个从 createImportStaging 目录中设置的工作区创建一个管理的项目，将工作区移动到其中。
   * 与复制品一样，项目获得新的ID而无出版物，复制的Canvas世代历史也与之相联。
   * 它的类型是它的 `ohmygame.json` 名称；一个第一版的档案的表单名称一个，用于一个没有它的目录。
   */
  async import(workspacePath: string, settings: ProjectSettings | ProjectArchiveSettings): Promise<ProjectState> {
    const manifest = "type" in settings ? { type: settings.type, ...(settings.pluginType ? { pluginType: settings.pluginType } : {}) } : undefined;
    if (manifest && !isProjectType(manifest.type)) throw new ProjectWorkspaceError("The project type is not supported");
    // compat：自β.5.12 起，一直保存到主要版本。将 ZIP 的私人中继副本规范化，独立于安装项目的较短的迁移窗口。
    const named = await readProjectFile(workspacePath, true);
    if (named && !named.ok) throw new ProjectWorkspaceError("The project's ohmygame.json is invalid");
    const kind = ("kind" in settings ? settings.kind : manifest && projectSettingKind(manifest))
      ?? (named?.legacyStory ? "web-game" : undefined);
    if (named?.legacyStory) {
      await writeFile(path.join(workspacePath, PROJECT_FILE_NAME), `${JSON.stringify(named.file, null, 2)}\n`);
    }
    const typed = named ? typeFromFile(named.file.type, kind, manifest) : manifest ?? { type: kind ?? "web-game" };
    const id = randomUUID();
    const updatedAt = new Date().toISOString();
    const staging = await this.createImportStaging();
    let metadata: ProjectMetadata;
    try {
      const candidate = {
        ...Object.fromEntries(PROJECT_SETTING_KEYS.filter((key) => settings[key] !== undefined).map((key) => [key, settings[key]])),
        ...typed,
        version: 1, id, nameSource: "manual", updatedAt, origin: "imported",
      };
      try {
        // 导入的设置在写入前通过与保存的相同检查。
        ({ metadata } = parseMetadata(candidate, id, updatedAt));
      } catch {
        throw new ProjectWorkspaceError("The project settings are invalid");
      }
      await rename(workspacePath, path.join(staging, "workspace"));
      await migrateProjectLayout(path.join(staging, "workspace"));
      this.#settings.set(id, await this.#writeProject(staging, path.join(staging, "workspace"), metadata, "pending"));
      await rename(staging, this.#projectDirectory(id));
    } catch (error) {
      await rm(staging, { recursive: true, force: true });
      throw error;
    }
    const workspace = path.join(this.#projectDirectory(id), "workspace");
    const project = projectState(workspace, metadata, await isRunnableStartupWorkspace({ ...metadata, workspacePath: workspace }), this.#projectDirectory(id), true);
    await attachUnreal(project);
    this.#projects.set(project.id, project);
    this.onStored?.(project.id, project);
    this.onListChange?.();
    return project;
  }

  /**
   * 将 OhMyGame 的项目删除而不删除其制作内容。他们选择的目录会留在原位置。保存在 OhMyGame 存储器中的项目文件会被移动到以它命名的目录中，以返回它，这样桌面应用就可以将其放入回收站。
   */
  async remove(id: string): Promise<string | undefined> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    let movedTo: string | undefined;
    const operation = (this.#metadataWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (project.workspaceLocation === "external") {
        await removeLocalFiles(project.workspacePath);
      } else {
        const target = path.join(this.#removedDirectory, id, folderName(project.name));
        await mkdir(path.dirname(target), { recursive: true });
        try {
          await rename(project.workspacePath, target);
          movedTo = target;
        } catch (error) {
          // 一个工作区已经从磁盘上消失，没有任何东西可以移动到回收站。
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          await rm(path.dirname(target), { recursive: true, force: true });
        }
      }
      await rm(this.#projectDirectory(id), { recursive: true, force: false });
      this.#projects.delete(id);
      this.onStored?.(id);
      this.#settings.delete(id);
      this.onListChange?.();
    });
    this.#metadataWrites.set(id, operation);
    try { await operation; }
    finally { if (this.#metadataWrites.get(id) === operation) this.#metadataWrites.delete(id); }
    return movedTo;
  }

  /**
   * `registrationOnly` 收回一个创建失败的项目：其自己的存储器会运行，而所选择的目录会完全保留在原样上。
   */
  async delete(id: string, { registrationOnly = false } = {}): Promise<ProjectState> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    const operation = (this.#metadataWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (project.workspaceLocation === "external" && !registrationOnly) {
        await removeLocalFiles(project.workspacePath);
      }
      await rm(this.#projectDirectory(id), { recursive: true, force: false });
      this.#projects.delete(id);
      this.onStored?.(id);
      this.#settings.delete(id);
      this.onListChange?.();
    });
    this.#metadataWrites.set(id, operation);
    try { await operation; }
    finally { if (this.#metadataWrites.get(id) === operation) this.#metadataWrites.delete(id); }
    return project;
  }

  /** 重新检查工作区是否可以开始预览， e.g。之后的文件被添加到其中。 */
  async refreshPreviewReadiness(id: string): Promise<ProjectState> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    if (project.preview.status !== "waiting" && project.preview.status !== "stopped") return project;
    const runnable = await isRunnableStartupWorkspace(project);
    // 一个现在开始的目录不再缺少一个网络项目；下一个开始会说出其他缺少的东西。
    project.preview = { ...project.preview, status: runnable ? "stopped" : "waiting", ...(runnable ? { issue: undefined } : {}) };
    return project;
  }

  async touch(id: string): Promise<void> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    await this.#save(project, { updatedAt: new Date().toISOString() });
  }

  /**
   * 记录个人在其他地方的一个项目中的第一个播放或消息，之后它会像这里做的一样运行。当这是第一个时是真实的。
   */
  async engage(id: string): Promise<boolean> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    if (projectEngaged(project)) return false;
    let first = false;
    await this.#save(project, (current) => {
      if (projectEngaged(current)) return {};
      first = true;
      return { engagedAt: new Date().toISOString() };
    });
    return first;
  }

  /** 要显示的封面；项目显示默认模板时没有。 */
  async cover(id: string): Promise<Buffer | undefined> {
    const project = this.#projects.get(id);
    if (!project || project.appearance?.cover === "template") return undefined;
    return this.#covers.read(coversDirectory(project));
  }

  /** 替换图标、音色和模板选择；标志遵循自己的上传。 */
  async setAppearance(id: string, appearance: Omit<ProjectAppearance, "logo">): Promise<ProjectState> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    if (!parseProjectAppearance(appearance)) throw new Error("Invalid project appearance");
    // 写队列中读取了标志旗，因此保存了保存的上传。
    await this.#save(project, (current) => withAppearance({ ...parseProjectAppearance(appearance), ...(current.appearance?.logo ? { logo: true } : {}) }));
    return project;
  }

  async logo(id: string): Promise<Buffer | undefined> {
    const project = this.#projects.get(id);
    if (!project?.appearance?.logo) return undefined;
    return this.#covers.readLogo(coversDirectory(project));
  }

  async setLogo(id: string, contents: Uint8Array | undefined): Promise<ProjectState> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    await this.readySettings(id);
    await this.#covers.setLogo(coversDirectory(project), contents);
    await this.#save(project, (current) => {
      const { logo: _logo, ...rest } = current.appearance ?? {};
      return withAppearance(contents ? { ...rest, logo: true } : rest);
    });
    return project;
  }

  async coverState(id: string): Promise<ProjectCoverState> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    return this.#covers.state(coversDirectory(project));
  }

  async setCover(id: string, contents: Uint8Array, source: ProjectCoverMode = "custom"): Promise<void> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    return this.#covers.set(coversDirectory(project), contents, source);
  }

  async setCoverMode(id: string, mode: ProjectCoverMode): Promise<void> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    await this.#covers.setMode(coversDirectory(project), mode);
  }

  async addGeneratedAsset(
    id: string,
    fileName: string,
    contents: Uint8Array,
    metadata: {
      prompt?: string;
      preview?: MediaPreview;
      /** 已知的3D模型，比如它面对的哪一种方式，用于以后的处理。 */
      model3d?: ProjectAsset["model3d"];
    } = {},
  ): Promise<string> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(fileName)) throw new Error(`Invalid asset name: ${fileName}`);
    const folder = mediaFolder("generated");
    const generatedDirectory = await importDirectory(project.workspacePath, folder);

    const relativePath = path.join(...folder, fileName);
    const destination = path.join(generatedDirectory, fileName);
    const temporary = path.join(generatedDirectory, `.${fileName}.${randomUUID()}.tmp`);
    // 同样的素材再次保存，就像图像被导入两次一样，并不是什么新事物。
    const unchanged = await readFile(destination).then((existing) => Buffer.from(contents).equals(existing), () => false);
    try {
      await writeFile(temporary, contents, { flag: "wx" });
      await rename(temporary, destination);
    } finally {
      await rm(temporary, { force: true });
    }
    const assetPath = relativePath.split(path.sep).join("/");
    const normalizedPrompt = metadata.prompt?.trim();
    const previewPath = metadata.preview && await this.#writePreview(project, assetPath, metadata.preview);
    await registerProjectAsset(project.workspacePath, {
      name: fileName,
      path: assetPath,
      origin: "generated",
      purpose: "asset",
      ...(normalizedPrompt ? { prompt: normalizedPrompt } : {}),
      ...(previewPath ? { preview: previewPath } : {}),
      ...(metadata.model3d ? { model3d: metadata.model3d } : {}),
    }, true);
    await this.touch(id);
    if (!unchanged) this.#assetAdded(project, { path: assetPath, origin: "generated", ...(normalizedPrompt ? { prompt: normalizedPrompt } : {}) });
    return assetPath;
  }

  /** 保存一个媒体文件的较小图片，例如3D模型的，返回它的路径。 */
  async #writePreview(project: ProjectState, assetPath: string, preview: MediaPreview): Promise<string> {
    await ensureDirectory(path.join(project.workspacePath, PROJECT_DATA_DIRECTORY), true);
    await ensureDirectory(path.join(project.workspacePath, ...ASSET_PREVIEWS_DIRECTORY.split("/")), true);
    // 媒体名称一旦文件被重新命名或删除，就会重复；预览名称从来就没有，因此无法替换另一个名称。
    const previewPath = `${ASSET_PREVIEWS_DIRECTORY}/${path.posix.parse(assetPath).name}-${randomUUID().slice(0, 8)}.${preview.extension}`;
    const destination = path.join(project.workspacePath, ...previewPath.split("/"));
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, preview.bytes, { flag: "wx" });
      await rename(temporary, destination);
    } finally {
      await rm(temporary, { force: true });
    }
    return previewPath;
  }

  #assetAdded(project: ProjectState, asset: Parameters<NonNullable<ProjectManager["onAssetAdded"]>>[1]): void {
    try {
      this.onAssetAdded?.(project, asset);
    } catch {
      // 听者只听到消息，无论哪种方式，素材都得到保存。
    }
  }

  async generatedAssetPrompt(id: string, assetPath: string): Promise<string | undefined> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    const assets = await readProjectAssets(project.workspacePath).then((registry) => registry.assets, () => ({}));
    return projectAssetAt(assets, assetPath)?.[1].prompt;
  }

  /**
   * 将一个媒体文件添加到项目媒体，并用其它的免费名称，返回它的路径。 `origin`：插件听到它来自什么；Canvas 世代通过“ 生成 ”。
   * `reference`，如对话中发送的图像，保存在这个 `.ohmygame/local/references/` 的电脑上，而不是与游戏，插件没有听到。
   */
  async addMedia(
    id: string,
    name: string,
    source: { file: string } | { bytes: Uint8Array },
    options: {
      origin?: "generated" | "imported"; placement?: "asset" | "reference"; prompt?: string; audio?: AudioAssetData; source?: string;
      preview?: MediaPreview; model3d?: ProjectAsset["model3d"];
    } = {},
  ): Promise<string> {
    const project = this.#projects.get(id);
    if (!project) throw new ProjectAssetError("Project not found", 404);
    const { origin = "imported", placement = "asset" } = options;
    const prompt = options.prompt?.trim();
    // 对话中再次发送的同样图像是已经保存的参考文献。
    if (placement === "reference" && "bytes" in source && validAssetName(name)) {
      const kept = `${CONVERSATION_REFERENCES_DIRECTORY}/${name}`;
      const same = await readFile(path.join(project.workspacePath, ...kept.split("/"))).then((bytes) => Buffer.from(source.bytes).equals(bytes), () => false);
      if (same) return kept;
    }
    const assetPath = await this.#serialize(id, this.#mediaWrites, async () => {
      const added = await this.#storeImportedAsset(id, name, (temporary) => "file" in source
        ? copyFile(source.file, temporary, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
        : writeFile(temporary, source.bytes, { flag: "wx" }),
      placement === "reference" ? CONVERSATION_REFERENCES_DIRECTORY.split("/") : mediaFolder(origin));
      if (options.audio) await writeAudioCompanions(path.join(project.workspacePath, added), options.audio);
      // 复制另一个项目的音效保留了它旁边的生成记录。
      else if ("file" in source && await lstat(`${source.file}.audio.json`).then((stats) => stats.isFile(), () => false))
        await copyFile(`${source.file}.audio.json`, path.join(project.workspacePath, `${added}.audio.json`), constants.COPYFILE_EXCL);
      const preview = options.preview && await this.#writePreview(project, added, options.preview);
      await registerProjectAsset(project.workspacePath, {
        name: path.posix.basename(added),
        path: added,
        origin: origin === "generated" ? "generated" : "uploaded",
        purpose: placement === "reference" ? "reference" : "asset",
        ...(prompt ? { prompt } : {}),
        ...(options.source ? { source: options.source } : {}),
        ...(options.audio ? { audio: options.audio } : {}),
        ...(preview ? { preview } : {}),
        ...(options.model3d ? { model3d: options.model3d } : {}),
      }, true);
      return added;
    });
    if (placement === "asset") this.#assetAdded(project, { path: assetPath, origin, ...(prompt ? { prompt } : {}) });
    return assetPath;
  }

  /** 文件一个源结果被添加为（`addMedia` 的 `source`），而它仍然在那里。 */
  async sourcedMedia(id: string, source: string): Promise<string | undefined> {
    const project = this.#projects.get(id);
    if (!project) throw new ProjectAssetError("Project not found", 404);
    const { assets } = await readProjectAssets(project.workspacePath).catch(() => ({ assets: {} }));
    for (const asset of Object.values(assets)) {
      if (asset.source !== source) continue;
      const entry = await lstat(path.join(project.workspacePath, ...asset.path.split("/"))).catch(() => undefined);
      if (entry?.isFile()) return asset.path;
    }
    return undefined;
  }

  /**
   * 保存一个导入的不是文档、表格或媒体素材的文件，并置换项目的其他介质（`.ohmygame/media/files/`），因此它只将游戏复制到自己的文件。文件来自导入的目录名，目录目录是此文件的目录。
   */
  async importWorkspaceFile(id: string, fileName: string, contents: Uint8Array, directory?: string): Promise<string> {
    const project = this.#projects.get(id);
    if (!project) throw new ProjectAssetError("Project not found", 404);
    const files = mediaFolder("files");
    const parts = directory?.split("/") ?? files;
    if (parts.length < files.length || files.some((part, index) => parts[index] !== part)) throw new ProjectAssetError(`Imported files belong under ${files.join("/")}`, 400);
    return this.#mutateWorkspace(id, () => this.#storeImportedAsset(id, fileName, (temporary) => writeFile(temporary, contents, { flag: "wx" }), parts));
  }

  /** 创建在画布填充中导入的目录，并附带它导入的文件；重复名称获得后缀。 */
  async createImportFolder(id: string, name: string): Promise<string> {
    const project = this.#projects.get(id);
    if (!project) throw new ProjectAssetError("Project not found", 404);
    if (!validAssetName(name)) throw new ProjectAssetError("Invalid folder name", 400);
    const files = mediaFolder("files");
    return this.#mutateWorkspace(id, async () => {
      const parent = await importDirectory(project.workspacePath, files);
      for (let suffix = 1; ; suffix += 1) {
        const candidate = suffix === 1 ? name : `${name}-${suffix}`;
        try {
          await mkdir(path.join(parent, candidate));
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code === "EEXIST") continue;
          throw cause;
        }
        await this.touch(id);
        return path.posix.join(...files, candidate);
      }
    });
  }

  /** `folder`：它去的地方，从工作区，每个名字一个。 */
  async #storeImportedAsset(id: string, fileName: string, writeTemporary: (temporary: string) => Promise<unknown>, folder: readonly string[]): Promise<string> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    if (!validAssetName(fileName)) throw new ProjectAssetError("Invalid asset name", 400);
    const importedDirectory = await importDirectory(project.workspacePath, folder);
    const parsed = path.parse(fileName);
    let candidate = fileName;
    for (let suffix = 2; await exists(path.join(importedDirectory, candidate)); suffix += 1) {
      candidate = `${parsed.name}-${suffix}${parsed.ext}`;
    }
    const destination = path.join(importedDirectory, candidate);
    const temporary = path.join(importedDirectory, `.${candidate}.${randomUUID()}.tmp`);
    try {
      await writeTemporary(temporary);
      await rename(temporary, destination);
    } finally {
      await rm(temporary, { force: true });
    }
    await this.touch(id);
    return path.posix.join(...folder, candidate);
  }

  async renameAsset(id: string, assetPath: string, name: string): Promise<string> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    if (!validAssetName(name.trim())) throw new ProjectAssetError("Invalid asset name", 400);
    const source = await getWorkspaceMedia(project.workspacePath, assetPath);
    return this.renameWorkspaceEntry(id, assetPath, `${name.trim()}${path.extname(source.absolutePath)}`);
  }

  async deleteAsset(id: string, assetPath: string): Promise<void> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    await getWorkspaceMedia(project.workspacePath, assetPath);
    await this.deleteWorkspaceEntry(id, assetPath);
  }

  async createWorkspaceEntry(id: string, parent: string, name: string, kind: "file" | "folder"): Promise<string> {
    const project = this.#projects.get(id);
    if (!project) throw new ProjectAssetError("Project not found", 404);
    const normalizedName = workspaceEntryName(name);
    const entryPath = path.posix.join(parent, normalizedName);
    assertEditableWorkspacePath(entryPath);
    return this.#mutateWorkspace(id, async () => {
      const directory = await resolveWorkspaceDirectory(project.workspacePath, parent);
      const destination = path.join(directory, normalizedName);
      try {
        if (kind === "folder") await mkdir(destination);
        else await writeFile(destination, "", { flag: "wx" });
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "EEXIST") throw new ProjectAssetError("A file or folder with that name already exists", 409);
        throw cause;
      }
      await this.touch(id);
      return entryPath;
    });
  }

  async renameWorkspaceEntry(id: string, entryPath: string, name: string): Promise<string> {
    const project = this.#projects.get(id);
    if (!project) throw new ProjectAssetError("Project not found", 404);
    const normalizedName = workspaceEntryName(name);
    assertEditableWorkspacePath(entryPath);
    return this.#mutateWorkspace(id, async () => {
      const source = await resolveWorkspaceEntry(project.workspacePath, entryPath);
      assertEditableWorkspacePath(source.relativePath);
      const renamedPath = path.posix.join(path.posix.dirname(source.relativePath), normalizedName);
      assertEditableWorkspacePath(renamedPath);
      const destination = path.join(path.dirname(source.absolutePath), normalizedName);
      if (source.absolutePath === destination) return source.relativePath;
      try {
        const existing = await lstat(destination);
        // realpath 可能在某些运行时间中另名硬链接。只有没有单独目录条目的大小写更改才能解决源本身的问题。
        const entries = await readdir(path.dirname(source.absolutePath));
        const caseOnly = normalizedName.toLowerCase() === path.basename(source.absolutePath).toLowerCase()
          && !entries.includes(normalizedName);
        if (!caseOnly || existing.isSymbolicLink() || await realpath(destination) !== source.absolutePath) throw new ProjectAssetError("A file or folder with that name already exists", 409);
      } catch (cause) { if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause; }
      await rename(source.absolutePath, destination);
      // 文档仅链接到已录制的媒体，所以只需要跟踪一个已录制的文件的链接。
      const recorded = await renameProjectAssets(project.workspacePath, source.relativePath, renamedPath).catch(async (cause: unknown) => {
        await rename(destination, source.absolutePath);
        throw cause;
      });
      if (recorded) {
        try {
          await renameCanvasDocumentLinks(project.workspacePath, source.relativePath, renamedPath);
        } catch (cause) {
          await rename(destination, source.absolutePath);
          await renameProjectAssets(project.workspacePath, renamedPath, source.relativePath);
          throw cause;
        }
      }
      await this.touch(id);
      return renamedPath;
    });
  }

  async deleteWorkspaceEntry(id: string, entryPath: string): Promise<void> {
    const project = this.#projects.get(id);
    if (!project) throw new ProjectAssetError("Project not found", 404);
    assertEditableWorkspacePath(entryPath);
    await this.#mutateWorkspace(id, async () => {
      const source = await resolveWorkspaceEntry(project.workspacePath, entryPath);
      assertEditableWorkspacePath(source.relativePath);
      // 记录这个版本不能读的，是原样的；文件仍然去。
      const { assets } = await readProjectAssets(project.workspacePath).catch(() => ({ assets: {} as Record<string, never> }));
      const assetIds = Object.entries(assets).filter(([, asset]) => asset.path === source.relativePath || asset.path.startsWith(`${source.relativePath}/`)).map(([assetId]) => assetId);
      const removed = `${source.absolutePath}.${randomUUID()}.removed`;
      await rename(source.absolutePath, removed);
      let previewPaths: string[];
      try {
        await removeCanvasAssetReferences(project.workspacePath, canvasViewStorage(project), assetIds);
        previewPaths = (await removeProjectAssets(project.workspacePath, source.relativePath)).previews;
      } catch (cause) {
        await rename(removed, source.absolutePath);
        throw cause;
      }
      await rm(removed, { recursive: true, force: true });
      if (previewPaths.length) {
        await ensureDirectory(path.join(project.workspacePath, PROJECT_DATA_DIRECTORY));
        await ensureDirectory(path.join(project.workspacePath, ...ASSET_PREVIEWS_DIRECTORY.split("/")));
        for (const preview of previewPaths) await rm(path.join(project.workspacePath, ...preview.split("/")), { force: true });
      }
      await this.touch(id);
    });
  }

  async #mutateWorkspace<T>(id: string, operation: () => Promise<T>): Promise<T> {
    return this.#serialize(id, this.#workspaceWrites, operation);
  }

  async #serialize<T>(id: string, writes: Map<string, Promise<unknown>>, operation: () => Promise<T>): Promise<T> {
    const write = (writes.get(id)?.catch(() => {}) ?? Promise.resolve()).then(operation);
    writes.set(id, write);
    try {
      return await write;
    } finally {
      if (writes.get(id) === write) writes.delete(id);
    }
  }

  async setPublication(id: string, publication: PublicationState | undefined): Promise<void> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    await this.#save(project, { publication, updatedAt: new Date().toISOString() });
  }

  /** 如果项目保存时仍然保留了该游戏，则将已出版的游戏的页面赋予它新名称。 */
  async renamePublication(id: string, renamed: GameRename): Promise<void> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    await this.#save(project, (current) => current.publication ? { publication: withRename(current.publication, renamed) } : {});
  }

  /**
   * 给一个在云给出游戏页面之前保存的出版物。检查时已保存，因此保存的重命名会保留它的名称。
   */
  async fillPublicationPage(id: string, page: GameRename): Promise<void> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    await this.#save(project, (current) => current.publication && !hasGamePage(current.publication) ? { publication: withRename(current.publication, page) } : {});
  }

  async #save(
    project: ProjectState,
    // 函数计算在较早写完后的变化，用于与保存的字段合并的修改。
    update: MetadataChanges | ((project: ProjectState) => MetadataChanges),
  ): Promise<boolean> {
    return this.#withMetadata(project.id, async () => {
      if (this.#projects.get(project.id) !== project) return false;
      await this.#refreshSettings(project);
      const changes = typeof update === "function" ? update(project) : update;
      // 目录的文件在别处得到的名称，如通过 Git，不再是要替换的默认名称。
      if (changes.nameSource === "ai" && (project.nameSource !== "default" || project.name !== defaultProjectName(project.type))) return false;
      const settings = this.#settings.get(project.id) ?? "pending";
      const portable = Object.keys(changes).some((key) => (PROJECT_SETTING_KEYS as readonly string[]).includes(key));
      // 不能读的设置从不写完，所以在读完之前不能更改。
      if (settings === "unknown" && portable) {
        if (changes.nameSource === "ai") return false;
        throw settingsUnknown();
      }
      const metadata = { ...metadataFor(project), ...changes };
      // 电脑里只有这个文件才有这个目录。
      this.#settings.set(project.id, await this.#writeProject(this.#projectDirectory(project.id), project.workspacePath, metadata, settings, portable || settings === "pending"));
      this.#apply(project, metadata);
      return true;
    });
  }

  async #withMetadata<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const next = (this.#metadataWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(operation);
    this.#metadataWrites.set(id, next);
    try { return await next; }
    finally { if (this.#metadataWrites.get(id) === next) this.#metadataWrites.delete(id); }
  }

  // compat：自β.5.8起，从β.7和2026-12-18中删除项目默认值，项目默认值会遵循承诺的设置迁移；任务输入和回收 IDs 不执行。
  #migrateMediaDefaults(metadata: ProjectMetadata): boolean {
    let changed = false;
    for (const kind of ["image", "video", "3d", "speech", "sound-effect", "music"] as const) {
      const current = metadata.mediaModelDefaults?.[kind];
      if (!current) continue;
      const model = migratedMediaModel(current, kind, this.mediaMigrations);
      if (model === current) continue;
      metadata.mediaModelDefaults = { ...metadata.mediaModelDefaults, [kind]: model };
      changed = true;
    }
    return changed;
  }

  #writeProject(...args: Parameters<typeof writeProject>) {
    this.#migrateMediaDefaults(args[2]);
    return writeProject(...args);
  }

  /** 将保存或重读元数据作为应用显示的功能，放在项目上。 */
  #apply(project: ProjectState, metadata: ProjectMetadata): void {
    for (const key of PREVIEW_SETTING_KEYS) { delete project[key]; }
    Object.assign(project, previewSettings(metadata));
    project.type = metadata.type;
    if (metadata.pluginType) project.pluginType = metadata.pluginType;
    else delete project.pluginType;
    const listChanged = project.name !== metadata.name || project.nameSource !== metadata.nameSource || project.updatedAt !== metadata.updatedAt;
    project.name = metadata.name;
    if (metadata.nameSource) project.nameSource = metadata.nameSource;
    project.updatedAt = metadata.updatedAt;
    if (project.type === "general") project.webPreviewEnabled = metadata.webPreviewEnabled ?? false;
    else delete project.webPreviewEnabled;
    if (metadata.startupDirectory) project.startupDirectory = metadata.startupDirectory;
    else delete project.startupDirectory;
    if (metadata.startupScript) project.startupScript = metadata.startupScript;
    else delete project.startupScript;
    if (metadata.packageManager) project.packageManager = metadata.packageManager;
    else delete project.packageManager;
    if (metadata.previewPath) project.previewPath = metadata.previewPath;
    else delete project.previewPath;
    if (metadata.previewViewport) project.previewViewport = metadata.previewViewport;
    else delete project.previewViewport;
    if (metadata.mediaModelDefaults) project.mediaModelDefaults = metadata.mediaModelDefaults;
    else delete project.mediaModelDefaults;
    if (metadata.mediaGenerationOff) project.mediaGenerationOff = metadata.mediaGenerationOff;
    else delete project.mediaGenerationOff;
    if (metadata.publication) project.publication = metadata.publication;
    else delete project.publication;
    if (metadata.origin) project.origin = metadata.origin;
    else delete project.origin;
    if (metadata.engagedAt) project.engagedAt = metadata.engagedAt;
    else delete project.engagedAt;
    if (metadata.appearance) project.appearance = metadata.appearance;
    else delete project.appearance;
    this.onStored?.(project.id, project);
    if (listChanged) this.onListChange?.();
  }

  /**
   * 重新读取目录的设置，因为可能已经在那里更改，如通过 Git：现在无法读取的文件会使其未知，并且可以再次让它们知道。
   */
  async #refreshSettings(project: ProjectState): Promise<void> {
    if (this.#settings.get(project.id) === "pending") return;
    const found = await readFolderSettings(project.workspacePath);
    if (typeof found !== "object") {
      if (found === "unreadable") this.#settings.set(project.id, "unknown");
      return;
    }
    // 类型在项目加载时被读取；设置的种类只表示它当时是什么。
    const { kind: _kind, ...settings } = found;
    const metadata = metadataFor(project);
    for (const key of PROJECT_SETTING_KEYS) delete metadata[key as keyof ProjectMetadata];
    const refreshed = { ...metadata, ...settings };
    const migrated = this.#migrateMediaDefaults(refreshed);
    const source = migrated
      ? await this.#writeProject(this.#projectDirectory(project.id), project.workspacePath, refreshed, "folder")
      : "folder";
    if (migrated && source !== "folder") throw settingsUnknown();
    this.#apply(project, refreshed);
    this.#settings.set(project.id, source);
  }

  /**
   * 项目的设置作为其目录现在有，因为什么在保存之外使用或更改它们，例如导出，复制或标志；在无法读取时被拒绝。
   */
  async readySettings(id: string): Promise<void> {
    const project = this.#projects.get(id);
    if (!project) throw new Error(`Project not found: ${id}`);
    await this.#withMetadata(id, async () => {
      if (this.#projects.get(id) !== project) throw new Error(`Project not found: ${id}`);
      await this.#refreshSettings(project);
      if (this.#settings.get(id) === "unknown") throw settingsUnknown();
    });
  }

  /** 写入等待项目目录的设置，如在项目类型或示例填充新目录之后。 */
  async storeSettings(id: string): Promise<void> {
    const project = this.#projects.get(id);
    if (project && this.#settings.get(id) === "pending") await this.#save(project, {});
  }

  /**
   * 工作区为选中目录的项目。选择该目录将再次打开项目，而不是在其文件中创建第二个。
   */
  async findByWorkspace(selectedWorkspacePath: string): Promise<ProjectState | undefined> {
    try {
      return this.#workspaceOwner(await realpath(selectedWorkspacePath));
    } catch {
      return undefined;
    }
  }

  #workspaceOwner(workspacePath: string): ProjectState | undefined {
    return [...this.#projects.values()].find((project) => path.resolve(project.workspacePath) === workspacePath);
  }

  async #validateExternalWorkspace(selectedWorkspacePath: string): Promise<string> {
    if (!path.isAbsolute(selectedWorkspacePath)) throw new ProjectWorkspaceError("Workspace path must be absolute");
    let entry: Awaited<ReturnType<typeof lstat>>;
    let workspacePath: string;
    try {
      entry = await lstat(selectedWorkspacePath);
      workspacePath = await realpath(selectedWorkspacePath);
    } catch {
      throw new ProjectWorkspaceError("Selected workspace folder is not available");
    }
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new ProjectWorkspaceError("Selected workspace must be a directory, not a symbolic link");
    }
    if (path.parse(workspacePath).root === workspacePath) {
      throw new ProjectWorkspaceError("The filesystem root cannot be used as a workspace");
    }
    if (pathsOverlap(workspacePath, this.#projectsDirectory)) {
      throw new ProjectWorkspaceError("OhMyGame's project storage cannot be used as a workspace");
    }
    const owner = this.#workspaceOwner(workspacePath);
    if (owner) throw new ProjectWorkspaceError(`This folder is already the workspace of “${owner.name}”`);
    return workspacePath;
  }

  #projectDirectory(id: string): string {
    return path.join(this.#projectsDirectory, id);
  }

}

function projectState(
  workspacePath: string,
  metadata: ProjectMetadata,
  runnable: boolean,
  storagePath: string,
  workspaceAvailable: boolean,
): ProjectState {
  return {
    id: metadata.id,
    name: metadata.name,
    ...(metadata.nameSource ? { nameSource: metadata.nameSource } : {}),
    type: metadata.type,
    ...(metadata.pluginType ? { pluginType: metadata.pluginType } : {}),
    ...(metadata.type === "general" ? { webPreviewEnabled: metadata.webPreviewEnabled ?? false } : {}),
    updatedAt: metadata.updatedAt,
    workspacePath,
    ...previewSettings(metadata),
    ...(metadata.startupDirectory ? { startupDirectory: metadata.startupDirectory } : {}),
    ...(metadata.startupScript ? { startupScript: metadata.startupScript } : {}),
    ...(metadata.packageManager ? { packageManager: metadata.packageManager } : {}),
    ...(metadata.previewPath ? { previewPath: metadata.previewPath } : {}),
    ...(metadata.previewViewport ? { previewViewport: metadata.previewViewport } : {}),
    ...(metadata.mediaModelDefaults ? { mediaModelDefaults: metadata.mediaModelDefaults } : {}),
    ...(metadata.mediaGenerationOff ? { mediaGenerationOff: metadata.mediaGenerationOff } : {}),
    storagePath,
    workspaceLocation: metadata.workspacePath ? "external" : "managed",
    workspaceAvailable,
    preview: { status: runnable ? "stopped" : "waiting" },
    ...(metadata.publication ? { publication: metadata.publication } : {}),
    ...(metadata.appearance ? { appearance: metadata.appearance } : {}),
    ...(metadata.origin ? { origin: metadata.origin } : {}),
    ...(metadata.engagedAt ? { engagedAt: metadata.engagedAt } : {}),
  };
}

/**
 * OhMyGame 保存用于一个项目的媒体，其它文件则记录从工作区导入的画布，每人一个名称。
 */
function mediaFolder(kind: "generated" | "imported" | "files"): string[] {
  return [...PROJECT_MEDIA_DIRECTORY.split("/"), kind];
}

/** 从工作区创建 `folder`，一次一个级别，拒绝任何级别上的符号链接。 */
async function importDirectory(workspacePath: string, folder: readonly string[]): Promise<string> {
  if (!folder.every(validAssetName)) throw new ProjectAssetError("Invalid folder name", 400);
  let directory = workspacePath;
  await ensureDirectory(workspacePath);
  for (const part of folder) {
    directory = path.join(directory, part);
    await ensureDirectory(directory, true);
  }
  return directory;
}

/** 删除项目离开 OhMyGame 时为此计算机保留了哪些目录，但目录会保留。 */
async function removeLocalFiles(workspacePath: string): Promise<void> {
  if (!(await realFolders(workspacePath, PROJECT_LOCAL_DIRECTORY))) return;
  await rm(path.join(workspacePath, ...PROJECT_LOCAL_DIRECTORY.split("/")), { recursive: true, force: true });
}

/** 一个项目的封面和标志是：它的 `.ohmygame/` 目录，所以它们去到目录去的地方。 */
function coversDirectory(project: ProjectState): string {
  return path.join(project.workspacePath, PROJECT_DATA_DIRECTORY);
}

function validAssetName(value: string): boolean {
  return value.length > 0 && value.length <= 200 && value !== "." && value !== ".." &&
    !value.includes("/") && !value.includes("\\") && !/[\u0000-\u001f]/.test(value);
}

/** 项目的名称作为任何系统上的目录名称。 */
function folderName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^[\s.]+|[\s.]+$/g, "").slice(0, 80) || "Untitled";
}
