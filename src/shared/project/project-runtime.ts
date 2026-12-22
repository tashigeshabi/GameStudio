import {
  PROJECT_TYPE_IDS,
  type ProjectState,
  type ProjectType,
} from "@/shared/contracts/contracts.js";

export function isProjectType(value: unknown): value is ProjectType {
  return value === "plugin" || PROJECT_TYPE_IDS.some((type) => type === value);
}

/** 这些工作区配置时可以使用平台的Web运行时间。 */
export function isWebRuntimeProjectType(type: ProjectType): boolean {
  return type === "web-game" || type === "general";
}

/** 能力独立于预览进程的准备或错误。 */
export function supportsWebPreview(
  project?: Pick<ProjectState, "type" | "webPreviewEnabled" | "pluginType">,
): boolean {
  return (
    buildsWebPreview(project) ||
    (project?.pluginType?.preview !== "native" &&
      (project?.type === "web-game" ||
        (project?.type === "general" && project.webPreviewEnabled === true)))
  );
}

/** 一个插件构建了游戏的网页版本，面板服务于此；其启动设置不适用。 */
export function buildsWebPreview(
  project?: Pick<ProjectState, "pluginType">,
): boolean {
  return project?.pluginType?.preview === "web-build";
}

/** 现时为插件类型的 App 项目类型；该应用的自身路由仍然命名它们。 */
export const PLUGIN_PROJECT_KINDS = {
  "godot-game": "ohmygame/godot:godot-game",
} as const satisfies Record<string, string>;

/** 使用插件的注册类型来创建，包括来自老客户的请求。 */
export function projectTypeForCreation(type: string): string {
  const aliases: Readonly<Record<string, string>> = PLUGIN_PROJECT_KINDS;
  return Object.hasOwn(aliases, type) ? aliases[type]! : type;
}

/**
 * 插件是否适合项目类型，由它的 `appliesTo` ( 无任何一种表示每一种类型)。属于插件类型的应用类型现在匹配任意一种名称。
 */
export function pluginAppliesTo(appliesTo: readonly string[] | undefined, type: string): boolean {
  if (!appliesTo) return true;
  const kinds: Record<string, string> = PLUGIN_PROJECT_KINDS;
  const names = [type, kinds[type], ...Object.keys(kinds).filter((kind) => kinds[kind] === type)];
  return names.some((name) => name !== undefined && appliesTo.includes(name));
}

/**
 * 是否适合项目本身应用的插件。它会按照项目本身的种类（网页游戏，素材控制），而项目文件不会与 `general` 相分离，或者由项目所在的插件类型。
 */
export function appWidePluginSuits(
  appliesTo: readonly string[] | undefined,
  project: { type: string; pluginType?: { id: string } | undefined },
): boolean {
  return pluginAppliesTo(appliesTo, project.type) || Boolean(project.pluginType && appliesTo?.includes(project.pluginType.id));
}

export function webPreviewSettingsChanged(
  before: ProjectState,
  after: ProjectState,
): boolean {
  const mode = before.previewMode ?? "auto";
  if (
    supportsWebPreview(before) !== supportsWebPreview(after) ||
    (before.startupDirectory ?? ".") !== (after.startupDirectory ?? ".") ||
    mode !== (after.previewMode ?? "auto") ||
    before.previewPort !== after.previewPort
  )
    return true;
  if (mode === "static") return false;
  if (mode === "command")
    return (
      (before.previewCommand ?? "").trim() !==
      (after.previewCommand ?? "").trim()
    );
  return (
    (before.startupScript ?? "dev") !== (after.startupScript ?? "dev") ||
    before.packageManager !== after.packageManager ||
    JSON.stringify(before.previewArguments) !==
      JSON.stringify(after.previewArguments)
  );
}

/**
 * 项目是否可以不经个人询问而运行自己的代码： OhMyGame 中制作的，或者一旦播放或发送消息就从其他地方制作的，在此之前它不会自行开始其预览。
 */
export function projectEngaged(project: Pick<ProjectState, "origin" | "engagedAt">): boolean {
  return project.origin === undefined || project.engagedAt !== undefined;
}
