import type { ScenePlan } from "@/shared/contracts/scene.js";
import type { ForestStatus, ForestRun, ForestPlan } from "@/shared/contracts/forest.js";
import type { UnrealEnvironment } from "@/shared/contracts/unreal.js";
import { request } from "@/renderer/api/core/request.js";

export function detectUnreal() {
  return request<UnrealEnvironment>("/engines/unreal");
}

function forestUrl(id: string) {
  return "/projects/" + encodeURIComponent(id) + "/unreal/forest";
}

export function getForestStatus(id: string) {
  return request<ForestStatus>(forestUrl(id));
}

export function startForest(id: string, plan: ForestPlan | ScenePlan,end="play",resume?:string) {
  return request<ForestRun>(forestUrl(id)+"?"+new URLSearchParams({end,...resume?{resume}:{}}), { method: "POST", body: JSON.stringify(plan) });
}

export function openUnrealProject(id: string) {
  return request("/projects/" + encodeURIComponent(id) + "/unreal/open", { method: "POST" });
}

export function undoScene(id: string, run: string) {
  return request(forestUrl(id) + "/" + encodeURIComponent(run) + "/undo", { method: "POST" });
}

export function saveScenePlan(id:string, plan:ScenePlan, revision:string) {
  return request<{boardRevision:string; canvasPlan:ScenePlan}>(forestUrl(id)+"/canvas",{
    method:"PUT",body:JSON.stringify({plan,revision}),
  });
}
