import type { ConversationCapabilities } from "@/shared/contracts/contracts.js";
import { t } from "@/renderer/i18n.js";
import type en from "@/renderer/locales/en.js";
import {
  Book,
  Box,
  Camera,
  CircleHelp,
  ClipboardList,
  Cpu,
  Film,
  GalleryWide,
  Gamepad2,
  Globe2,
  Image,
  Import,
  LayoutGrid,
  Maximize,
  Music2,
  Plug,
  Running,
  Scissors,
  Search,
  UsersGroupRounded,
  WandSparkles,
  type IconComponent,
} from "@/renderer/icons.js";
import { humanizeIdentifier } from "./mcp-tool-presentation.js";

type ToolTexts = keyof typeof en.timeline.tools;

/** OhMyGame 的自有工具，每个工具都有其图标和 `timeline.tools.<key>` 下的文本。 */
const BUILT_IN_TOOLS: Record<string, { icon: IconComponent; key: ToolTexts }> = {
  generate_image: { icon: WandSparkles, key: "generateImage" },
  remove_image_background: { icon: Scissors, key: "removeBackground" },
  crop_image: { icon: Maximize, key: "cropImage" },
  image_grid_split: { icon: LayoutGrid, key: "splitGrid" },
  recall_image: { icon: Image, key: "recallImage" },
  recall_history: { icon: Search, key: "recallHistory" },
  generate_video: { icon: Film, key: "generateVideo" },
  video_frame_strip: { icon: Film, key: "videoFrames" },
  video_compose_frames: { icon: Film, key: "composeVideo" },
  extract_gif_frames: { icon: GalleryWide, key: "gifFrames" },
  compose_gif: { icon: GalleryWide, key: "composeGif" },
  generate_3d_asset: { icon: Box, key: "generate3d" },
  animate_3d_asset: { icon: Running, key: "animate3d" },
  generate_audio: { icon: Music2, key: "generateAudio" },
  inspect_media_models: { icon: Cpu, key: "mediaModels" },
  list_background_removal_models: { icon: Cpu, key: "mediaModels" },
  canvas_read: { icon: LayoutGrid, key: "canvasRead" },
  canvas_edit: { icon: LayoutGrid, key: "canvasEdit" },
  // compat：自β.5.14起，从β.7和2027-01-05中删除。对话中的电话从 canvas_read 和 canvas_edit 之前调用。
  canvas_check: { icon: LayoutGrid, key: "canvasCheck" },
  canvas_initialize: { icon: LayoutGrid, key: "canvasInit" },
  generate_canvas_media: { icon: WandSparkles, key: "canvasMedia" },
  project_guide: { icon: Book, key: "projectGuide" },
  panel_screenshot: { icon: Camera, key: "panelScreenshot" },
  browser_use: { icon: Globe2, key: "browser" },
  web_fetch: { icon: Globe2, key: "webFetch" },
  questionnaire: { icon: CircleHelp, key: "questionnaire" },
  update_plan: { icon: ClipboardList, key: "updatePlan" },
  install_plugin: { icon: Plug, key: "installPlugin" },
  fork_plugin: { icon: Plug, key: "forkPlugin" },
  plugin_manage: { icon: Plug, key: "managePlugins" },
  game_sdk_setup: { icon: Gamepad2, key: "gameSdk" },
  multiplayer_setup: { icon: UsersGroupRounded, key: "multiplayerSetup" },
  multiplayer_rules_test: { icon: UsersGroupRounded, key: "multiplayerTest" },
  asset_search: { icon: Search, key: "assetSearch" },
  asset_use: { icon: Import, key: "assetUse" },
  // 他们的名字在图书馆之前就成了项目的素材，由旧的谈话所保存。
  library_search: { icon: Search, key: "assetSearch" },
  library_use: { icon: Import, key: "assetUse" },
};

type Plugins = ConversationCapabilities["plugins"];
export type PluginToolPlugin = Plugins[number] | { id: string; displayName: string };

/** OhMyGame 的自有工具之一：其图标和文本。 */
export function builtInTool(name: string): { icon: IconComponent; name: string; running: string; done: (count?: number) => string } | undefined {
  const tool = Object.hasOwn(BUILT_IN_TOOLS, name) ? BUILT_IN_TOOLS[name] : undefined;
  if (!tool) return undefined;
  return {
    icon: tool.icon,
    name: t(`timeline.tools.${tool.key}.name`),
    running: t(`timeline.tools.${tool.key}.running`),
    done: (count = 1) => count === 1 ? t(`timeline.tools.${tool.key}.done`) : t(`timeline.tools.${tool.key}.doneMany`, { count }),
  };
}

/**
 * 插件的工具，智能体器将它视为 `publisher__name__tool`：插件，作为对话时列出或从其ID中列出，工具的名字用文字表示。
 */
export function pluginTool(name: string, plugins: Plugins): { plugin: PluginToolPlugin; tool: string } | undefined {
  const parts = name.split("__");
  if (parts.length !== 3 || parts.some((part) => !part)) return undefined;
  const id = `${parts[0]}/${parts[1]}`;
  const plugin = plugins.find((candidate) => candidate.id === id) ?? { id, displayName: humanizeIdentifier(parts[1]!) };
  return { plugin, tool: humanizeIdentifier(parts[2]!) };
}

/** 短行中什么叫工具，如"排队：..."。 */
export function toolDisplayName(name: string, plugins: Plugins): string {
  const builtIn = builtInTool(name);
  if (builtIn) return builtIn.name;
  const plugin = pluginTool(name, plugins);
  if (plugin) return t("timeline.pluginTool", { plugin: plugin.plugin.displayName, tool: plugin.tool });
  return humanizeIdentifier(name);
}

/** 当没有插件的图标代表它时，工具的图标会显示。 */
export function builtInToolIcon(name: string): IconComponent | undefined {
  return builtInTool(name)?.icon ?? (pluginTool(name, []) ? Plug : undefined);
}
