import { isPluginSettingsCommand } from "../../../shared/plugins/plugin-settings.js";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  mkdir,
  open,
  readFile,
  opendir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  PLUGIN_ARCHIVE_MAX_BYTES,
  PLUGIN_ARCHIVE_MAX_ENTRIES,
  PLUGIN_MANIFEST_PATH,
  PLUGIN_SKILL_CONTENT_MAX_BYTES,
  isNewerPluginVersion,
  type StorePlugin,
} from "../../../shared/plugins/plugins.js";
import { manifestHooks } from "../../../shared/plugins/plugin-hooks.js";
import {
  agentToolName,
  PLUGIN_HOST_API_VERSION,
  pluginDisplayNameIssue,
  pluginApiIssue,
  pluginUiIssue,
  toolSchemaIssues,
  PLUGIN_MEDIA_ADAPTER_MAX_BYTES,
  PLUGIN_SCREENSHOT_MAX_BYTES,
  validatePluginManifest,
  type PluginContributions,
  type PluginManifestIssue,
  type PluginManifestV2,
} from "../../../shared/plugins/plugin-manifest.js";
import { parseSkillMetadata } from "../skills/skill-metadata.js";

// 插件索引：每个安装的插件提供的东西，安装时一次就设计出来，保存在一个文件中，所以启动读了该文件，其他的则不读。
// 没有插件代码运行来构建它。
// 插件的几个版本可以并排安装；一个条目由id和版本键入，并在其包文摘或索引计划改变时重建。
//
// 软件包从应用拥有的目录中编成索引、核查和重建（安装器的私人中转副本，然后将其移动到安装目录），所以其他任何内容都不应该更改。
// 读者仍然打开每个文件一次，拒绝链接和任何不是普通文件的，并从这些相同的字节中获取了清单，检查和摘要。

export const PLUGIN_INDEX_SCHEMA_VERSION = 2;
/** 一个工具的输入或输出的chema文件；它随每个请求一起进入模型。 */
export const PLUGIN_TOOL_SCHEMA_MAX_BYTES = 32 * 1024;
export const PLUGIN_LOCALES = ["en", "zh-CN"] as const;
export type PluginLocale = (typeof PLUGIN_LOCALES)[number];
const MAX_DEPTH = 20;

export interface PluginSkillSummary {
  name: string;
  description: string;
  /** 包内有 `./skills/<name>/SKILL.md`。 */
  path: string;
}

export interface PluginIndexEntry {
  id: string;
  version: string;
  root: string;
  /** SHA -256 超越包的路径和内容。 */
  digest: string;
  manifest: PluginManifestV2;
  /** `%key%` 字符串由 locale； `en` 持有每个键显示的用途。 */
  strings: Partial<Record<PluginLocale, Record<string, string>>>;
  skills: PluginSkillSummary[];
  /** 工具和本地指令计划，通过软件包路径，从索引字节中选择。 */
  toolSchemas: Record<string, Record<string, unknown>>;
  /** 项目携带的包件，在 `.ohmygame/plugins/` 中，而不是安装的包件。 */
  source?: "project";
}

/** `ignored`：运单上写着这个应用不使用；参见 `validatePluginManifest`。 */
export type PluginPackageResult =
  | { ok: true; entry: PluginIndexEntry; ignored?: PluginManifestIssue[] }
  | { ok: false; issues: PluginManifestIssue[]; ignored?: PluginManifestIssue[] };

class PluginPackageError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

/** `./path` 的每份普通文件，读一次。 */
type PackageSnapshot = Map<string, Buffer>;

async function readPackage(root: string): Promise<PackageSnapshot> {
  const files: PackageSnapshot = new Map();
  let entries = 0;
  let bytes = 0;
  const walk = async (directory: string, depth: number) => {
    if (depth > MAX_DEPTH)
      throw new PluginPackageError("", "folders nest too deeply");
    // 输入流，所以一个巨大的目录停止在极限，而不是被全部列出。
    for await (const entry of await opendir(directory)) {
      const target = path.join(directory, entry.name);
      const relative = `./${path.relative(root, target).split(path.sep).join("/")}`;
      if (++entries > PLUGIN_ARCHIVE_MAX_ENTRIES)
        throw new PluginPackageError("", "too many files");
      if (entry.isSymbolicLink())
        throw new PluginPackageError(relative, "packages can't contain links");
      if (entry.isDirectory()) {
        await walk(target, depth + 1);
        continue;
      }
      if (!entry.isFile())
        throw new PluginPackageError(
          relative,
          "packages can only contain files and folders",
        );
      // 而不是跟随一个链接，也不阻挡在 FIFO 上，不管现在有什么。
      const handle = await open(
        target,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      ).catch(() => {
        throw new PluginPackageError(relative, "could not be read as a file");
      });
      try {
        const stats = await handle.stat();
        if (!stats.isFile())
          throw new PluginPackageError(
            relative,
            "packages can only contain files and folders",
          );
        bytes += stats.size;
        if (bytes > PLUGIN_ARCHIVE_MAX_BYTES)
          throw new PluginPackageError("", "package is too large");
        files.set(relative, await handle.readFile());
      } finally {
        await handle.close();
      }
    }
  };
  await walk(root, 0);
  return files;
}

function digest(files: PackageSnapshot): string {
  const hash = createHash("sha256");
  for (const name of [...files.keys()].sort()) {
    const content = files.get(name)!;
    hash.update(`${name}\0${content.length}\0`);
    hash.update(content);
  }
  return hash.digest("hex");
}

function parseJson(content: Buffer | undefined): unknown {
  if (!content) return undefined;
  try {
    return JSON.parse(content.toString("utf8"));
  } catch {
    return undefined;
  }
}

function localeKey(value: string): string | undefined {
  return /^%([A-Za-z0-9_.-]+)%$/.exec(value)?.[1];
}

/**
 * 显示字符串中的 `%key%` 引用。只有字段读取 UI 显示，所以提示、 工具描述和默认值会保留字元。
 */
function localizedKeys(manifest: PluginManifestV2): Set<string> {
  const contributes = manifest.contributes ?? {};
  const texts = [
    manifest.displayName,
    manifest.description,
    manifest.longDescription,
    ...(manifest.examples ?? []),
    ...(manifest.screenshots ?? []).map((screenshot) => screenshot.caption),
    ...Object.values(manifest.configuration ?? {}).flatMap((field) => [
      field.title,
      field.description,
    ]),
    ...(contributes.projectTypes ?? []).flatMap((type) => [
      type.title,
      type.description,
    ]),
    ...(contributes.commands ?? []).map((command) => command.title),
    ...(contributes.settings?.groups ?? []).flatMap((group) => [
      group.title,
      ...group.rows.flatMap((row) =>
        "title" in row ? [row.title, row.description] : [],
      ),
    ]),
    ...(contributes.themes ?? []).map((theme) => theme.title),
    ...(contributes.providers ?? []).flatMap((provider) => [
      provider.title,
      ...(provider.models ?? []).map((model) => model.title),
    ]),
    ...(contributes.panels ?? []).map((panel) => panel.title),
    ...(contributes.previewDevices ?? []).map((device) => device.title),
    ...(contributes.previewFilters ?? []).flatMap((filter) => [filter.title, filter.source]),
    ...(contributes.inputMaps ?? []).map((map) => map.title),
    ...(contributes.browserShortcuts ?? []).map((shortcut) => shortcut.title),
  ];
  const keys = new Set<string>();
  for (const text of texts) {
    const key = text && localeKey(text);
    if (key) keys.add(key);
  }
  return keys;
}

/** 安装的字节是否仍然匹配，不重新索引或更改本地编辑的软件包。 */
export async function matchesPluginPackageDigest(root: string, expected: string): Promise<boolean> {
  const files = await readPackage(root).catch(() => undefined);
  return !!files && digest(files) === expected;
}

/** 阅读、验证和总结一个未拆包； `project` 用于一个项目携带的包。 */
export async function indexPluginPackage(
  packageRoot: string,
  { project = false }: { project?: boolean } = {},
): Promise<PluginPackageResult> {
  const root = path.resolve(packageRoot);
  let files: PackageSnapshot;
  try {
    files = await readPackage(root);
  } catch (error) {
    if (error instanceof PluginPackageError)
      return {
        ok: false,
        issues: [{ path: error.path, message: error.message }],
      };
    throw error;
  }
  return checkPackage(root, files, project);
}

function checkPackage(
  root: string,
  files: PackageSnapshot,
  project = false,
): PluginPackageResult {
  const issues: PluginManifestIssue[] = [];
  const issue = (at: string, message: string) =>
    issues.push({ path: at, message });
  const hasFolder = (folder: string) => {
    const prefix = folder.endsWith("/") ? folder : `${folder}/`;
    return [...files.keys()].some((name) => name.startsWith(prefix));
  };

  const raw = parseJson(files.get(`./${PLUGIN_MANIFEST_PATH}`));
  if (raw === undefined)
    return {
      ok: false,
      issues: [
        { path: "", message: `${PLUGIN_MANIFEST_PATH} is missing or not JSON` },
      ],
    };
  const validated = validatePluginManifest(raw, { project });
  const apiIssue = pluginApiIssue(raw);
  const apiDiagnostic = apiIssue && { path: "/engines/ohmygame-api", ...apiIssue };
  if (!validated.ok) {
    // 更新的 API 可能定义此主机的表型方案拒绝的值。
    if (apiDiagnostic?.fix === "update-app")
      return { ...validated, issues: [apiDiagnostic, ...validated.issues] };
    return validated;
  }
  const manifest = validated.manifest;
  const notes = validated.ignored ? { ignored: validated.ignored } : {};
  if (apiDiagnostic) issues.push(apiDiagnostic);
  const uiIssue = pluginUiIssue(manifest);
  if (uiIssue) issues.push({ path: "/ui/major", ...uiIssue });
  const contributes: PluginContributions = manifest.contributes ?? {};

  // 文件显示的显示点必须在包中。
  const file = (at: string, relative: string | undefined) => {
    if (relative && !files.has(relative))
      issue(at, `${relative} is not in the package`);
  };
  const folder = (at: string, relative: string | undefined) => {
    if (relative && !hasFolder(relative))
      issue(at, `${relative} is not a folder in the package`);
  };
  file("/icon", manifest.icon);
  manifest.screenshots?.forEach((screenshot, index) => {
    const at = `/screenshots/${index}/path`, bytes = files.get(screenshot.path);
    if (!bytes) issue(at, `${screenshot.path} is not in the package`);
    else if (bytes.length > PLUGIN_SCREENSHOT_MAX_BYTES) issue(at, `${screenshot.path} is larger than ${PLUGIN_SCREENSHOT_MAX_BYTES / 1024 / 1024} MB`);
  });
  file("/entrypoints/native", manifest.entrypoints?.native);
  contributes.projectTypes?.forEach((type, index) => {
    file(`/contributes/projectTypes/${index}/icon`, type.icon);
    const cover = type.cover ? files.get(type.cover) : undefined;
    if (type.cover && !cover) issue(`/contributes/projectTypes/${index}/cover`, `${type.cover} is not in the package`);
    else if (cover && cover.length > PLUGIN_SCREENSHOT_MAX_BYTES) issue(`/contributes/projectTypes/${index}/cover`, `${type.cover} is larger than ${PLUGIN_SCREENSHOT_MAX_BYTES / 1024 / 1024} MB`);
    folder(`/contributes/projectTypes/${index}/template`, type.template);
  });
  contributes.commands?.forEach((command, index) =>
    file(`/contributes/commands/${index}/icon`, command.icon),
  );
  contributes.providers?.forEach((provider, index) => {
    file(`/contributes/providers/${index}/icon`, provider.icon);
    const adapter = provider.media?.adapter, at = `/contributes/providers/${index}/media/adapter`;
    const bytes = adapter ? files.get(adapter) : undefined;
    if (adapter && !bytes) issue(at, `${adapter} is not in the package`);
    else if (bytes && bytes.length > PLUGIN_MEDIA_ADAPTER_MAX_BYTES) issue(at, `${adapter} is larger than ${PLUGIN_MEDIA_ADAPTER_MAX_BYTES / 1024} KB`);
  });
  contributes.panels?.forEach((panel, index) => {
    file(`/contributes/panels/${index}/entry`, panel.entry);
    file(`/contributes/panels/${index}/icon`, panel.icon);
  });
  const toolSchemas: Record<string, Record<string, unknown>> = {};
  const schemas = [
    ...(contributes.tools ?? []).flatMap((tool, index) =>
      (["input", "output"] as const).map((key) => ({ at: `/contributes/tools/${index}/${key}`, schema: tool[key] })),
    ),
    ...(contributes.commands ?? []).map((command, index) => ({
      at: `/contributes/commands/${index}/run/input`,
      schema: "native" in command.run ? command.run.input : undefined,
    })),
  ];
  for (const { at, schema } of schemas) {
    if (!schema) continue;
    const bytes = files.get(schema);
    if (!bytes) {
      issue(at, `${schema} is not in the package`);
      continue;
    }
    if (bytes.length > PLUGIN_TOOL_SCHEMA_MAX_BYTES) {
      issue(
        at,
        `${schema} is larger than ${PLUGIN_TOOL_SCHEMA_MAX_BYTES / 1024} KB`,
      );
      continue;
    }
    const value = parseJson(bytes);
    if (value === undefined) {
      issue(at, `${schema} is not JSON`);
      continue;
    }
    const problems = toolSchemaIssues(value);
    for (const problem of problems) issue(at, `${schema}: ${problem}`);
    if (!problems.length)
      toolSchemas[schema] = value as Record<string, unknown>;
  }

  // 技能：每 `<folder>/<name>/SKILL.md`，以其目录命名。
  const skills: PluginSkillSummary[] = [];
  if (contributes.skills) {
    const base = contributes.skills.replace(/\/$/, "");
    folder("/contributes/skills", base);
    for (const [name, content] of files) {
      if (!name.startsWith(`${base}/`)) continue;
      const parts = name.slice(base.length + 1).split("/");
      if (parts.length !== 2 || parts[1] !== "SKILL.md") continue;
      const skill = parts[0]!;
      const at = `/contributes/skills/${skill}`;
      if (content.length > PLUGIN_SKILL_CONTENT_MAX_BYTES) {
        issue(at, "SKILL.md is too large");
        continue;
      }
      let metadata;
      try {
        metadata = parseSkillMetadata(content.toString("utf8"));
      } catch {
        issue(at, "SKILL.md frontmatter is not valid YAML");
        continue;
      }
      if (metadata.name !== skill)
        issue(at, "the skill's name must match its folder");
      else if (!metadata.description)
        issue(at, "the skill needs a description");
      else
        skills.push({
          name: skill,
          description: metadata.description,
          path: name,
        });
    }
    skills.sort((a, b) => a.name.localeCompare(b.name));
    if (
      !skills.length &&
      !issues.some((item) => item.path.startsWith("/contributes/skills"))
    )
      issue("/contributes/skills", "no skills found");
  }
  const skillNames = new Set(skills.map((skill) => skill.name));
  contributes.commands?.forEach((command, index) => {
    if (
      "skill" in command.run &&
      command.run.skill &&
      !skillNames.has(command.run.skill)
    )
      issue(
        `/contributes/commands/${index}/run/skill`,
        `no skill named ${command.run.skill}`,
      );
  });

  // 字符串： `en` 必须定义每个显示的用途的键。
  const strings: PluginIndexEntry["strings"] = {};
  for (const locale of PLUGIN_LOCALES) {
    const relative = `./locales/${locale}.json`;
    if (!files.has(relative)) continue;
    const value = parseJson(files.get(relative));
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      !Object.values(value).every(
        (text) => typeof text === "string" && text.length > 0,
      )
    )
      issue(relative, "must be an object of non-empty strings");
    else strings[locale] = value as Record<string, string>;
  }
  for (const key of localizedKeys(manifest))
    if (!localeText(strings.en, key)) issue("./locales/en.json", `missing %${key}%`);

  if (issues.length) return { ok: false, issues, ...notes };
  return {
    ok: true,
    ...notes,
    entry: {
      id: manifest.id,
      version: manifest.version,
      root,
      digest: digest(files),
      manifest,
      strings,
      skills,
      toolSchemas,
      ...(project ? { source: "project" as const } : {}),
    },
  };
}

/** 一揽子方案按标题增加的内容；工具和技能被计算在内。 */
export function pluginAdds(entry: Pick<PluginIndexEntry, "manifest" | "skills">, text: (value: string) => string): StorePlugin["adds"] {
  const contributes = entry.manifest.contributes ?? {};
  const hooks = manifestHooks(entry.manifest);
  return {
    projectTypes: (contributes.projectTypes ?? []).map((type) => text(type.title)),
    panels: (contributes.panels ?? []).map((panel) => text(panel.title)),
    commands: (contributes.commands ?? []).filter((command) => !isPluginSettingsCommand(entry.manifest, command.id)).map((command) => text(command.title)),
    mcpServers: (contributes.mcpServers ?? []).map((server) => text(server.title)),
    modelProviders: (contributes.providers ?? []).map((provider) => text(provider.title)),
    agents: (contributes.agents ?? []).map((agent) => text(agent.title)),
    tools: contributes.tools?.length ?? 0,
    skills: entry.skills.length,
    ...(hooks.length ? { hooks: [...hooks] } : {}),
    ...(contributes.instructions ? { instructions: contributes.instructions } : {}),
  };
}

/** 插件是否只添加了加入应用本身，模型提供者和智能体，所以项目开关无法到达。 */
export function pluginAppOnly(manifest: Pick<PluginManifestV2, "contributes">): boolean {
  const kinds = Object.keys(manifest.contributes ?? {});
  return kinds.length > 0 && kinds.every((kind) => kind === "providers" || kind === "agents");
}

/** 授权检查适用于新包；以前的发行版仍然可以安装和加载。 */
export function pluginDisplayNameIssues({ manifest, strings }: PluginIndexEntry): PluginManifestIssue[] {
  const key = localeKey(manifest.displayName);
  const names = key ? PLUGIN_LOCALES.flatMap((locale) => {
    const name = localeText(strings[locale], key);
    return name === undefined ? [] : [{ path: "./locales/" + locale + ".json: " + key, name }];
  }) : [{ path: "/displayName", name: manifest.displayName }];
  return names.flatMap(({ path, name }) => {
    const message = pluginDisplayNameIssue(name);
    return message ? [{ path, message }] : [];
  });
}

/** 确定显示的显示字符串：在语言区中为 `%key%`，然后为 `en`。 */
export function localizePluginString(
  entry: Pick<PluginIndexEntry, "strings">,
  value: string,
  locale: PluginLocale,
): string {
  const key = localeKey(value);
  if (!key) return value;
  return localeText(entry.strings[locale], key) ?? localeText(entry.strings.en, key) ?? value;
}

/** 一个本地文件对键的自有字符串： `%toString%` names nothing。 */
function localeText(table: Record<string, string> | undefined, key: string): string | undefined {
  return table && Object.hasOwn(table, key) ? table[key] : undefined;
}

type ContributionKind = Exclude<
  keyof PluginContributions,
  "skills" | "settings" | "instructions"
>;
type ContributionItem<K extends ContributionKind> = NonNullable<
  PluginContributions[K]
>[number];

export interface IndexedContribution<K extends ContributionKind> {
  plugin: string;
  version: string;
  /** `publisher/name:id`，或 `publisher/name:tool` 用于工具。 */
  id: string;
  item: ContributionItem<K>;
  /** 对于工具，名字智能体称它为"。 */
  agentName?: string;
}

interface IndexFile {
  schema: number;
  /**
   * 读取清单的插件 API。一个更古老的应用会放弃它不知道的字段，所以一个更新的新程序会读取这些包。
   */
  api?: string;
  entries: PluginIndexEntry[];
}

const key = (id: string, version: string) => `${id}@${version}`;
const newestFirst = (a: PluginIndexEntry, b: PluginIndexEntry) =>
  isNewerPluginVersion(a.version, b.version)
    ? -1
    : isNewerPluginVersion(b.version, a.version)
      ? 1
      : 0;

export class PluginIndex {
  #entries = new Map<string, PluginIndexEntry>();
  /** 按要求的顺序，一次修改并保存一个运行。 */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string) {}

  /**
   * 读取索引。由另一个索引方案编写的条目会从其软件包中重建；软件包已经丢失或不再有效退出。
   */
  load(): Promise<void> {
    return this.#serial(async () => {
      const data = parseJson(
        await readFile(this.file).catch(() => undefined),
      ) as IndexFile | undefined;
      this.#entries.clear();
      if (!data || !Array.isArray(data.entries)) return;
      if (data.schema === PLUGIN_INDEX_SCHEMA_VERSION && data.api === PLUGIN_HOST_API_VERSION) {
        for (const entry of data.entries)
          this.#entries.set(key(entry.id, entry.version), entry);
        return;
      }
      for (const entry of data.entries) {
        const result = await indexPluginPackage(entry.root).catch(
          () => undefined,
        );
        if (result?.ok)
          this.#entries.set(
            key(result.entry.id, result.entry.version),
            result.entry,
          );
      }
      await this.#save();
    });
  }

  entries(): PluginIndexEntry[] {
    return [...this.#entries.values()].sort(
      (a, b) => a.id.localeCompare(b.id) || newestFirst(a, b),
    );
  }

  /** 安装了插件的版本，首先是最新版本。 */
  versions(id: string): PluginIndexEntry[] {
    return this.entries().filter((entry) => entry.id === id);
  }

  /** 一个版本的插件，或者它没有给出版本时最新的。 */
  get(id: string, version?: string): PluginIndexEntry | undefined {
    return version ? this.#entries.get(key(id, version)) : this.versions(id)[0];
  }

  /** 索引一个已解开的软件包。管理安装替换了上一个 ID 的条目。 */
  add(root: string, { replace = false }: { replace?: boolean } = {}): Promise<PluginPackageResult> {
    return this.#serial(async () => {
      const result = await indexPluginPackage(root);
      if (result.ok) {
        const { id, version } = result.entry;
        const next = new Map(this.#entries);
        if (replace) for (const other of this.versions(id)) next.delete(key(id, other.version));
        next.set(key(id, version), result.entry);
        await this.#save(next);
        this.#entries = next;
      }
      return result;
    });
  }

  /** 忘记一个版本，或者每个版本都不给。 */
  remove(id: string, version?: string): Promise<void> {
    return this.#serial(() => this.#remove(version ? [{ id, version }] : this.versions(id)));
  }

  /** 丢弃取代了单个索引书写的旧商店中的条目。 */
  removeVersions(entries: readonly Pick<PluginIndexEntry, "id" | "version">[]): Promise<void> {
    return this.#serial(() => this.#remove(entries));
  }

  async #remove(entries: readonly Pick<PluginIndexEntry, "id" | "version">[]): Promise<void> {
    const next = new Map(this.#entries);
    for (const entry of entries) next.delete(key(entry.id, entry.version));
    if (next.size === this.#entries.size) return;
    await this.#save(next);
    this.#entries = next;
  }

  /**
   * 检查磁盘上的一个项与其软件包相对应，并在软件包更改时重新索引。当软件包消失、无效或现在另一个插件或版本，该插件或版本也丢弃该条目时返回 false。
   */
  verify(id: string, version: string): Promise<boolean> {
    return this.#serial(async () => {
      const entry = this.#entries.get(key(id, version));
      if (!entry) return false;
      const files = await readPackage(entry.root).catch(() => undefined);
      if (files && digest(files) === entry.digest) return true;
      const result = files ? checkPackage(entry.root, files) : undefined;
      const same =
        result?.ok &&
        result.entry.id === id &&
        result.entry.version === version;
      const next = new Map(this.#entries);
      if (same) next.set(key(id, version), result.entry);
      else next.delete(key(id, version));
      await this.#save(next);
      this.#entries = next;
      return Boolean(same);
    });
  }

  /**
   * 一种跨插件的贡献，从每个插件的最新版本到项目选择自己的版本。
   */
  contributions<K extends ContributionKind>(kind: K): IndexedContribution<K>[] {
    const newest = new Map<string, PluginIndexEntry>();
    for (const entry of this.entries())
      if (!newest.has(entry.id)) newest.set(entry.id, entry);
    return [...newest.values()].flatMap((entry) =>
      ((entry.manifest.contributes?.[kind] ?? []) as ContributionItem<K>[]).map(
        (item) =>
          "name" in item
            ? {
                plugin: entry.id,
                version: entry.version,
                id: `${entry.id}:${item.name}`,
                item,
                agentName: agentToolName(entry.id, item.name),
              }
            : {
                plugin: entry.id,
                version: entry.version,
                id: `${entry.id}:${item.id}`,
                item,
              },
      ),
    );
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => {});
    return run;
  }

  async #save(entries = this.#entries): Promise<void> {
    const data: IndexFile = {
      schema: PLUGIN_INDEX_SCHEMA_VERSION,
      api: PLUGIN_HOST_API_VERSION,
      entries: [...entries.values()].sort((a, b) => a.id.localeCompare(b.id) || newestFirst(a, b)),
    };
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(data)}\n`, { mode: 0o600 });
      await rename(temporary, this.file);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}
