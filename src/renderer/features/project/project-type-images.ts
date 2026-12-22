/**
 * app的项目类型卡和新项目对话框的横幅上的照片：每类一个软字的拼音，一个组合制作，这样它们就坐在一起。
 * 主体保持右侧，因为卡片将照片从左侧溶解在类型名称下。
 * 插件的类型会带出自己的 `cover`，或者得到 PLUGIN_TYPE_IMAGE。
 */
import webGame from "@/renderer/assets/project-types/web-game.webp";
import general from "@/renderer/assets/project-types/general.webp";
import assetCanvas from "@/renderer/assets/project-types/asset-canvas.webp";
import plugin from "@/renderer/assets/project-types/plugin.webp";

export const TYPE_IMAGES: Readonly<Record<string, string>> = {
  "web-game": webGame,
  general,
  "asset-canvas": assetCanvas,
};

export const PLUGIN_TYPE_IMAGE = plugin;
