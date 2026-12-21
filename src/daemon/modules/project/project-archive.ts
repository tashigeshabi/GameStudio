import { fitCopiedCanvasViews } from "../canvas/canvas-workspace.js";
import { createReadStream, createWriteStream } from "node:fs";
import { access, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import type { ProjectCoverMode, ProjectState } from "../../../shared/contracts/contracts.js";
import {
  PROJECT_ARCHIVE_COVER,
  PROJECT_ARCHIVE_LOGO,
  PROJECT_ARCHIVE_FORMAT,
  PROJECT_ARCHIVE_MANIFEST,
  PROJECT_ARCHIVE_MAX_BYTES,
  PROJECT_ARCHIVE_MAX_ENTRIES,
  PROJECT_ARCHIVE_SETTING_KEYS,
  PROJECT_ARCHIVE_VERSION,
  PROJECT_ARCHIVE_WORKSPACE,
  PROJECT_SETTING_KEYS,
  PROJECT_SETTING_KINDS,
  projectSettings,
  projectSettingsFileText,
  type ProjectArchiveManifest,
  type ProjectArchiveSettings,
  type ProjectSettings,
} from "../../../shared/project/project-archive.js";
import { PROJECT_FILE_NAME } from "../../../shared/project/project-file.js";
import { PROJECT_SKILLS_FOLDER, SKILL_STAGING_PREFIX } from "../../../shared/agent/skills.js";
import { defaultProjectName } from "../../../shared/project/project-names.js";
import { isProjectType } from "../../../shared/project/project-runtime.js";
import {
  extractArchive,
  type ArchiveExtractionFailure,
} from "../../storage/archive-extraction.js";
import { compressArchiveFile } from "../../storage/archive-compression.js";
import { sniffImageType } from "../media/image-format.js";
import { MAX_PROJECT_COVER_BYTES, MAX_PROJECT_LOGO_BYTES } from "./project-covers.js";
import { realFolders } from "./project-layout.js";
import type { ProjectManager } from "./project.service.js";
import { refreshStoryGuides } from "./story-guides.js";
import {
  AUTOMATIC_COVER_FILE,
  MEDIA_JOBS_DIRECTORY,
  PROJECT_BUILD_DIRECTORY,
  PROJECT_LOCAL_DIRECTORY,
  PROJECT_SETTINGS_FILE,
  PROJECT_SETTINGS_VERSION,
} from "../../../shared/project/project-layout.js";

// Finder 将这些添加到它制作的 ZIP 文件；项目的也不是。
const MAC_RESOURCE_FOLDER = "__MACOSX";
const IGNORED_AT_ROOT = new Set([MAC_RESOURCE_FOLDER, ".DS_Store"]);

// 依赖性和版本控制无论位于何处都被忽略，环境文件也是如此，它们通常都拥有秘密。
// 用于此计算机的构建输出，缓存和 OhMyGame 的文件仅被保留在工作区根，就像在检查站一样。
// `.ohmygame/` 的其余部分被保存：素材元数据和预览必须随其所描述的素材一起旅行。
const EXCLUDED_ANYWHERE = new Set(["node_modules", ".git"]);
const EXCLUDED_AT_ROOT = new Set([
  "dist",
  "build",
  "out",
  ".godot",
  PROJECT_LOCAL_DIRECTORY,
  PROJECT_BUILD_DIRECTORY,
  ".ohmygame-install-pending",
  // compat：自β.5.5起，从β.7和2026-12-06。项目将智能体附件保存在 `.data/` 中。
  ".data/agent-attachments",
  MEDIA_JOBS_DIRECTORY,
  // compat：自β.5.13起，从β.7和2027-01-05中删除。画布保持了这里的世代历史。
  "canvas/jobs.json",
]);
const SKIPPED_ON_IMPORT_AT_ROOT = new Set([
  PROJECT_LOCAL_DIRECTORY,
  PROJECT_BUILD_DIRECTORY,
  ".ohmygame-install-pending",
]);
// 存档的 `.ohmygame/` 图像可能保存，大小最大。一个较大或不是 WebP 图像的图像在导入时被丢弃：自动封面再次被捕获，默认图标替换一个标志。
const ARCHIVE_IMAGES: ReadonlyArray<readonly [string, number]> = [
  [".ohmygame/cover.webp", MAX_PROJECT_COVER_BYTES],
  [".ohmygame/cover-frozen.webp", MAX_PROJECT_COVER_BYTES],
  [AUTOMATIC_COVER_FILE, MAX_PROJECT_COVER_BYTES],
  [".ohmygame/logo.webp", MAX_PROJECT_LOGO_BYTES],
];

/** 找到什么导入：第一版的表，或者从目录的设置或旧故事中制作的。 */
type ArchiveManifest = Omit<ProjectArchiveManifest, "project"> & {
  project: ProjectSettings | ProjectArchiveSettings;
  rootIsWorkspace: boolean;
  /** 由 OhMyGame 以外的东西制造，没有设置。 */
  plain?: boolean;
};

const EXTRACTION_ERRORS: Record<ArchiveExtractionFailure, string> = {
  "invalid-zip": "The file is not a valid ZIP archive.",
  unreadable: "The project archive could not be read.",
  "too-large": "The project archive is too large.",
  "invalid-path": "The project archive contains an invalid path.",
  "symbolic-link": "The project archive contains a symbolic link.",
  "duplicate-path": "The project archive contains the same path twice.",
};

export interface ProjectArchiveLimits {
  maxBytes: number;
  maxEntries: number;
}

const DEFAULT_LIMITS: ProjectArchiveLimits = {
  maxBytes: PROJECT_ARCHIVE_MAX_BYTES,
  maxEntries: PROJECT_ARCHIVE_MAX_ENTRIES,
};
const SIZE_CHECK_CONCURRENCY = 32;

export class ProjectArchiveError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
  }
}

/** 工作区- 相对路径是否不包含项目档案。 */
export function excludedFromProjectArchive(relativePath: string): boolean {
  return relativePath.startsWith(`${PROJECT_SKILLS_FOLDER}/${SKILL_STAGING_PREFIX}`) || matchesPath(relativePath, EXCLUDED_AT_ROOT, true);
}

/**
 * 是否跳过工作区相对路径。只有版本控制、 依赖性、 插件构建和 OhMyGame 的文件被跳过：任何其它手制存档文件被设置到此位置。
 */
function skippedOnImport(relativePath: string): boolean {
  return matchesPath(relativePath, SKIPPED_ON_IMPORT_AT_ROOT, false);
}

function matchesPath(
  relativePath: string,
  atRoot: ReadonlySet<string>,
  environmentFiles: boolean,
): boolean {
  const segments = relativePath.split("/").filter(Boolean);
  return segments.some((segment, index) => {
    // 许多文件系统忽略大小写，那里 `.Git` 是和 `.git` 相同的目录。
    const name = segment.toLowerCase();
    return (
      EXCLUDED_ANYWHERE.has(name) ||
      (environmentFiles && name.startsWith(".env")) ||
      atRoot.has(segments.slice(0, index + 1).join("/"))
    );
  });
}

interface ArchiveFile {
  path: string;
  /** 生成的文件内容，或已有文件的绝对路径。 */
  source: Buffer | string;
}

interface PreparedArchiveFile extends ArchiveFile {
  size: number;
  mode?: number;
}

/**
 * 在下载前在磁盘上建立归档，因此在返回回复前会检查两个导入大小限制。临时副本在下载结束或取消时被删除。
 */
export async function exportProjectArchive(
  project: ProjectState,
  options: {
    limits?: ProjectArchiveLimits;
  } = {},
): Promise<Readable> {
  if (project.workspaceAvailable === false) {
    throw new ProjectArchiveError("The project folder is not available.", 409);
  }
  const files = await archiveFiles(project.workspacePath);
  // 设置是按项目现在的设置来写的，不管目录的复制品怎么说。
  const entries: ArchiveFile[] = [
    {
      path: PROJECT_SETTINGS_FILE,
      source: Buffer.from(projectSettingsFileText(projectSettings(project)), "utf8"),
    },
  ];
  for (const file of files) {
    if (file === PROJECT_SETTINGS_FILE) continue;
    entries.push({
      path: file,
      source: path.join(project.workspacePath, ...file.split("/")),
    });
  }
  // 与其他文件一样，它只有在它和它所在的目录中时才会进行，而不是符号链接。
  const automaticCover = path.join(project.workspacePath, ...AUTOMATIC_COVER_FILE.split("/"));
  if (
    (await realFolders(project.workspacePath, path.posix.dirname(AUTOMATIC_COVER_FILE))) &&
    (await lstat(automaticCover).then((stats) => stats.isFile(), () => false))
  ) {
    entries.push({ path: AUTOMATIC_COVER_FILE, source: automaticCover });
  }
  const limits = options.limits ?? DEFAULT_LIMITS;
  const prepared = await prepareArchiveFiles(entries, limits);
  const staging = await mkdtemp(
    path.join(tmpdir(), "ohmygame-project-export-"),
  );
  try {
    const zip = new ZipFile();
    const output = zip.outputStream as Readable;
    // Yazl 报告 ZipFile 上的不可读文件，而不是它的输出。
    zip.on("error", (error: Error) => output.destroy(error));
    const archivePath = path.join(staging, "project.zip");
    const written = pipeline(
      output,
      byteLimit(limits.maxBytes, exportTooLarge),
      createWriteStream(archivePath, { flags: "wx" }),
    );
    // 即使加进项同步失败，也要等待管道运行。
    try {
      for (const file of prepared) {
        const { source } = file;
        const entry = {
          mtime: new Date(1980, 0, 2),
          forceDosTimestamp: true,
          compress: compressArchiveFile(file.path),
          mode: file.mode,
        };
        if (Buffer.isBuffer(source)) zip.addBuffer(source, file.path, entry);
        // 如果文件在导出时发生变化，强制执行以上检查的大小。
        else
          zip.addReadStreamLazy(
            file.path,
            { ...entry, size: file.size },
            (done) => {
              const input = createReadStream(source);
              input.once("error", (error: Error) => output.destroy(error));
              const cancel = () => input.destroy();
              output.once("close", cancel);
              input.once("close", () => output.off("close", cancel));
              done(null, input);
            },
          );
      }
      zip.end();
    } catch (cause) {
      output.destroy(cause as Error);
    }
    await written;
    const download = createReadStream(archivePath);
    download.once("close", () => {
      void rm(staging, { recursive: true, force: true }).catch(() => {});
    });
    return download;
  } catch (cause) {
    await rm(staging, { recursive: true, force: true });
    throw cause;
  }
}

/**
 * 拒绝在任何输入流出之前接受的导出。计数生成的内容，包括清单，完全如进口商计算提取的文件。
 */
async function prepareArchiveFiles(
  files: ArchiveFile[],
  limits: ProjectArchiveLimits,
): Promise<PreparedArchiveFile[]> {
  if (files.length > limits.maxEntries) throw exportTooLarge();
  const prepared: PreparedArchiveFile[] = [];
  let bytes = 0;
  for (let index = 0; index < files.length; index += SIZE_CHECK_CONCURRENCY) {
    const batch = await Promise.all(
      files.slice(index, index + SIZE_CHECK_CONCURRENCY).map(async (file) => {
        if (Buffer.isBuffer(file.source))
          return { ...file, size: file.source.length };
        const stats = await stat(file.source);
        return { ...file, size: stats.size, mode: stats.mode };
      }),
    );
    for (const file of batch) {
      bytes += file.size;
      prepared.push(file);
    }
    if (bytes > limits.maxBytes) throw exportTooLarge();
  }
  return prepared;
}

function exportTooLarge(): ProjectArchiveError {
  return new ProjectArchiveError(
    "This project is too large to export: a project archive holds up to 200,000 files and 10 GB.",
    409,
  );
}

// 儿童被添加到一个列表中：将一个大目录的文件传播到 push() 将会超过引擎的参数限制。
async function archiveFiles(
  root: string,
  relative = "",
  files: string[] = [],
): Promise<string[]> {
  const directory = path.join(root, ...relative.split("/").filter(Boolean));
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink() || excludedFromProjectArchive(child)) continue;
    if (entry.isDirectory()) await archiveFiles(root, child, files);
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

/**
 * 从上传的归档创建一个新的管理项目。上传及其文件会被设置在磁盘上，从未保存在内存。不安全路径和符号链接拒绝归档。任何导入失败的剩余内容都不存在。
 */
export async function importProjectArchive(
  projects: ProjectManager,
  upload: Buffer | AsyncIterable<Buffer | string>,
  options: {
    /** 从一个没有设置的归档中命名一个项目，通常在文件之后。 */
    name?: string;
    limits?: ProjectArchiveLimits;
    /** 给出一个 `ohmygame.json` 丢失插件的纯目录，其文件看起来像，如果有的话。 */
    recognize?: (workspace: string) => Promise<void>;
  } = {},
): Promise<ProjectState> {
  const limits = options.limits ?? DEFAULT_LIMITS;
  const staging = await projects.createImportStaging();
  let project: ProjectState;
  let cover: { contents: Buffer; mode: ProjectCoverMode } | undefined;
  let logo: Buffer | undefined;
  try {
    const archivePath = path.join(staging, "upload.zip");
    await writeUpload(upload, archivePath, limits.maxBytes);
    const extracted = path.join(staging, "archive");
    await mkdir(extracted);
    await extractArchive(archivePath, extracted, {
      ...limits,
      include: (relative) => {
        if (relative === PROJECT_ARCHIVE_MANIFEST) return true;
        if (relative === PROJECT_ARCHIVE_COVER || relative === PROJECT_ARCHIVE_LOGO) return true;
        const [top, ...rest] = relative.split("/");
        if (top === MAC_RESOURCE_FOLDER) return false;
        // 工作区是根，第一个版本的 `workspace/`，或者一个目录一个拉链的目录持有；只有提取出来后才能知道这个目录，所以规则在两者都适用。
        return [relative, rest.join("/")].every((file) => file === AUTOMATIC_COVER_FILE || !skippedOnImport(file));
      },
      error: (reason) =>
        new ProjectArchiveError(
          EXTRACTION_ERRORS[reason],
          reason === "too-large" ? 413 : 400,
        ),
    });
    await rm(archivePath);
    const { root, folder } = await archiveRoot(extracted);
    // 目录的自有 `ohmygame-project.json` 是它拥有 `.ohmygame/settings.json` 时的文件之一。
    const manifest =
      (await readFolderManifest(root)) ??
      (await readManifest(root)) ??
      plainManifest(folder ?? options.name);
    const workspace = manifest.rootIsWorkspace
      ? root
      : path.join(root, PROJECT_ARCHIVE_WORKSPACE);
    await mkdir(workspace, { recursive: true });
    if (manifest.plain && !(await exists(path.join(workspace, PROJECT_FILE_NAME)))) await options.recognize?.(workspace);
    for (const [image, maxBytes] of ARCHIVE_IMAGES) {
      const file = path.join(workspace, ...image.split("/"));
      if (!(await readArchiveImage(file, maxBytes))) await rm(file, { force: true });
    }
    if (manifest.cover) {
      // 缺失，超大小或损坏的封面被下一个自动捕获所取代。
      const coverPath = path.join(root, PROJECT_ARCHIVE_COVER);
      const size = await stat(coverPath).then(
        (stats) => (stats.isFile() ? stats.size : Infinity),
        () => Infinity,
      );
      const contents =
        size <= MAX_PROJECT_COVER_BYTES ? await readFile(coverPath) : undefined;
      if (contents && sniffImageType(contents) === "image/webp") {
        cover = { contents, mode: manifest.cover.mode };
      }
    }
    if (manifest.project.appearance?.logo && !manifest.rootIsWorkspace) {
      logo = await readArchiveImage(path.join(root, PROJECT_ARCHIVE_LOGO), MAX_PROJECT_LOGO_BYTES);
    }
    // compat：自β.5.12起，从β.7和2026-12-27中删除。一个故事的指南停止描述故事编辑器。
    await refreshStoryGuides(workspace);
    // compat：自β.5.13起，从β.7和2027-01-05中删除，并带有 fitCopiedCanvasViews。1版本的板保持了它输出的计算机的视图。
    await fitCopiedCanvasViews(workspace);
    project = await projects.import(workspace, manifest.project);
  } finally {
    // 项目可能已经存在，因此一个失败的清理不能失败导入；下一个启动会删除中转目录的剩余内容。
    await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
  try {
    if (cover) await projects.setCover(project.id, cover.contents, cover.mode);
    // 归档名称的标志，但不能保存，掉回默认图标。
    if (project.appearance?.logo && (logo || !(await projects.logo(project.id)))) await projects.setLogo(project.id, logo);
    return await projects.refreshPreviewReadiness(project.id);
  } catch (error) {
    await projects.delete(project.id);
    throw error;
  }
}

/**
 * 目录存档：其根，或其中的一个目录，如从目录中生成的 ZIP 文件。这个目录为项目命名。
 */
async function archiveRoot(extracted: string): Promise<{ root: string; folder?: string }> {
  const entries = async (folder: string) => (await readdir(folder, { withFileTypes: true })).filter((entry) => !IGNORED_AT_ROOT.has(entry.name));
  const top = await entries(extracted);
  const [only] = top;
  const unwrapped = top.length === 1 && only!.isDirectory() && !only!.name.startsWith(".") && only!.name !== PROJECT_ARCHIVE_WORKSPACE
    ? { root: path.join(extracted, only!.name), folder: only!.name } : { root: extracted };
  if (!(await entries(unwrapped.root)).length) throw new ProjectArchiveError("The ZIP archive is empty.");
  return unwrapped;
}

/**
 * 任何其他归档都持有项目的文件，如其原样：其 `ohmygame.json` 名称的类型，或者没有时的网页游戏。
 */
function plainManifest(name: string | undefined): ArchiveManifest {
  return {
    format: PROJECT_ARCHIVE_FORMAT,
    version: PROJECT_ARCHIVE_VERSION,
    // compat：自β.4.14起，保存到主版本（docs/compatibility.md）的档案。Exactive Story的早期版本项目文件没有设置，因此渲染器通过名称；另见 renderer/api.ts.
    project: { name: name?.trim() || defaultProjectName("web-game") },
    rootIsWorkspace: true,
    plain: true,
  };
}

/** 项目目录的设置，从它的 `.ohmygame/settings.json`。 */
async function readFolderManifest(root: string): Promise<ArchiveManifest | undefined> {
  let text: string;
  try {
    text = await readFile(path.join(root, ...PROJECT_SETTINGS_FILE.split("/")), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ProjectArchiveError("The project settings are not valid JSON.");
  }
  if (isRecord(value) && typeof value.version === "number" && value.version > PROJECT_SETTINGS_VERSION) {
    throw new ProjectArchiveError(
      "This project was exported by a newer version of OhMyGame. Update OhMyGame to import it.",
    );
  }
  if (!isRecord(value) || value.version !== PROJECT_SETTINGS_VERSION) {
    throw new ProjectArchiveError("The project settings are invalid.");
  }
  if (value.kind !== undefined && !(PROJECT_SETTING_KINDS as readonly unknown[]).includes(value.kind)) {
    throw new ProjectArchiveError("The project settings are invalid.");
  }
  // 该类型是目录的 `ohmygame.json` 名称，在项目创建时读取。
  const project = Object.fromEntries(
    [...PROJECT_SETTING_KEYS, "kind"].filter((key) => value[key] !== undefined).map((key) => [key, value[key]]),
  ) as unknown as ProjectSettings;
  return { format: PROJECT_ARCHIVE_FORMAT, version: PROJECT_ARCHIVE_VERSION, project, rootIsWorkspace: true };
}

/** 设置归档名称，检查时会像保存的项目设置一样。 */
function archiveSettings(settings: Record<string, unknown>): ProjectArchiveSettings {
  // compat：自β.5.12起，保存到主版本（docs/compatibility.md）的档案。Interactive Story是现在的网页游戏。
  if (settings.type === "interactive-story") settings = { ...settings, type: "web-game" };
  if (!isProjectType(settings.type)) {
    throw new ProjectArchiveError("The project type is not supported.");
  }
  return Object.fromEntries(
    PROJECT_ARCHIVE_SETTING_KEYS.filter(
      (key) => settings[key] !== undefined,
    ).map((key) => [key, settings[key]]),
  ) as unknown as ProjectArchiveSettings;
}

async function readManifest(
  root: string,
): Promise<ArchiveManifest | undefined> {
  let text: string;
  try {
    text = await readFile(path.join(root, PROJECT_ARCHIVE_MANIFEST), "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ProjectArchiveError("The project manifest is not valid JSON.");
  }
  if (!isRecord(value) || value.format !== PROJECT_ARCHIVE_FORMAT) {
    throw new ProjectArchiveError(
      "The file is not an OhMyGame project archive.",
    );
  }
  if (
    typeof value.version === "number" &&
    value.version > PROJECT_ARCHIVE_VERSION
  ) {
    throw new ProjectArchiveError(
      "This project was exported by a newer version of OhMyGame. Update OhMyGame to import it.",
    );
  }
  if (value.version !== PROJECT_ARCHIVE_VERSION || !isRecord(value.project)) {
    throw new ProjectArchiveError("The project manifest is invalid.");
  }
  const project = archiveSettings(value.project);
  const mode = isRecord(value.cover) ? value.cover.mode : undefined;
  return {
    format: PROJECT_ARCHIVE_FORMAT,
    version: PROJECT_ARCHIVE_VERSION,
    project,
    rootIsWorkspace: false,
    ...(mode === "auto" || mode === "custom" ? { cover: { mode } } : {}),
  };
}

async function writeUpload(
  upload: Buffer | AsyncIterable<Buffer | string>,
  destination: string,
  maxBytes: number,
): Promise<void> {
  await pipeline(
    Readable.from(Buffer.isBuffer(upload) ? [upload] : upload),
    byteLimit(
      maxBytes,
      () => new ProjectArchiveError("The project archive is too large.", 413),
      () => new ProjectArchiveError("Choose a project archive to import."),
    ),
    createWriteStream(destination, { flags: "wx" }),
  );
}

/** 计算实际字节，而不缓冲流。 */
function byteLimit(
  maxBytes: number,
  error: () => Error,
  emptyError?: () => Error,
): Transform {
  let size = 0;
  return new Transform({
    transform(value: Buffer | string, _encoding, callback) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      size += chunk.length;
      if (size > maxBytes) {
        callback(error());
        return;
      }
      callback(null, chunk);
    },
    flush(callback) {
      callback(size === 0 ? emptyError?.() : undefined);
    },
  });
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(() => true, () => false);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 装有项目的 WebP 图像，或者在丢失时 undefined，太大或损坏。 */
async function readArchiveImage(file: string, maxBytes: number): Promise<Buffer | undefined> {
  const size = await stat(file).then((stats) => (stats.isFile() ? stats.size : Infinity), () => Infinity);
  if (size > maxBytes) return undefined;
  const contents = await readFile(file);
  return sniffImageType(contents) === "image/webp" ? contents : undefined;
}
