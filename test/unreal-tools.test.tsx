// @vitest-environment happy-dom
import {t} from "@/renderer/i18n.js";
import { act } from "react";
import { createRoot } from "react-dom/client";
import * as api from "@/renderer/api/engines/unreal.js";
import * as canvas from "@/renderer/features/canvas/canvas-api.js";
import { SceneContext, useSceneBody } from "@/renderer/features/engines/unreal/forest-panel.js";
import { expect, it, vi } from "vitest";
import { parseSceneReply } from "@/renderer/features/engines/unreal/forest-panel.js";
import { validForest, defaultForest } from "@/shared/contracts/forest.js";

it("limits the AI plan to three bounded integers", () => {
  expect(validForest(defaultForest)).toBe(true);
  for (const invalid of [{ count: 49 }, { radius: 0 }, { seed: 1.5 }, { script: "file" }, { count: "1" }]) {
    expect(validForest({ ...defaultForest, ...invalid })).toBe(false);
  }
});

it("limits AI replies to available models and valid plans",()=>{
  const data={version:1,seed:12,radius:15,objects:{rock:3}};
  expect(parseSceneReply(JSON.stringify(data),{rock:"岩石"})).toEqual(data);
  expect(()=>parseSceneReply(JSON.stringify(data),{pine:"松树"})).toThrow();
  expect(()=>parseSceneReply("not a plan",{})).toThrow();
  expect(()=>parseSceneReply(JSON.stringify({...data,script:"x"}),{rock:"岩石"})).toThrow();
});

let nodeId="brief";
vi.mock("@xyflow/react",()=>({
  useNodeId:()=>nodeId,
  useReactFlow:()=>({getNodes:()=>[{id:"build"},{id:"model-rock",measured:{width:1}}],fitView:async()=>{}}),
}));
function NodeBody(){
  return useSceneBody({text:"四块岩石",change:()=>{},model:{provider:"test",id:"demo"}});
}
it("writes the AI graph, then requires a separate confirmation to build",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const plan={version:1 as const,seed:2,radius:14,objects:{rock:4}};
  const state={runs:[],boardRevision:"a",blender:true,invalidPlan:false};
  const read=vi.spyOn(api,"getForestStatus").mockResolvedValue(state);
  const save=vi.spyOn(api,"saveScenePlan").mockResolvedValue({canvasPlan:plan,boardRevision:"b"});
  const start=vi.spyOn(api,"startForest").mockResolvedValue({id:"job",stage:"succeeded",created:"",count:4});
  const model={provider:"test",id:"demo"};
  vi.spyOn(canvas,"generateCanvasText").mockResolvedValue({text:JSON.stringify(plan),model});
  const host=document.createElement("div");
  const root=createRoot(host);
  const render=()=>root.render(<SceneContext.Provider value={{id:"test",third:true,catalog:{rock:"岩石"},flush:async()=>{},refresh:async()=>{}}}><NodeBody /></SceneContext.Provider>);
  try {
    await act(async()=>render());
    await act(async()=>host.querySelector("button")!.click());
    expect(save).toHaveBeenCalledWith("test",plan,"a");
    expect(start).not.toHaveBeenCalled();
    read.mockResolvedValue({...state,canvasPlan:plan,boardRevision:"b"});
    const click=(name:string)=>act(async()=>Array.from(host.querySelectorAll("button")).find(b=>b.textContent===name)!.click());
    nodeId="build";
    await act(async()=>render());
    expect(host.querySelectorAll(".gs-progress > div")).toHaveLength(5);
    await click(t("forest.reviewPlan"));
    expect(start).not.toHaveBeenCalled();
    await click(t("forest.confirmStep"));
    expect(start).toHaveBeenCalledWith("test",plan,"play",undefined);
  } finally {
    await act(async()=>root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
