import brand from "../../../config/brand.json" with { type: "json" };
import features from "../../../config/features.json" with { type: "json" };
import projectTypes from "../../../config/project-types.json" with { type: "json" };
import wechat from "../../../config/platforms/wechat.json" with { type: "json" };

export { brand, features, wechat };
export const appName = brand.displayName.trim() || brand.name;
export type CreationId = "unreal-game" | "wechat-game" | "web-game" | "general" | "asset-canvas";
export function enabledTypes(settings: Partial<Record<CreationId, boolean>>): CreationId[] {
  const ids = Object.keys(settings) as CreationId[];
  if (ids.some(id => !["wechat-game", "unreal-game", "web-game", "general", "asset-canvas"].includes(id) || typeof settings[id] !== "boolean")) {
    throw Error("Invalid config/project-types.json");
  }
  const enabled = ids.filter(id => settings[id]);
  if (!enabled.length) throw Error("Enable at least one project type in config/project-types.json");
  return enabled;
}
export const creationIds = enabledTypes(projectTypes);
export const defaultCreation = creationIds[0];
export function creationKind(id: CreationId) {
  return id === "wechat-game" || id === "unreal-game" ? "general" : id;
}
export function creationInput(id: CreationId) {
  if (id === "unreal-game") throw Error("Unreal requires engine and template selection");
  return id === "wechat-game" ? { type: "general" as const, wechatGame: true } : { type: id };
}
if (!appName.trim() || /[<>]/.test(appName) || !/^\.\/assets\/[\w.-]+\.svg$/.test(brand.logo.source)) throw Error("Invalid config/brand.json");
if (!["portrait", "landscape"].includes(wechat.deviceOrientation) || !/^(touristappid|wx[0-9a-f]{16})$/i.test(wechat.appId)) throw Error("Invalid config/platforms/wechat.json");

if (Object.values(features).some(value => typeof value !== "boolean")) throw Error("Invalid config/features.json");
for (const url of Object.values(brand.links)) {
  if (url && !["https:", "http:"].includes(new URL(url).protocol)) throw Error("Invalid brand link");
}
