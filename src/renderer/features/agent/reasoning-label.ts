import type { AgentReasoningLevel } from "@/shared/contracts/contracts.js";
import { t } from "@/renderer/i18n.js";

export function reasoningLabel(level?: AgentReasoningLevel): string {
  return t(`reasoning.${level ?? "default"}`);
}
