import { USER_INSTRUCTIONS_MAX_CHARACTERS } from "../../../shared/agent/agent-instructions.js";

export const nullableSecretSchema = { anyOf: [{ type: "string", maxLength: 10_000 }, { type: "null" }] } as const;

/** 指令设置的项目，按它显示的顺序排列。 */
export const BUILT_IN_INSTRUCTION_TYPES = ["web-game", "general", "asset-canvas", "plugin"] as const;

export const agentInstructionsSchema = {
  body: {
    type: "object", additionalProperties: false, required: ["custom"],
    // 商店修剪并检查长度；计划只保留请求的大小。
    properties: { custom: { type: "string", maxLength: USER_INSTRUCTIONS_MAX_CHARACTERS * 2 } },
  },
} as const;

export const webSearchSettingsSchema = {
  body: {
    type: "object", additionalProperties: false, required: ["enabled", "provider", "fallback"],
    properties: {
      enabled: { type: "boolean" }, provider: { enum: ["auto", "exa", "parallel", "custom"] }, fallback: { type: "boolean" },
      exaApiKey: nullableSecretSchema, parallelApiKey: nullableSecretSchema,
      custom: {
        type: "object", additionalProperties: false, required: ["name", "endpoint", "toolName"],
        properties: {
          name: { type: "string", minLength: 1, maxLength: 100 }, endpoint: { type: "string", minLength: 1, maxLength: 2_000 },
          toolName: { type: "string", minLength: 1, maxLength: 200 }, apiKey: nullableSecretSchema,
        },
      },
    },
  },
} as const;

export const externalAgentSettingsSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    required: ["enabled"],
    properties: { enabled: { type: "boolean" } },
  },
} as const;
