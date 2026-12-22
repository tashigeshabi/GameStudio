import { createHash, randomUUID } from "node:crypto";
import fs, { type ReadStream } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { access, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { PROJECT_FILE_NAME } from "@/shared/project/project-file.js";
import { isWebRuntimeProjectType } from "@/shared/project/project-runtime.js";
import { PUBLISH_ARTIFACT_MAX_BYTES, PUBLISH_GAME_COVER_PATH, type PublishContents, type PublishContentsEntry } from "@/shared/contracts/publish-v1.js";
import { packageManagerCommand, packageManagerRunArguments, resolvePackageManager } from "@/daemon/services/package-manager.js";
import { ensureProjectDependencies } from "@/daemon/modules/project/project-dependencies.js";
import { previewDependencyDirectory } from "@/daemon/modules/preview/preview-launch.js";
import { projectProcessEnvironment } from "@/daemon/modules/project/project-process.js";
import { resolveStartupDirectory } from "@/daemon/modules/project/project.service.js";
import { isCloudConfig, type CloudConfig } from "@ohmygame/game-sdk/cloud-protocol";
import { isMultiplayerManifestConfig, isRecord, sameMultiplayerConfig, type MultiplayerManifestConfig } from "@ohmygame/game-sdk/protocol";
import { isGameAccountConfig, type GameAccountConfig } from "@ohmygame/game-sdk/account-protocol";
import { compressArchiveFile } from "@/daemon/storage/archive-compression.js";
import { PublishMediaOptimizer } from "./media.js";
import { isDesignCanvasFile } from "@/daemon/modules/canvas/canvas-files.js";

interface PackageJson {
  scripts?: { build?: unknown };
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
}

/** OhMyGame 的出版，本地调试的出版商，或者导出到其它地点。 */
type BuildPurpose = "publish" | "local" | "export";

export class PublishError extends Error {
  constructor(message: string, readonly statusCode = 409) {
    super(message);
  }
}

export interface ArtifactBuilderOptions {
  /** 守护进程拥有此配置文件。独立构建者使用系统临时目录。 */
  dataDirectory?: string;
  /**
   * 已出版的游戏在游戏中用他们的 OhMyGame 账户签名玩家；出版时将其写到 manifest.json 上作为"账户"。本地出版从来不会这样做：本地建立游戏作为宾客。
   */
  account?: GameAccountConfig;
  /**
   * 保持已发布游戏的云保存和头板的游戏服务，是 HTTPS 的起源。出版用游戏的 OhMyGame ID 到 manifest.json 写成"云"；本地出版从不这样做，所以本地建筑在浏览器中保存。
   */
  gameServiceUrl?: string;
}

/** 一个不可变的 ZIP。其消费者拥有文件，直到其最后一次下载或上传完成。 */
export interface GameArchive {
  file: string;
  byteLength: number;
  sha256: string;
  dispose(): Promise<void>;
}

/** 已建游戏等待包装；参见 ArtifactBuilder.prepare。 */
export interface PreparedArtifact {
  /**
   * 文物。 gameId 是游戏的 OhMyGame ID，一个带有云保存名称的建筑；多人游戏也需要出版商的登录符来注册其部署。
   */
  package(gameId?: string, publication?: { accessToken?: string }): Promise<GameArchive>;
  dispose(): Promise<void>;
}

export class ArtifactBuilder {
  readonly #running = new Map<string, ChildProcess>();
  readonly #dataDirectory?: string;
  readonly #account?: GameAccountConfig;
  readonly #gameServiceUrl?: string;

  constructor(options: ArtifactBuilderOptions = {}) {
    if (options.account && !isGameAccountConfig(options.account)) throw new Error("The account issuer must be an HTTPS URL.");
    if (options.gameServiceUrl && !isCloudConfig({ serverUrl: options.gameServiceUrl, gameId: "check" }))
      throw new Error("The game service must be an HTTPS origin.");
    this.#account = options.account;
    this.#dataDirectory = options.dataDirectory;
    this.#gameServiceUrl = options.gameServiceUrl;
  }

  async create(project: ProjectState, cover?: Buffer, multiplayer?: MultiplayerManifestConfig): Promise<GameArchive> {
    return this.#create(project, cover, PUBLISH_ARTIFACT_MAX_BYTES, multiplayer);
  }

  /**
   * 构建和检查游戏，然后等待它的 OhMyGame ID 再将其包装，因此一个带有云保存的构建可以命名游戏。
   * 出版先建立，它拒绝在出版服务听到之前无法出版的游戏，而只在此时创建游戏记录。
   * 完成后拨打处理，是否包装。
   */
  async prepare(project: ProjectState, cover?: Buffer, multiplayer?: MultiplayerManifestConfig): Promise<PreparedArtifact> {
    return this.#prepare(project, cover, PUBLISH_ARTIFACT_MAX_BYTES, multiplayer);
  }

  /** 只有经认证的本地调试发布器可以使用回路后端。 */
  async createLocal(project: ProjectState, cover?: Buffer, multiplayer?: MultiplayerManifestConfig): Promise<GameArchive> {
    return this.#create(project, cover, PUBLISH_ARTIFACT_MAX_BYTES, multiplayer, "local");
  }

  /**
   * 游戏将发布，而不需要大小限制。为多人设置的游戏会保留其构建名称：导出者没有 OhMyGame 游戏来注册房间，所以无论谁主机都以自己的服务指向了运算表。
   */
  async build(project: ProjectState): Promise<GameArchive> {
    assertBuildable(project);
    return this.#create(project, undefined, undefined, undefined, "export");
  }

  /** 与 `build` 相同的构建，如 `destination` 中的文件，一个空目录。 */
  async buildFolder(project: ProjectState, destination: string): Promise<void> {
    assertBuildable(project);
    const prepared = await this.#prepare(project, undefined, undefined, undefined, "export");
    try {
      const source = await prepared.folder();
      for (const file of await filesIn(source)) {
        const target = path.join(destination, ...file.split("/"));
        await mkdir(path.dirname(target), { recursive: true });
        await cp(path.join(source, ...file.split("/")), target);
      }
    } finally {
      await prepared.dispose();
    }
  }

  async #create(project: ProjectState, cover?: Buffer, maxBytes?: number, multiplayer?: MultiplayerManifestConfig, purpose: BuildPurpose = "publish"): Promise<GameArchive> {
    const prepared = await this.#prepare(project, cover, maxBytes, multiplayer, purpose);
    const archive = await prepared.package().catch(async (cause) => {
      await prepared.dispose();
      throw cause;
    });
    try {
      await prepared.dispose();
    } catch (cause) {
      await archive.dispose();
      throw cause;
    }
    return archive;
  }

  async #prepare(project: ProjectState, cover?: Buffer, maxBytes?: number, multiplayer?: MultiplayerManifestConfig, purpose: BuildPurpose = "publish"): Promise<PreparedArtifact & { folder(): Promise<string> }> {
    const localTesting = purpose === "local";
    const temporaries: string[] = [];
    // 出版物是优化的；游戏制作时会保留导出。
    const media = maxBytes !== undefined
      ? new PublishMediaOptimizer()
      : undefined;
    const dispose = async () => {
      await Promise.all(temporaries.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
      await media?.close();
    };
    try {
      const workspacePath = isWebRuntimeProjectType(project.type)
        ? await publishStartupDirectory(project)
        : project.workspacePath;
      const declared = (await readOptionalManifest(workspacePath, "multiplayer.json")).multiplayer;
      const source = await prepareSource(workspacePath, (child) => this.#running.set(project.id, child), project);
      const updates: Record<string, unknown> = {};
      // OhMyGame 中为多人设置的游戏宣布了本地部署；一旦游戏拥有了 ID，出版则会以 OhMyGame 的游戏服务注册同一房间。
      const register: MultiplayerManifestConfig | undefined = purpose === "publish" && !multiplayer ? await localDeployment(source, declared) : undefined;
      if (register && !this.#gameServiceUrl)
        throw new PublishError("Publishing a multiplayer game needs OhMyGame's game service. Set OHMYGAME_GAME_SERVICE_URL.");
      // 导出时可能给本地服务取名；仍然检查它是否与游戏声明相符。
      const configured = register ? undefined : await readMultiplayerConfig(source, multiplayer, declared, purpose !== "publish");
      if (configured && purpose !== "export") {
        await checkMultiplayerDeployment(configured, localTesting, this.#gameServiceUrl);
        if (multiplayer) updates.multiplayer = configured;
      }
      // 加载 SDK 的游戏有运算表；登录和云保存会随出版而来，从不本地建设。
      const sdk = !localTesting && await hasManifest(source);
      if (sdk && this.#account) updates.account = this.#account;
      const built = source;
      // 出版的目录：建置，与明录条目出版的写作。
      const folder = async (gameId?: string, publication: { accessToken?: string } = {}) => {
        const manifestUpdates = { ...updates };
        if (register) {
          if (!gameId || !publication.accessToken) throw new PublishError("Publishing a multiplayer game needs its OhMyGame game and the publisher's sign-in.");
          manifestUpdates.multiplayer = await registerDeployment(this.#gameServiceUrl!, gameId, publication.accessToken, register);
        }
        if (sdk && this.#gameServiceUrl && gameId) manifestUpdates.cloud = { serverUrl: this.#gameServiceUrl, gameId } satisfies CloudConfig;
        // 本地服务测试的登录和内存保存永不飞船：已发布的游戏获得 OhMyGame 的服务高于，或无。
        const manifest = sdk ? await readOptionalManifest(built) : {};
        const local = (["account", "cloud"] as const).filter((key) => !(key in manifestUpdates) && pointsAtThisComputer(manifest[key]));
        let packaged = built;
        if (Object.keys(manifestUpdates).length || local.length) {
          packaged = await mkdtemp(path.join(tmpdir(), "ohmygame-publish-build-"));
          temporaries.push(packaged);
          await cp(built, packaged, { recursive: true });
          const published: Record<string, unknown> = { ...(await readOptionalManifest(built)), ...manifestUpdates };
          for (const key of local) delete published[key];
          await writeFile(path.join(packaged, "manifest.json"), `${JSON.stringify(published, null, 2)}\n`);
        }
        return packaged;
      };
      return {
        package: async (gameId?: string, publication?: { accessToken?: string }) =>
          createGameArchive(await folder(gameId, publication), this.#dataDirectory, cover, maxBytes, media),
        folder: () => folder(),
        dispose,
      };
    } catch (cause) {
      await dispose();
      throw cause;
    } finally {
      this.#running.delete(project.id);
    }
  }

  async close(): Promise<void> {
    await Promise.all([...this.#running.values()].map(terminate));
    this.#running.clear();
  }
}

/** 无论是清单的账户还是云条都称它为这个计算机上的服务。 */
function pointsAtThisComputer(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const address = value.issuer ?? value.serverUrl;
  if (typeof address !== "string") return false;
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(address).hostname);
  } catch {
    return false;
  }
}

async function hasManifest(source: string): Promise<boolean> {
  return access(path.join(source, "manifest.json")).then(() => true, () => false);
}

async function readOptionalManifest(source: string, filename = "manifest.json"): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(path.join(source, filename), "utf8"));
    if (!isRecord(value)) throw new Error();
    return value;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new PublishError(`${filename} must contain a JSON object.`);
  }
}

async function readMultiplayerConfig(source: string, requested?: MultiplayerManifestConfig, declared?: unknown, localTesting = false): Promise<MultiplayerManifestConfig | undefined> {
  const manifest = await readOptionalManifest(source);
  if (declared !== undefined && manifest.multiplayer === undefined)
    throw new PublishError("The build dropped the multiplayer manifest. Copy public/manifest.json into the published output.");
  const value = requested ?? manifest.multiplayer;
  if (value === undefined) return undefined;
  const options = { allowLocalhost: localTesting };
  if (!isMultiplayerManifestConfig(value, options)) throw new PublishError("The multiplayer configuration is invalid. Public publishing requires an HTTPS Colyseus backend; loopback URLs are only for local testing.");
  for (const other of [declared, manifest.multiplayer]) {
    if (other !== undefined && (!isMultiplayerManifestConfig(other, options) || !sameMultiplayerConfig(value, other)))
      throw new PublishError("The source, build and requested multiplayer deployments do not match.");
  }
  return value;
}

/**
 * OhMyGame 中设置的游戏本地部署宣告，当其构建时，其包含的游戏内容相同：什么发布会变成 OhMyGame 游戏服务的部署。
 */
async function localDeployment(source: string, declared: unknown): Promise<MultiplayerManifestConfig | undefined> {
  const built = (await readOptionalManifest(source)).multiplayer;
  if (declared !== undefined && built === undefined)
    throw new PublishError("The build dropped the multiplayer manifest. Copy public/manifest.json into the published output.");
  if (!isMultiplayerManifestConfig(built, { allowLocalhost: true }) || !pointsAtThisComputer({ serverUrl: built.serverUrl })) return undefined;
  if (declared !== undefined && (!isMultiplayerManifestConfig(declared, { allowLocalhost: true }) || !sameMultiplayerConfig(built, declared)))
    throw new PublishError("The source and build multiplayer deployments do not match. Run multiplayer_setup again, then rebuild.");
  return built;
}

/**
 * 以 OhMyGame 的游戏服务注册游戏房间，作为游戏的发布者，并返回已公布的列表名称的部署。同样的设置再次找到相同的部署。
 */
async function registerDeployment(serverUrl: string, gameId: string, accessToken: string, local: MultiplayerManifestConfig): Promise<MultiplayerManifestConfig> {
  const { mode, adapterId, maxClients, roomPolicy, reconnectSeconds, tickMs } = local;
  let response: Response;
  try {
    response = await fetch(new URL(`/v1/games/${encodeURIComponent(gameId)}/deployments`, serverUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ mode, adapterId, maxClients, roomPolicy, reconnectSeconds, ...(tickMs === undefined ? {} : { tickMs }) }),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (cause) {
    throw new PublishError(`OhMyGame's game service could not be reached to register the game's rooms: ${cause instanceof Error ? cause.message : String(cause)}`, 502);
  }
  const value: unknown = await response.json().catch(() => undefined);
  if (!response.ok)
    throw new PublishError(`OhMyGame's game service refused the game's rooms: ${isRecord(value) && typeof value.error === "string" ? value.error : `HTTP ${response.status}`}`, 502);
  if (!isMultiplayerManifestConfig(value) || value.gameId !== gameId || value.serverUrl.replace(/\/$/, "") !== serverUrl.replace(/\/$/, "") ||
      value.adapterId !== adapterId || value.mode !== mode || value.maxClients !== maxClients || value.roomPolicy !== roomPolicy || value.tickMs !== tickMs)
    throw new PublishError("OhMyGame's game service answered with a different deployment.", 502);
  return value;
}

/** 已公布的部署必须在可信任的游戏服务上存在。 */
async function checkMultiplayerDeployment(config: MultiplayerManifestConfig, localTesting = false, gameServiceUrl?: string): Promise<void> {
  const trustedServerUrl = gameServiceUrl?.replace(/\/$/, "");
  const local = localTesting && config.serverUrl.startsWith("http:") && isMultiplayerManifestConfig(config, { allowLocalhost: true });
  if (!local && (!trustedServerUrl || config.serverUrl.replace(/\/$/, "") !== trustedServerUrl)) {
    throw new PublishError("Multiplayer publishing requires a configured game service URL.");
  }
  try {
    const url = new URL(`/v1/games/${encodeURIComponent(config.gameId)}/deployments/${encodeURIComponent(config.deploymentId)}`, config.serverUrl);
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5_000) });
    const value: unknown = response.ok ? await response.json() : undefined;
    if (!isMultiplayerManifestConfig(value, { allowLocalhost: local }) || !sameMultiplayerConfig(config, value)) throw new Error("The registered deployment does not match.");
  } catch (cause) {
    throw new PublishError(`Multiplayer deployment check failed: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/** 只有作为网页播放的游戏才有网页构建。 */
export function assertBuildable(project: ProjectState): void {
  if (project.pluginType?.preview === "native" || !isWebRuntimeProjectType(project.type))
    throw new PublishError("Build requires a Web Game or General Game project");
}

async function publishStartupDirectory(project: ProjectState): Promise<string> {
  try {
    return (await resolveStartupDirectory(project.workspacePath, project.startupDirectory ?? ".")).absolutePath;
  } catch (cause) {
    throw new PublishError(cause instanceof Error ? cause.message : String(cause));
  }
}

export async function createPluginArchive(source: string, maxBytes = 25 * 1024 * 1024, preserveExecutable = false): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of zipChunks(source, { plugin: true, maxBytes, preserveExecutable })) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function prepareSource(workspacePath: string, track: (child: ChildProcess) => void, project: ProjectState): Promise<string> {
  const packageJson = await readPackageJson(workspacePath);
  if (packageJson) {
    const build = packageJson.scripts?.build;
    if (typeof build !== "string" || !build.trim()) {
      throw new PublishError("Projects with package.json need a non-empty scripts.build command before publishing");
    }
    const dependencyDirectory = await previewDependencyDirectory(await realpath(project.workspacePath), workspacePath);
    const { manager: packageManager } = await resolvePackageManager(dependencyDirectory, project.packageManager);
    if (dependencyDirectory !== workspacePath || hasDependencies(packageJson)) {
      await ensureProjectDependencies(dependencyDirectory, packageManager,
        (command, args) => run(command, args, dependencyDirectory, track));
    }
    await run(packageManagerCommand(packageManager), packageManagerRunArguments(packageManager, "build"), workspacePath, track);
    const output = await findBuildOutput(workspacePath);
    if (!output) throw new PublishError("Build completed but did not produce a static index.html in dist, build, or out");
    return output;
  }
  if (await exists(path.join(workspacePath, "index.html"))) return workspacePath;
  throw new PublishError("Project has no build script or static index.html yet");
}

async function gameArchiveCache(dataDirectory: string, create: boolean): Promise<string> {
  let directory = dataDirectory;
  for (const name of ["cache", "game-archives"]) {
    directory = path.join(directory, name);
    if (create) await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(directory)).isDirectory()) throw new Error(`Invalid game archive cache directory: ${directory}`);
  }
  return directory;
}

/** 在获取配置文件锁后运行一次，并在接受请求前运行一次。 */
export async function clearStaleGameArchives(dataDirectory: string): Promise<void> {
  const cache = await gameArchiveCache(dataDirectory, false).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return undefined;
    throw cause;
  });
  if (!cache) return;
  const owned = /^ohmygame-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.zip$/;
  const entries = await readdir(cache, { withFileTypes: true });
  await Promise.all(entries.filter((entry) => entry.isFile() && owned.test(entry.name))
    .map((entry) => rm(path.join(cache, entry.name), { force: true })));
}

async function createGameArchive(source: string, dataDirectory?: string, cover?: Buffer, maxBytes?: number, media?: PublishMediaOptimizer): Promise<GameArchive> {
  const directory = dataDirectory ? await gameArchiveCache(dataDirectory, true) : tmpdir();
  const file = path.join(directory, `ohmygame-${randomUUID()}.zip`);
  const output = await open(file, "wx", 0o600);
  const dispose = () => rm(file, { force: true });
  const hash = createHash("sha256");
  let byteLength = 0;
  try {
    await pipeline(
      async function* () {
        for await (const chunk of zipChunks(source, { cover, maxBytes, media })) {
          byteLength += chunk.length;
          hash.update(chunk);
          yield chunk;
        }
      },
      output.createWriteStream(),
    );
    return { file, byteLength, sha256: hash.digest("hex"), dispose };
  } catch (cause) {
    await dispose();
    throw cause;
  }
}

interface ZipOptions {
  cover?: Buffer;
  maxBytes?: number;
  media?: PublishMediaOptimizer;
  plugin?: boolean;
  preserveExecutable?: boolean;
}

async function* zipChunks(source: string, { cover, maxBytes, media, plugin = false, preserveExecutable }: ZipOptions): AsyncGenerator<Buffer> {
  const files = await filesIn(source, "", plugin);
  if (cover !== undefined && files.includes(PUBLISH_GAME_COVER_PATH))
    throw new PublishError(`Publish output uses reserved path: ${PUBLISH_GAME_COVER_PATH}`);

  const entries = [];
  for (const name of files) {
    const original = path.join(source, ...name.split("/"));
    const filename = media ? await media.optimize(original) : original;
    const info = await fs.promises.stat(filename);
    if (!info.isFile()) throw new PublishError(`Not a file: ${name}`);
    const mode = plugin ? (preserveExecutable && (info.mode & 0o111) ? 0o100755 : 0o100644) : info.mode;
    entries.push({ name, filename, mode, size: info.size });
  }

  const zip = new ZipFile();
  const output = zip.outputStream as Readable;
  zip.on("error", (error: Error) => output.destroy(error));
  const timestamp = { mtime: new Date(1980, 0, 2), forceDosTimestamp: true };
  let input: ReadStream | undefined;
  try {
    for (const { name, filename, mode, size } of entries) {
      // 插件条目使用 STORE，所以它们的校验和独立于运行时的zlib。
      zip.addReadStreamLazy(name, { ...timestamp, mode, size, compress: !plugin && compressArchiveFile(name) }, (open) => {
        if (output.destroyed) return;
        input = fs.createReadStream(filename);
        input.once("error", (error) => output.destroy(error));
        open(null, input);
      });
    }
    if (cover !== undefined) zip.addBuffer(cover, PUBLISH_GAME_COVER_PATH, { ...timestamp, compress: false });
    zip.end();
    let bytes = 0;
    for await (const chunk of output) {
      bytes += chunk.length;
      if (maxBytes !== undefined && bytes > maxBytes)
        throw new PublishError(`Publish artifact exceeds ${maxBytes / (1024 * 1024)} MB`, 413);
      yield chunk;
    }
  } finally {
    output.destroy();
    input?.destroy();
  }
}

const PUBLISH_CONTENTS_LISTED = 8;

/**
 * 什么样的出版会包装，而不构建：静态游戏会公布的文件，或者游戏中最后一个有构建脚本的作品。大小在包装前和出版的无损失媒体优化前。
 */
export async function publishContents(project: ProjectState): Promise<PublishContents> {
  assertBuildable(project);
  const pending: PublishContents = { source: "pending", bytes: 0, files: 0, folders: [], largest: [] };
  let root: string;
  let files: string[];
  let source: PublishContents["source"] = "files";
  try {
    root = await publishStartupDirectory(project);
    if (await readPackageJson(root)) {
      const output = await findBuildOutput(root);
      if (!output) return pending;
      root = output;
      source = "build";
    } else if (!await exists(path.join(root, "index.html"))) return pending;
    files = await filesIn(root);
  } catch (cause) {
    // 出版界说游戏有什么问题；在此之前，其内容还不得而知。
    if (cause instanceof PublishError || (cause as NodeJS.ErrnoException).code === "ENOENT") return pending;
    throw cause;
  }
  const sized: PublishContentsEntry[] = [];
  for (const file of files) {
    const stats = await stat(path.join(root, ...file.split("/"))).catch(() => undefined);
    if (stats?.isFile()) sized.push({ path: file, bytes: stats.size });
  }
  const folders = new Map<string, number>();
  for (const file of sized) {
    const top = file.path.includes("/") ? `${file.path.slice(0, file.path.indexOf("/"))}/` : file.path;
    folders.set(top, (folders.get(top) ?? 0) + file.bytes);
  }
  const largestFirst = (a: PublishContentsEntry, b: PublishContentsEntry) => b.bytes - a.bytes || a.path.localeCompare(b.path);
  return {
    source,
    bytes: sized.reduce((total, file) => total + file.bytes, 0),
    files: sized.length,
    folders: [...folders].map(([folder, bytes]) => ({ path: folder, bytes })).sort(largestFirst).slice(0, PUBLISH_CONTENTS_LISTED),
    largest: [...sized].sort(largestFirst).slice(0, PUBLISH_CONTENTS_LISTED),
  };
}

async function filesIn(root: string, relative = "", plugin = false): Promise<string[]> {
  const files: string[] = [];
  const directory = path.join(root, relative);
  const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  const projectRoot = !plugin && !relative && entries.some((entry) => entry.isFile() && entry.name === PROJECT_FILE_NAME);
  for (const entry of entries) {
    if (ignored(entry.name, relative, plugin) || entry.isSymbolicLink()) continue;
    const child = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await filesIn(root, child, plugin));
    else if (entry.isFile()) files.push(child);
  }
  // 游戏服务于项目根部，将设计部保存的画布/目录中，而不是游戏自己的文件排除在外。
  return projectRoot ? files.filter((file) => !isDesignCanvasFile(file.split("/"))) : files;
}

async function readPackageJson(workspacePath: string): Promise<PackageJson | undefined> {
  try {
    return JSON.parse(await readFile(path.join(workspacePath, "package.json"), "utf8")) as PackageJson;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new PublishError("package.json is not valid JSON");
  }
}

function hasDependencies(packageJson: PackageJson): boolean {
  return Object.keys(packageJson.dependencies ?? {}).length > 0 || Object.keys(packageJson.devDependencies ?? {}).length > 0;
}

async function findBuildOutput(workspacePath: string): Promise<string | undefined> {
  for (const directory of ["dist", "build", "out"]) {
    const candidate = path.join(workspacePath, directory);
    if (await exists(path.join(candidate, "index.html"))) return candidate;
  }
  return undefined;
}

async function run(command: string, args: string[], cwd: string, track: (child: ChildProcess) => void): Promise<void> {
  const child = spawn(command, args, {
    cwd,
    env: { ...projectProcessEnvironment(), BROWSER: "none" },
    stdio: ["ignore", "ignore", "pipe"],
    detached: process.platform !== "win32",
    shell: process.platform === "win32",
    windowsHide: true,
  });
  track(child);
  let stderr = "";
  child.stderr?.on("data", (chunk) => { stderr = `${stderr}${String(chunk)}`.slice(-4_000); });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => code === 0
      ? resolve()
      : reject(new PublishError(stderr.trim() || `${command} exited with ${code}`)));
  });
}

function ignored(name: string, relative: string, plugin: boolean): boolean {
  if (name === "node_modules" || name === ".git" || name === ".data" || (!plugin && name === "AGENTS.md")) return true;
  // 每个项目都命名其类型： OhMyGame 的文档，而不是游戏的。
  if (!plugin && !relative && name === PROJECT_FILE_NAME) return true;
  if (!name.startsWith(".")) return false;
  return !(plugin && !relative && name === ".ohmygame-plugin");
}

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function terminate(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    });
    await new Promise<void>((resolve, reject) => {
      killer.once("error", reject);
      killer.once("exit", () => resolve());
    });
    return;
  }
  try {
    if (child.pid) process.kill(-child.pid, "SIGTERM");
    else child.kill("SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}
