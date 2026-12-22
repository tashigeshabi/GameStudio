import type { Step } from "@/shared/workflow/graph.js";
export const sceneSteps: Step[] = [
  { id: "sources", type: "unreal.sources" },
  { id: "blender", type: "blender.convert", inputs: { models: ["sources"] } },
  { id: "import", type: "unreal.place", inputs: { models: ["blender"] } },
  { id: "verify", type: "unreal.verify", inputs: { level: ["import"] } },
  { id: "play", type: "unreal.play", inputs: { level: ["verify"] } },
];
export const sceneIds = sceneSteps.map((s) => s.id);
export function sceneRange(end: string, done: number) {
  const stop = sceneIds.indexOf(end) + 1;
  if (!Number.isInteger(done) || done < 0 || stop <= done)
    throw Error("Invalid scene range");
  return sceneSteps.slice(0, stop);
}
