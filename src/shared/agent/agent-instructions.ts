import type { ProjectType } from "@/shared/contracts/contracts.js";

import defaults from "@config/agent.json" with { type: "json" };

/** 未设置本地覆盖值时使用的用户指令字符上限。 */
export const USER_INSTRUCTIONS_MAX_CHARACTERS = defaults.instructions.maxCharacters;

/** 显示什么设置：人物的指示，以及对于每类项目， OhMyGame 添加什么。 */
export interface AgentInstructionsView {
  /** 个人的指令，在每个项目中 OhMyGame 's后添加。 */
  maxCharacters: number;
  custom: string;
  /** 所救指示为何不能读或改，当其不能。 */
  problem?: string;
  builtIn: Array<{ type: ProjectType; text: string }>;
}

/** 一个命名的部分系统触发一个对话的模型最后一次收到。 */
export interface ConversationInstructionsSection {
  name: string;
  text: string;
}

/** 谈话的经纪人被告知什么了。 */
export type ConversationInstructions =
  | {
    /** 记录系统即时和工具摘要，加上任何当前恢复通知。 */
    kind: "ohmygame";
    /** 在第一个消息之前，没有发出任何信息，。 */
    started: boolean;
    sections: ConversationInstructionsSection[];
    tools: Array<{ name: string; description: string }>;
  }
  | {
    /** 一个编码智能体 CLI： OhMyGame 添加从当前配置组装。 */
    kind: "coding-agent";
    runtime: string;
    text: string;
  };
