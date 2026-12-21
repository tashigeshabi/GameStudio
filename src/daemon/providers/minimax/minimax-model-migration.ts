import type { AgentModelRef } from "../../../shared/contracts/contracts.js";

/** 只有经过审查的 MiniMax β适配器支持的模型身份。 */
export function migratedMinimaxModel<T extends AgentModelRef>(model: T): T {
  const provider =
    model.provider === "minimax-video-cn"
      ? "plugin.ohmygame.minimax.cn"
      : model.provider === "minimax-video-global"
        ? "plugin.ohmygame.minimax.global"
        : undefined;
  if (!provider || !["MiniMax-H3", "MiniMax-H3-Max"].includes(model.id))
    return model;
  return { ...model, provider };
}
