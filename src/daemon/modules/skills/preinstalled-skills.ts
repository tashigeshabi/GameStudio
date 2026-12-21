import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Check } from "typebox/value";
import type { ProjectFile } from "../../../shared/project/project-file.js";
import { PROJECT_PLUGINS_DIRECTORY } from "../../../shared/project/project-layout.js";
import { isSkillName } from "../../../shared/agent/skills.js";
import { readProjectFile, writeProjectFile } from "../project/project-plugins.js";
import type { SkillLibrary } from "./skill-library.js";
import { SKILL_RELEASE_KEYS, SkillRelease, verifySkillRelease } from "./skill-market.js";

// 应用带来的技能，在每个项目中安装：网页游戏工作室和游戏工作室的收藏，曾经作为插件来。 `config/preinstalled-skills.json` 把它们钉在技能市场签名的发行上；将应用下载并检查到预设插件的目录中，在 `skills/` ( scripts/prepare-preinstalled-plugins.ts ) 下。
// 当应用启动时，它安装它们，因为从市场安装它们，所以市场稍后会更新它们。
// 一张收据会记起它安装的版本和被移除的人的版本，这些版本不会回来。
// 见 docs/skills.md.

export interface PreinstalledSkill {
  /** 其所属的集市。 */
  collection: string;
  release: SkillRelease;
}

/** `config/preinstalled-skills.json`，和准备的目录的 `index.json`。 */
export interface PreinstalledSkillsLock {
  version: 1;
  skills: PreinstalledSkill[];
}

/**
 * 技能移动到预设收藏的插件，由收藏器组成。用于插件的 `false` 程序关闭了它的技能，应用一旦安装了插件，就会删除它。
 * compat：自技能迁移（2026-12）以来，一旦人们有释放权可以移位，就从β.9和2027-03-01中移除。
 */
export const RETIRED_SKILL_PLUGINS: Readonly<Record<string, string>> = {
  "ohmygame/web-game-studio": "web-game-studio",
  "ohmygame/game-studio": "game-studio",
};

/**
 * 为每个项目中一个已退休的插件写 `false`，而文件没有命名，所以项目保持了它与每个项目开关下的一样的关闭。 `initial` 是没有项目的文件。
 * 带有自己复制的插件的项目保存；其文件不能读写的则保留原样。
 * compat：作为 `RETIRED_SKILL_PLUGINS`。
 */
export async function keepRetiredPluginOff(id: string, projects: readonly { folder: string; initial: ProjectFile }[]): Promise<void> {
  for (const { folder, initial } of projects) {
    try {
      if (await lstat(path.join(folder, ...PROJECT_PLUGINS_DIRECTORY.split("/"), ...id.split("/"))).then(() => true, () => false)) continue;
      const read = await readProjectFile(folder);
      if (read && (!read.ok || read.file.plugins?.[id] !== undefined)) continue;
      await writeProjectFile(folder, (file) => file.plugins?.[id] === undefined ? { ...file, plugins: { ...file.plugins, [id]: false } } : file, initial);
    } catch {
      // 无法读取，否则目录已丢失：没有保存。
    }
  }
}

/** 一个准备的档案名。 */
export function preinstalledSkillFile(release: Pick<SkillRelease, "name" | "version">): string {
  return `${release.name}-${release.version}.zip`;
}

export function isPreinstalledSkillsLock(value: unknown): value is PreinstalledSkillsLock {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const lock = value as Partial<PreinstalledSkillsLock>;
  if (lock.version !== 1 || !Array.isArray(lock.skills)) return false;
  const names = new Set<string>();
  for (const entry of lock.skills as unknown[]) {
    if (!entry || typeof entry !== "object") return false;
    const { collection, release } = entry as Partial<PreinstalledSkill>;
    if (typeof collection !== "string" || !isSkillName(collection) || !Check(SkillRelease, release) || names.has(release.name)) return false;
    names.add(release.name);
  }
  return true;
}

/** `RETIRED_SKILL_PLUGINS` 中的插件的应用知道什么。 */
export interface RetiredSkillPlugins {
  /** 这个人把它拆了，或者关掉了所有的项目。 */
  off(id: string): Promise<boolean>;
  /**
   * 每个项目都关闭，但有些项目除外：在留给它开关的项目中，为它写 `false`，所以它的技能就在那里不动了。
   */
  keepOffWhereInherited(id: string): Promise<void>;
  /** 删除已安装的每个版本。 */
  uninstall(id: string): Promise<void>;
}

interface Receipt {
  /** 安装的版本，唯一更新的版本。 */
  version?: string;
  removed: boolean;
}

interface State {
  version: 1;
  skills: Record<string, Receipt>;
  /** `RETIRED_SKILL_PLUGINS` 的插件已经移过。 */
  retired: string[];
}

export class PreinstalledSkillManager {
  readonly #statePath: string;
  #ready?: Promise<void>;
  #writes: Promise<unknown> = Promise.resolve();
  #entries: PreinstalledSkill[] = [];
  #state: State = { version: 1, skills: {}, retired: [] };

  constructor(private readonly directory: string | undefined, dataDirectory: string) {
    this.#statePath = path.join(dataDirectory, "skill-library", "preinstalled.json");
  }

  load(): Promise<void> {
    return this.#ready ??= this.#load();
  }

  async #load(): Promise<void> {
    if (this.directory) {
      const value = await readFile(path.join(this.directory, "index.json"), "utf8").then(JSON.parse, (cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return { version: 1, skills: [] };
        throw cause;
      });
      if (!isPreinstalledSkillsLock(value)) throw new Error("Invalid preinstalled Skills index");
      this.#entries = value.skills;
    }
    try {
      const value = JSON.parse(await readFile(this.#statePath, "utf8")) as unknown;
      if (isState(value)) this.#state = value;
      else throw new Error("Invalid preinstalled Skills state");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    }
  }

  /**
   * 移动已退休插件的人，然后安装每个项目缺少的绑定技能，并更新安装的仍为安装的。返回出错的，日志。
   */
  async seed(library: SkillLibrary, plugins: RetiredSkillPlugins): Promise<string[]> {
    try {
      await this.load();
    } catch (cause) {
      return [`Could not read the preinstalled Skills: ${message(cause)}`];
    }
    if (!this.#entries.length) return [];
    const errors: string[] = [];
    const retiring = Object.entries(RETIRED_SKILL_PLUGINS).filter(([id]) => !this.#state.retired.includes(id));
    const unread = new Set<string>();
    for (const [id, collection] of retiring) {
      try {
        // 之前，它的技能不起作用：它们没有安装，好像被人取走了一样。
        if (await plugins.off(id)) {
          for (const entry of this.#entries)
            if (entry.collection === collection && !this.#receipt(entry.release.name)) await this.#setReceipt(entry.release.name, { removed: true });
        } else await plugins.keepOffWhereInherited(id);
      } catch (cause) {
        unread.add(id);
        errors.push(`Could not read whether ${id} was on: ${message(cause)}`);
      }
    }
    const failed = new Set<string>();
    for (const collection of new Set(this.#entries.map((entry) => entry.collection))) {
      try {
        await this.#seedCollection(library, collection);
      } catch (cause) {
        failed.add(collection);
        errors.push(`Could not install the preinstalled ${collection} Skills: ${message(cause)}`);
      }
    }
    // 插件一旦进入，它就永远也不会让人失去它。
    for (const [id, collection] of retiring) {
      if (failed.has(collection) || unread.has(id)) continue;
      try {
        await plugins.uninstall(id);
        await this.#update((state) => ({ ...state, retired: [...state.retired, id] }));
      } catch (cause) {
        errors.push(`Could not remove ${id}, whose Skills are installed now: ${message(cause)}`);
      }
    }
    return errors;
  }

  async #seedCollection(library: SkillLibrary, collection: string): Promise<void> {
    const wanted = this.#entries.filter((entry) => entry.collection === collection && !this.#receipt(entry.release.name)?.removed);
    if (!wanted.length) return;
    const present = new Set((await library.list()).global.map((skill) => skill.name));
    const market = new Map((await library.marketInstalls({ scope: "global" })).map((skill) => [skill.name, skill]));
    const missing = wanted.filter((entry) => !present.has(entry.release.name));
    // 只有一份这个安装在它的版本上，没有改变：这个人自己的更新和编辑都留下。
    const stale = wanted.filter((entry) => {
      const installed = market.get(entry.release.name);
      const receipt = this.#receipt(entry.release.name);
      return installed && !installed.modified && installed.version !== entry.release.version && receipt?.version === installed.version;
    });
    if (missing.length) await library.installMarket(await this.#downloads(missing), { scope: "global" }, { collection });
    if (stale.length) {
      const names = stale.map((entry) => entry.release.name);
      await library.installMarket(await this.#downloads(stale), { scope: "global" }, { collection, replace: names, update: { confirmed: false } });
    }
    for (const entry of [...missing, ...stale]) await this.#setReceipt(entry.release.name, { version: entry.release.version, removed: false });
  }

  async #downloads(entries: readonly PreinstalledSkill[]): Promise<{ name: string; version: string; archive: Buffer }[]> {
    return Promise.all(entries.map(async ({ release }) => {
      const archive = await readFile(path.join(this.directory!, preinstalledSkillFile(release)));
      if (archive.length !== release.size || createHash("sha256").update(archive).digest("hex") !== release.sha256 || !verifySkillRelease(release, SKILL_RELEASE_KEYS))
        throw new Error(`${release.name}'s archive failed its check`);
      return { name: release.name, version: release.version, archive };
    }));
  }

  /** 被人移除，或移动到一个项目，所以应用启动时不会回来。 */
  async markRemoved(name: string): Promise<void> {
    await this.load();
    if (this.#entries.some((entry) => entry.release.name === name)) await this.#setReceipt(name, { removed: true });
  }

  #receipt(name: string): Receipt | undefined {
    return Object.hasOwn(this.#state.skills, name) ? this.#state.skills[name] : undefined;
  }

  #setReceipt(name: string, receipt: Receipt): Promise<void> {
    return this.#update((state) => ({ ...state, skills: { ...state.skills, [name]: receipt } }));
  }

  #update(change: (state: State) => State): Promise<void> {
    const write = this.#writes.catch(() => {}).then(async () => {
      const next = change(this.#state);
      await mkdir(path.dirname(this.#statePath), { recursive: true });
      const temporary = `${this.#statePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
        await rename(temporary, this.#statePath);
        this.#state = next;
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
      }
    });
    this.#writes = write;
    return write;
  }
}

function isState(value: unknown): value is State {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const state = value as Partial<State>;
  return state.version === 1 && Boolean(state.skills) && typeof state.skills === "object" && !Array.isArray(state.skills)
    && Array.isArray(state.retired) && state.retired.every((id) => typeof id === "string")
    && Object.values(state.skills ?? {}).every((receipt) => Boolean(receipt) && typeof receipt === "object" && typeof receipt.removed === "boolean"
      && (receipt.version === undefined || typeof receipt.version === "string"));
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
