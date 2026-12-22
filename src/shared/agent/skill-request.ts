import type { PromptContext } from "@/shared/contracts/contracts.js";

/**
 * "保存为技能"消息要求的是什么： `conversation` 保留对话中的工作内容（或使消息描述的内容）， `style` 保留画布上所选择的图像的外观。
 */
export type SkillRequestKind = "conversation" | "style";

const HOW = `It is a Skill folder, not a plugin: write it in this project, in .agents/skills/<name>/. Agents in this project can use it from the next message.
- <name>: lowercase letters, digits and hyphens, at most 64 characters, saying what it is for. Don't replace a Skill already in .agents/skills unless the user asks; pick another name.
- SKILL.md starts with YAML front matter holding \`name\` (the folder's name) and \`description\`: one or two sentences on what it does and when to use it, as that is how an agent decides to load it. The body is what another agent follows: concrete steps, rules, values, prompts and the files to use. Keep it short, and general enough to reuse unless the user wants it tied to this project.
- Put the files it needs (reference images, palettes, templates, scripts) in assets/ and link them from SKILL.md with relative paths. Copy them; don't link outside the folder.
- README.md is the Skill's page for people: what it does, an example request or two, and its images, linked from the Skill's folder.
- cover.png, cover.jpg or cover.webp is its picture in lists, when it makes something that can be shown.
- Leave out keys, passwords, absolute paths and personal details.
When it's done, tell the user its name, that \`$<name>\` calls it, and that it is in this project only: the Skills page (技能 in the Chinese app) can make it available to every project.`;

const WHAT: Record<SkillRequestKind, string> = {
  conversation: "Save a reusable Skill from this conversation: the approach, decisions and settings that worked. If nothing has been done yet, make the Skill this message describes.",
  style: "Save the look of the images selected on the canvas as a style Skill, so agents can make new images in the same style. Read the image files and describe the style exactly: the palette as hex values, line and outline, shading and lighting, proportions, texture, perspective, detail or pixel density, and what to avoid. Copy the images into assets/ as style references and tell agents to pass them as reference images when generating. Add the prompts and models that made them if .ohmygame/assets.json records them. Use the clearest one as the cover.",
};

/** 上下文中"保存为技能"的消息带有； `label` 是对话所显示的内容。 */
export function skillRequestContext(kind: SkillRequestKind, label: string): PromptContext {
  return { kind: "skill-request", label, text: `${WHAT[kind]}\n${HOW}` };
}
