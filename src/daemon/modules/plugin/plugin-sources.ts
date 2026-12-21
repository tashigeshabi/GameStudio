import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isOfficialRepository, PLUGIN_ARCHIVE_MAX_BYTES, PLUGIN_NPM_REGISTRIES, releaseJoins, type PluginNpmRegistry, type PluginOrigin, type PluginAddSource, type PluginAddPreview, type PluginSourceUpdate, isNewerPluginVersion, isPluginVersion, npmPackagePluginIds } from "../../../shared/plugins/plugins.js";
import { PluginPackError, restoreTemplateGitignores, stagePublished, unpackPlugin } from "./plugin-pack.js";
import { isAppWidePlugin, OHMYGAME_PUBLISHER, pluginApiIssue } from "../../../shared/plugins/plugin-manifest.js";
import { indexPluginPackage, localizePluginString, pluginAdds, type PluginIndexEntry } from "./plugin-index.js";
import { assertAddablePlugin, type PluginServices } from "./plugin-services.js";
import { PluginMarketError, type MarketRelease, type PluginMarket } from "./plugin-market.js";
import { downloadRelease, PluginReleaseError, unpackRelease } from "./plugin-releases.js";
import { capabilityGrants, missingGrants, updatesWithoutAsking } from "../project/project-plugins.js";

// 添加插件对话框的源头：市场， GitHub 和此计算机。
// 每个都给出一个临时目录中的软件包，该软件包被读取并检查，但永远不运行：安装脚本不适用。
// 审查和添加是两个请求，和添加的获取再次，所以它需要摘要被审查的人拒绝一个不是那一个包。
//
// 批准和设置属于插件的ID，所以一个包只有在来自同一地方时才能加入一个已安装的插件，从其它任何地方，个人先解装，这样就可以清除它们。

export class PluginSourceError extends Error {
  readonly statusCode = 400;
  constructor(
    message: string,
    /**
     * 插件和这个版本的app不匹配，其中哪一个必须更改；或者包是 OhMyGame 的自有，来自市场或开发中的目录。
     */
    readonly code?: "needs-app-update" | "needs-plugin-update" | "official-publisher",
  ) {
    super(message);
  }
}

/** GitHub 有关寄存器的答案是小的。 */
const METADATA_MAX_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
/**
 * 从 GitHub 分支或标签中添加的插件被检查新承诺的频率是多少： GitHub 回答 60 个小时从一个地址中请求，而加插件需要其中一部分。
 */
const GITHUB_CHECK_MS = 6 * 60 * 60_000;

export interface PluginSourceNetwork {
  /** 获取元数据。 */
  fetch: typeof fetch;
  /** 将一个从 HTTPS 上下载到新文件的软件包。 */
  download: (url: string, file: string, maxBytes: number, signal?: AbortSignal) => Promise<void>;
}

interface FetchedPackage {
  /** 目录持有软件包； `removeAfter` 读完后即去。 */
  root: string;
  source?: PluginAddSource;
  origin?: PluginOrigin;
  /** 拒绝一个不是来源说的包。 */
  check?: (entry: PluginIndexEntry) => void;
  removeAfter?: string;
}

/**
 * 被删除的版本无法读取。静态更新在可以读取之前停止，没有任何东西可以替换；删除插件将进行。
 */
export class DeclinedUnreadableError extends Error {}

/** `declined-updates.json` 的形状。 */
const DECLINED_VERSION = 1;

export class PluginSources {
  #origins: Promise<Record<string, PluginOrigin>> | undefined;
  /** 检查一个软件包可能加入，记录其来源并安装它，作为第一步发生。 */
  #adding: Promise<unknown> = Promise.resolve();
  /** 更改被删除的版本，一次一个。 */
  #declinedWrites: Promise<unknown> = Promise.resolve();
  /** `repository@ref` 上一个请求时，每个 GitHub 分支或标记都承诺。 */
  readonly #gitHubChecks = new Map<string, { at: number; commit: string }>();

  constructor(
    private readonly services: PluginServices,
    private readonly originsPath: string,
    private readonly network: PluginSourceNetwork = { fetch: (...request) => fetch(...request), download: downloadRelease },
    private readonly market?: Pick<PluginMarket, "release"> & Partial<Pick<PluginMarket, "vouchedRelease" | "listing">>,
  ) {}

  /** `locale`，该应用的语言，也决定了市场插件从哪一个开始下载。 */
  inspect(source: PluginAddSource, locale: string | undefined): Promise<PluginAddPreview> {
    return this.#reading(() => this.#fetch(source, locale), (fetched, entry) => this.#preview(fetched, entry, locale));
  }

  install(source: PluginAddSource, digest: string, locale?: string): Promise<PluginIndexEntry> {
    return this.#reading(() => this.#fetch(source, locale), (fetched, entry) => this.#install(fetched, entry, digest));
  }

  inspectFile(file: Buffer, locale: string | undefined): Promise<PluginAddPreview> {
    return this.#reading(() => this.#unpackUpload(file), (fetched, entry) => this.#preview(fetched, entry, locale));
  }

  installFile(file: Buffer, digest: string): Promise<PluginIndexEntry> {
    return this.#reading(() => this.#unpackUpload(file), (fetched, entry) => this.#install(fetched, entry, digest));
  }

  /**
   * 寻找每个插件最新版本的源头，用于更新的套件：市场指数用于发布（或 OhMyGame 自 npm）， GitHub 用于分支或标记，最多每隔几个小时。
   * 现在无法检查的，或者市场被封锁或转机掉掉的，被忽略；一个来自 npm 或者这个计算机只能再次添加。
   */
  async updates(): Promise<PluginSourceUpdate[]> {
    await this.services.ready();
    const newest = [...new Set(this.services.index.entries().map((entry) => entry.id))].map((id) => this.services.index.get(id)!);
    const listing = await this.market?.listing?.(undefined).catch(() => undefined);
    const found = await Promise.all(newest.map(async (entry): Promise<PluginSourceUpdate | undefined> => {
      const origin = await this.origin(entry.id, entry.version);
      try {
        if ((origin?.type === "github" && origin.release !== undefined) || origin?.type === "npm") {
          const listed = listing?.plugins.find((plugin) => plugin.id === entry.id);
          const repository = listed?.repository?.replace(/^https:\/\/github\.com\//, "");
          if (!listed || !repository || !releaseJoins(origin, repository) || !isNewerPluginVersion(listed.version, entry.version) || this.services.index.get(entry.id, listed.version)) return undefined;
          // 新的版本不会运行在这个应用上：它会因为需要更新的 OhMyGame 而被拒绝。
          if (listed.needsApp === listed.version) return undefined;
          // 市场被封锁或被拒的版本只有在添加时才会被拒绝。
          if (!(await this.market!.release(entry.id, listed.version))) return undefined;
          return { id: entry.id, version: listed.version, source: { type: "market", id: entry.id, version: listed.version } };
        }
        if (origin?.type === "github") {
          const key = `${origin.repository.toLowerCase()}@${origin.ref ?? ""}`;
          let checked = this.#gitHubChecks.get(key);
          if (!checked || Date.now() - checked.at >= GITHUB_CHECK_MS) {
            checked = { at: Date.now(), commit: await this.#resolveCommit(origin.repository, origin.ref) };
            this.#gitHubChecks.set(key, checked);
          }
          const commit = checked.commit;
          const url = `https://github.com/${origin.repository}${origin.ref ? `/tree/${origin.ref}` : ""}`;
          return commit !== origin.commit ? { id: entry.id, commit, source: { type: "github", url, commit } } : undefined;
        }
      } catch {
        // 离线，或 GitHub 限制请求：下次检查再次尝试。
      }
      return undefined;
    }));
    return found.filter((update) => update !== undefined);
  }

  /**
   * 安装发现不需要个人更新的 `updates`：由市场，在新读的市场指数上签名，不在被删除的版本上或以下，并且按 `#quietUpdate` 的决定安静。
   * 其余的人等着这个人，以及现在无法找到的人。
   * 返回它安装的内容； `onError` 听到为什么一个合格失败。
   */
  async updateQuietly(updates: readonly PluginSourceUpdate[], onError?: (id: string, cause: unknown) => void): Promise<PluginIndexEntry[]> {
    const installed: PluginIndexEntry[] = [];
    for (const update of updates) {
      const source = update.source;
      if (source.type !== "market") continue;
      try {
        // 市场只签了个版本，上面有一份索引，所以它被封锁了，因为没有被带走。
        const vouched = await this.market?.vouchedRelease?.(source.id, source.version);
        if (!vouched || await this.#wentBackFrom(declinedKeys(source.id, vouched.origin), source.version)) continue;
        const entry = await this.#reading(() => this.#fetchMarket(source, vouched), (fetched, entry) => {
          const origin = fetched.origin;
          if (origin?.type !== "github" || entry.id !== update.id || entry.version !== update.version) return Promise.resolve(undefined);
          const run = this.#adding.then(() => this.#updateQuietly(fetched.root, entry, origin, async () => {}));
          this.#adding = run.catch(() => undefined);
          return run;
        });
        if (entry) installed.push(entry);
      } catch (cause) {
        // 脱机，被封，或包更改：人物更新，或下一个开始，再次尝试。
        onError?.(update.id, cause);
      }
    }
    return installed;
  }

  /**
   * 记录显示，此人从市场中移除了一个插件的版本，或者从 npm 带来的一个应用，所以没有更新它，或者一个更老的，自己带回来的。
   * 它由 `declinedKeys` 保存，从该源头添加一个版本再次忘记了它所在或下面的是什么。
   * 只有这些更新本身，所以其他人不需要保留。
   */
  async decline(id: string, version: string): Promise<void> {
    const [key] = declinedKeys(id, await this.origin(id, version));
    if (!key) return;
    await this.#changeDeclined((declined) => {
      declined[key] = [...new Set([...(declined[key] ?? []), version])].sort();
    });
  }

  /**
   * 无论是从这个版本返回，还是从 `keys` 的任何一个版本中返回，还是更新到一个新的版本。一个无法读取的文件什么也不说，所以它扔出，没有更新发生。
   */
  async #wentBackFrom(keys: readonly string[], version: string): Promise<boolean> {
    const declined = await this.#loadDeclined();
    return keys.some((key) => (declined[key] ?? []).some((removed) => !isNewerPluginVersion(version, removed)));
  }

  /** 被删除的版本，由 `declinedKeys`。缺少是无的；无法读取的抛掷，所以没有东西可以替换它。 */
  async #loadDeclined(): Promise<Record<string, string[]>> {
    let text: string;
    try {
      text = await readFile(this.#declinedFile, "utf8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new DeclinedUnreadableError(`${this.#declinedFile} can't be read: ${(cause as Error).message}`);
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new DeclinedUnreadableError(`${this.#declinedFile} isn't valid JSON`);
    }
    const plugins = value && typeof value === "object" && !Array.isArray(value) && (value as { version?: unknown }).version === DECLINED_VERSION
      ? (value as { plugins?: unknown }).plugins : undefined;
    if (!plugins || typeof plugins !== "object" || Array.isArray(plugins))
      throw new DeclinedUnreadableError(`${this.#declinedFile} isn't a version-${DECLINED_VERSION} file this app can read`);
    return Object.fromEntries(Object.entries(plugins).flatMap(([id, versions]) =>
      Array.isArray(versions) ? [[id, versions.filter((item): item is string => typeof item === "string" && isPluginVersion(item))]] : []));
  }

  /** 一次更改一个已删除的版本。 */
  #changeDeclined(change: (declined: Record<string, string[]>) => void): Promise<void> {
    const run = this.#declinedWrites.then(async () => {
      const declined = await this.#loadDeclined();
      change(declined);
      await mkdir(path.dirname(this.#declinedFile), { recursive: true });
      const temporary = `${this.#declinedFile}.${randomUUID()}.tmp`;
      await writeFile(temporary, `${JSON.stringify({ version: DECLINED_VERSION, plugins: declined }, null, 2)}\n`);
      await rename(temporary, this.#declinedFile);
    });
    this.#declinedWrites = run.catch(() => undefined);
    return run;
  }

  /** 被除名者除原生地外，还保留着其他版本。 */
  get #declinedFile(): string {
    return path.join(path.dirname(this.originsPath), "declined-updates.json");
  }

  /**
   * 宿主定离线种子。
   * 与添加不同，它永远不会改变开关或赠款。
   * 一旦管理好的复制品存在，它就属于了人，所以种子离开它，除非 `mayUpdate` (应用种子而人尚未移除），而被绑定的版本是静态更新（`#quietUpdate`）。
   * 当 undefined 安装无任何设备时返回它。
   * 它来自 OhMyGame 的 npm 范围，或现在，来自其签名的 GitHub 发布。
   */
  installPreinstalled(root: string, origin: Extract<PluginOrigin, { type: "npm" | "github" }>, before: () => Promise<void>, { mayUpdate = false }: { mayUpdate?: boolean } = {}): Promise<PluginIndexEntry | undefined> {
    const run = this.#adding.then(async () => {
      await this.services.ready();
      const entry = await validPackage(root);
      if (origin.type === "npm" ? origin.registry !== "npmjs" || !origin.package.startsWith("@ohmygame/") || !npmPackagePluginIds(origin.package)?.includes(entry.id) || origin.version !== entry.version
        : origin.release === undefined || !isOfficialRepository(origin.repository) || !entry.id.startsWith(`${OHMYGAME_PUBLISHER}/`))
        throw new PluginSourceError(`Invalid preinstalled ${origin.type} identity`);
      // 已安装的管理版本现在属于 person/updater。即使缺少种子版本，也不得导致降级或替换。
      const hasManaged = () => this.services.index.versions(entry.id).some((item) => this.#managed(item));
      if (hasManaged()) return mayUpdate ? this.#updateQuietly(root, entry, origin, before) : undefined;
      const bundled = this.services.index.versions(entry.id);
      if (bundled.length && !bundled.some((installed) => installed.version === entry.version))
        throw new PluginSourceError("Bundled relocation must keep its installed version; review a version update separately");
      const origins = Object.entries(await this.#loadOrigins()).filter(([key]) => key.startsWith(`${entry.id}@`));
      if (origins.some(([, previous]) => !isSameSource(previous, origin)))
        throw new PluginSourceError("Preinstallation cannot reuse data from another plugin source");
      const previousOrigin = await this.origin(entry.id, entry.version);
      let recorded = false;
      try {
        return await this.services.installManaged(root, { consent: false, before: async () => {
          // 等待包锁时，另一个安装器可能已经完成。
          if (hasManaged()) throw new PluginSourceError("Plugin was installed while preinstallation was waiting");
          await before();
          await this.#recordOrigin(`${entry.id}@${entry.version}`, origin);
          recorded = true;
        } });
      } catch (cause) {
        // copying/indexing 失败时，同一版本捆绑的条目依然存在。不要让它声称拥有 npm。但是，承诺的软件包如果后来通知失败，必须保留其新的来源。
        if (recorded && !hasManaged()) await this.#recordOrigin(`${entry.id}@${entry.version}`, previousOrigin);
        throw cause;
      }
    });
    this.#adding = run.catch(() => undefined);
    return run;
  }

  /** 版本是否在管理商店中，而不是捆绑或开发中。 */
  #managed(item: PluginIndexEntry): boolean {
    const relative = path.relative(this.services.packagesDirectory, item.root);
    return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
  }

  /**
   * 由应用软件支撑的版本或市场上最新版本，是否可以取代作为个人自身更新而安装的版本，而不问：它比每个安装的版本都新，所有版本都来自这个相同的来源进入管理商店，这个应用运行它，它没有自己运行代码，要求什么新（`updatesWithoutAsking`）。
   * 其他的都等着他。
   */
  async #quietUpdate(entry: PluginIndexEntry, origin: PluginOrigin): Promise<boolean> {
    if (pluginApiIssue(entry.manifest)) return false;
    const installed = this.services.index.versions(entry.id);
    if (!installed.length || installed.some((item) => !isNewerPluginVersion(entry.version, item.version) || !this.#managed(item))) return false;
    // 仅读取真实的更新，所以损坏的文件不会给每次启动种子带来麻烦。
    if (await this.#wentBackFrom(declinedKeys(entry.id, origin), entry.version)) return false;
    const origins = await this.#loadOrigins();
    if (installed.some((item) => !isSameSource(origins[`${item.id}@${item.version}`], origin))) return false;
    return updatesWithoutAsking(entry.manifest, this.services.grants.plugin(entry.id)?.allowed ?? [], this.services.index.get(entry.id)?.manifest);
  }

  async #updateQuietly(root: string, entry: PluginIndexEntry, origin: PluginOrigin, before: () => Promise<void>): Promise<PluginIndexEntry | undefined> {
    if (!(await this.#quietUpdate(entry, origin))) return undefined;
    const key = `${entry.id}@${entry.version}`;
    const previousOrigin = await this.origin(entry.id, entry.version);
    let recorded = false;
    try {
      return await this.services.installManaged(root, { consent: false, before: async () => {
        // 这个人可能在此等待包锁时更改了插件。
        if (!(await this.#quietUpdate(entry, origin))) throw new PluginSourceError("The plugin changed while its update was waiting");
        await before();
        await this.#recordOrigin(key, origin);
        recorded = true;
      } });
    } catch (cause) {
      if (recorded && !this.services.index.get(entry.id, entry.version)) await this.#recordOrigin(key, previousOrigin);
      throw cause;
    }
  }

  /** 所添加的包来自何处；当地人没有来源。 */
  async origin(id: string, version: string): Promise<PluginOrigin | undefined> {
    return (await this.#loadOrigins())[`${id}@${version}`];
  }

  async #reading<T>(fetchPackage: () => Promise<FetchedPackage>, use: (fetched: FetchedPackage, entry: PluginIndexEntry) => Promise<T>): Promise<T> {
    await this.services.ready();
    const fetched = await fetchPackage();
    try {
      const entry = await validPackage(fetched.root);
      try {
        assertAddablePlugin(entry.id, fetched.origin);
      } catch (cause) {
        throw new PluginSourceError((cause as Error).message, entry.id.startsWith(`${OHMYGAME_PUBLISHER}/`) ? "official-publisher" : undefined);
      }
      fetched.check?.(entry);
      return await use(fetched, entry);
    } finally {
      if (fetched.removeAfter) await rm(fetched.removeAfter, { recursive: true, force: true });
    }
  }

  async #preview(fetched: FetchedPackage, entry: PluginIndexEntry, locale: string | undefined): Promise<PluginAddPreview> {
    await this.#assertCanJoin(entry, fetched.origin);
    const language = locale === "zh-CN" ? "zh-CN" : "en";
    return {
      ...(fetched.source ? { source: fetched.source } : {}),
      digest: entry.digest,
      id: entry.id,
      version: entry.version,
      displayName: localizePluginString(entry, entry.manifest.displayName, language),
      description: localizePluginString(entry, entry.manifest.description, language),
      appWide: isAppWidePlugin(entry.manifest),
      asks: capabilityGrants(entry.manifest),
      adds: pluginAdds(entry, (value) => localizePluginString(entry, value, language)),
      settings: Boolean(entry.manifest.configuration),
      installedVersions: this.services.index.versions(entry.id).map((installed) => installed.version),
      // 允许的是什么留在插件上，所以一个新版本只要求它添加什么。
      ...(this.services.index.versions(entry.id).length
        ? { newAsks: missingGrants(capabilityGrants(entry.manifest), this.services.grants.plugin(entry.id)?.allowed ?? []) }
        : {}),
      ...(fetched.origin ? { origin: fetched.origin } : {}),
    };
  }

  async #install(fetched: FetchedPackage, entry: PluginIndexEntry, digest: string, before?: () => Promise<void>): Promise<PluginIndexEntry> {
    if (entry.digest !== digest) throw new PluginSourceError("This package changed after you reviewed it. Review it again.");
    const run = this.#adding.then(async () => {
      const present = this.services.index.get(entry.id, entry.version);
      if (present?.digest === entry.digest) {
        await this.#assertCanJoin(entry, fetched.origin);
        return present;
      }
      const added = await this.services.installAdded(fetched.root, async () => {
        await before?.();
        // 在安装和未安装时重新检查源头。
        await this.#assertCanJoin(entry, fetched.origin);
        if (!this.services.index.get(entry.id)) {
          if (!(await this.#keptFor(entry.id, fetched.origin))) await this.services.forgetKeptData(entry.id);
          await this.#forgetOrigins(entry.id);
        }
        // 如果源不能保存，安装在此停止。
        await this.#recordOrigin(`${entry.id}@${entry.version}`, fetched.origin);
      }, fetched.origin);
      // 添加一个版本的清除后，更新在它上下都会被拒绝。
      const keys = declinedKeys(entry.id, fetched.origin);
      if (keys.length) await this.#changeDeclined((declined) => {
        for (const key of keys) {
          const kept = (declined[key] ?? []).filter((version) => isNewerPluginVersion(version, entry.version));
          if (kept.length) declined[key] = kept;
          else delete declined[key];
        }
      }).catch(() => undefined);
      return added;
    });
    this.#adding = run.catch(() => undefined);
    return run;
  }

  /**
   * 已经安装的精确软件包不会改变任何东西，所以总是很好。在一个版本下的其他内容会改变已经运行和已经批准的项目，所以新版需要一个新的版本。
   */
  async #assertCanJoin(entry: PluginIndexEntry, origin: PluginOrigin | undefined): Promise<void> {
    const present = this.services.index.get(entry.id, entry.version);
    // 正在开发的目录被监视并不断改变，所以即使相同的内容也不能用其他地方的插件来制作它；它也取代了它自己的版本在原位。
    const developing = origin?.type === "development";
    if (!developing && present?.digest === entry.digest) return;
    for (const installed of this.services.index.versions(entry.id)) {
      const previous = await this.origin(installed.id, installed.version);
      if (!isSameSource(previous, origin))
        throw new PluginSourceError(`${entry.id} is already installed from ${sourceName(previous)}. Its approvals and settings stay with that source, so uninstall it first to add it from here.`);
    }
    if (present && present.digest !== entry.digest && !developing) throw new PluginSourceError(`Version ${entry.version} of ${entry.id} is already installed with different contents. A new release needs a new version.`);
  }

  /** 开发中的每个插件目录都由 id 添加。 */
  async developmentFolders(): Promise<Map<string, string>> {
    await this.services.ready();
    const folders = new Map<string, string>();
    for (const entry of this.services.index.entries()) {
      const origin = await this.origin(entry.id, entry.version);
      if (origin?.type === "development") folders.set(entry.id, origin.folder);
    }
    return folders;
  }

  /**
   * 在开发目录中再次添加插件，无需审查：个人选择开发。它要求的超出允许的外加的外加，仍然等待它们。说明软件包是否更改。
   */
  async refreshDevelopment(id: string): Promise<boolean> {
    const folder = (await this.developmentFolders()).get(id);
    if (!folder) throw new PluginSourceError(`${id} isn't in development.`);
    return this.#reading(() => this.#directory({ type: "directory", path: folder, development: true }), async (fetched, entry) => {
      if (entry.id !== id) throw new PluginSourceError(`The folder now holds ${entry.id}, not ${id}. Uninstall ${id} to develop another plugin.`);
      if (this.services.index.get(entry.id, entry.version)?.digest === entry.digest) return false;
      // 在复制目录时未安装，或者从其它地方添加。
      await this.#install(fetched, entry, entry.digest, async () => {
        if ((await this.developmentFolders()).get(id) !== folder) throw new PluginSourceError(`${id} isn't in development from ${folder} anymore.`);
      });
      return true;
    });
  }

  /** 无论这个 id 是否来自之前的每个软件包，都是与 `origin` 相同的源头。 */
  async #keptFor(id: string, origin: PluginOrigin | undefined): Promise<boolean> {
    const before = Object.entries(await this.#loadOrigins()).filter(([key]) => key.startsWith(`${id}@`)).map(([, value]) => value);
    return before.length > 0 && before.every((previous) => isSameSource(previous, origin));
  }

  #fetch(source: PluginAddSource, locale: string | undefined): Promise<FetchedPackage> {
    if (source.type === "market") return this.#fetchMarket(source, undefined, locale);
    if (source.type === "github") return this.#fetchGitHub(source);
    return this.#directory(source);
  }

  async #directory(source: Extract<PluginAddSource, { type: "directory" }>): Promise<FetchedPackage> {
    if (!path.isAbsolute(source.path)) throw new PluginSourceError("Choose a folder by its full path.");
    const real = await realpath(source.path).catch(() => undefined);
    const info = real ? await stat(real).catch(() => undefined) : undefined;
    if (!real || !info?.isDirectory()) throw new PluginSourceError(`There is no folder at ${source.path}.`);
    // npm 会从中发表什么，在一个私人副本，不能改变审查的检查和安装。
    return this.#inTemporaryFolder(async (folder) => {
      const root = path.join(folder, "package");
      await stagePublished(real, root).catch((cause: unknown) => {
        if (cause instanceof PluginPackError) throw new PluginSourceError(`This isn't a valid plugin: ${cause.message}`);
        throw cause;
      });
      return { root, source, ...(source.development ? { origin: { type: "development" as const, folder: real } } : {}) };
    });
  }

  async #unpackUpload(file: Buffer): Promise<FetchedPackage> {
    return this.#inTemporaryFolder(async (folder) => {
      const archive = path.join(folder, "package.tgz");
      await writeFile(archive, file, { flag: "wx" });
      return { root: await unpack(archive, folder, true) };
    });
  }

  /**
   * 市场所签名的版本，从最初下载到：镜像， GitHub 或代理，按人物选择，一个无法下载或不符合签名摘要的复制让位于下一个。
   */
  async #fetchMarket(source: Extract<PluginAddSource, { type: "market" }>, vouched?: MarketRelease, locale?: string): Promise<FetchedPackage> {
    let found = vouched;
    try {
      found ??= await this.market?.release(source.id, source.version, locale);
    } catch (cause) {
      if (cause instanceof PluginMarketError) throw new PluginSourceError(cause.message);
      throw cause;
    }
    // 一张卡能超过它进入的寿命没有一张卡，这里没有签名。
    if (!found) throw new PluginSourceError(`${source.id} ${source.version} isn't on the plugin market any more.`);
    const { release, urls, origin } = found;
    return this.#inTemporaryFolder(async (folder) => {
      const archive = path.join(folder, "package.zip");
      const unpacked = path.join(folder, "package");
      let root: string | undefined;
      // 一份不是签名的复印件说不止是后来无法到达的地方。
      let refused: PluginReleaseError | undefined;
      for (const [index, url] of urls.entries()) {
        await rm(archive, { force: true });
        await rm(unpacked, { recursive: true, force: true });
        await mkdir(unpacked);
        try {
          root = await unpackRelease(release, archive, unpacked, (file) => this.network.download(url, file, release.size, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)));
          break;
        } catch (cause) {
          if (cause instanceof PluginReleaseError) refused ??= cause;
          if (index < urls.length - 1) continue;
          if (refused) throw new PluginSourceError(refused.message);
          downloadFailed(cause);
        }
      }
      await restoreTemplateGitignores(root!);
      return {
        root: root!,
        source: { type: "market", id: release.id, version: release.version },
        origin,
        check: (entry) => {
          if (entry.id !== release.id || entry.version !== release.version)
            throw new PluginSourceError(`The package is ${entry.id} ${entry.version}, not the ${release.id} ${release.version} the market signed.`);
        },
      };
    });
  }

  async #fetchGitHub(source: Extract<PluginAddSource, { type: "github" }>): Promise<FetchedPackage> {
    const { repository, ref } = parseGitHubUrl(source.url);
    const commit = source.commit ?? await this.#resolveCommit(repository, ref);
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new PluginSourceError(`${commit} isn't a full commit id.`);
    return this.#inTemporaryFolder(async (folder) => {
      const archive = path.join(folder, "package.tgz");
      await this.downloadGitHub(repository, commit, archive, PLUGIN_ARCHIVE_MAX_BYTES);
      return {
        root: await unpack(archive, folder, false),
        source: { type: "github", url: source.url, commit },
        origin: { type: "github", repository, commit, ...(ref ? { ref } : {}) },
      };
    });
  }

  /**
   * 一个分支或标记以其确切名称，或默认分支。 GitHub 的普通承诺查询也取短的ID和 `describe` 形式，这些形式可以到达寄存器的叉中，因此叉可以作为寄存器的叉来构成。
   */
  async #resolveCommit(repository: string, ref: string | undefined): Promise<string> {
    const commit = await this.gitHubCommit(repository, ref);
    if (!commit) throw new PluginSourceError(`${repository} has no branch or tag named ${ref ?? "its default branch"}.`);
    return commit;
  }

  /**
   * 输入分支或标记位于，或默认分支没有；当寄存器没有这样的分支或标记时， undefined。技能也使用它。
   */
  async gitHubCommit(repository: string, ref: string | undefined): Promise<string | undefined> {
    const base = `https://api.github.com/repos/${repository}`;
    const name = ref ?? (await this.#gitHubJson<{ default_branch?: unknown }>(base, repository))?.default_branch;
    if (typeof name !== "string") throw new PluginSourceError(`Could not find ${repository} on GitHub. Private repositories can't be added.`);
    const refPath = name.split("/").map(encodeURIComponent).join("/");
    let target = await this.#gitHubJson<GitObject>(`${base}/git/ref/heads/${refPath}`, repository);
    target ??= await this.#gitHubJson<GitObject>(`${base}/git/ref/tags/${refPath}`, repository);
    if (!target) return undefined;
    // 标记对象的标记点，标记对象指向承诺。
    for (let depth = 0; target?.object?.type === "tag" && depth < 5; depth += 1)
      target = await this.#gitHubJson<GitObject>(`${base}/git/tags/${target.object.sha}`, repository);
    if (target?.object?.type !== "commit" || typeof target.object.sha !== "string") throw new PluginSourceError(`${name} in ${repository} doesn't lead to a commit.`);
    return target.object.sha;
  }

  /** 下载一个承诺的文件为 `.tar.gz`。 */
  downloadGitHub(repository: string, commit: string, file: string, maxBytes: number): Promise<void> {
    return this.network.download(`https://codeload.github.com/${repository}/tar.gz/${commit}`, file, maxBytes, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)).catch(downloadFailed);
  }

  /** 答案，或 GitHub 没有这种东西时的 undefined。 */
  async #gitHubJson<T>(url: string, repository: string): Promise<T | undefined> {
    const response = await this.#request(url, { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "OhMyGame" }, "Could not reach GitHub");
    if (response.status === 404) return undefined;
    if (response.status === 403 || response.status === 429) throw new PluginSourceError("GitHub is limiting requests right now. Try again later.");
    if (!response.ok) throw new PluginSourceError(`GitHub answered ${response.status} about ${repository}.`);
    return await readJson(response) as T;
  }

  async #request(url: string, headers: Record<string, string>, failure: string): Promise<Response> {
    try {
      return await this.network.fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (cause) {
      throw new PluginSourceError(`${failure}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  async #inTemporaryFolder(fill: (folder: string) => Promise<FetchedPackage>): Promise<FetchedPackage> {
    const folder = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-source-"));
    try {
      return { ...await fill(folder), removeAfter: folder };
    } catch (cause) {
      await rm(folder, { recursive: true, force: true });
      throw cause;
    }
  }

  #loadOrigins(): Promise<Record<string, PluginOrigin>> {
    return this.#origins ??= readFile(this.originsPath, "utf8")
      .then((text) => {
        const value: unknown = JSON.parse(text);
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid plugin origins; file left unchanged");
        return value as Record<string, PluginOrigin>;
      })
      .catch((cause: NodeJS.ErrnoException) => {
        this.#origins = undefined;
        if (cause.code === "ENOENT") return {};
        throw cause;
      });
  }

  /** 添加来自其他地方的相同版本替换它，包括来源。 */
  async #recordOrigin(key: string, origin: PluginOrigin | undefined): Promise<void> {
    const { [key]: _replaced, ...others } = await this.#loadOrigins();
    await this.#saveOrigins(origin ? { ...others, [key]: origin } : others);
  }

  async #forgetOrigins(id: string): Promise<void> {
    const origins = await this.#loadOrigins();
    await this.#saveOrigins(Object.fromEntries(Object.entries(origins).filter(([key]) => !key.startsWith(`${id}@`))));
  }

  async #saveOrigins(next: Record<string, PluginOrigin>): Promise<void> {
    await mkdir(path.dirname(this.originsPath), { recursive: true });
    const temporary = `${this.originsPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { flag: "wx" });
      await rename(temporary, this.originsPath);
      this.#origins = Promise.resolve(next);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

async function validPackage(root: string): Promise<PluginIndexEntry> {
  const checked = await indexPluginPackage(root);
  // 为另一版本的应用制作的插件是好的；它说明该往哪方向走。
  const version = checked.ok ? undefined : checked.issues.find((issue) => issue.fix);
  if (version) throw new PluginSourceError(version.message, version.fix === "update-app" ? "needs-app-update" : "needs-plugin-update");
  if (!checked.ok)
    throw new PluginSourceError(`This isn't a valid plugin: ${checked.issues.slice(0, 3).map((issue) => `${issue.path} ${issue.message}`.trim()).join("; ")}`);
  return checked.entry;
}

/**
 * 这个计算机的软件包没有源码来保证，所以它从不算作相同的。npmmirror复制 npm，所以它们是同一个源码；另一个注册的范畴是它自己的。
 * OhMyGame 自己的插件从它的 npm 范围转移到 WhiteTowerAI 的 GitHub 发布，这些插件算作同一个来源，所以它们的设置和赠款都结转（`releaseJoins`）；没有人这样做。
 */
function isSameSource(left: PluginOrigin | undefined, right: PluginOrigin | undefined): boolean {
  if (left?.type === "npm" && right?.type === "npm")
    return left.package.split("/")[0] === right.package.split("/")[0] && npmSource(left.registry) === npmSource(right.registry);
  if (left?.type === "github" && right?.type === "github") return left.repository.toLowerCase() === right.repository.toLowerCase();
  if (left?.type === "development" && right?.type === "development") return left.folder === right.folder;
  const [npm, github] = left?.type === "npm" ? [left, right] : [right, left];
  if (npm?.type === "npm" && github?.type === "github") return github.release !== undefined && releaseJoins(npm, github.repository);
  return false;
}

function npmSource(registry: PluginNpmRegistry): string {
  return (PLUGIN_NPM_REGISTRIES as readonly string[]).includes(registry) ? "npmjs" : registry;
}

/**
 * 被删除的人的哪些版本被保存在下面： npm 套件，因为应用从 npm 带来了一些；或者插件的ID从市场中释放出来，对于 OhMyGame 自己来说，它也从它之前的 npm 套件中释放出来。其它来源不自己更新，所以没有。
 */
function declinedKeys(id: string, origin: PluginOrigin | undefined): string[] {
  if (origin?.type === "npm") return [origin.package];
  if (origin?.type !== "github" || origin.release === undefined) return [];
  // compat：自β.5.11起，从β.7和2026-12-30中删除。 OhMyGame 的插件来自 npm stay时，版本被移除。
  return id.startsWith(`${OHMYGAME_PUBLISHER}/`) ? [id, `@${id}`] : [id];
}

function sourceName(origin: PluginOrigin | undefined): string {
  if (origin?.type === "npm") return npmSource(origin.registry) === "npmjs" ? `npm (${origin.package})` : `${new URL(origin.registry).host} (${origin.package})`;
  if (origin?.type === "github") return `GitHub (${origin.repository})`;
  if (origin?.type === "development") return `the folder ${origin.folder}, in development`;
  return "another package on this computer";
}

interface GitObject {
  object?: { type?: unknown; sha?: unknown };
}

/** 寄存器的页面，可选在分支或标签上。 */
export function parseGitHubUrl(input: string): { repository: string; ref?: string } {
  const text = input.trim().replace(/^(?:https:\/\/)?(?:www\.)?github\.com\//i, "");
  const match = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/tree\/([A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*))?\/?$/.exec(text);
  if (!match || text === input.trim() || /^\.+$/.test(match[2]!) || match[3]?.includes(".."))
    throw new PluginSourceError(`Enter a GitHub repository, like https://github.com/publisher/plugin, not "${input.trim()}".`);
  return { repository: `${match[1]}/${match[2]}`, ...(match[3] ? { ref: match[3] } : {}) };
}


async function readJson(response: Response): Promise<unknown> {
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > METADATA_MAX_BYTES) throw new PluginSourceError("GitHub's answer is too large.");
  const text = await response.text();
  if (Buffer.byteLength(text) > METADATA_MAX_BYTES) throw new PluginSourceError("GitHub's answer is too large.");
  try {
    return JSON.parse(text);
  } catch {
    throw new PluginSourceError("GitHub's answer isn't readable.");
  }
}

function downloadFailed(cause: unknown): never {
  throw new PluginSourceError(`The download failed: ${cause instanceof Error ? cause.message : String(cause)}`);
}

function unpack(archive: string, folder: string, published: boolean): Promise<string> {
  return unpackPlugin(archive, folder, { published, error: (reason) => new PluginSourceError(`This package can't be unpacked (${reason}).`) });
}
