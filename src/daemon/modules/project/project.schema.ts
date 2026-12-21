import { PLUGIN_PREVIEW_DEVICE_PATTERN, PROJECT_TYPE_IDS, PREVIEW_VIEWPORTS } from "../../../shared/contracts/contracts.js";
import { EXAMPLE_ID_PATTERN } from "../../../shared/types/examples.js";
import { PUBLISH_GAME_TITLE_MAX_LENGTH } from "../../../shared/contracts/publish-v1.js";
import { MULTIPLAYER_MANIFEST_SCHEMA } from "@ohmygame/game-sdk/protocol";
import { PROJECT_ICONS, PROJECT_TONES } from "../../../shared/project/project-appearance.js";

export const createProjectSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    properties: {
      name: { type: "string", maxLength: PUBLISH_GAME_TITLE_MAX_LENGTH },
      type: { type: "string", enum: PROJECT_TYPE_IDS },
      parentDirectory: { type: "string", minLength: 1, maxLength: 4096 },
      wechatGame: { type: "boolean" },
      unreal: {
        type: "object", required: ["version", "template"], additionalProperties: false,
        properties: {
          version: { type: "string", pattern: "^5[.][0-9]+$" },
          template: { enum: ["third-person", "blank"] },
          projectName: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_]{0,19}$" },
        },
      },
      exampleId: { type: "string", pattern: EXAMPLE_ID_PATTERN, maxLength: 80 },
      workspacePath: { type: "string", minLength: 1, maxLength: 4096 },
      pluginId: { type: "string", minLength: 1, maxLength: 512 },
      projectType: { type: "string", minLength: 1, maxLength: 512 },
    },
  },
} as const;

export const renameProjectSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    required: ["name"],
    properties: { name: { type: "string", minLength: 1, maxLength: PUBLISH_GAME_TITLE_MAX_LENGTH } },
  },
} as const;

export const projectAppearanceSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    properties: {
      icon: { type: "string", enum: [...PROJECT_ICONS] },
      tone: { type: "integer", minimum: 0, maximum: PROJECT_TONES - 1 },
      cover: { type: "string", enum: ["template"] },
    },
  },
} as const;

export const runSettingsSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    required: ["startupDirectory", "startupScript", "previewPath", "previewViewport"],
    properties: {
      startupDirectory: { type: "string", minLength: 1, maxLength: 1_000 },
      startupScript: { type: "string", minLength: 1, maxLength: 200 },
      packageManager: { enum: ["npm", "pnpm", "yarn", "bun"] },
      previewPath: { type: "string", maxLength: 1_000 },
      previewViewport: { anyOf: [{ enum: PREVIEW_VIEWPORTS }, { type: "string", maxLength: 200, pattern: PLUGIN_PREVIEW_DEVICE_PATTERN }] },
      webPreviewEnabled: { type: "boolean" },
      previewAutoStart: { type: "boolean" },
      previewMode: { enum: ["auto", "script", "static", "command"] },
      previewCommand: { type: "string", maxLength: 2_000 },
      previewArguments: { type: "array", maxItems: 20, items: { type: "string", maxLength: 500 } },
      previewPort: { type: "integer", minimum: 1024, maximum: 65535 },
      previewIdleMinutes: { type: "integer", minimum: 0, maximum: 60 },
    },
  },
} as const;

export const publishProjectSchema = {
  body: {
    type: "object",
    additionalProperties: false,
    required: ["accessToken", "title"],
    properties: {
      accessToken: { type: "string", minLength: 1, maxLength: 10_000 },
      title: { type: "string", minLength: 1, maxLength: 200 },
      description: { type: "string", maxLength: 2_000 },
      multiplayer: MULTIPLAYER_MANIFEST_SCHEMA,
    },
  },
} as const;
