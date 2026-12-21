import { cp, mkdir, readdir, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import {
  isBuiltInAgentRuntimeId,
  type AgentRuntimeId,
  type BuiltInAgentRuntimeId,
} from "../../shared/agent/agent-runtimes.js";
import { SKILL_COVER_FILE } from "../../shared/agent/skills.js";
import { skillMentionRanges } from "../../shared/agent/skill-mentions.js";

const STAGED_SKILLS: Record<BuiltInAgentRuntimeId, string> = {
  // Claude 代码从会话本身的插件读取技能。
  "claude-code-cli": path.join("claude-plugin", "skills"),
  "codex-cli": "codex-skills",
  "opencode-cli": "opencode-skills",
};

/** 如果一个会话的技巧在它的私人目录内进行，那么它智能体可以读取的唯一的应用数据。 */
export function stagedSkillsRoot(
  runtime: AgentRuntimeId,
  privateDirectory: string,
): string {
  return path.join(
    privateDirectory,
    isBuiltInAgentRuntimeId(runtime) ? STAGED_SKILLS[runtime] : "skills",
  );
}

/**
 * 复制 Skill 目录到会话本身的目录中，命令 CLI 查看。符号链接被排除，因此中转不能复制 Skill 外部的证书文件，也不能曝光插件的安装。名字保留第一个拥有它们的 Skill，如 Pi 一样。
 */
export async function stageSkills(
  directories: readonly string[],
  target: string,
): Promise<string[]> {
  await mkdir(target, { recursive: true, mode: 0o700 });
  const staged: string[] = [];
  const names = new Set<string>();
  for (const directory of directories) {
    const name = path.basename(directory);
    if (!name || names.has(name)) continue;
    try {
      if (!(await lstat(path.join(directory, "SKILL.md"))).isFile()) continue;
    } catch {
      continue;
    }
    names.add(name);
    const real = await realpath(directory);
    await cp(real, path.join(target, name), {
      recursive: true,
      dereference: false,
      filter: async (source) => {
        const info = await lstat(source);
        const relative = path.relative(real, source);
        return !info.isSymbolicLink() && !(info.isDirectory() && relative === "preview")
          && !(info.isFile() && SKILL_COVER_FILE.test(relative));
      },
      force: true,
    });
    staged.push(name);
  }
  return staged;
}

/** 技能目录内有技能目录，如 Pi 智能体目录中的 OhMyGame 本身。 */
export async function skillFolders(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(root, entry.name));
  } catch {
    return [];
  }
}

/**
 * 技能消息名称为 `$name`，随处可见，任何数字，按其首次出现的顺序排列。只有智能体用户名有计算，所以 `$5` 保留文本。
 */
export function invokedSkills(text: string, available: Iterable<string>): string[] {
  return [...new Set(skillMentionRanges(text, available).map((range) => range.name))];
}

/** 要求一个智能体员自己加载技能，并使用其技能工具，来加载命名的。 */
export function skillInstruction(names: readonly string[]): string {
  return `Load and follow these Skills before you answer: ${names.join(", ")}.`;
}
