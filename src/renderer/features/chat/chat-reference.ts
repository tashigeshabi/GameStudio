import { createElement } from "react";
import type { PromptContext } from "@/shared/contracts/contracts.js";
import { FileText, Layers3, MousePointer2, Plug, Skill, type IconComponent } from "@/renderer/icons.js";

export interface ChatReference {
  text: string;
}

export function formatChatPrompt(reference: ChatReference, prompt: string): string {
  return `[Selected text]\n${reference.text.trim()}\n\n[User prompt]\n${prompt.trim()}`;
}

/** 下一消息将携带的编辑器上下文，显示为可移动芯片。 */
export interface ChatContextChip {
  /** 分解芯片，这样就可以拆掉一个。 */
  key: string;
  kind: PromptContext["kind"];
  label: string;
  detail?: string;
}

const CONTEXT_ICONS: Record<PromptContext["kind"], IconComponent> = {
  "design-document": FileText,
  "canvas-board": Layers3,
  "preview-element": MousePointer2,
  "plugin-panel": Plug,
  "skill-request": Skill,
};

export function PromptContextIcon({ kind }: { kind: PromptContext["kind"] }) {
  return createElement(CONTEXT_ICONS[kind], { size: 12 });
}
