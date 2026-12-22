import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  realpath,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { ProjectState, ProjectType } from "@/shared/contracts/contracts.js";
import { PLUGIN_PROJECT_KINDS } from "@/shared/project/project-runtime.js";
import type { WebBuild } from "@/shared/contracts/extension-host-protocol.js";
import type { PluginGameUseSpec } from "@/shared/preview/playtest.js";
import type { PluginGameHooks } from "@/daemon/modules/plugin/plugin-game-runtime.js";
import {
  CORE_PROJECT_TYPES,
  PROJECT_FILE_NAME,
  PROJECT_FILE_SCHEMA_URL,
  projectTypePlugin,
} from "@/shared/project/project-file.js";
import { ExtensionHostError } from "@/daemon/extension-hosts.js";
import {
  localizePluginString,
  type PluginIndexEntry,
  type PluginLocale,
} from "@/daemon/modules/plugin/plugin-index.js";
import type { PluginServices } from "@/daemon/modules/plugin/plugin-services.js";
import {
  capabilityGrants,
  createProjectPlugins,
  missingGrants,
  projectFolderKey,
  readProjectFile,
} from "./project-plugins.js";

// 项目类型：应用的两种都有，这些插件也贡献了。
// 插件类型带有模板或 `createProject` 钩，文件在目录中识别，以及其游戏如何预览。
// `"web-build"` 型的插件构建了游戏的网页版本，主机像任何网页游戏一样在游戏面板中服务。


type ProjectTypeContribution = NonNullable<
  NonNullable<PluginIndexEntry["manifest"]["contributes"]>["projectTypes"]
>[number];

export interface AvailableProjectType {
  /** 核心类型，或 `publisher/name:type`。 */
  id: string;
  title: string;
  description?: string;
  preview?: ProjectTypeContribution["preview"];
  /** 对于插件类型：插件和版本的新项目使用，并附有其图标和包摘要。 */
  plugin?: { id: string; version: string; icon?: string; revision?: string };
  /** 该类型会为其卡片带来图片，服务于/plugins/： id/project-types/： type/cover. */
  cover?: boolean;
  /** 无论是从文件还是插件的钩子开始它的新项目。 */
  creates?: "template" | "hook";
  /** 该类型插件要求的人物不允许的；创建其中的项目允许的。 */
  asks?: string[];
}

const CORE_TITLES: Record<
  (typeof CORE_PROJECT_TYPES)[number],
  Record<PluginLocale, string>
> = {
  general: { en: "General", "zh-CN": "通用" },
};

/** 建筑需要几分钟；需要更长时间的建筑被停止。 */
const WEB_BUILD_TIMEOUT_MS = 10 * 60_000;
/**
 * 一个新运行来框架 N，插件在游戏加载时可以在后期帧重复，可以像构建一样需要时间。
 */
const CAPTURE_FRAME_TIMEOUT_MS = WEB_BUILD_TIMEOUT_MS;
/** 识别目录读数从未超过这些文件的元数据。 */
const RECOGNIZE_FILES_MAX = 10;

const unavailable = (message: string) =>
  new ExtensionHostError("unavailable", message);

function contribution(
  entry: PluginIndexEntry,
  typeId: string,
): ProjectTypeContribution | undefined {
  return entry.manifest.contributes?.projectTypes?.find(
    (type) => type.id === typeId,
  );
}

/** 核心类型先是，然后从最新版本中逐个安装插件的类型。 */
export async function availableProjectTypes(
  services: PluginServices,
  locale: PluginLocale = "en",
): Promise<AvailableProjectType[]> {
  await services.ready();
  const types: AvailableProjectType[] = CORE_PROJECT_TYPES.map((id) => ({
    id,
    title: CORE_TITLES[id][locale],
  }));
  const seen = new Set<string>();
  for (const entry of services.index.entries()) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const newest = services.index.get(entry.id)!;
    if (services.grants.plugin(newest.id)?.enabled === false) continue;
    const hasCreate = Boolean(newest.manifest.entrypoints?.native);
    const asks = missingGrants(capabilityGrants(newest.manifest), services.grants.plugin(newest.id)?.allowed ?? []);
    for (const type of newest.manifest.contributes?.projectTypes ?? [])
      types.push({
        id: `${newest.id}:${type.id}`,
        title: localizePluginString(newest, type.title, locale),
        ...(type.description
          ? {
              description: localizePluginString(
                newest,
                type.description,
                locale,
              ),
            }
          : {}),
        preview: type.preview,
        plugin: { id: newest.id, version: newest.version, ...(newest.manifest.icon ? { icon: newest.manifest.icon } : {}), revision: newest.digest },
        ...(type.cover ? { cover: true } : {}),
        creates: type.template ? "template" : hasCreate ? "hook" : "template",
        ...(asks.length ? { asks } : {}),
      });
  }
  return types;
}

/**
 * The plugin types a folder looks like, for 导入文件夹: every file a type's
 * `recognize` lists must exist as a file. When several match, the person
 * chooses.
 */
export async function recognizeProjectTypes(
  folder: string,
  services: PluginServices,
): Promise<AvailableProjectType[]> {
  const root = await realpath(folder);
  const matches: AvailableProjectType[] = [];
  for (const type of await availableProjectTypes(services)) {
    if (!type.plugin) continue;
    const entry = services.index.get(type.plugin.id, type.plugin.version);
    if (!entry) continue;
    const files =
      contribution(entry, type.id.slice(type.plugin.id.length + 1))?.recognize
        ?.files ?? [];
    if (!files.length) continue;
    const present = await Promise.all(
      files.slice(0, RECOGNIZE_FILES_MAX).map(async (file) => {
        // 路径被验证为表单中的平坦相对片段。
        const target = path.join(root, file);
        const stats = await lstat(target).catch(() => undefined);
        return Boolean(stats?.isFile());
      }),
    );
    if (present.every(Boolean) && services.index.get(entry.id) === entry) matches.push(type);
  }
  return matches;
}

/** 将模板复制到一个空目录；拒绝链接和特殊文件。 */
async function copyTemplate(source: string, target: string): Promise<void> {
  for (const item of await readdir(source, { withFileTypes: true })) {
    const from = path.join(source, item.name);
    const to = path.join(target, item.name);
    if (item.isDirectory()) {
      await mkdir(to, { recursive: true });
      await copyTemplate(from, to);
    } else if (item.isFile()) {
      // 主机会自己写项目文件。
      if (item.name === PROJECT_FILE_NAME) continue;
      await copyFile(from, to);
    } else throw new Error(`${from} is not a file or folder`);
  }
}

/**
 * 在空目录中启动一个插件类型的项目：用该类型的插件写 `ohmygame.json` (被放在那里，因为被人们选择了)，然后是模板或插件的 `createProject`。
 */
export async function createTypedProject({
  folder,
  type,
  name,
  plugins = {},
  services,
  signal,
}: {
  folder: string;
  type: string;
  name: string;
  /** 创建项目时所选择的安装软件包。 */
  plugins?: Record<string, string>;
  services: PluginServices;
  signal?: AbortSignal;
}): Promise<void> {
  await services.ready();
  await mkdir(folder, { recursive: true });
  const existing = (await readdir(folder)).filter(
    (item) => item !== ".DS_Store",
  );
  if (existing.length) throw new Error("A new project needs an empty folder");
  const owner = projectTypePlugin(type);
  if (!owner) {
    if (!(CORE_PROJECT_TYPES as readonly string[]).includes(type))
      throw new Error(`${type} is not a project type`);
    await createProjectPlugins({
      folder,
      type,
      plugins,
      index: services.index,
      grants: services.grants,
    });
    return;
  }
  const entry = services.index.get(owner, plugins[owner]);
  if (!entry) throw unavailable(`${owner} is not installed`);
  const typeId = type.slice(owner.length + 1);
  const contributed = contribution(entry, typeId);
  if (!contributed)
    throw unavailable(
      `${owner} ${entry.version} has no project type ${typeId}`,
    );
  await createProjectPlugins({
    folder,
    type,
    plugins: { ...plugins, [owner]: entry.version },
    index: services.index,
    grants: services.grants,
  });
  if (contributed.template)
    await copyTemplate(path.resolve(entry.root, contributed.template), folder);
  else if (entry.manifest.entrypoints?.native)
    await services.native.projectTypeHook(type, "createProject", {
      folder,
      input: { name },
      signal,
      timeoutMs: WEB_BUILD_TIMEOUT_MS,
    });
  await services.changed(folder);
}

/**
 * Takes on a folder that already holds a plugin type's project, for 导入文件夹:
 * the type must recognize it. Writes `ohmygame.json` only when the folder has
 * none; one that exists is the folder's own and is never rewritten.
 */
export async function adoptTypedProject({
  folder,
  type,
  services,
}: {
  folder: string;
  type: string;
  services: PluginServices;
}): Promise<void> {
  await services.ready();
  const owner = projectTypePlugin(type);
  if (!owner) throw new Error(`${type} is one of the app's own types`);
  const key = await projectFolderKey(folder);
  const existing = await readProjectFile(key);
  if (existing && !existing.ok)
    throw new Error(
      `The folder's ${PROJECT_FILE_NAME} is invalid: ${existing.issues.slice(0, 3).join("; ")}`,
    );
  if (existing?.ok) {
    if (existing.file.type !== type)
      throw new Error(
        `The folder's ${PROJECT_FILE_NAME} says it is ${existing.file.type}`,
      );
    const entry = services.index.get(owner);
    if (!entry || !contribution(entry, type.slice(owner.length + 1)))
      throw unavailable(`Install a version of ${owner} that provides ${type}`);
  } else {
    if (
      !(await recognizeProjectTypes(key, services)).some(
        (match) => match.id === type,
      )
    )
      throw new Error(`The folder doesn't look like a ${type} project`);
    // 仅在仍然缺失的情况下创建：同时制作的另一文件是目录的自有，并且从未被替换。
    try {
      await writeFile(
        path.join(key, PROJECT_FILE_NAME),
        // `writeProjectFile` 保存它用于旧版本的精确版本。
        `${JSON.stringify({ $schema: PROJECT_FILE_SCHEMA_URL, type, plugins: { [owner]: services.index.get(owner)!.version } }, null, 2)}\n`,
        { flag: "wx" },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST")
        throw new Error(
          `The folder's ${PROJECT_FILE_NAME} appeared while it was being added; add it again`,
        );
      throw error;
    }
  }
  await services.changed(folder);
}

/**
 * 应用记录了该类项目的内容：应用在屏幕上对它的路由进行排序，以及预览它的插件。 `ohmygame.json` 在项目运行时决定其他一切。
 */
export function projectKind(type: AvailableProjectType): {
  kind: ProjectType;
  pluginType?: NonNullable<ProjectState["pluginType"]>;
} {
  if (!type.plugin || !type.preview) return { kind: type.id as ProjectType };
  const alias = Object.entries(PLUGIN_PROJECT_KINDS).find(
    ([, id]) => id === type.id,
  )?.[0] as ProjectType | undefined;
  // `"web"` 类型的文件按原样提供， `"web-build"` 1的插件建置， `"native"` 1通过插件的命令在 OhMyGame 之外运行。
  return {
    kind: alias ?? "general",
    pluginType: { id: type.id, plugin: type.plugin.id, preview: type.preview },
  };
}

/** `ohmygame.json` 命名插件类型的目录的记录，从它使用的插件中找到。 */
export async function projectKindAt(
  folder: string,
  services: PluginServices,
): Promise<ReturnType<typeof projectKind> | undefined> {
  await services.ready();
  const read = await readProjectFile(folder);
  if (!read?.ok) return undefined;
  const owner = projectTypePlugin(read.file.type);
  const entry = owner ? await services.carried(folder, owner) ?? services.index.get(owner) : undefined;
  const contributed = entry
    ? contribution(entry, read.file.type.slice(owner!.length + 1))
    : undefined;
  if (!entry || !contributed) return undefined;
  return projectKind({
    id: read.file.type,
    title: contributed.title,
    preview: contributed.preview,
    plugin: { id: entry.id, version: entry.version },
  });
}

/**
 * 游戏 `game_use` 通过项目类型打开：一种宣布 `gameUse` 的 `"native"` 类型，而它的插件则在那里打开并允许。 `provider` 是类型， `publisher/name:type`。
 */
export async function projectGameUse(
  folder: string,
  services: PluginServices,
): Promise<{ provider: string; version: string; spec: PluginGameUseSpec } | undefined> {
  const resolved = await services.resolve(folder).catch(() => undefined);
  if (!resolved?.ok || !resolved.file || !resolved.typeReady) return undefined;
  const type = resolved.file.type;
  const owner = projectTypePlugin(type);
  const entry = resolved.plugins.find((plugin) => plugin.providesType)?.entry;
  const contributed = owner && entry ? contribution(entry, type.slice(owner.length + 1)) : undefined;
  if (contributed?.preview !== "native" || !contributed.gameUse) return undefined;
  return { provider: type, version: entry!.version, spec: contributed.gameUse as PluginGameUseSpec };
}

/** `PluginGameRuntime` 对项目类型的要求是，它是否要求扩展主机？ */
export function projectGameHooks(
  folder: string,
  services: PluginServices,
  { provider, version }: { provider: string; version: string },
): PluginGameHooks {
  return {
    call: (input, signal) =>
      services.native.projectTypeHook(provider, "gameUse", {
        folder,
        input,
        signal,
        timeoutMs:
          input.operation === "captureFrame"
            ? CAPTURE_FRAME_TIMEOUT_MS
            : undefined,
      }),
    generation: () => services.native.hostGeneration(folder),
    hold: () => services.native.holdHost(folder),
    current: async () => {
      const now = await projectGameUse(folder, services).catch(
        () => undefined,
      );
      // 另一个版本的会话是自己的；该版本会得到自己的运行时间。
      return now?.provider === provider && now.version === version ? now.spec : undefined;
    },
  };
}

/**
 * 使用它的插件构建 `"web-build"` 项目的游戏，并返回目录以服务。当项目类型不是以这种方式构建时，未定义。
 */
export async function buildWebPreview({
  folder,
  services,
  signal,
  onProgress,
}: {
  folder: string;
  services: PluginServices;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
}): Promise<{ directory: string; entry: string } | undefined> {
  if ((await projectKindAt(folder, services))?.pluginType?.preview !== "web-build")
    return undefined;
  const resolved = await services.resolve(folder);
  if (!resolved.ok || !resolved.file) return undefined;
  if (!resolved.typeReady)
    throw unavailable(
      `The project's type comes from a plugin that isn't on here: ${resolved.plugins.find((plugin) => plugin.providesType)?.status ?? "missing"}`,
    );
  const result = (await services.native.projectTypeHook(
    resolved.file.type,
    "buildWeb",
    { folder, signal, onProgress, timeoutMs: WEB_BUILD_TIMEOUT_MS },
  )) as Partial<WebBuild> | undefined;
  return checkedWebBuild(folder, result);
}

/** 建筑留在项目里，作为页面的目录。 */
async function checkedWebBuild(
  folder: string,
  result: Partial<WebBuild> | undefined,
): Promise<{ directory: string; entry: string }> {
  const fail = (why: string) =>
    new ExtensionHostError("failed", `The web build ${why}`);
  if (!result || typeof result.folder !== "string")
    throw fail("did not say where it is");
  const entry = result.entry ?? "index.html";
  if (
    typeof entry !== "string" ||
    entry.includes("..") ||
    path.isAbsolute(entry)
  )
    throw fail("named a page outside its folder");
  const root = await realpath(folder);
  const directory = await realpath(path.resolve(root, result.folder)).catch(
    () => undefined,
  );
  const relative = directory ? path.relative(root, directory) : "..";
  if (!directory || relative.startsWith("..") || path.isAbsolute(relative))
    throw fail("is not in the project folder");
  const page = await lstat(path.join(directory, entry)).catch(() => undefined);
  if (!page?.isFile()) throw fail(`has no ${entry}`);
  return { directory, entry };
}
