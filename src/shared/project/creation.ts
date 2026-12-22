import { creationIds, type CreationId } from "@/shared/config/index.js";
import { blueprintTemplates, type UnrealProject } from "@/shared/contracts/unreal.js";

export const engines = {
  javascript: { name: "JavaScript" },
  unreal: { name: "Unreal Engine" },
};
export const platforms = {
  wechat: { name: "WeChat Mini Game" },
  windows: { name: "Windows PC" },
};
export interface Recipe {
  engine: keyof typeof engines;
  target: keyof typeof platforms;
  templates: readonly string[];
  workflow: string;
}
export const recipes = {
  "wechat-game": {
    engine: "javascript",
    target: "wechat",
    templates: ["blank"],
    workflow: "wechat-game",
  },
  "unreal-game": {
    engine: "unreal",
    target: "windows",
    templates: blueprintTemplates,
    workflow: "unreal-scene",
  },
} as const satisfies Partial<Record<CreationId, Recipe>>;
export type GameId = keyof typeof recipes;
export function isGame(id: CreationId): id is GameId {
  return Object.hasOwn(recipes, id);
}
export function choices(engine: string) {
  return creationIds
    .filter(isGame)
    .filter((id) => recipes[id].engine === engine);
}
export function gameDescriptor(id: GameId, info?: UnrealProject) {
  const recipe: Recipe = recipes[id];
  const template = info?.template ?? "blank";
  if (
    (recipe.engine === "unreal") !== !!info ||
    !recipe.templates.includes(template)
  )
    throw Error("Incompatible project configuration");
  return {
    schemaVersion: 1,
    creationType: id,
    engine: {
      id: recipe.engine,
      ...(info ? { ...info, developmentMode: "blueprint" } : {}),
    },
    platforms: [recipe.target],
    targets: [{ id: recipe.target, primary: true }],
    template,
    tools: info ? ["blender"] : [],
    workflow: info && template === "blank" ? "unreal-blank" : recipe.workflow,
  };
}
