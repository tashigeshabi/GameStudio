import { createHash, randomUUID } from "node:crypto";
import type { Dirent } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  isSkillName,
  PROJECT_SKILLS_FOLDER,
  SKILL_ARCHIVE_MAX_BYTES,
  SKILL_COVER_FILE,
  SKILL_STAGING_PREFIX,
  SKILL_ARCHIVE_MAX_ENTRIES,
  type InstalledSkill,
  type InspectSkillsResult,
  type InstallSkillsResult,
  type SkillFileEntry,
  type SkillInstallSource,
  type SkillScope,
  type SkillSource,
  type SkillsView,
} from "@/shared/agent/skills.js";
import { extractArchive, extractTarball } from "@/daemon/storage/archive-extraction.js";
import { copySkills, PluginConversionError } from "@/daemon/modules/plugin/plugin-conversion.js";
import { listPluginFiles, openPluginFile } from "@/daemon/modules/plugin/plugin-files.js";
import type { PluginSkillRegistration } from "@/daemon/modules/plugin/plugin-runtime.js";
import { appWidePluginSuits } from "@/shared/project/project-runtime.js";
import { projectFolderKey, readProjectFile, writeProjectFile, type ProjectKind } from "@/daemon/modules/project/project-plugins.js";
import { parseSkillMetadata } from "./skill-metadata.js";
import { RETIRED_SKILL_PLUGINS } from "./preinstalled-skills.js";

// 个人安装外部插件的技巧。
// 每个项目的目录都是 `<directory>/skills/` 的目录；一个项目的目录是 `.agents/skills/` 的目录， Pi， Codex 和 OpenCode 是自己读的，是随项目一起旅行的。 `<directory>/sources.json` 记得每个项目来自何处。
// 一个项目关闭了 `ohmygame.json` 中的所有项目技能。
// 见 docs/skills.md.

export class SkillLibraryError extends Error {
  /** `code`： `skill-taken` 当名称的特性存在时， `skill-changed` 当更新将替换已更改的文件时。 */
  constructor(message: string, readonly statusCode = 400, readonly code?: "skill-taken" | "skill-changed") {
    super(message);
  }
}

/** GitHub 作为插件源到达它：一个分支或标记的约定，和一个承诺的文件。 */
export interface SkillGitHub {
  gitHubCommit(repository: string, ref: string | undefined): Promise<string | undefined>;
  downloadGitHub(repository: string, commit: string, file: string, maxBytes: number): Promise<void>;
}

/** 每个项目，或一个项目的目录。 */
export type SkillPlace = { scope: "global" } | { scope: "project"; folder: string };

interface SourceRecord {
  source?: SkillSource;
  collection?: string;
  installedAt: string;
  /** 对于一个市场技能：一个安装了的散列文件，所以在更新替换之前，要显示对它们的更改。 */
  hash?: string;
}

/** `sources.json` 的形状；项目技能 by 项目的真实目录。 */
interface Records {
  version: 1;
  global: Record<string, SourceRecord>;
  projects: Record<string, Record<string, SourceRecord>>;
}

interface Fetched {
  /** 目录中包含的“技能”，以及其中的路径来寻找它们。 */
  root: string;
  declared: string[];
  source: SkillSource;
  /** 每一个技能都是自己，在他们不同的地方，就像市场版本一样。 */
  sources?: Record<string, SkillSource>;
  /** 以拥有一个以上技能的源命名。 */
  collection: string;
  /** 连一张Skill都录制：市场收藏属于它。 */
  inCollection?: true;
  cleanup?: () => Promise<void>;
}

const IMAGE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
/** README 的第一个图像，Markdown 或 HTML，由 Skill 内部的路径来显示。 */
const README_IMAGES = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;

export class SkillLibrary {
  #writes: Promise<unknown> = Promise.resolve();
  readonly #listeners = new Set<(folder?: string) => void>();

  constructor(
    /** `<data>/skill-library`. */
    private readonly directory: string,
    private readonly github?: SkillGitHub,
  ) {}

  /** 每一个项目的技能在哪里。 */
  get globalRoot(): string {
    return path.join(this.directory, "skills");
  }

  /** 使用项目目录调用，当它自己的技能改变，或者每个项目没有调用。 */
  onChange(listener: (folder?: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async list(projectFolder?: string): Promise<SkillsView> {
    const global = await this.#read({ scope: "global" });
    if (!projectFolder) return { global };
    const folder = await projectFolderKey(projectFolder);
    const off = await this.#offIn(folder);
    return {
      global: global.map((skill) => ({ ...skill, on: !off.has(skill.name) })),
      project: await this.#read({ scope: "project", folder }),
    };
  }

  /**
   * 安装源控件或 `names` 列表中的技能。同名技能只替换为 `replace`；否则将不安装。
   */
  async install(source: SkillInstallSource, place: SkillPlace, options: { names?: string[]; replace?: boolean } = {}): Promise<InstallSkillsResult> {
    return this.#installFetched(await this.#fetch(source), place, options);
  }

  /** 同样，从 ZIP 上，他选择了。 */
  async installArchive(archive: Buffer, place: SkillPlace, options: { name?: string; names?: string[]; replace?: boolean } = {}): Promise<InstallSkillsResult> {
    return this.#installFetched(await this.#unpack(archive, options.name), place, options);
  }

  /**
   * 市场技能，已经对照其签名的文摘，在版本中用散列文件记录。 `replace` 列出了可以替换该文的文档。 `update` 仅取代市场技能，除非 `confirmed`，仅一个文件已安装。
   */
  async installMarket(downloads: readonly { name: string; version: string; archive: Buffer }[], place: SkillPlace, options: {
    replace?: readonly string[];
    collection?: string;
    update?: { confirmed: boolean };
  } = {}): Promise<InstallSkillsResult> {
    const folder = await mkdtemp(path.join(tmpdir(), "ohmygame-skill-"));
    const cleanup = () => rm(folder, { recursive: true, force: true });
    try {
      const unpacked = path.join(folder, "skills");
      await mkdir(unpacked);
      for (const [at, download] of downloads.entries()) {
        const file = path.join(folder, `${at}.zip`);
        await writeFile(file, download.archive, { flag: "wx" });
        // 每个档案库都保存着它的"技能"目录，所以它们并肩解开。
        await extractArchive(file, unpacked, {
          maxEntries: SKILL_ARCHIVE_MAX_ENTRIES,
          maxBytes: SKILL_ARCHIVE_MAX_BYTES,
          error: (reason) => new SkillLibraryError(`${download.name} can't be unpacked (${reason}).`),
        });
      }
      const sources = Object.fromEntries(downloads.map(({ name, version }): [string, SkillSource] => [name, { type: "market", version }]));
      return await this.#installFetched({
        root: unpacked,
        declared: ["."],
        source: sources[downloads[0]!.name]!,
        sources,
        collection: options.collection ?? downloads[0]!.name,
        ...(options.collection ? { inCollection: true as const } : {}),
      }, place, {
        names: downloads.map(({ name }) => name),
        ...(options.replace ? { replace: options.replace } : {}),
        ...(options.update ? { update: options.update } : {}),
      });
    } finally {
      await cleanup();
    }
  }

  /**
   * 市场技能安装在一个地方，在他们的版本，以及他们的文件是否从那时起就改变了；不能被读取的就是被修改的。
   */
  async marketInstalls(place: SkillPlace): Promise<{ name: string; version: string; modified: boolean }[]> {
    const records = this.#recordsFor(await this.#loadRecords(), place.scope === "global" ? place : { scope: "project", folder: await projectFolderKey(place.folder) });
    const root = await this.#root(place, false);
    const installs: { name: string; version: string; modified: boolean }[] = [];
    for (const [name, record] of Object.entries(records)) {
      if (record.source?.type !== "market" || !isSkillName(name)) continue;
      const folder = path.join(root, name);
      // 一个成为其它链接的目录不是安装的Skill。
      if (!(await lstat(folder).catch(() => undefined))?.isDirectory()) continue;
      if (!(await lstat(path.join(folder, "SKILL.md")).catch(() => undefined))?.isFile()) continue;
      const hash = await folderHash(folder).catch(() => undefined);
      installs.push({ name, version: record.source.version, modified: record.hash !== undefined && record.hash !== hash });
    }
    return installs.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** 拥有的技巧是源头，没有安装，其中 `place` 已经拥有哪些技能。 */
  async inspect(source: SkillInstallSource, place: SkillPlace): Promise<InspectSkillsResult> {
    return this.#inspectFetched(await this.#fetch(source), place);
  }

  async inspectArchive(archive: Buffer, place: SkillPlace, options: { name?: string } = {}): Promise<InspectSkillsResult> {
    return this.#inspectFetched(await this.#unpack(archive, options.name), place);
  }

  /** 一个项目自己的技能，没有每个项目的技能。 */
  async projectSkills(projectFolder: string): Promise<InstalledSkill[]> {
    return this.#read({ scope: "project", folder: await projectFolderKey(projectFolder) });
  }

  async remove(name: string, place: SkillPlace): Promise<void> {
    await this.#write(async (records, files) => {
      const at = await this.#skillFolder(name, place);
      const staging = await files.stage(path.dirname(at));
      await files.move(at, path.join(staging, name));
      delete this.#recordsFor(records, place)[name];
    });
    this.#changed(place);
  }

  /** 将一个技能移动到每个项目和一个项目之间，保留它来自何处。 */
  async move(name: string, from: SkillPlace, to: SkillPlace): Promise<InstalledSkill> {
    if (from.scope === to.scope && (from.scope === "global" || from.folder === (to as { folder: string }).folder))
      throw new SkillLibraryError("The Skill is already there.");
    const moved = await this.#write(async (records, files) => {
      const source = await this.#skillFolder(name, from);
      const root = await this.#root(to, true);
      const target = path.join(root, name);
      if (await exists(target)) throw new SkillLibraryError(`There is already a Skill named ${name} there.`, 409);
      try {
        await files.move(source, target);
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "EXDEV") throw cause;
        const copy = path.join(await files.stage(root), name);
        await cp(source, copy, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
        await files.move(source, path.join(await files.stage(path.dirname(source)), name));
        await files.move(copy, target);
      }
      const record = this.#recordsFor(records, from)[name];
      delete this.#recordsFor(records, from)[name];
      if (record) this.#recordsFor(records, to)[name] = record;
      return (await describe(target, name, to.scope, record))!;
    });
    this.#changed(from);
    this.#changed(to);
    return moved;
  }

  /**
   * 在一个项目中打开或关闭一个全部项目技能，在其 `ohmygame.json` 中。 `initialType` 当项目还没有文件时，则写入。
   */
  async setOn(projectFolder: string, name: string, on: boolean, initialType: string): Promise<void> {
    if (!isSkillName(name)) throw new SkillLibraryError("Not a Skill name.");
    const folder = await projectFolderKey(projectFolder);
    await this.#writes;
    if (!on) await this.#skillFolder(name, { scope: "global" });
    const current = await readProjectFile(folder);
    if (on && !current) return;
    if (current && !current.ok) throw new SkillLibraryError(`ohmygame.json is invalid: ${current.issues.join("; ")}`, 409);
    const pluginOff = on && current?.ok && await this.#offByRetiredPlugin(current.file, name);
    await writeProjectFile(folder, (file) => {
      const { [name]: _previous, ...rest } = file.skills ?? {};
      // `true` 超过它来自的插件的切换（`RETIRED_SKILL_PLUGINS`）。
      const skills = on ? (pluginOff ? { ...rest, [name]: true } : rest) : { ...rest, [name]: false };
      const { skills: _skills, ...others } = file;
      return Object.keys(skills).length ? { ...others, skills } : others;
    }, { type: initialType });
    this.#changed({ scope: "project", folder });
  }

  /**
   * 将一个智能体交给它，包括无法发现自己的技能项目。由于该项目的 `kind`，在元数据中指定其他项目名称的全项目技能被忽略。
   */
  async sessionSkills(projectFolder?: string, includeProject = false, kind?: ProjectKind): Promise<PluginSkillRegistration[]> {
    await this.#writes;
    const global = await this.#folders({ scope: "global" }).catch(() => []);
    if (!projectFolder) return global.map((folder) => ({ path: path.join(folder, "SKILL.md") }));
    const folder = await projectFolderKey(projectFolder).catch(() => projectFolder);
    const [own, off] = await Promise.all([
      this.#folders({ scope: "project", folder }).catch(() => []),
      this.#offIn(folder),
    ]);
    for (const local of own) off.add(path.basename(local));
    const folders: string[] = [];
    for (const entry of global) {
      if (off.has(path.basename(entry))) continue;
      if (kind && !appWidePluginSuits(await skillProjectTypes(entry), kind)) continue;
      folders.push(entry);
    }
    if (includeProject) folders.push(...own);
    return folders.map((entry) => ({ path: path.join(entry, "SKILL.md") }));
  }

  /** 一个安装的 Skill 目录。 */
  async folder(name: string, place: SkillPlace): Promise<string> {
    await this.#writes;
    return this.#skillFolder(name, place);
  }

  /** 隐藏文件被忽略。 */
  async files(name: string, place: SkillPlace): Promise<{ entries: SkillFileEntry[]; truncated: boolean }> {
    await this.#writes;
    const folder = await this.#skillFolder(name, place);
    const listed = await listPluginFiles(folder, { recursive: true });
    return {
      entries: listed.entries.map(({ path: relative, kind, size, mediaType }) => ({
        path: relative, kind, ...(size === undefined ? {} : { size }), ...(mediaType ? { mediaType } : {}),
      })),
      truncated: listed.truncated,
    };
  }

  /** 斯奇尔的档案之一，打开后，所读的就是所检查的。 */
  async open(name: string, place: SkillPlace, relative: string) {
    await this.#writes;
    return openPluginFile(await this.#skillFolder(name, place), relative);
  }

  async #installFetched(fetched: Fetched, place: SkillPlace, { names, replace = false, update }: {
    names?: string[];
    /** 每一个技能可以被替换，或者只有那些被命名的。 */
    replace?: boolean | readonly string[];
    update?: { confirmed: boolean };
  }): Promise<InstallSkillsResult> {
    try {
      const result = await this.#write(async (records, files) => {
        const root = await this.#root(place, true);
        const staging = await files.stage(root);
        const copied = await copySkills(fetched.root, fetched.declared, path.join(staging, "new"), {
          label: fetched.collection,
        }).catch((cause: unknown) => {
          if (cause instanceof PluginConversionError) throw new SkillLibraryError(cause.message);
          throw cause;
        });
        const found = Object.values(copied.skills);
        const missing = names?.filter((name) => !found.includes(name)) ?? [];
        if (missing.length) throw new SkillLibraryError(`There is no Skill named ${missing.join(", ")} here.`, 404);
        // 市场档案里正好安装了它的签名名称。
        const unlisted = fetched.sources ? found.filter((name) => !names?.includes(name)) : [];
        if (unlisted.length) throw new SkillLibraryError(`The market's download holds Skills it didn't list: ${unlisted.join(", ")}.`, 502);
        const chosen = names ? await withLinked(path.join(staging, "new"), found, names) : found;
        if (!chosen.length) throw new SkillLibraryError("There is no SKILL.md here.");
        const taken: string[] = [];
        for (const name of chosen) if (await exists(path.join(root, name))) taken.push(name);
        const refused = taken.filter((name) => replace !== true && !(Array.isArray(replace) && replace.includes(name)));
        if (refused.length)
          throw new SkillLibraryError(`There is already a Skill named ${refused.join(", ")}. Replace it to install this one.`, 409, "skill-taken");
        if (update) {
          // 此处再次检查，其他的写法都无：页面对它的视图可能是旧的。
          const current = this.#recordsFor(records, place);
          for (const name of taken) {
            const record = current[name];
            if (record?.source?.type !== "market")
              throw new SkillLibraryError(`${name} here didn't come from the market; it isn't updated.`, 409);
            if (!update.confirmed && record.hash !== undefined && record.hash !== await folderHash(path.join(root, name)).catch(() => undefined))
              throw new SkillLibraryError(`${name}'s files were changed here. Updating replaces those changes.`, 409, "skill-changed");
          }
        }
        await mkdir(path.join(staging, "old"));
        for (const name of chosen) {
          if (taken.includes(name)) await files.move(path.join(root, name), path.join(staging, "old", name));
          await files.move(path.join(staging, "new", name), path.join(root, name));
        }
        const installedAt = new Date().toISOString();
        const collection = fetched.inCollection || found.length > 1 ? fetched.collection : undefined;
        const into = this.#recordsFor(records, place);
        const installed: InstalledSkill[] = [];
        for (const name of chosen.sort((a, b) => a.localeCompare(b))) {
          const source = fetched.sources?.[name] ?? fetched.source;
          into[name] = {
            source,
            ...(collection ? { collection } : {}),
            installedAt,
            ...(source.type === "market" ? { hash: await folderHash(path.join(root, name)) } : {}),
          };
          const skill = await describe(path.join(root, name), name, place.scope, into[name]);
          if (skill) installed.push(skill);
        }
        return { installed, notes: copied.notes };
      });
      this.#changed(place);
      return result;
    } finally {
      await fetched.cleanup?.();
    }
  }

  async #inspectFetched(fetched: Fetched, place: SkillPlace): Promise<InspectSkillsResult> {
    const folder = await mkdtemp(path.join(tmpdir(), "ohmygame-skill-"));
    try {
      const copied = await copySkills(fetched.root, fetched.declared, path.join(folder, "new"), { label: fetched.collection }).catch((cause: unknown) => {
        if (cause instanceof PluginConversionError) throw new SkillLibraryError(cause.message);
        throw cause;
      });
      const names = Object.values(copied.skills).sort((a, b) => a.localeCompare(b));
      if (!names.length) throw new SkillLibraryError("There is no SKILL.md here.");
      const root = await this.#root(place, false);
      const skills: InstalledSkill[] = [];
      const taken: string[] = [];
      for (const name of names) {
        const skill = await describe(path.join(folder, "new", name), name, place.scope, undefined);
        if (skill) skills.push(skill);
        if (await exists(path.join(root, name))) taken.push(name);
      }
      return { skills, taken, notes: copied.notes };
    } finally {
      await rm(folder, { recursive: true, force: true });
      await fetched.cleanup?.();
    }
  }

  async #unpack(archive: Buffer, fileName: string | undefined): Promise<Fetched> {
    const folder = await mkdtemp(path.join(tmpdir(), "ohmygame-skill-"));
    const cleanup = () => rm(folder, { recursive: true, force: true });
    try {
      const file = path.join(folder, "skills.zip");
      await writeFile(file, archive, { flag: "wx" });
      const unpacked = path.join(folder, "skills");
      await mkdir(unpacked);
      await extractArchive(file, unpacked, {
        maxEntries: SKILL_ARCHIVE_MAX_ENTRIES,
        maxBytes: SKILL_ARCHIVE_MAX_BYTES,
        include: (relative) => !relative.split("/").includes("__MACOSX"),
        error: (reason) => new SkillLibraryError(`This ZIP can't be unpacked (${reason}).`),
      });
      const name = fileName?.replace(/\.zip$/i, "");
      return {
        root: await singleFolder(unpacked),
        declared: ["."],
        source: { type: "archive", ...(name ? { name } : {}) },
        collection: name || "skills",
        cleanup,
      };
    } catch (cause) {
      await cleanup();
      throw cause;
    }
  }

  async #fetch(source: SkillInstallSource): Promise<Fetched> {
    if (source.type === "directory") {
      if (!path.isAbsolute(source.path)) throw new SkillLibraryError("Choose a folder by its full path.");
      const real = await realpath(source.path).catch(() => undefined);
      if (!real || !(await stat(real)).isDirectory()) throw new SkillLibraryError(`There is no folder at ${source.path}.`);
      return { root: real, declared: ["."], source: { type: "directory", path: real }, collection: path.basename(real) };
    }
    if (!this.github) throw new SkillLibraryError("GitHub isn't available.");
    const { repository, ref, folder } = await this.#gitHubTarget(source.url);
    const temporary = await mkdtemp(path.join(tmpdir(), "ohmygame-skill-"));
    const cleanup = () => rm(temporary, { recursive: true, force: true });
    try {
      const archive = path.join(temporary, "skills.tgz");
      await this.github.downloadGitHub(repository, ref.commit, archive, SKILL_ARCHIVE_MAX_BYTES);
      const unpacked = path.join(temporary, "skills");
      await mkdir(unpacked);
      await extractTarball(archive, unpacked, {
        maxEntries: SKILL_ARCHIVE_MAX_ENTRIES,
        maxBytes: SKILL_ARCHIVE_MAX_BYTES,
        error: (reason) => new SkillLibraryError(`This repository can't be unpacked (${reason}).`),
      });
      return {
        root: await singleFolder(unpacked),
        declared: [folder || "."],
        source: { type: "github", repository, commit: ref.commit, ...(ref.name ? { ref: ref.name } : {}), ...(folder ? { path: folder } : {}) },
        collection: folder ? path.posix.basename(folder) : repository.split("/")[1]!,
        cleanup,
      };
    } catch (cause) {
      await cleanup();
      throw cause;
    }
  }

  /**
   * GitHub 地址作为寄存器、 承诺和目录。 `/tree/` (或 `/blob/` ) 之后，会有分支或标签，可能有鞭打，然后是目录；现存最短的分支或标签获胜，如 GitHub 上。
   */
  async #gitHubTarget(url: string): Promise<{ repository: string; ref: { name?: string; commit: string }; folder?: string }> {
    const text = url.trim().replace(/^(?:https:\/\/)?(?:www\.)?github\.com\//i, "");
    const match = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^?#]+?))?\/?(?:[?#].*)?$/.exec(text);
    if (!match || text === url.trim() || /^\.+$/.test(match[2]!))
      throw new SkillLibraryError(`Enter a GitHub address, like https://github.com/publisher/skills, not "${url.trim()}".`);
    const repository = `${match[1]}/${match[2]}`;
    const github = this.github!;
    if (!match[3]) {
      const commit = await github.gitHubCommit(repository, undefined);
      if (!commit) throw new SkillLibraryError(`Could not find ${repository} on GitHub.`, 404);
      return { repository, ref: { commit } };
    }
    let parts: string[];
    try {
      parts = match[3].split("/").map((part) => decodeURIComponent(part));
    } catch {
      throw new SkillLibraryError("This GitHub address isn't readable.");
    }
    if (parts.some((part) => !part || part === "." || part === ".." || part.includes("\\")))
      throw new SkillLibraryError("This GitHub address isn't readable.");
    // 连接到 Skill 的 SKILL.md 表示它的目录。
    if (parts.length > 1 && parts.at(-1) === "SKILL.md") parts = parts.slice(0, -1);
    for (let length = 1; length <= parts.length; length++) {
      const name = parts.slice(0, length).join("/");
      const commit = await github.gitHubCommit(repository, name);
      if (commit) {
        const folder = parts.slice(length).join("/");
        return { repository, ref: { name, commit }, ...(folder ? { folder } : {}) };
      }
    }
    throw new SkillLibraryError(`${repository} has no branch or tag named ${parts[0]}.`, 404);
  }

  /** 项目的开关：它关闭的所有项目技能。 */
  async #offIn(folder: string): Promise<Set<string>> {
    const read = await readProjectFile(folder).catch(() => undefined);
    if (!read?.ok) return new Set();
    const skills = read.file.skills ?? {};
    const off = new Set(Object.entries(skills).filter(([, on]) => on === false).map(([name]) => name));
    for (const name of await this.#offByRetiredPlugins(read.file)) if (skills[name] !== true) off.add(name);
    return off;
  }

  /**
   * 整个项目的技能项目关闭了，因为插件他们进来。
   * compat：自技能迁移（2026-12）以来，一旦项目有释放功能可以将开关结转过来，便从β.9和2027-03-01中移除。
   */
  async #offByRetiredPlugins(file: { plugins?: Record<string, string | boolean> }): Promise<string[]> {
    const collections = Object.entries(RETIRED_SKILL_PLUGINS).filter(([plugin]) => file.plugins?.[plugin] === false).map(([, collection]) => collection);
    if (!collections.length) return [];
    const records = await this.#loadRecords().then((loaded) => loaded.global, () => ({} as Record<string, SourceRecord>));
    return Object.entries(records).filter(([, record]) => record.collection && collections.includes(record.collection)).map(([name]) => name);
  }

  async #offByRetiredPlugin(file: { plugins?: Record<string, string | boolean> }, name: string): Promise<boolean> {
    return (await this.#offByRetiredPlugins(file)).includes(name);
  }

  async #read(place: SkillPlace): Promise<InstalledSkill[]> {
    await this.#writes;
    // 源一个较新 OhMyGame 所写的不隐藏技能；它们只能显示。
    const records = await this.#loadRecords().then((loaded) => this.#recordsFor(loaded, place), () => ({} as Record<string, SourceRecord>));
    const skills: InstalledSkill[] = [];
    for (const folder of await this.#folders(place)) {
      const name = path.basename(folder);
      const skill = await describe(folder, name, place.scope, records[name]);
      if (skill) skills.push(skill);
    }
    return skills;
  }

  /** Agent 启动只需要 SKILL.md 路径，而不是库页的封面或大小。 */
  async #folders(place: SkillPlace): Promise<string[]> {
    const root = await this.#root(place, false);
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw cause;
    }
    const folders: string[] = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !isSkillName(entry.name)) continue;
      const folder = path.join(root, entry.name);
      if ((await lstat(path.join(folder, "SKILL.md")).catch(() => undefined))?.isFile()) folders.push(folder);
    }
    return folders;
  }

  /** 目录一个地方的技能是在里面； `create` 让它，拒绝在路上链接。 */
  async #root(place: SkillPlace, create: boolean): Promise<string> {
    if (place.scope === "global") {
      if (create) await mkdir(this.globalRoot, { recursive: true });
      return this.globalRoot;
    }
    let current = place.folder;
    for (const part of PROJECT_SKILLS_FOLDER.split("/")) {
      current = path.join(current, part);
      const info = await lstat(current).catch(() => undefined);
      if (info?.isSymbolicLink() || (info && !info.isDirectory()))
        throw new SkillLibraryError(`${PROJECT_SKILLS_FOLDER} in this project isn't a plain folder.`, 409);
      if (!info && create) await mkdir(current);
    }
    return current;
  }

  /** 安装的 Skill 目录，它必须是带有 SKILL.md 的真目录。 */
  async #skillFolder(name: string, place: SkillPlace): Promise<string> {
    if (!isSkillName(name)) throw new SkillLibraryError("Not a Skill name.");
    const folder = path.join(await this.#root(place, false), name);
    const info = await lstat(folder).catch(() => undefined);
    if (!info?.isDirectory() || !(await lstat(path.join(folder, "SKILL.md")).catch(() => undefined))?.isFile())
      throw new SkillLibraryError(`There is no Skill named ${name} here.`, 404);
    return folder;
  }

  #recordsFor(records: Records, place: SkillPlace): Record<string, SourceRecord> {
    if (place.scope === "global") return records.global;
    return (records.projects[place.folder] ??= {});
  }

  #loadRecords(): Promise<Records> {
    return readFile(path.join(this.directory, "sources.json"), "utf8")
      .then((text) => {
        const value: unknown = JSON.parse(text);
        if (!isObject(value)) throw new SkillLibraryError("The Skills' sources file can't be read.", 409);
        if (value.version !== 1) throw new SkillLibraryError("The Skills' sources were written by a newer OhMyGame.", 409);
        if (!isObject(value.global) || !isObject(value.projects) || !Object.values(value.projects).every(isObject))
          throw new SkillLibraryError("The Skills' sources file can't be read.", 409);
        // 重写支持的版本时保留未知字段。
        return value as unknown as Records;
      })
      .catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return { version: 1 as const, global: {}, projects: {} };
        if (cause instanceof SyntaxError) throw new SkillLibraryError("The Skills' sources file can't be read.", 409);
        throw cause;
      });
  }

  /** 将目录及其收件合并更改；竞合请求见最后完成的更改。 */
  #write<T>(change: (records: Records, files: SkillFolderChanges) => Promise<T>): Promise<T> {
    const run = this.#writes.then(async () => {
      const records = await this.#loadRecords();
      const files = new SkillFolderChanges();
      let keepBackups = false;
      try {
        const result = await change(records, files);
        for (const [folder, skills] of Object.entries(records.projects)) if (!Object.keys(skills).length) delete records.projects[folder];
        await mkdir(this.directory, { recursive: true });
        const file = path.join(this.directory, "sources.json");
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, `${JSON.stringify(records, null, 2)}\n`, { flag: "wx" });
          await rename(temporary, file);
        } catch (cause) {
          await rm(temporary, { force: true });
          throw cause;
        }
        return result;
      } catch (cause) {
        try {
          await files.restore();
        } catch (rollback) {
          keepBackups = true;
          throw new AggregateError([cause, rollback], "Could not restore the Skill folders. Their staging folders were kept.");
        }
        throw cause;
      } finally {
        if (!keepBackups) await files.cleanup();
      }
    });
    this.#writes = run.catch(() => {});
    return run;
  }

  #changed(place: SkillPlace): void {
    for (const listener of this.#listeners) listener(place.scope === "project" ? place.folder : undefined);
  }
}

/** 备份和原文件系统相同，所以每个重命名都可以被撤销。 */
class SkillFolderChanges {
  readonly #temporary: string[] = [];
  readonly #moves: Array<[from: string, to: string]> = [];

  async stage(root: string): Promise<string> {
    const folder = await mkdtemp(path.join(root, SKILL_STAGING_PREFIX));
    this.#temporary.push(folder);
    return folder;
  }

  async move(from: string, to: string): Promise<void> {
    await rename(from, to);
    this.#moves.push([from, to]);
  }

  async restore(): Promise<void> {
    for (const [from, to] of this.#moves.reverse()) await rename(to, from);
  }

  async cleanup(): Promise<void> {
    await Promise.all(this.#temporary.map((folder) => rm(folder, { recursive: true, force: true })));
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 技能 `names` 列表和他们链接到的，作为 `../other/…`，所以一个将智能体发送给他人文件的技能会发现它。
 */
async function withLinked(folder: string, found: readonly string[], names: readonly string[]): Promise<string[]> {
  const chosen = new Set(names);
  const pending = [...names];
  for (let name = pending.pop(); name; name = pending.pop()) {
    const text = await readFile(path.join(folder, name, "SKILL.md"), "utf8");
    for (const other of found)
      if (!chosen.has(other) && text.includes(`../${other}/`)) {
        chosen.add(other);
        pending.push(other);
      }
  }
  return found.filter((name) => chosen.has(name));
}

/** 斯奇尔的元数据项目种类限制它；没有一种表示所有种类。 */
async function skillProjectTypes(folder: string): Promise<string[] | undefined> {
  try {
    return parseSkillMetadata(await readFile(path.join(folder, "SKILL.md"), "utf8")).projectTypes;
  } catch {
    return undefined;
  }
}

async function describe(folder: string, name: string, scope: SkillScope, record: SourceRecord | undefined): Promise<InstalledSkill | undefined> {
  let text: string;
  try {
    text = await readFile(path.join(folder, "SKILL.md"), "utf8");
  } catch {
    return undefined;
  }
  let description = "";
  let projectTypes: string[] | undefined;
  try {
    ({ description = "", projectTypes } = parseSkillMetadata(text));
  } catch {
    // 智能体们跳过一个Skill，它的前题不是 YAML，它被列出，要被移除或固定。
  }
  const entries = await readdir(folder, { withFileTypes: true });
  const readme = entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === "readme.md");
  const cover = entries.find((entry) => entry.isFile() && SKILL_COVER_FILE.test(entry.name))?.name
    ?? (readme ? await readmeImage(folder, readme.name) : undefined);
  return {
    name,
    description,
    scope,
    ...(record?.source ? { source: record.source } : {}),
    ...(record?.collection ? { collection: record.collection } : {}),
    ...(record?.installedAt ? { installedAt: record.installedAt } : {}),
    size: await folderBytes(folder),
    scripts: entries.some((entry) => entry.isDirectory() && entry.name === "scripts"),
    readme: Boolean(readme),
    ...(cover ? { cover } : {}),
    ...(projectTypes ? { projectTypes } : {}),
  };
}

/** README 的第一个图像从它的目录内显示，作为其中的路径。 */
async function readmeImage(folder: string, readme: string): Promise<string | undefined> {
  const text = await readFile(path.join(folder, readme), "utf8").catch(() => "");
  for (const match of text.matchAll(README_IMAGES)) {
    const link = (match[1] ?? match[2] ?? "").split(/[?#]/)[0]!;
    if (!link || /^[a-z][a-z0-9+.-]*:/i.test(link) || link.startsWith("/") || !IMAGE.test(link)) continue;
    let relative: string;
    try {
      relative = path.posix.normalize(decodeURIComponent(link).replace(/^\.\//, ""));
    } catch {
      continue;
    }
    if (relative.startsWith("..") || relative.split("/").some((part) => part.startsWith("."))) continue;
    const info = await lstat(path.join(folder, ...relative.split("/"))).catch(() => undefined);
    if (info?.isFile()) return relative;
  }
  return undefined;
}

async function folderBytes(folder: string): Promise<number> {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => []);
  let bytes = 0;
  for (const entry of entries)
    if (entry.isFile()) bytes += (await lstat(path.join(entry.parentPath, entry.name)).catch(() => undefined))?.size ?? 0;
  return bytes;
}

/**
 * 目录文件的散列，按其路径、 内容以及是否运行，及其链接，按其指向的位置排列：替换目录将丢失什么。
 */
async function folderHash(folder: string): Promise<string> {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true });
  const relative = (entry: Dirent) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join("/");
  const kept = entries.filter((entry) => entry.isFile() || entry.isSymbolicLink()).map((entry) => ({ entry, file: relative(entry) }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const hash = createHash("sha256");
  for (const { entry, file } of kept) {
    const at = path.join(folder, file);
    if (entry.isSymbolicLink()) hash.update(`${file}\0link\0${await readlink(at)}\n`);
    else {
      const runs = ((await lstat(at)).mode & 0o111) !== 0;
      hash.update(`${file}\0${runs ? "x" : "-"}\0${createHash("sha256").update(await readFile(at)).digest("hex")}\n`);
    }
  }
  return hash.digest("hex");
}

/** 一个归档是一个顶级目录，作为 GitHub 和许多 ZIPs 包文件，或者目录本身。 */
async function singleFolder(folder: string): Promise<string> {
  const entries = await readdir(folder, { withFileTypes: true });
  return entries.length === 1 && entries[0]!.isDirectory() ? path.join(folder, entries[0]!.name) : folder;
}

function exists(target: string): Promise<boolean> {
  return lstat(target).then(() => true, (cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return false;
    throw cause;
  });
}
