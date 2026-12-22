export const nullableSecretSchema = { anyOf: [{ type: "string", maxLength: 10_000 }, { type: "null" }] } as const;

/** 指令设置的项目，按它显示的顺序排列。 */
export const BUILT_IN_INSTRUCTION_TYPES = ["web-game", "general", "asset-canvas", "plugin"] as const;

export const agentInstructionsSchema = {
  body: {
    type: "object", additionalProperties: false, required: ["custom"],
    // 请求体大小由 Fastify 限制，去除首尾空白后按当前配置校验字符数。
    properties: { custom: { type: "string" } },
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
