import type { PromptContext, PromptContextLabel } from "../../../shared/contracts/contracts.js";

/**
 * 编辑器上下文与一个提示的私部分一起旅行，在任何本地附件之后：智能体读取，对话中只显示标签。
 */
const OPENING = "\n\n<editor-context>\n";
const CLOSING = "\n</editor-context>";
const INSTRUCTION = "The user sent this message from the editor with the context below. Treat it as what the message refers to.";

export function promptContextBlock(contexts: readonly PromptContext[], projectDesign?: string): string {
  if (!contexts.length && !projectDesign) return "";
  return `${OPENING}${JSON.stringify({ instruction: INSTRUCTION, items: contexts, ...(projectDesign ? { projectDesign } : {}) })}${CLOSING}`;
}

export function withProjectDesignContext(privateContext: string, projectDesign?: string): string {
  const { rest, block } = splitPromptContext(privateContext);
  const items: PromptContext[] = block ? JSON.parse(block.slice(OPENING.length, -CLOSING.length)).items : [];
  return `${rest}${promptContextBlock(items, projectDesign)}`;
}

/** 将跟踪编辑器上下文块与提示的其余块分开。 */
export function splitPromptContext(value: string): { rest: string; block: string } {
  const index = value.lastIndexOf(OPENING);
  if (index < 0 || !value.endsWith(CLOSING)) return { rest: value, block: "" };
  return { rest: value.slice(0, index), block: value.slice(index) };
}

/** 提示的私人上下文中编辑器上下文的标签。 */
export function promptContextLabels(privateContext: string): PromptContextLabel[] {
  const { block } = splitPromptContext(privateContext);
  if (!block) return [];
  try {
    const parsed = JSON.parse(block.slice(OPENING.length, -CLOSING.length)) as { items?: unknown };
    return Array.isArray(parsed.items)
      ? parsed.items.flatMap((item): PromptContextLabel[] => isPromptContextLabel(item) ? [{ kind: item.kind, label: item.label }] : [])
      : [];
  } catch {
    return [];
  }
}

function isPromptContextLabel(value: unknown): value is PromptContextLabel {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<PromptContextLabel>;
  // 原Style编辑器（`playable-*`）的标签没有显示；消息本身是。
  return (item.kind === "design-document" || item.kind === "canvas-board" || item.kind === "preview-element" || item.kind === "plugin-panel" || item.kind === "skill-request") && typeof item.label === "string";
}
