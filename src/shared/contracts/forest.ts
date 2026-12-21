import type { ScenePlan } from "./scene.js";
export interface ForestPlan {
  count: number;
  radius: number;
  seed: number;
}

export const defaultForest: ForestPlan = { count: 12, radius: 15, seed: 42 };

export function validForest(input: unknown): input is ForestPlan {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const p = input as ForestPlan;
  return Object.keys(p).length === 3 &&
    Number.isInteger(p.count) && p.count >= 1 && p.count <= 48 &&
    Number.isInteger(p.radius) && p.radius >= 5 && p.radius <= 30 &&
    Number.isInteger(p.seed) && p.seed >= 0 && p.seed <= 99999;
}

export type ForestStage = "blender" | "import" | "verify" | "play" | "succeeded" | "failed" | "interrupted" | "undone";
export interface ForestRun {
  id: string;
  stage: ForestStage;
  count: number;
  created: string;
  message?: string;
  completed?: number;
  blocked?: boolean;
}

export interface ForestStatus {
  plan?: ForestPlan | ScenePlan;
  canvasPlan?: ScenePlan;
  boardRevision?: string;
  undoId?: string;
  invalidPlan: boolean;
  blender: boolean;
  runs: ForestRun[];
}
