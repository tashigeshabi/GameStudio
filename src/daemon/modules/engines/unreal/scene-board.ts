import { getWorkspaceMedia } from "@/daemon/modules/project/workspace.js";
import { readProjectAssets } from "@/daemon/modules/project/project-assets.js";
import { mkdir, writeFile, readFile, lstat } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import previews from "./scene-previews.json" with { type: "json" };
import type { CanvasBoard } from "@/shared/canvas/canvas-workspace.js";
import type { CanvasBoardContent, CanvasOp } from "@/shared/canvas-core/ops.js";
import { models, isSceneKey, sceneLabels, validScene, type Model, type ScenePlan } from "@/shared/contracts/scene.js";
import { registerProjectAsset } from "@/daemon/modules/project/project-assets.js";


// 现有项目中的预色 GLBs 仍可导入。
const legacy = {
  "pine": "ff1194c2149b25bcf77a149035b093e0edae7bd0ec11b2750504d5b33adef028",
  "rock": "63ad85adf92c3a85659f41a5fb43baf55f9d0f3d946760b70a5cbc61275d34c6",
  "bush": "61bbe5e8dc0696be2036f0bba6a81a11118ade8211d8582b59b616aaf071fbed"
};
export const sceneBoardId = "ue-scene";
type Node = CanvasBoard["nodes"][number];

function note(id:string,title:string,text:string,x:number,y:number):Node {
  return {id,title,type:"text",data:{text,instruction:""},position:{x,y}};
}

async function resolveModel(workspace:string,key:Model) {
  const {assets} = await readProjectAssets(workspace);
  if (key.startsWith("asset-")) {
    const id = key.slice(6);
    if (!assets[id]?.path.toLowerCase().endsWith(".glb")) throw Error("工程中找不到该 GLB 素材");
    return {id,title:assets[id].name};
  }
  const builtin = key as keyof typeof models;
  const name = models[builtin]+".glb";
  const base = path.join(workspace,"SourceAssets");
  await mkdir(base,{recursive:true});
  if (!(await lstat(base)).isDirectory()) throw Error("Invalid source folder");
  const folder = "SourceAssets/SceneModels-" + randomUUID();
  await mkdir(path.join(workspace,folder));
  const file = folder+"/"+name;
  await writeFile(path.join(workspace,file),Buffer.from(previews[builtin],"base64"),{flag:"wx"});
  const {id} = await registerProjectAsset(workspace,{name,path:file});
  return {id,title:sceneLabels[builtin]};
}

export async function seedSceneBoard(workspace:string,board:CanvasBoard,plan?:ScenePlan) {
  board.nodes.push(note("brief","场景需求","",-480,80));
  if (plan) {
    for (const op of await planOps(workspace,board,plan)) {
      if (op.op === "add-node") board.nodes.push(op.node);
      if (op.op === "add-edge") board.edges.push(op.edge);
    }
  }
  board.editorLayout.nodes = Object.fromEntries(board.nodes.map(n => [n.id,n.position]));
  board.editorLayout.fitView = true;
}

// 保持用户位置，无关节点和现有素材。Oindunal 分支被变音。
export async function planOps(workspace:string,board:CanvasBoardContent,plan:ScenePlan) {
  const ops:CanvasOp[] = [];
  const nodes = new Map(board.nodes.map(n => [n.id,n]));
  function add(node:Node) {
    if (!nodes.has(node.id)) ops.push({op:"add-node",node});
    else if (node.type === "text" && node.id !== "brief" && node.id !== "build")
      ops.push({op:"update-node",id:node.id,patch:{data:{text:node.data.text}}});
  }
  function link(source:string,target:string) {
    if (!board.edges.some(e=>e.source===source && e.target===target))
      ops.push({op:"add-edge",edge:{id:randomUUID(),source,target}});
  }
  const keys = [...new Set([...board.nodes.map(n=>/^(model|count)-/.test(n.id) ? n.id.slice(6) : "").filter(isSceneKey),
    ...Object.keys(plan.objects).filter(isSceneKey)])];
  const mid = 80 + (keys.length-1)*190;
  add(note("brief","场景需求","",-480,mid));
  add(note("layout","布局",""+JSON.stringify({radius:plan.radius,seed:plan.seed}),960,mid));
  add(note("build","搭建场景","",1370,mid));
  for (const [i,key] of keys.entries()) {
    const model = "model-"+key, count = "count-"+key, y=40+i*380;
    let title = nodes.get(model)?.title ?? key;
    if (!nodes.has(model) && !plan.objects[key]) {
      add(note(count,title,"0",560,y+70));
      continue;
    }
    if (!nodes.has(model)) {
      const asset = await resolveModel(workspace,key);
      title = asset.title;
      add({type:"asset",id:model,title:"02 · "+title,position:{x:40,y},data:{mediaType:"model",assetId:asset.id}});
    }
    add(note(count,title+"数量",String(plan.objects[key] ?? 0),560,y+70));
    link("brief",model);
    link(model,count);
    link(count,"layout");
  }
  link("layout","build");
  return ops;
}
export function boardPlan(board: CanvasBoardContent): ScenePlan | undefined {
  const nodes = new Map(board.nodes.map(n => [n.id,n]));
  const linked = (a:string,b:string) => board.edges.some(e=>e.source===a && e.target===b);
  if (!linked("layout","build")) return;
  const keys = board.nodes.filter(n=>n.id.startsWith("count-")).map(n=>n.id.slice(6)).filter(isSceneKey);
  const read = (id:string) => {
    const node = nodes.get(id);
    return node?.type === "text" ? node.data.text.trim() : "";
  };
  const objects: ScenePlan["objects"] = {};
  for (const key of keys) {
    const model = nodes.get("model-"+key);
    const count = read("count-"+key);
    if (!/^\d{1,2}$/.test(count)) return;
    if (+count) {
      if (model?.type !== "asset" || model.data.mediaType !== "model" || !linked("brief",model.id) || !linked(model.id,"count-"+key) || !linked("count-"+key,"layout")) return;
      objects[key] = +count;
    }
  }
  try {
    const layout = JSON.parse(read("layout"));
    if (!layout || Object.keys(layout).length !== 2) return;
    const plan = {version:1,objects,radius:layout.radius,seed:layout.seed};
    if (validScene(plan)) return plan;
  } catch { return; }
}


function staticGlb(bytes:Buffer) {
  if (bytes.length<20 || bytes.toString("ascii",0,4)!=="glTF" || bytes.readUInt32LE(4)!==2 ||
      bytes.readUInt32LE(8)!==bytes.length || bytes.toString("ascii",16,20)!=="JSON") return false;
  const doc = JSON.parse(bytes.toString("utf8",20,20+bytes.readUInt32LE(12)));
  return !!doc.meshes?.length && !doc.skins?.length && !doc.animations?.length &&
    ![...(doc.buffers ?? []),...(doc.images ?? [])].some(item=>"uri" in item);
}
export async function sceneSources(workspace:string, board:CanvasBoard, plan:ScenePlan) {
  const {assets} = await readProjectAssets(workspace);
  const sources:Partial<Record<Model,Buffer>> = {};
  let remaining = 128*1024*1024;
  for (const key of Object.keys(plan.objects).filter(isSceneKey)) {
    if (!plan.objects[key]) continue;
    const node = board.nodes.find(n => n.id === "model-"+key);
    if (node?.type !== "asset") throw Error("Model missing");
    const asset = assets[node.data.assetId];
    if (!asset) throw Error("Model missing");
    const media = await getWorkspaceMedia(workspace,asset.path);
    if (!media.relativePath.toLowerCase().endsWith(".glb") || media.size>remaining) throw Error("Invalid GLB");
    remaining -= media.size;
    const bytes = await readFile(media.absolutePath);
    if (key.startsWith("asset-")) {
      if (node.data.assetId !== key.slice(6) || !staticGlb(bytes)) throw Error("Invalid static GLB");
    } else if (!bytes.equals(Buffer.from(previews[key as keyof typeof models],"base64")) && createHash("sha256").update(bytes).digest("hex") !== legacy[key as keyof typeof models]) throw Error("Model changed");
    sources[key] = bytes;
  }
  return sources;
}
