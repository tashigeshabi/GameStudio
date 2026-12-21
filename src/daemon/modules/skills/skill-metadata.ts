import { parse as parseYaml } from "yaml";

export interface SkillMetadata {
  name?: string;
  description?: string;
  /** `metadata.ohmygame-project-types`：它加载的唯一一类项目，因为 `appliesTo` 将它们命名。 */
  projectTypes?: string[];
}

export function parseSkillMetadata(content: string): SkillMetadata {
  const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:[ \t]*\r?\n|$)/.exec(content)?.[1];
  if (!frontmatter) return {};
  const value = parseYaml(frontmatter, { maxAliasCount: 0 });
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const metadata = value as Record<string, unknown>;
  return {
    ...(nonemptyString(metadata.name) ? { name: nonemptyString(metadata.name) } : {}),
    ...(nonemptyString(metadata.description) ? { description: nonemptyString(metadata.description) } : {}),
    ...projectTypes(metadata.metadata),
  };
}

/** 空格分隔名称，因为 Agent 技能谱保留了 `metadata` 值字符串。 */
function projectTypes(metadata: unknown): Pick<SkillMetadata, "projectTypes"> {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return {};
  const value = (metadata as Record<string, unknown>)["ohmygame-project-types"];
  const types = typeof value === "string" ? value.split(/\s+/).filter((type) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(type)) : [];
  return types.length ? { projectTypes: [...new Set(types)] } : {};
}

function nonemptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
