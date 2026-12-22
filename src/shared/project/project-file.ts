import { Type, type Static } from "typebox";
import { Errors } from "typebox/value";
import { isPluginVersion } from "@/shared/plugins/plugins.js";
import { SKILL_NAME_MAX_LENGTH, SKILL_NAME_PATTERN } from "@/shared/agent/skills.js";

// `ohmygame.json` 在项目根部：项目类型及其插件与人物对每个项目的选择有何不同： `true` 在安装的版本上，或 `false` 关闭； `skills`，关闭每个项目安装的技能。
// 提供该类型的插件被写成它安装的版本，这也意味着在。
// 文件与 Git 项目和档案馆一同出行。
// 批准保留在当地安装。
// OhMyGame 写入文件时，未识别键会被保存。

export const PROJECT_FILE_NAME = "ohmygame.json";
/** `schemas/project-1.json` 中的 JSON Schema，该网站服务于寄存器的 `main` 分支。 */
export const PROJECT_FILE_SCHEMA_URL =
  "https://www.ohmygame.ai/schema/project-1.json";

/** 类型应用没有插件；其他类型都来自一个。 */
export const CORE_PROJECT_TYPES = ["general"] as const;

const PLUGIN_ID = "[a-z0-9]+(?:-[a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*";

export const ProjectFileSchema = Type.Object(
  {
    $schema: Type.Optional(Type.String()),
    type: Type.String({
      pattern: `^(?:${CORE_PROJECT_TYPES.join("|")}|${PLUGIN_ID}:[a-z0-9]+(?:-[a-z0-9]+)*)$`,
      description: "A core type, or publisher/name:type from a plugin",
    }),
    plugins: Type.Optional(
      Type.Record(
        Type.String({ pattern: `^${PLUGIN_ID}$` }),
        Type.Union([
          Type.String({ description: "An exact version, read as enabled. Written for the plugin that provides the type, which older OhMyGame releases require.", minLength: 5, maxLength: 256 }),
          Type.Boolean(),
        ]),
        { description: "Per-project plugin switches. An enabled plugin uses the current installation.", additionalProperties: false },
      ),
    ),
    skills: Type.Optional(
      Type.Record(
        Type.String({ pattern: SKILL_NAME_PATTERN, maxLength: SKILL_NAME_MAX_LENGTH }),
        Type.Boolean(),
        { description: "Per-project switches for the Skills installed for every project: false turns one off here.", additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: true },
);

export type ProjectFile = Static<typeof ProjectFileSchema> &
  Record<string, unknown>;

export type ProjectFileResult =
  { ok: true; file: ProjectFile } | { ok: false; issues: string[] };

/** 提供类型，或核心类型 undefined 的插件。 */
export function projectTypePlugin(type: string): string | undefined {
  const separator = type.lastIndexOf(":");
  return separator < 0 ? undefined : type.slice(0, separator);
}

export function validateProjectFile(value: unknown): ProjectFileResult {
  const issues = [...Errors(ProjectFileSchema, value)]
    .filter((error) => error.keyword !== "boolean")
    .map((error) => `${error.instancePath || "/"} ${error.message}`);
  if (issues.length) return { ok: false, issues };
  const file = value as ProjectFile;
  const plugins = Object.entries(file.plugins ?? {});
  for (const [id, version] of plugins)
    if (typeof version === "string" && !isPluginVersion(version))
      issues.push(`/plugins/${id} must be an exact version, true or false`);
  const owner = projectTypePlugin(file.type);
  if (owner && !file.plugins?.[owner])
    issues.push(`/plugins must enable ${owner}, which provides the type`);
  if (issues.length) return { ok: false, issues };
  // compat：继续读取版本字符串，直到项目文件和归档格式可以丢弃遗留格式。旧版本字符串允许当前安装。在下一个项目文件编辑时将布尔语保存在。类型的插件保留其字符串；写入文件设置其版本。
  if (plugins.some(([id, value]) => id !== owner && typeof value === "string"))
    return { ok: true, file: { ...file, plugins: Object.fromEntries(
      plugins.map(([id, value]) => [id, id === owner ? value : value !== false]),
    ) } };
  return { ok: true, file };
}
