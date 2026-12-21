import { type ProjectPreviewSettings } from "../../../shared/preview/preview-settings.js";
import type { MediaModelDefaults, MediaModelUsage, ProjectAppearance, PreviewViewport, ProjectOrigin, ProjectPackageManager, ProjectState, ProjectType, PublicationState } from "../../../shared/contracts/contracts.js";
import { PROJECT_SETTINGS_FILE } from "../../../shared/project/project-layout.js";


export interface ProjectMetadata extends ProjectPreviewSettings {
  version: 1;
  id: string;
  name: string;
  nameSource?: ProjectState["nameSource"];
  type: ProjectType;
  pluginType?: ProjectState["pluginType"];
  updatedAt: string;
  webPreviewEnabled?: boolean;
  /** 仅当一个网页游戏从工作区根下面的目录开始时才会显示。 */
  startupDirectory?: string;
  /** 仅在网页游戏以 `dev` 以外的脚本开始时才显示。 */
  startupScript?: string;
  /** 仅在自动包管理检测被覆盖时才出现。 */
  packageManager?: ProjectPackageManager;
  /** 仅在网页游戏预览开始于根路由以下时显示。 */
  previewPath?: string;
  /** 仅在Web Game预览默认为非适配设备预设时才会出现。 */
  previewViewport?: PreviewViewport;
  /** 仅在用户选择 OhMyGame 存储以外的工作区时才显示。 */
  workspacePath?: string;
  publication?: PublicationState;
  mediaModelDefaults?: MediaModelDefaults;
  mediaGenerationOff?: MediaModelUsage[];
  appearance?: ProjectAppearance;
  /** 其他地方的项目来自哪里，这里的一个项目不见了。 */
  origin?: ProjectOrigin;
  /** 当此人首次从别处播放或传递项目时。 */
  engagedAt?: string;
}

export type MetadataChanges = Partial<Pick<ProjectMetadata, "engagedAt" | "pluginType" | "name" | "nameSource" | "updatedAt" | "webPreviewEnabled" | "startupDirectory" | "startupScript" | "packageManager" | "previewPath" | "previewViewport" | "publication" | "mediaModelDefaults" | "mediaGenerationOff" | "appearance" | keyof ProjectPreviewSettings>>;

export class ProjectWorkspaceError extends Error {
  constructor(message?: string, readonly issue?: PreviewWorkspaceStatus["issue"]) {
    super(message);
  }
}

/** 更改或复制现在无法读取的设置；没有自己处理的路径回答 409。 */
export class ProjectSettingsUnknownError extends ProjectWorkspaceError {
  readonly statusCode = 409;
}

export function settingsUnknown(): ProjectSettingsUnknownError {
  return new ProjectSettingsUnknownError(`The project's ${PROJECT_SETTINGS_FILE} is missing from its folder or can't be read. Restore the file, or remove the project and open its folder again.`);
}

export class ProjectAssetError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export interface LoadedMetadata {
  metadata: ProjectMetadata;
  missing: boolean;
}

export interface PreviewWorkspaceStatus {
  mode?: "script" | "static" | "command";
  runnable: boolean;
  error?: string;
  /** `no-web-project`：目录没有 package.json，因为引擎的项目没有。 */
  issue?: NonNullable<ProjectState["preview"]["issue"]>;
}

/**
 * 项目设置所在之处：在其目录的 `.ohmygame/settings.json` 中，在 `project.json` 中等待一个尚未接收到的目录，或未知的，当目录不在那里或文件不能读取时。
 * 未知的设置从不写入，因此一个返回的目录，或一个固定的文件，保存它们。
 */
export type SettingsSource = "folder" | "pending" | "unknown";
