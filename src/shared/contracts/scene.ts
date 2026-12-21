import { validForest, type ForestPlan } from "./forest.js";

export const models = { pine: "StudioPine", rock: "StudioRock", bush: "StudioBush" } as const;
export type Builtin = keyof typeof models;
export type Model = Builtin | `asset-${string}`;
export const sceneLabels = {pine:"松树",rock:"岩石",bush:"灌木"};
export function isSceneKey(k:string): k is Model {
  return Object.hasOwn(models,k) || /^asset-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(k);
}
export function meshName(key:Model) {
  if (!isSceneKey(key)) throw Error("Invalid scene model");
  return key.startsWith("asset-") ? "Mesh_"+key.slice(6).replaceAll("-","") : models[key as Builtin];
}

export interface ScenePlan {
  version: 1;
  seed: number;
  radius: number;
  objects: Partial<Record<Model, number>>;
}

export const scenePrompt = 'Plan the third-person scene. Write only .gamestudio/scene.json, replacing the legacy .gamestudio/forest.json workflow. Example {"version":1,"seed":42,"radius":10,"objects":{"pine":8,"rock":4,"bush":3}}. Use integer seed 0-99999, radius 5-30 meters, positive integer counts totaling 1-48. Omit unused types. Allow room for obstacles and a clear path. Prefer at least 15 meters for 12 trees. Do not launch Blender or UE, execute scripts, or change assets. Ask the user to load the AI draft on the scene brief node, save it to the UE scene board and review before building.';

export function sceneCount(plan: ScenePlan) {
  return Object.values(plan.objects).reduce<number>((sum, n) => sum + (n ?? 0), 0);
}

export function normalizeScene(input: ScenePlan | ForestPlan): ScenePlan {
  if ("objects" in input) return input;
  return { version: 1, radius: input.radius, seed: input.seed, objects: { pine: input.count } };
}

export function validScene(value: unknown): value is ScenePlan {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as ScenePlan;
  if (Object.keys(p).length !== 4 || p.version !== 1 || !p.objects ||
      typeof p.objects !== "object" || Array.isArray(p.objects)) return false;
  if (Object.keys(p.objects).length > 12 || !Object.entries(p.objects).every(([key,n]) => isSceneKey(key) && Number.isInteger(n) && typeof n === "number" && n > 0)) return false;
  return validForest({ count: sceneCount(p), radius: p.radius, seed: p.seed });
}

export function sameScene(a:ScenePlan | undefined,b:ScenePlan) {
  return a?.radius === b.radius && a.seed === b.seed &&
    (Object.keys({...a.objects,...b.objects}) as Model[]).every(k => a.objects[k] === b.objects[k]);
}
