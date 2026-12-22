import {SceneFlow,StageList,label} from "./scene-flow.js";
import {sceneIds} from "@/shared/contracts/scene-flow.js";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useNodeId, useReactFlow } from "@xyflow/react";
import { generateCanvasText } from "@/renderer/features/canvas/canvas-api.js";
import { getForestStatus, saveScenePlan, startForest, undoScene } from "@/renderer/api/engines/unreal.js";
import { testPluginMcpServer } from "@/renderer/api/plugin/settings.js";
import { isSceneKey, validScene, sceneCount, type Model, type ScenePlan } from "@/shared/contracts/scene.js";
import type { AgentModelRef } from "@/shared/contracts/contracts.js";
import type { ForestStatus } from "@/shared/contracts/forest.js";
import { Button } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";
import "./forest-panel.css";

interface SceneContext {
  id:string;
  third:boolean;
  catalog: Record<string,string>;
  flush:()=>Promise<void>;
  refresh:()=>Promise<void>;
}
export const SceneContext = createContext<SceneContext | null>(null);

export function parseSceneReply(reply:string, catalog:Record<string,string>) {
  const json = reply.trim().replace(/^\x60{3}(?:json)?\s*/i,"").replace(/\s*\x60{3}$/,"");
  let plan:unknown;
  try { plan = JSON.parse(json); } catch { throw Error("没有收到有效的场景规划，请补充需求后重试。"); }
  if (!validScene(plan) || Object.keys(plan.objects).some(k=>!Object.hasOwn(catalog,k)))
    throw Error("素材或数量无效。请选择素材库内的模型，每批 1–48 个。");
  return plan;
}

type Props = {text:string; change:(value:string)=>void; model?:AgentModelRef};
export function useSceneBody(props: Props) {
  const id = useNodeId();
  const ctx = useContext(SceneContext);
  if (!ctx || !id) return null;
  if (id === "brief") return <Brief {...props} ctx={ctx}/>;
  if (id === "build") return ctx.third?<Build ctx={ctx}/>:<Card step="05" title={t("bench.plan")}><small>{t("forest.third")}</small></Card>;
  if (id === "layout") return <Layout {...props}/>;
  const key = id.slice(6);
  if (id.startsWith("count-") && isSceneKey(key)) return <Card step="03" title={ctx.catalog[key] ?? "模型实例"}>
    <NumberField label="实例数量" value={props.text===""?NaN:Number(props.text)} min={0} max={48} set={n=>props.change(Number.isNaN(n)?"":String(n))}/>
    <small>设为 0 可跳过该素材</small>
  </Card>;
  return null;
}

function Card({step,title,children}:{step:string;title:string;children:ReactNode}) {
  return <div className={"ue-card ue-step-"+step} data-alignment-frame>
    <header><b>{step}</b>{title}</header>
    <div className="nodrag nowheel nopan ue-fields">{children}</div>
  </div>;
}

function NumberField({label,value,min,max,set}:{label:string;value:number;min:number;max:number;set:(n:number)=>void}) {
  return <label>{label}<input type="number" min={min} max={max} value={Number.isFinite(value)?value:""}
    onChange={e=>set(e.target.valueAsNumber)}/></label>;
}

function Layout({text,change}:Props) {
  let values;
  try { values=JSON.parse(text); } catch { values=null; }
  return <Card step="04" title="场景布局">
    <NumberField label="半径（米）" value={values?.radius} min={5} max={30} set={radius=>change(JSON.stringify({...values,radius}))}/>
    <NumberField label="随机种子" value={values?.seed} min={0} max={99999} set={seed=>change(JSON.stringify({...values,seed}))}/>
    <small>自动贴地 · 碰撞避让 · 出生点保护</small>
  </Card>;
}

function Brief({ctx,text,change,model}:Props & {ctx:SceneContext}) {
  const flow = useReactFlow();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [key,setKey]=useState<Model>("pine");
  async function plan(mode:"ai"|"manual"|"draft") {
    if (busy) return;
    setBusy(true);setError("");
    try {
      await ctx.flush();
      const status = await getForestStatus(ctx.id);
      if (!status.boardRevision) throw Error("请刷新画布");
      let next:ScenePlan;
      if (mode==="ai") {
        if (!model) throw Error("请先在设置中选择文本模型，或手动添加素材。");
        const prompt = [
          "按场景需求选择素材并规划布局。仅返回 JSON，格式为 " + JSON.stringify({version:1,seed:42,radius:18,objects:{pine:5}}),
          "objects 仅使用下列素材 ID 作为键，按需选择最多 12 种。数量为正整数，合计 1–48。半径为整数 5–30 米，种子为整数 0–99999。没有合适的模型就返回空对象。禁止执行工具。",
          JSON.stringify({catalog:ctx.catalog,request:text}),
        ].join("\n");
        const response=await generateCanvasText(ctx.id,prompt,model,{});
        next=parseSceneReply(response.text,ctx.catalog);
      } else if (mode==="draft") {
        if (!validScene(status.plan)) throw Error("未找到有效的 .gamestudio/scene.json");
        next=status.plan;
      } else {
        const current=status.canvasPlan ?? {version:1 as const,seed:42,radius:18,objects:{} as ScenePlan["objects"]};
        next={...current,objects:{...current.objects,[key]:(current.objects[key]??0)+1}};
      }
      if (!validScene(next)) throw Error("每批最多 12 种素材，共 48 个实例。");
      await ctx.flush();
      await saveScenePlan(ctx.id,next,status.boardRevision);
      await ctx.refresh();
      for (let i=0;i<35;i++) {
        await new Promise(resolve=>setTimeout(resolve,80));
        const nodes=flow.getNodes();
        if (nodes.some(n=>n.id==="build") && Object.keys(next.objects).every(k=>nodes.some(n=>n.id==="model-"+k && n.measured?.width))) break;
      }
      await flow.fitView({padding:0.1,maxZoom:1,duration:240});
    } catch(e) { setError(String(e)); }
    finally {setBusy(false);}
  }
  return <Card step="01" title="场景需求">
    <textarea rows={4} aria-label="场景需求" value={text} disabled={busy} placeholder="描述场景，例如在山谷入口布置一片松林，沿路散落岩石。" onChange={e=>change(e.target.value)}/>
    <Button variant="primary" disabled={busy || !text.trim()} onClick={()=>void plan("ai")}>{busy?"正在更新…":"✦  AI 规划节点"}</Button>
    <small>也可以手动选择素材</small>
    <div className="ue-line"><select aria-label="选择素材" value={key} onChange={e=>setKey(e.target.value as Model)}>
      {Object.entries(ctx.catalog).map(([id,label])=><option key={id} value={id}>{label}</option>)}
    </select><Button disabled={busy} onClick={()=>void plan("manual")}>＋ 添加</Button></div>
    <details><summary>项目草稿</summary><Button disabled={busy} onClick={()=>void plan("draft")}>导入 scene.json</Button></details>
    {error && <small role="alert">{error}</small>}
  </Card>;
}

function Build({ctx}:{ctx:SceneContext}) {
  const [status,setStatus]=useState<ForestStatus>();
  const [error,setError]=useState("");
  const [probe,setProbe]=useState("");
  const [sending,setSending]=useState(false);
  const [review,setReview]=useState<ForestStatus & {end:number; resume?:string}>();
  const [open,setOpen]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const last=status?.runs[0];
  const active=!!last && ["blender","import","verify","play"].includes(last.stage);
  useEffect(()=>{
    let disposed=false;
    let timer:ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result=await getForestStatus(ctx.id);
        if(disposed) return;
        setStatus(result);
        if (["blender","import","verify","play"].includes(result.runs[0]?.stage))
          timer=setTimeout(()=>void load(),2000);
      } catch(e){if(!disposed)setError(String(e));}
    }
    void load();
    return ()=>{disposed=true;clearTimeout(timer);};
  },[ctx.id,refresh]);
  async function act(undo=false,end=4,resume?:string,confirm=false) {
    setSending(true);setError("");
    try {
      await ctx.flush();
      if (undo && status?.undoId) await undoScene(ctx.id,status.undoId);
      else {
        const saved=await getForestStatus(ctx.id);
        setStatus(saved);
        if (!saved.canvasPlan) throw Error("检查数量、布局和连线。总数 1–48，半径 5–30 米，种子 0–99999。");
        if (!saved.blender) throw Error(t("forest.noBlender"));
        if (!confirm || !review || saved.boardRevision!==review.boardRevision||saved.runs[0]?.id!==review.runs[0]?.id) {setReview({...saved,end,resume}); return;}
        const run=await startForest(ctx.id,saved.canvasPlan,sceneIds[end],resume);
        setStatus({...saved,runs:[{...run,completed:resume?saved.runs[0]?.completed:0},...saved.runs.filter(r=>r.id!==run.id)]});
      }
      setReview(undefined);setRefresh(v=>v+1);
    } catch(e){setError(String(e));setReview(undefined);}
    finally{setSending(false);}
  }
  const message=last?.message==="SCENE_CHANGED"?t("forest.changedGraph"):last?.message;
  const confirmPanel=review?.canvasPlan&&<div className="gs-actions">
    <strong>{t("forest.through")} · {label(review.end)}</strong>
    <span>{sceneCount(review.canvasPlan)} {t("forest.objectsGraph")} · {review.canvasPlan.radius} m</span>
    <span>{t("forest.closeGraph")}</span>
    <Button variant="primary" disabled={sending||active} onClick={()=>void act(false,review.end,review.resume,true)}>{t("forest.confirmStep")}</Button>
    <Button onClick={()=>setReview(undefined)}>{t("common.cancel")}</Button>
  </div>;
  return <Card step="05" title="UE 场景搭建">
    <small>{ctx.third?"第三人称  /  Lvl_ThirdPerson":t("forest.third")}</small>
    <StageList last={last}/>
    <Button variant="primary" onClick={()=>{setReview(undefined);setOpen(true)}}>{t("forest.pipeline")}</Button>
    {open&&<SceneFlow last={last} busy={!ctx.third||!status||sending||active||!!review} close={()=>{setReview(undefined);setOpen(false)}} run={(end,resume)=>void act(false,end,resume)} review={<>{confirmPanel}{(error||message)&&<small role="alert">{error||message}</small>}</>}/>}
    {!open&&(confirmPanel||<Button disabled={!ctx.third||sending||active} onClick={()=>void act()}>{t("forest.reviewPlan")}</Button>)}
    {last && <small>最近任务 · {last.count} 个 · {t(`forest.${last.stage}`)}</small>}
    {status?.undoId && <Button disabled={sending||active} onClick={()=>void act(true)}>撤销上次生成</Button>}
    {(error||message) && <small role="alert">{error || (message==="GS_NO_SPACE"?t("forest.noSpace"):message==="GS_GROUND_MISSING"?t("forest.noGround"):message==="UE_EDITOR_BUSY"?t("forest.editorBusy"):message)}</small>}
    <details><summary>执行记录与环境</summary>
      {status?.runs.slice(0,5).map(run=><p key={run.id}>{new Date(run.created).toLocaleString()} · {t(`forest.${run.stage}`)}</p>)}
      <p>{status?.blender?"已检测到 Blender":t("forest.noBlender")}</p>
      <Button onClick={()=>void testPluginMcpServer("ohmygame/unreal-engine","unreal").then(v=>setProbe(v.status==="connected"?"已连接":"未连接"),()=>setProbe("未连接"))}>检测 Unreal MCP</Button> {probe}
    </details>
  </Card>;
}
