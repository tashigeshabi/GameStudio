import { ASSET_NAME_BODY_SCHEMA } from "@/daemon/modules/media/media-routes.js";

export const assetPathQuerySchema = {
  type: "object",
  additionalProperties: false,
  required: ["path"],
  properties: { path: { type: "string", minLength: 1, maxLength: 1_000 } },
} as const;

export const renameAssetSchema = {
  querystring: assetPathQuerySchema,
  body: ASSET_NAME_BODY_SCHEMA,
} as const;
