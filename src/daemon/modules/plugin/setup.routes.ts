import { type DraftRunTarget } from "./plugin-services.js";
import { PluginChangeError } from "./plugin-writes.js";
import { draftPlugin } from "../../../shared/plugins/plugin-setup.js";
import type { AppServices } from "../../app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "pluginSetup" | "projects" | "DraftRunFailure" | "pluginWrites"
>;

export function registerPluginSetupCommandRoutes(app: FastifyInstance, services: Dependencies) {
  const { pluginSetup, projects, DraftRunFailure, pluginWrites } = services;

  // 草稿的页面在预览中运行自己的一个命令，就像一个已安装的插件的页面一样：一旦被个人允许，它的代码就会运行，而一个可能更改文件的命令是他们可以撤销的更改。
  app.post<{ Params: { id: string }; Body: { command: string; input?: unknown } }>("/plugins/setup-sessions/:id/page-commands", {
    schema: { body: { type: "object", additionalProperties: false, required: ["command"], properties: { command: { type: "string", minLength: 1, maxLength: 200 }, input: {} } } },
  }, async (request, reply) => {
    const { id } = request.params;
    const summary = await pluginSetup.read(id).catch(() => undefined);
    const project = summary && projects.get(summary.projectId);
    if (!project) return reply.code(404).send({ error: "Plugin workspace not found" });
    const command = await pluginSetup.draftCommand(id, request.body.command);
    if (!command) return reply.code(404).send({ error: `The draft has no command ${request.body.command}` });
    if (!command.code) return reply.code(409).send({ error: `${request.body.command} runs in the app, not in the draft's code` });
    const refusal = await pluginSetup.runRefusal(id).catch((cause: unknown) => cause instanceof Error ? cause.message : String(cause));
    if (refusal) return reply.code(409).send({ error: refusal });
    const abort = new AbortController();
    request.raw.once("close", () => { if (!reply.raw.writableEnded) abort.abort(); });
    const run = async () => {
      const outcome = await pluginSetup.runDraft(id, { command: request.body.command }, request.body.input, abort.signal);
      if (!outcome.ok) throw new DraftRunFailure(outcome);
      return outcome.result;
    };
    try {
      if (!command.changesFiles) return { result: await run() };
      const { result, change } = await pluginWrites.run(project, { plugin: draftPlugin(id), action: `command:${request.body.command}`, title: request.body.command }, run);
      return { result, ...(change ? { change } : {}) };
    } catch (cause) {
      if (cause instanceof PluginChangeError) return reply.code(cause.statusCode).send({ error: cause.message });
      return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  // 人物从它的概览中尝试一个草稿的代码：一个他们可以撤销的工作区的改变，像命令的。
  app.post<{ Params: { id: string }; Body: { tool?: string; command?: string; hook?: string; input?: unknown } }>("/plugins/setup-sessions/:id/run", {
    schema: { body: { type: "object", additionalProperties: false, minProperties: 1, maxProperties: 2, properties: {
      tool: { type: "string", minLength: 1, maxLength: 200 }, command: { type: "string", minLength: 1, maxLength: 200 }, hook: { type: "string", minLength: 1, maxLength: 200 }, input: {},
    }, oneOf: [{ required: ["tool"] }, { required: ["command"] }, { required: ["hook"] }] } },
  }, async (request, reply) => {
    const { input, ...named } = request.body;
    const summary = await pluginSetup.read(request.params.id).catch(() => undefined);
    const project = summary && projects.get(summary.projectId);
    if (!project) return reply.code(404).send({ error: "Plugin workspace not found" });
    const name = named.tool ?? named.command ?? named.hook!;
    // 在记录任何事情之前被拒绝了所以不可能发生的跑步就不需要任何快照了。
    const refusal = await pluginSetup.runRefusal(request.params.id).catch((cause: unknown) => cause instanceof Error ? cause.message : String(cause));
    if (refusal) return reply.code(409).send({ error: refusal });
    // 关闭页面，或离开它，停止运行。
    const abort = new AbortController();
    request.raw.once("close", () => { if (!reply.raw.writableEnded) abort.abort(); });
    try {
      const { result } = await pluginWrites.run(project, { plugin: draftPlugin(request.params.id), action: "draft-run", title: `Try ${name}` }, async () => {
        const run = await pluginSetup.runDraft(request.params.id, named as DraftRunTarget, input, abort.signal);
        // 更改文件后失败的运行被保存为失败的运行。
        if (!run.ok) throw new DraftRunFailure(run);
        return run;
      });
      return result;
    } catch (cause) {
      if (cause instanceof DraftRunFailure) return cause.run;
      if (cause instanceof PluginChangeError) return reply.code(cause.statusCode).send({ error: cause.message });
      return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
}
