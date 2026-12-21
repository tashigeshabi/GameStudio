/**
 * OhMyGame 将自己的文件保存在项目目录中。 `.ohmygame/` 与项目一起旅行（存档、 shapts、 Git），但属于此计算机的 `local/` 和插件所建的 `build/` 除外。路径相对于工作区，带有 `/`。
 */
export const PROJECT_DATA_DIRECTORY = ".ohmygame";
export const PROJECT_LOCAL_DIRECTORY = ".ohmygame/local";
export const PROJECT_BUILD_DIRECTORY = ".ohmygame/build";

export const ASSET_METADATA_FILE = ".ohmygame/assets.json";
export const ASSET_PREVIEWS_DIRECTORY = ".ohmygame/asset-previews";
/** 世代历史，每工作一个文件；见 `media-jobs.ts`。 */
export const MEDIA_JOBS_DIRECTORY = ".ohmygame/jobs";
export const AGENT_ATTACHMENTS_DIRECTORY = ".ohmygame/local/attachments";
/**
 * 图像在对话中发送，保存在电脑上作为参考。构建时不使用 `.ohmygame/`，因此它们从不与游戏一起进行；项目的素材面板将它们列为参考。
 */
export const CONVERSATION_REFERENCES_DIRECTORY = ".ohmygame/local/references";
/**
 * 媒体 OhMyGame 为一个项目制作或复制： `generated/` 和 `imported/`， `files/` 用于其它文件和目录的画布导入。它随项目一起旅行，但没有构建它。游戏通过复制到自己的文件中来使用文件。
 */
export const PROJECT_MEDIA_DIRECTORY = ".ohmygame/media";
// compat：自β.5.5起，从β.7和2026-12-06。中移除，仅在旧项目缓存移动到（project-layout.ts）的地方才会删除。
export const NODE_THUMBNAILS_DIRECTORY = ".ohmygame/local/thumbnails";
export const STORY_RUNTIME_UPDATES_DIRECTORY = ".ohmygame/local/story-runtime";

/**
 * 插件项目，每个包在 `<publisher>/<name>/`。在这个项目中，一个插件用其 id 替换已安装的插件；参见 `project-plugin-index.ts`。
 */
export const PROJECT_PLUGINS_DIRECTORY = ".ohmygame/plugins";

/** 工作区路径是否在 OhMyGame 的自有目录中，这从来就不是项目素材。 */
export function isProjectDataPath(relativePath: string): boolean {
  return relativePath === PROJECT_DATA_DIRECTORY || relativePath.startsWith(`${PROJECT_DATA_DIRECTORY}/`);
}
export function isConversationReferencePath(relativePath: string): boolean {
  return relativePath.startsWith(`${CONVERSATION_REFERENCES_DIRECTORY}/`);
}
/** 路径是否在 OhMyGame 目录中，项目的素材面板显示。 */
export function isProjectMediaPath(relativePath: string): boolean {
  return isConversationReferencePath(relativePath) || relativePath.startsWith(`${PROJECT_MEDIA_DIRECTORY}/`);
}
/** 项目最近所带的每个插件的页面都失败，智能体要读；见 `plugin-pages.ts`。 */
export const PROJECT_PLUGIN_ERRORS_DIRECTORY = ".ohmygame/local/plugin-errors";

/** 项目的名称和设置， OhMyGame 在目录再次打开时会写和读取。 */
export const PROJECT_SETTINGS_FILE = ".ohmygame/settings.json";
export const PROJECT_SETTINGS_VERSION = 1;

/** 最后一个自动封面，在这个电脑上被捕获；出口携带它，所以一个进口的项目有封面。 */
export const AUTOMATIC_COVER_FILE = ".ohmygame/local/cover-auto.webp";

/**
 * 项目的设置、封面和标志。它们随项目一起旅行，但快照却把它们抛在外：回到更早的转折时，它们会保持原样。
 */
export const PROJECT_IDENTITY_FILES = [
  PROJECT_SETTINGS_FILE,
  ".ohmygame/cover.webp",
  ".ohmygame/cover-frozen.webp",
  ".ohmygame/cover-state.json",
  ".ohmygame/logo.webp",
] as const;

/** `.ohmygame/.gitignore` 从项目存储器中留下的是什么。 */
export const PROJECT_DATA_GITIGNORE = "local/\nbuild/\n";
