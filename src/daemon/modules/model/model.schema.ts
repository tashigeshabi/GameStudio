import { AGENT_REASONING_LEVELS, PROJECT_TYPE_IDS } from "../../../shared/contracts/contracts.js";

export const modelRefSchema = {
  type: "object",
  additionalProperties: false,
  required: ["provider", "id"],
  properties: {
    provider: { type: "string", minLength: 1, maxLength: 100 },
    id: { type: "string", minLength: 1, maxLength: 200 },
  },
} as const;

export const agentDefaultsSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    required: ["model"],
    properties: { model: modelRefSchema, reasoningLevel: { enum: AGENT_REASONING_LEVELS }, nativeReasoningLevel: { type: "string", minLength: 1, maxLength: 100 } },
  },
} as const;

export const gameIdeaSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    required: ["type", "locale"],
    properties: {
      type: { enum: PROJECT_TYPE_IDS },
      locale: { type: "string", minLength: 1, maxLength: 20 },
      model: modelRefSchema,
      avoid: { type: "string", maxLength: 2_000 },
    },
  },
} as const;
