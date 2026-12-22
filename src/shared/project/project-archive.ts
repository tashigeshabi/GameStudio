import type { ProjectCoverMode, ProjectState } from "@/shared/contracts/contracts.js";
import { PREVIEW_SETTING_KEYS } from "@/shared/preview/preview-settings.js";
import { PROJECT_SETTINGS_VERSION } from "./project-layout.js";

/**
 * 项目归档是项目目录的 ZIP 文件：其类型为 `ohmygame.json`，其名称和设置为 `.ohmygame/settings.json`，其封面和标志为旁边。
 * 第一版的档案将这个显示在它们的根部，项目的工作区在 `workspace/` 以下，当项目有它们时，它的封面为 `cover.webp`，其上传的标志为 `logo.webp`。它们仍然被导入。
 */
export const PROJECT_ARCHIVE_MANIFEST = "ohmygame-project.json";
export const PROJECT_ARCHIVE_WORKSPACE = "workspace";
export const PROJECT_ARCHIVE_COVER = "cover.webp";
export const PROJECT_ARCHIVE_LOGO = "logo.webp";
export const PROJECT_ARCHIVE_FORMAT = "ohmygame-project";
export const PROJECT_ARCHIVE_VERSION = 1;

/** 请求输入归档的正文类型，流化而不是缓冲。 */
export const PROJECT_ARCHIVE_CONTENT_TYPE =
  "application/vnd.ohmygame.project-archive";
/** 限制上传的文件和它提取的文件。 */
export const PROJECT_ARCHIVE_MAX_BYTES = 10 * 1024 * 1024 * 1024;
export const PROJECT_ARCHIVE_MAX_ENTRIES = 200_000;

/**
 * 项目目录在 `.ohmygame/settings.json` 中包含的名称和设置。
 * 它的类型在 `ohmygame.json` 中； `kind` 命名了该文件不告知它的应用类型：一个网页游戏或素材坎瓦斯，它称之为 `general`，以及它不能命名的种类，插件的工作区和 Godot 之前的 Godot 项目。
 */
export const PROJECT_SETTING_KEYS = [
  "name",
  "webPreviewEnabled",
  "startupDirectory",
  "startupScript",
  "packageManager",
  "previewPath",
  "previewViewport",
  "mediaModelDefaults",
  "mediaGenerationOff",
  "appearance",
  ...PREVIEW_SETTING_KEYS,
] as const satisfies readonly (keyof ProjectState)[];

/** 应用的种类是 `ohmygame.json` 没有区分的。 */
export const PROJECT_SETTING_KINDS = ["web-game", "asset-canvas", "godot-game", "plugin"] as const;
export type ProjectSettingKind = (typeof PROJECT_SETTING_KINDS)[number];

export type ProjectSettings = Pick<ProjectState, "name"> &
  Partial<Pick<ProjectState, (typeof PROJECT_SETTING_KEYS)[number]>> & { kind?: ProjectSettingKind };

/** 第一版档案的列表的设置，也命名类型。 */
export const PROJECT_ARCHIVE_SETTING_KEYS = [
  ...PROJECT_SETTING_KEYS,
  "type",
  "pluginType",
] as const satisfies readonly (keyof ProjectState)[];

export type ProjectArchiveSettings = Pick<ProjectState, "name" | "type"> &
  Partial<Pick<ProjectState, (typeof PROJECT_ARCHIVE_SETTING_KEYS)[number]>>;

export interface ProjectArchiveManifest {
  format: typeof PROJECT_ARCHIVE_FORMAT;
  version: typeof PROJECT_ARCHIVE_VERSION;
  project: ProjectArchiveSettings;
  /** 档案封面封面时到场；说明是否是手选的。 */
  cover?: { mode: ProjectCoverMode };
}

/** 项目设置名称的类型，对于类型 `ohmygame.json` 不区分。 */
export function projectSettingKind(project: Pick<ProjectState, "type" | "pluginType">): ProjectSettingKind | undefined {
  return !project.pluginType && (PROJECT_SETTING_KINDS as readonly string[]).includes(project.type)
    ? project.type as ProjectSettingKind
    : undefined;
}

/** 项目的目录在 `.ohmygame/settings.json` 里装了什么？ */
export function projectSettings(
  project: Pick<ProjectState, "type" | "pluginType" | (typeof PROJECT_SETTING_KEYS)[number]>,
): ProjectSettings {
  const kind = projectSettingKind(project);
  return {
    ...Object.fromEntries(
      PROJECT_SETTING_KEYS.filter(
        (key) => project[key] !== undefined,
      ).map((key) => [key, structuredClone(project[key])]),
    ),
    ...(kind ? { kind } : {}),
  } as ProjectSettings;
}

/** 这些设置的 `.ohmygame/settings.json`，如 OhMyGame 所写。 */
export function projectSettingsFileText(settings: ProjectSettings): string {
  return `${JSON.stringify({ version: PROJECT_SETTINGS_VERSION, ...settings }, null, 2)}\n`;
}
