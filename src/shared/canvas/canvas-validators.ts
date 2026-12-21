// 节点编译这些内容一次。 Vite 在其脚本 CSP 下向渲染器提供静态检查。
import { Compile } from "typebox/schema";
import {
  ASSET_CANVAS_EDITOR_LAYOUT_SCHEMA,
  ASSET_CANVAS_SCHEMA,
} from "./asset-canvas-schema.js";
import { CANVAS_TABLE_SCHEMA } from "./canvas-table-schema.js";

export const tableValidator = Compile(CANVAS_TABLE_SCHEMA);
export const boardContentValidator = Compile(ASSET_CANVAS_SCHEMA);
export const layoutValidator = Compile(ASSET_CANVAS_EDITOR_LAYOUT_SCHEMA);
