import { Type } from "typebox";
import type { LibraryAssetOrigin, LibraryAssetPurpose, MediaAsset, Model3DMetadata } from "@/shared/contracts/contracts.js";

/** 一张 OhMyGame 文件保存了 `.ohmygame/assets.json` 中的记录，在一张画布上提到的id下。 */
export interface ProjectAsset {
  name: string;
  /** 工作区 - 相对，与 `/`。 */
  path: string;
  description?: string;
  prompt?: string;
  origin?: LibraryAssetOrigin;
  /** 一种参考，如对话中发送的图像，保存在这个计算机上，而不是与游戏。 */
  purpose?: LibraryAssetPurpose;
  /** `.ohmygame/asset-previews/` 下面的一张较小的图片。 */
  preview?: string;
  /** 素材源结果是从 `publisher/name:source#item` 中添加的，所以添加它再次找到这个文件。 */
  source?: string;
  audio?: MediaAsset["audio"];
  /** 已知的3D模型；在画布外保存的模型可能只记录它面对的是什么方式。 */
  model3d?: Partial<Model3DMetadata>;
}

export interface ProjectAssets { version: 2; assets: Record<string, ProjectAsset> }

export const PROJECT_ASSET_ID_PATTERN = "^[a-zA-Z0-9_-]{1,120}$";
const RELATIVE_PATH = "^(?!/)(?!.*(?:^|/)\\.\\.(?:/|$))(?!.*\\\\).+";

export const PROJECT_ASSETS_SCHEMA = Type.Object({
  version: Type.Literal(2),
  assets: Type.Record(Type.String({ pattern: PROJECT_ASSET_ID_PATTERN }), Type.Object({
    name: Type.String({ minLength: 1, maxLength: 200 }),
    path: Type.String({ minLength: 1, maxLength: 1000, pattern: RELATIVE_PATH }),
    description: Type.Optional(Type.String({ maxLength: 2000 })),
    prompt: Type.Optional(Type.String()),
    origin: Type.Optional(Type.Union(["generated", "uploaded", "workspace", "builtin", "unknown"].map((value) => Type.Literal(value)))),
    purpose: Type.Optional(Type.Union([Type.Literal("asset"), Type.Literal("reference")])),
    preview: Type.Optional(Type.String({ pattern: "^\\.ohmygame/asset-previews/[a-zA-Z0-9][a-zA-Z0-9._-]*\\.(png|jpg)$" })),
    source: Type.Optional(Type.String({ minLength: 1 })),
    audio: Type.Optional(Type.Object({}, { additionalProperties: true })),
    model3d: Type.Optional(Type.Object({
      triangles: Type.Optional(Type.Integer({ minimum: 0 })), textured: Type.Optional(Type.Boolean()), rigged: Type.Optional(Type.Boolean()),
      animations: Type.Optional(Type.Array(Type.String())), forwardAxis: Type.Optional(Type.Union([Type.Literal("+X"), Type.Literal("+Z")])),
      provider: Type.Optional(Type.String()),
      operation: Type.Optional(Type.Union([Type.Literal("image"), Type.Literal("text"), Type.Literal("retexture"), Type.Literal("remesh"), Type.Literal("animate")])),
    }, { additionalProperties: false })),
  }, { additionalProperties: false }), { maxProperties: 10_000 }),
}, { additionalProperties: false });
