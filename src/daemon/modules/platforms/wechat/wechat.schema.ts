export const wechatActionSchema = {
  body: {
    type: "object",
    required: ["action"],
    properties: {
      action: { enum: ["open", "upload", "check"] },
      appid: { type: "string" },
      version: { type: "string" },
    },
  },
} as const;
