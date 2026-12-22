import type { WorkflowEngine } from "@/daemon/modules/workflow/engine.js";
import type { BusinessStore } from "@/daemon/database/business-store.js";
import { wechatAction, wechatStatus, wechatTarget } from "./wechat.service.js";
import { wechatActionSchema } from "./wechat.schema.js";
import type { FastifyInstance } from "fastify";
import type { ProjectState } from "@/shared/contracts/contracts.js";

export function registerWeChat(
  app: FastifyInstance,
  get: (id: string) => ProjectState | undefined,
  busy: (id: string) => boolean,
  business: BusinessStore,
  workflow: WorkflowEngine,
) {
  const running = new Set<string>();
  const url = "/projects/:id/wechat-game";
  app.get<{ Params: { id: string } }>(url, async ({ params }) => {
    const project = get(params.id);
    if (project?.type !== "general") return { enabled: false };
    return wechatStatus(project.workspacePath);
  });
  app.post<{
    Params: { id: string };
    Body: {
      action: "open" | "upload" | "check";
      appid?: string;
      version?: string;
    };
  }>(
    url,
    {
      schema: wechatActionSchema,
    },
    async ({ params, body }, reply) => {
      const project = get(params.id);
      if (project?.type !== "general")
        return reply.code(404).send({ error: "Game not found" });
      if (running.has(project.id) || busy(project.id))
        return reply.code(409).send({ error: "Project busy" });
      running.add(project.id);
      const finish = body.action === "upload" ? business.startRelease(project.id, "wechat", body.version) : undefined;
      try {
        const action = "wechat."+body.action;
        const outputs = await workflow.run(project.id,"wechat", {version:1,steps:[
          {id:"resolve",type:"wechat.resolve"},
          {id:body.action,type:action,inputs:{game:["resolve"]}},
        ]},{
          "wechat.resolve":async()=>{
            const target = await wechatTarget(project.workspacePath);
            if (target.needsBuild) throw Error("WECHAT_BUILD_REQUIRED");
            return target.folder;
          },
          [action]: async ({inputs})=>{
            const folder=inputs.game![0];
            if (typeof folder!=="string") throw Error("Invalid game folder");
            await wechatAction(folder,body.action,body.appid,body.version);
            return folder;
          },
        },{approved:[action]});
        const folder = outputs.get(body.action);
        finish?.("uploaded");
        return { ok: true, folder };
      } catch (e) {
        finish?.("failed");
        return reply
          .code(400)
          .send({ error: e instanceof Error ? e.message : String(e) });
      } finally {
        running.delete(project.id);
      }
    },
  );
}
