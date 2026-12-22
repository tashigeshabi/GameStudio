import { readFile } from "node:fs/promises";
import path from "node:path";
import { installations } from "@/daemon/modules/engines/unreal/unreal.service.js";
import { findBlender } from "@/daemon/modules/tools/blender.js";
import { wechatAction } from "@/daemon/modules/platforms/wechat/wechat.service.js";
import type { Step } from "@/shared/workflow/graph.js";
import type { FastifyInstance } from "fastify";
import type { BusinessStore } from "@/daemon/database/business-store.js";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import type { WorkflowOverview } from "@/shared/workflow/graph.js";
import type { WorkflowEngine } from "./engine.js";
import { inspectWorkbench, addWechatTarget } from "@/daemon/modules/project/workbench.js";
import { availableAdapters } from "@/shared/project/workbench.js";

export function registerWorkflowRoutes(
  app: FastifyInstance,
  get: (id: string) => ProjectState | undefined,
  engine: WorkflowEngine,
  store: BusinessStore,
  busy: (id: string) => boolean,
  adding: Set<string>,
) {
  app.post<{ Params: { id: string }; Body: { confirm: boolean } }>(
    "/projects/:id/workflows/wechat",
    async ({ params, body }, reply) => {
      const project = get(params.id);
      if (
        !project?.unreal ||
        project.type !== "general" ||
        body?.confirm !== true
      )
        return reply
          .code(400)
          .send({ error: "Confirm a separate WeChat target for a UE project" });
      const { target } = await inspectWorkbench(project);
      if (
        !target ||
        target.enabled ||
        target.engine !== "javascript" ||
        busy(project.id) ||
        adding.has(project.id)
      )
        return reply.code(409).send({ error: "Target exists or project busy" });
      adding.add(project.id);
      try {
        await addWechatTarget(project);
        return { ok: true };
      } catch (e) {
        return reply.code(409).send({ error: String(e) });
      } finally {
        adding.delete(project.id);
      }
    },
  );
  // 此端点只构建一个本地的图表。节点名称、 命令或路径来自请求。
  app.post<{ Params: { id: string } }>(
    "/projects/:id/workflows/check",
    async ({ params }, reply) => {
      const project = get(params.id);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const { target, profile } = await inspectWorkbench(project);
      if (engine.isBusy(project.id))
        return reply.code(409).send({ error: "Project busy" });
      const steps: Step[] = profile.scene
        ? [{ id: "blender", type: "blender.detect" }]
        : [];
      const ue = project.unreal;
      if (ue) steps.push({ id: "ue", type: "unreal.detect" });
      if (target?.enabled)
        steps.push(
          { id: "game", type: "wechat.resolve" },
          { id: "wechat", type: "wechat.check", inputs: { game: ["game"] } },
        );
      try {
        if (!steps.length) return { messages: [] };
        const result = await engine.run(
          project.id,
          "check",
          { version: 1, steps },
          {
            "blender.detect": async () =>
              (await findBlender()) ? "Blender 已就绪" : "未找到 Blender",
            "unreal.detect": async () => {
              if (!ue) throw Error("UE unavailable");
              const data = JSON.parse(
                await readFile(
                  path.join(project.workspacePath, ue.projectFile),
                  "utf8",
                ),
              );
              if (data.EngineAssociation !== ue.version)
                throw Error("UE 工程版本不一致");
              return (await installations()).some(
                (item) => item.version === ue.version,
              )
                ? "UE " + ue.version + " 已就绪"
                : "未找到 UE " + ue.version;
            },
            "wechat.resolve": async () => {
              if (!target || target.needsBuild)
                throw Error("请先构建微信小游戏");
              return target.folder;
            },
            "wechat.check": async ({ inputs }) => {
              const folder = inputs.game![0];
              if (typeof folder !== "string")
                throw Error("Invalid game folder");
              await wechatAction(folder, "check");
              return "微信小游戏本地检查通过";
            },
          },
          { concurrency: 3 },
        );
        return {
          messages: steps
            .filter((step) => step.type !== "wechat.resolve")
            .map((step) => result.get(step.id)),
        };
      } catch (error) {
        return reply
          .code(400)
          .send({ error: error instanceof Error ? error.message : "检查失败" });
      }
    },
  );
  app.get<{ Params: { id: string } }>(
    "/projects/:id/workflows",
    async ({ params }, reply) => {
      const project = get(params.id);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const { target: wechat, profile } = await inspectWorkbench(project);
      const info: WorkflowOverview = {
        canAddWechat:
          !!project.unreal &&
          wechat?.engine === "javascript" &&
          !wechat.enabled,
        engines: [
          ...(project.unreal
            ? [
                {
                  id: "unreal-main",
                  type: "unreal",
                  version: project.unreal.version,
                },
              ]
            : []),
          ...(wechat?.enabled
            ? [{ id: "wechat-main", type: wechat.engine }]
            : []),
        ],
        platforms: [
          ...(project.unreal
            ? [{ id: "windows", type: "windows", needsBuild: false }]
            : []),
          ...(wechat?.enabled
            ? [
                {
                  id: "wechat-game",
                  type: "wechat",
                  needsBuild: wechat.needsBuild,
                },
              ]
            : []),
        ],
        adapters: availableAdapters(profile, engine.catalog()),
        history: store.workflowHistory(project.id),
      };
      return info;
    },
  );
}
