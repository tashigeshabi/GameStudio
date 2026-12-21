import {readProgress} from "./scene-progress.js";
import {sceneIds} from "../../../../shared/contracts/scene-flow.js";
import type { WorkflowEngine } from "../../workflow/engine.js";
import type { CanvasStore } from "../../canvas/canvas-workspace.js";
import { ensureSceneBoard } from "./scene-init.js";
import { boardPlan, planOps, sceneBoardId, sceneSources } from "./scene-board.js";
import { sameScene, normalizeScene, sceneCount, validScene, type ScenePlan } from "../../../../shared/contracts/scene.js";
import { restoreScene, snapshotDir } from "./scene-backup.js";
import path from "node:path";
import { access, readFile, writeFile } from "node:fs/promises";
import type { BusinessStore } from "../../../database/business-store.js";
import { validForest, type ForestPlan, type ForestRun, type ForestStage } from "../../../../shared/contracts/forest.js";
import { applyCanvasOps } from "../../../../shared/canvas-core/ops.js";
import { checkEditor, forestId, generateForest, readPlan } from "./forest.js";
import type { FastifyInstance } from "fastify";
import type { ProjectState } from "../../../../shared/contracts/contracts.js";
import { findBlender } from "../../tools/blender.js";
import { installations, openUnreal } from "./unreal.service.js";

export function registerUnreal(app: FastifyInstance, get: (id: string) => ProjectState | undefined,
  busy: (id: string) => boolean, business: BusinessStore, canvas: CanvasStore, workflow:WorkflowEngine) {
  const jobs = new Map<string, Promise<void>>();
  function diagnostic(project: ProjectState, id: string) {
    if (project.storagePath && /^[0-9a-f-]{36}$/.test(id)) return path.join(project.storagePath, "forest-" + id + ".log");
  }
  async function latestSnapshot(project: ProjectState) {
    if (!project.storagePath) return;
    for (const run of business.forestHistory(project.id)) {
      if (run.stage === "undone" || !/^[a-f0-9-]{36}$/.test(run.id)) continue;
      const file = path.join(snapshotDir(project,run.id),"after.json");
      if (await access(file).then(() => true, () => false)) return run;
      if (run.stage !== "failed" && ((await readProgress(project,run.id))?.completed ?? 3)>=3) return;
    }
  }
  const url = "/projects/:id/unreal/forest";
  app.get<{ Params: { id: string } }>(url, async ({ params }, reply) => {
    const project = get(params.id);
    if (!project?.unreal) return reply.code(404).send({ error: "Unreal project not found" });
    const runs = await Promise.all(business.forestHistory(project.id).map(async run => {
      const point=await readProgress(project,run.id);
      if(point)run={...run,completed:point.completed,blocked:point.blocked};
      const log = diagnostic(project, run.id);
      if (run.stage !== "failed" || !log) return run;
      return { ...run, message: await readFile(log, "utf8").catch(() => undefined) };
    }));
    const undoId = jobs.has(project.id) ? undefined : (await latestSnapshot(project))?.id;
    await ensureSceneBoard(project.workspacePath,project.unreal.template === "third-person");
    const detail = await canvas.board(project.id,sceneBoardId);
    return { canvasPlan:boardPlan(detail.board), boardRevision:detail.revision, undoId, ...await readPlan(project.workspacePath), blender: !!await findBlender(), runs };
  });
  app.put<{ Params: {id:string}; Body:{plan:ScenePlan; revision:string} }>(url+"/canvas", async ({params,body},reply) => {
    const project = get(params.id);
    if (!project?.unreal || !validScene(body?.plan)) return reply.code(400).send({error:"Invalid plan"});
    if (jobs.has(project.id) || busy(project.id)) return reply.code(409).send({error:"Project busy"});
    const current = await canvas.board(project.id,sceneBoardId);
    if (current.revision !== body.revision) return reply.code(409).send({error:"画布已变化，请重新读取"});
    let changes;
    try { changes = await planOps(project.workspacePath,current.board,body.plan); }
    catch (cause) { return reply.code(400).send({error:String(cause)}); }
    const {editorLayout:_layout,...content} = current.board;
    const next = applyCanvasOps(content,changes).board;
    if (!boardPlan(next)) return reply.code(409).send({error:"请先恢复画布素材节点及连线"});
    const saved = await canvas.applyOps(project.id,sceneBoardId,changes,undefined,current.revision);
    return {boardRevision:saved.revision,canvasPlan:boardPlan(saved.board)};
  });
  app.post<{ Params: { id: string }; Body: ForestPlan | ScenePlan; Querystring:{end?:string;resume?:string} }>(url, async ({ params, body,query }, reply) => {
    const project = get(params.id);
    if (project?.unreal?.template !== "third-person") return reply.code(400).send({ error: "Third-person project required" });
    if (!validForest(body) && !validScene(body)) return reply.code(400).send({ error: "Invalid forest plan" });
    if (jobs.has(project.id) || busy(project.id)) return reply.code(409).send({ error: "Project busy" });
    const detail = await canvas.board(project.id,sceneBoardId);
    const plan = boardPlan(detail.board);
    if (!plan || !sameScene(plan,normalizeScene(body))) return reply.code(409).send({error:"请先保存并核对 UE 场景规划画布"});
    if (jobs.has(project.id) || busy(project.id)) return reply.code(409).send({error:"Project busy"});
    const sources = await sceneSources(project.workspacePath,detail.board,plan).catch(() => undefined);
    if (!sources) return reply.code(409).send({error:"请检查模型是否存在。仅支持内嵌资源的静态 GLB，合计最多 128 MB。"});
    if ((await canvas.board(project.id,sceneBoardId)).revision !== detail.revision || jobs.has(project.id) || busy(project.id))
      return reply.code(409).send({error:"画布已变化或项目正忙，请重新读取"});
    const end=query.end??"play";
    const prior=business.forestHistory(project.id)[0];
    const resume=query.resume&&prior?.id===query.resume&&["failed","interrupted","succeeded"].includes(prior.stage)?await readProgress(project,prior.id):undefined;
    if(!sceneIds.includes(end)||(query.resume!==undefined&&(!resume||resume.blocked||resume.completed>sceneIds.indexOf(end))))return reply.code(409).send({error:"Invalid or outdated checkpoint"});
    if(jobs.has(project.id)||busy(project.id))return reply.code(409).send({error:"Project busy"});
    const run: ForestRun = { id: resume?prior!.id:forestId(), count: sceneCount(normalizeScene(body)), stage: "blender", created: new Date().toISOString() };
    business.saveForest(project.id, run);
    const update = (stage: ForestStage) => business.saveForest(project.id, { ...run, stage });
    const job = generateForest(project, plan, run.id, update, sources, workflow,end,resume)
      .then(() => update("succeeded"))
      .catch(async error => {
        const log = diagnostic(project, run.id);
        const message = error instanceof Error ? error.message : String(error);
        if (log) await writeFile(log, message.slice(0, 600)).catch(cause => app.log.warn(cause));
        update("failed");
      })
      .catch(error => app.log.error(error))
      .finally(() => jobs.delete(project.id));
    jobs.set(project.id, job);
    return reply.code(202).send(run);
  });
  app.post<{ Params: {id:string; run:string} }>(url + "/:run/undo", async ({params}, reply) => {
    const project = get(params.id);
    if (project?.unreal?.template !== "third-person") return reply.code(404).send({error:"Project not found"});
    const last = await latestSnapshot(project);
    if (jobs.has(project.id) || busy(project.id) || !last || last.id !== params.run)
      return reply.code(409).send({error:"Scene unavailable"});
    const file = path.join(project.workspacePath,project.unreal.projectFile);
    const job = workflow.run(project.id,"scene.undo",{version:1,steps:[{id:"undo",type:"unreal.undo"}]},{
      "unreal.undo":async()=>{await checkEditor(file);await restoreScene(project,last.id);},
    },{approved:["unreal.undo"]})
      .then(() => business.saveForest(project.id,{...last, stage:"undone"}))
      .finally(() => jobs.delete(project.id));
    jobs.set(project.id,job);
    try { await job; return {ok:true}; }
    catch (error) {
      app.log.warn(error);
      return reply.code(409).send({error: error instanceof Error && ["SCENE_CHANGED","UE_EDITOR_BUSY"].includes(error.message) ? error.message : "Restore failed"});
    }
  });
  app.get("/engines/unreal", async () => ({
    engines: (await installations()).map(({ version, templates }) => ({ version, templates })),
    blender: !!await findBlender(),
  }));
  app.post<{ Params: { id: string } }>("/projects/:id/unreal/open", async ({ params }, reply) => {
    const project = get(params.id);
    if (!project?.unreal) return reply.code(404).send({ error: "Unreal project not found" });
    try {
      if (jobs.has(project.id) || workflow.isBusy(project.id)) return reply.code(409).send({ error: "Project busy" });
      await workflow.run(project.id,"editor",{version:1,steps:[{id:"open",type:"unreal.open"}]},{"unreal.open":()=>openUnreal(project)},{approved:["unreal.open"]});
      return { ok: true };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  return async () => { await Promise.allSettled(jobs.values()); };
}
