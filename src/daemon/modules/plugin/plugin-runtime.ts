import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { PLUGIN_SKILL_CONTENT_MAX_BYTES } from "../../../shared/plugins/plugins.js";

/** 一个技能智能体会话在他们自己旁边加载：一个插件的，或者每个项目安装的人的一个。 */
export interface PluginSkillRegistration {
  /** 其 `SKILL.md` 号机。 */
  path: string;
  /** 它带来的插件；安装的“ 技能” 中没有。 */
  pluginDisplayName?: string;
  marketplaceDisplayName?: string;
}

export class PluginSkillContentError extends Error {
  readonly statusCode = 413;
}

/** 读取其技能的插件需要它。 */
export type PluginWithSkills = { id: string; skills: ReadonlyArray<{ id: string }> };

export async function readPluginSkillContent(
  plugin: PluginWithSkills,
  skillId: string,
  root: string,
): Promise<string | undefined> {
  const target = await resolvePluginSkillFile(plugin, skillId, root);
  if (!target) return undefined;
  const details = await lstat(target).catch((cause) => {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  });
  if (!details?.isFile()) return undefined;
  if (details.size > PLUGIN_SKILL_CONTENT_MAX_BYTES) throw new PluginSkillContentError("Skill content is larger than 512 KB");
  return readFile(target, "utf8").catch((cause) => {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  });
}

export async function resolvePluginSkillFile(
  plugin: PluginWithSkills,
  skillId: string,
  root: string,
): Promise<string | undefined> {
  if (path.basename(skillId) !== "SKILL.md" || !plugin.skills.some((skill) => skill.id === skillId)) return undefined;
  const target = path.resolve(root, skillId);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  const details = await lstat(target).catch((cause) => {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  });
  return details?.isFile() ? target : undefined;
}

/** 编码智能体 CLIs 阶段 a Skill 目录； Pi 读取其 SKILL.md 路径。 */
export function pluginSkillFolders(skills: readonly PluginSkillRegistration[]): string[] {
  return skills.map((skill) => path.dirname(skill.path));
}
