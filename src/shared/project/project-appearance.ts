import type { ProjectAppearance } from "@/shared/contracts/contracts.js";

/**
 * 默认图标库，以一个没有选中图标的项目从它的 ID 中选择的顺序。保持命令稳定，使已有的项目保持其命令。
 */
export const PROJECT_ICONS = [
  "planet", "leaf", "ghost", "compass", "cat", "rocket", "cup", "gamepad",
  "moon", "balloon", "book", "palette", "cloud-sun", "crown", "music", "box",
  "camera", "star", "ufo", "sun", "lightbulb", "umbrella", "globe", "fire",
] as const;

export type ProjectIcon = (typeof PROJECT_ICONS)[number];

/** 默认模板已存在多少个背景。 */
export const PROJECT_TONES = 4;

/** 外观保存，或 undefined 当它持有未知的任何东西时。 */
export function parseProjectAppearance(value: unknown): ProjectAppearance | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { icon, tone, cover, logo, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length) return undefined;
  if (icon !== undefined && !PROJECT_ICONS.includes(icon as ProjectIcon)) return undefined;
  if (tone !== undefined && !(Number.isInteger(tone) && (tone as number) >= 0 && (tone as number) < PROJECT_TONES)) return undefined;
  if (cover !== undefined && cover !== "template") return undefined;
  if (logo !== undefined && logo !== true) return undefined;
  return {
    ...(icon !== undefined ? { icon: icon as ProjectIcon } : {}),
    ...(tone !== undefined ? { tone: tone as number } : {}),
    ...(cover === "template" ? { cover: "template" as const } : {}),
    ...(logo === true ? { logo: true as const } : {}),
  };
}

/** 项目显示的图标和语气：自己的选择，或从它的 ID 中选择的。 */
export function projectSymbol(projectId: string, appearance?: ProjectAppearance): { icon: ProjectIcon; tone: number } {
  let hash = 2166136261;
  for (const character of projectId)
    hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0;
  return {
    icon: appearance?.icon ?? PROJECT_ICONS[hash % PROJECT_ICONS.length]!,
    tone: appearance?.tone ?? (hash >>> 16) % PROJECT_TONES,
  };
}
