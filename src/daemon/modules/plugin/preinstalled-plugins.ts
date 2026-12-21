import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isPreparedPluginIndex, type PreparedPluginRelease } from "../../../shared/plugins/preinstalled-plugins.js";
import { PLUGIN_ARCHIVE_MAX_BYTES, PLUGIN_ARCHIVE_MAX_ENTRIES, type PluginOrigin } from "../../../shared/plugins/plugins.js";
import { extractArchive } from "../../storage/archive-extraction.js";
import { restoreTemplateGitignores, unpackPlugin } from "./plugin-pack.js";
import { indexPluginPackage, matchesPluginPackageDigest } from "./plugin-index.js";
import { unpackRelease } from "./plugin-releases.js";
import type { PluginSources } from "./plugin-sources.js";
import type { PluginServices } from "./plugin-services.js";

// 插件应用从其他寄存器中带过来。与它们像其他寄存器一样安装的捆绑的软件不同，这样个人就可以去除它们；收据会记住这一点，而最后安装的就是这些。

interface PreinstalledPluginReceipt {
  seededReleaseId: string;
  /** 上次从这里安装的版本，唯一一个更新版本取代。 */
  version?: string;
  removed: boolean;
  /** 确定准确的 npm 种子；独立副本没有预设标签。 */
  digest?: string;
  /** 已整理的档案已与已安装的文摘核对。 */
  artifactSha256?: string;
  [key: string]: unknown;
}

// compat：自β.5.6起，从β.7和2026-12-07。中移除。插件是用来带入的应用的锁文件 ID。副本安装了，人没有移除；收据本身没有命名插件。
const RETIRED: Readonly<Record<string, string>> = {
  "98d626d2-8e51-42a9-adfe-a3a1e19372c9": "ohmygame/img2threejs",
};

/** 从 npm 或签名发布：由个人自己更新后接手，通过 `PluginSources`。 */
const throughSources = (entry: PreparedPluginRelease) => entry.origin.type === "npm" || entry.signed === true;

interface PreinstalledPluginState {
  version: 1;
  plugins: Record<string, PreinstalledPluginReceipt>;
  [key: string]: unknown;
}

export class PreinstalledPluginManager {
  readonly #statePath: string;
  #ready?: Promise<void>;
  #writes = Promise.resolve();
  #removed = new Set<string>();
  #entries: PreparedPluginRelease[] = [];
  #state: PreinstalledPluginState = { version: 1, plugins: {} };

  constructor(private readonly directory: string | undefined, dataDirectory: string) {
    this.#statePath = path.join(dataDirectory, "plugins", "preinstalled-plugins.json");
  }

  load(): Promise<void> {
    return this.#ready ??= this.#load();
  }

  /** 压制旧捆绑的源头，包括人移除其种子后。 */
  async bundledReplacements(): Promise<ReadonlySet<string>> {
    await this.load();
    return new Set(this.#entries.filter(throughSources).map((entry) => entry.id));
  }

  #receipt(pluginId: string): PreinstalledPluginReceipt | undefined {
    return Object.hasOwn(this.#state.plugins, pluginId) ? this.#state.plugins[pluginId] : undefined;
  }

  async #load(): Promise<void> {
    if (this.directory) {
      const value = JSON.parse(await readFile(path.join(this.directory, "index.json"), "utf8")) as unknown;
      if (!isPreparedPluginIndex(value)) throw new Error("Invalid preinstalled Plugin index");
      this.#entries = value.plugins;
    }
    try {
      const value = JSON.parse(await readFile(this.#statePath, "utf8")) as unknown;
      if (!isState(value)) throw new Error("Invalid preinstalled Plugin state");
      this.#state = value;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    }
  }

  async seed(services: PluginServices, sources?: PluginSources): Promise<string[]> {
    await this.load();
    const retired = Object.entries(RETIRED).filter(([pluginId]) => {
      const receipt = this.#receipt(pluginId);
      return receipt && !receipt.removed && !this.#entries.some((entry) => entry.pluginId === pluginId);
    });
    // 开始等待这个，不需要等待商店无所作为。
    if (!this.#entries.length && !retired.length) return [];
    try {
      await services.ready();
    } catch (cause) {
      return [`Could not load plugins to install the preinstalled ones: ${cause instanceof Error ? cause.message : String(cause)}`];
    }
    const errors: string[] = [];
    for (const [pluginId, id] of retired) {
      const receipt = this.#receipt(pluginId)!;
      try {
        if (receipt.version && services.index.get(id, receipt.version)) await services.uninstall(id, receipt.version);
        await this.#setReceipt(pluginId, { seededReleaseId: receipt.seededReleaseId, removed: true });
      } catch (cause) {
        errors.push(`Could not remove retired preinstalled Plugin ${id}: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    for (const entry of this.#entries) {
      try {
        const receipt = this.#receipt(entry.pluginId);
        if (!receipt?.removed && !this.#removed.has(entry.pluginId)) {
          if (throughSources(entry)) {
            if (!sources) throw new Error("Npm and release preinstallation requires the plugin source store");
            await this.#install(entry, services, sources);
            continue;
          }
          // 遗留种子没有源记录可以匹配，请留下一个独立安装的版本，如果旧种子仍然存在，则将其退役。
          if (services.index.versions(entry.id).some((item) => item.version !== (receipt?.version ?? entry.version))) {
            if (receipt?.version && services.index.get(entry.id, receipt.version)) await services.uninstall(entry.id, receipt.version);
            continue;
          }
          if (!services.index.get(entry.id, entry.version) || receipt?.seededReleaseId !== entry.releaseId)
            await this.#install(entry, services);
          if (receipt?.seededReleaseId !== entry.releaseId || receipt.version !== entry.version) {
            await this.#setReceipt(entry.pluginId, { seededReleaseId: entry.releaseId, version: entry.version, removed: false });
          }
        }
      } catch (cause) {
        errors.push(`Could not install preinstalled Plugin ${entry.id}: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    return errors;
  }

  async #install(entry: PreparedPluginRelease, services: PluginServices, sources?: PluginSources): Promise<void> {
    const archivePath = path.join(this.directory!, entry.artifactFile);
    const archive = await readFile(archivePath);
    const digest = createHash("sha256").update(archive).digest("hex");
    if (archive.length !== entry.artifactBytes || digest !== entry.artifactSha256) {
      throw new Error("archive failed integrity verification");
    }
    const receipt = this.#receipt(entry.pluginId);
    // 新针、独立安装或 changed/missing 包仍然走正常的安装器路径。检查上面的已发送字节时，重复发射时也会报告损坏的档案。
    const matchingSeed = sources && receipt && await matchesInstalledSeed(entry, receipt, services, sources);
    if (matchingSeed && receipt.artifactSha256 === digest) return;

    const temporary = await mkdtemp(path.join(tmpdir(), "ohmygame-preinstalled-plugin-"));
    try {
      let root = temporary;
      if (entry.artifactFile.endsWith(".tgz")) {
        root = await unpackPlugin(archivePath, temporary, { published: true, error: (reason) => new Error(`the archive can't be read: ${reason}`) });
        const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
        if (entry.origin.type !== "npm" || pkg.name !== entry.origin.package || pkg.version !== entry.version)
          throw new Error("npm package identity does not match the prepared index");
      } else if (entry.signed) {
        // 应用软件在制造时与市场签名核对；如果从市场安装，则解包。
        const unpacked = path.join(temporary, "package");
        await mkdir(unpacked);
        root = await unpackRelease({ id: entry.id, version: entry.version, size: entry.artifactBytes, sha256: entry.artifactSha256 }, path.join(temporary, "release.zip"), unpacked,
          (file) => copyFile(archivePath, file));
        await restoreTemplateGitignores(root);
      } else await extractArchive(archivePath, temporary, {
        maxEntries: PLUGIN_ARCHIVE_MAX_ENTRIES,
        maxBytes: PLUGIN_ARCHIVE_MAX_BYTES,
        error: (reason) => new Error(`the archive can't be read: ${reason}`),
      });
      // 在触及一个已安装的软件包之前验证：一个不正确的归档绝不能再有 replace/delete 插件，甚至短暂的。
      const checked = await indexPluginPackage(root);
      if (!checked.ok) throw new Error("the archive is not a valid plugin");
      if (checked.entry.id !== entry.id || checked.entry.version !== entry.version)
        throw new Error(`the archive holds ${checked.entry.id} ${checked.entry.version}`);
      if (throughSources(entry)) {
        const stillWanted = async () => {
          if (this.#removed.has(entry.pluginId) || this.#receipt(entry.pluginId)?.removed) throw new Error("Preinstalled plugin was removed");
        };
        // 第一次安装；或者，对于复制本应用种子，当不需要询问时，更新它所粘贴的版本。
        const installed = await sources!.installPreinstalled(root, entry.origin as Extract<PluginOrigin, { type: "npm" | "github" }>, stillWanted, { mayUpdate: Boolean(receipt && !receipt.removed) });
        if (installed) await this.#setReceipt(entry.pluginId, { seededReleaseId: entry.releaseId, version: entry.version, digest: installed.digest, artifactSha256: digest, removed: false });
        else if (matchingSeed && checked.entry.digest === receipt.digest) await this.#setReceipt(entry.pluginId, { ...receipt, artifactSha256: digest });
      } else await services.installManaged(root);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }

  /** 插件的来历，当应用带来了它时。 */
  origin(id: string, version: string, digest: string): PluginOrigin | undefined {
    const entry = this.#entries.find((entry) => entry.id === id && entry.version === version);
    if (!entry) return undefined;
    if (throughSources(entry)) {
      const receipt = this.#receipt(entry.pluginId);
      if (!receipt || receipt.removed || receipt.version !== version || receipt.digest !== digest) return undefined;
    }
    return entry.origin;
  }

  /** 是否删除了名为 `pluginId` 的锁文件，甚至一个它也不再列出。 */
  async wasRemoved(pluginId: string): Promise<boolean> {
    await this.load();
    return this.#receipt(pluginId)?.removed === true;
  }

  /** 被人移除了，所以在应用启动时不会回来。 */
  async markRemoved(id: string): Promise<void> {
    await this.load();
    const entry = this.#entries.find((item) => item.id === id);
    if (entry) this.#removed.add(entry.pluginId);
    if (entry) await this.#setReceipt(entry.pluginId, { seededReleaseId: entry.releaseId, removed: true });
  }

  #setReceipt(pluginId: string, receipt: PreinstalledPluginReceipt): Promise<void> {
    const write = this.#writes.catch(() => {}).then(() => this.#writeReceipt(pluginId, receipt));
    this.#writes = write;
    return write;
  }

  async #writeReceipt(pluginId: string, receipt: PreinstalledPluginReceipt): Promise<void> {
    await this.load();
    const next: PreinstalledPluginState = {
      ...this.#state,
      plugins: { ...this.#state.plugins, [pluginId]: { ...this.#receipt(pluginId), ...receipt, removed: receipt.removed || this.#receipt(pluginId)?.removed === true || this.#removed.has(pluginId) } },
    };
    await mkdir(path.dirname(this.#statePath), { recursive: true });
    const temporary = `${this.#statePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
      await rename(temporary, this.#statePath);
      this.#state = next;
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined);
    }
  }
}

async function matchesInstalledSeed(entry: PreparedPluginRelease, receipt: PreinstalledPluginReceipt, services: PluginServices, sources: PluginSources): Promise<boolean> {
  if (!throughSources(entry) || !receipt.digest || receipt.version !== entry.version || receipt.seededReleaseId !== entry.releaseId) return false;
  const installed = services.index.get(entry.id, entry.version);
  if (installed?.digest !== receipt.digest || installed.root !== path.resolve(services.packagesDirectory, entry.id, entry.version)) return false;
  const origin = await sources.origin(entry.id, entry.version).catch(() => undefined);
  return isDeepStrictEqual(origin, entry.origin) && matchesPluginPackageDigest(installed.root, receipt.digest);
}

function isState(value: unknown): value is PreinstalledPluginState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Partial<PreinstalledPluginState>;
  return state.version === 1 && Boolean(state.plugins) && typeof state.plugins === "object" && !Array.isArray(state.plugins) && Object.values(state.plugins ?? {}).every((receipt) =>
    Boolean(receipt) && typeof receipt === "object" && !Array.isArray(receipt) && typeof receipt.seededReleaseId === "string" && typeof receipt.removed === "boolean"
    && (receipt.version === undefined || typeof receipt.version === "string")
    && (receipt.digest === undefined || typeof receipt.digest === "string")
    && (receipt.artifactSha256 === undefined || typeof receipt.artifactSha256 === "string"));
}
