import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { isBuiltInAgentRuntimeId, type AgentRuntimeId, type BuiltInAgentRuntimeId } from "../../shared/agent/agent-runtimes.js";

/** 由项目本身的目录中一个编码智能体自己加载的Skill，或一个命令。 */
export interface ProjectSkill {
  /** 用于引用 Skill 的符号。 OpenCode 使用了它的路径衍生的 ID。 */
  name: string;
  displayName?: string;
  description: string;
  /** 其 `SKILL.md`，或命令自己的文件。 */
  file: string;
  /** 只有个人可以启动（`disable-model-invocation`），所以智能体自己的工具拒绝。 */
  userOnly: boolean;
}

/**
 * 项目目录中每个智能体从自己读取技能，首先读取一个。
 * Claude 代码也以 `/name` 开始 `.claude/commands/<name>.md`。
 * Codex 被检查时使用了其应用服务器的 `skills/list`； OpenCode 读取了 Claude 代码和共享的 `.agents` 目录，除非被告知不， OhMyGame 则不。
 */
const PROJECT_SKILLS: Record<BuiltInAgentRuntimeId, { skills: string[]; commands: string[] }> = {
  "claude-code-cli": { skills: [".claude/skills"], commands: [".claude/commands"] },
  "codex-cli": { skills: [".agents/skills", ".codex/skills"], commands: [] },
  "opencode-cli": { skills: [".opencode/skills", ".opencode/skill", ".claude/skills", ".agents/skills"], commands: [] },
};

/** 名称可以以 `$name` 的方式传递，如 `skillMentionRanges` 读取。 */
const MENTIONABLE = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9_-])?$/;

/**
 * 项目本身的技巧运行时的智能体载荷，每个名 1。智能体 OhMyGame 不在此发运。其目录未知。
 */
export async function loadProjectSkills(runtime: AgentRuntimeId, workspacePath: string): Promise<ProjectSkill[]> {
  if (!isBuiltInAgentRuntimeId(runtime)) return [];
  const folders = PROJECT_SKILLS[runtime];
  const found: ProjectSkill[] = [];
  for (const root of folders.skills) {
    const directory = path.join(workspacePath, root);
    if (runtime === "opencode-cli") {
      const byId = new Map<string, ProjectSkill>();
      for (const file of (await openCodeSkillFiles(directory)).sort()) {
        const id = path.basename(file) === "SKILL.md" ? path.basename(path.dirname(file)) : path.basename(file, ".md");
        for (const skill of await read(file, id, "opencode")) byId.set(skill.name, skill);
      }
      found.push(...byId.values());
      continue;
    }
    for (const entry of await entries(directory))
      if (entry.isDirectory() || entry.isSymbolicLink())
        found.push(...await read(path.join(directory, entry.name, "SKILL.md"), entry.name));
  }
  for (const root of folders.commands)
    for (const entry of await entries(path.join(workspacePath, root)))
      if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith(".md"))
        found.push(...await read(path.join(workspacePath, root, entry.name), entry.name.slice(0, -3), "command"));
  const names = new Set<string>();
  return found.filter((skill) => !names.has(skill.name) && Boolean(names.add(skill.name)));
}

async function entries(directory: string) {
  try {
    return (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

const OPEN_CODE_IGNORED_SKILL_ENTRIES = new Set(["node_modules", "venv", "__pycache__"]);

// OpenCode 2.x 接受根部的平面Markdown，并搜索到最多6个关卡的 SKILL.md。拥有自身技能的目录会结束搜索分支。
async function openCodeSkillFiles(directory: string, depth = 0): Promise<string[]> {
  const children = await Promise.all((await entries(directory))
    .filter((entry) => !entry.name.startsWith(".") && !OPEN_CODE_IGNORED_SKILL_ENTRIES.has(entry.name))
    .map(async (entry) => {
      const file = path.join(directory, entry.name);
      const info = entry.isSymbolicLink() ? await stat(file).catch(() => undefined) : entry;
      return { name: entry.name, file, isFile: info?.isFile(), isDirectory: info?.isDirectory() };
    }));
  const skill = children.find((child) => child.isFile && child.name === "SKILL.md");
  if (skill) return [skill.file];

  const flat = depth === 0 ? children.filter((child) => child.isFile && child.name.endsWith(".md")).map((child) => child.file) : [];
  if (depth === 6) return flat;
  const nested = await Promise.all(children.filter((child) => child.isDirectory).map((child) => openCodeSkillFiles(child.file, depth + 1)));
  return [...flat, ...nested.flat()];
}

async function read(file: string, fallbackName: string, kind: "skill" | "command" | "opencode" = "skill"): Promise<ProjectSkill[]> {
  let content: string;
  try {
    content = await readFile(file, "utf8");
  } catch {
    return [];
  }
  let frontmatter: Record<string, unknown> = {};
  let body = content;
  try {
    ({ frontmatter, body } = parseFrontmatter(content));
  } catch {
    // 智能体跳过一个它无法读取的前题Skill，所以名单也一样。
    if (kind !== "command") return [];
  }
  const label = typeof frontmatter.name === "string" ? frontmatter.name.trim() : undefined;
  const name = kind === "skill" ? label ?? fallbackName : fallbackName;
  const displayName = kind === "opencode" && label !== name ? label : undefined;
  if (!MENTIONABLE.test(name) || flag(frontmatter["user-invocable"]) === false) return [];
  const description = typeof frontmatter.description === "string" && frontmatter.description.trim()
    ? frontmatter.description.trim()
    : kind === "command" ? body.split("\n").map((line) => line.trim()).find(Boolean) ?? "" : "";
  return [{ name, ...(displayName ? { displayName } : {}), description, file, userOnly: flag(frontmatter["disable-model-invocation"]) === true }];
}

function flag(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}
