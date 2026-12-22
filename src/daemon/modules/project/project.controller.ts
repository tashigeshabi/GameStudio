import {gameDescriptor} from "@/shared/project/creation.js";
import { prepareUnreal } from "@/daemon/modules/engines/unreal/unreal.service.js";
import { createWeChatGame } from "@/daemon/modules/platforms/wechat/wechat.service.js";
import { readdir, mkdir, writeFile, lstat } from "node:fs/promises";
import path from "node:path";
import { type CreateProjectRequest } from "@/shared/contracts/contracts.js";
import { PLUGIN_PROJECT_KINDS, projectTypeForCreation } from "@/shared/project/project-runtime.js";
import { projectFolderType, ProjectWorkspaceError } from "./project.service.js";
import { ExampleError } from "./examples.js";
import { readProjectFile } from "./project-plugins.js";
import { adoptTypedProject, availableProjectTypes, createTypedProject, projectKind, projectKindAt, recognizeProjectTypes } from "./project-types.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyRequest, FastifyReply } from "fastify";

export type ProjectDependencies = Pick<AppServices,
  "pluginServices" | "examples" | "projects" | "syncPluginType" | "exampleErrorReply"
>;

export function projectController(services: ProjectDependencies) {
  const { pluginServices, examples, projects, syncPluginType, exampleErrorReply } = services;

  return {
    folderType: async (request: FastifyRequest<{ Body: { workspacePath: string } }>, reply: FastifyReply) => {
      if (!path.isAbsolute(request.body.workspacePath)) return reply.code(400).send({ error: "Workspace path must be absolute" });
      const type = await projectFolderType(request.body.workspacePath);
      if (type) return { type };
      // 一个不说从一个输入它的文件的插件上开始的目录，如 Godot 项目的。
      if (await readProjectFile(request.body.workspacePath).catch(() => undefined)) return {};
      const recognized = await recognizeProjectTypes(request.body.workspacePath, pluginServices).catch(() => []);
      if (recognized.length !== 1) return {};
      const kinds: Record<string, string> = PLUGIN_PROJECT_KINDS;
      return { type: Object.keys(kinds).find((kind) => kinds[kind] === recognized[0]!.id) ?? recognized[0]!.id };
    },
    create: async (request: FastifyRequest<{ Body: CreateProjectRequest }>, reply: FastifyReply) => {
      try {
        const input = request.body;
        if(input?.parentDirectory && (input.workspacePath || input.exampleId || input.pluginId || input.projectType || (!input.wechatGame && !input.unreal)))
          return reply.code(400).send({error:"A parent directory requires a new game"});
        if(input?.wechatGame && (input.type!=="general"||input.workspacePath||input.exampleId||input.pluginId||input.projectType||input.unreal)) return reply.code(400).send({error:"WeChat setup requires a new general workspace"});
        if (input?.unreal && (input.type !== "general" || input.workspacePath || input.exampleId || input.pluginId || input.projectType || input.wechatGame)) {
          return reply.code(400).send({ error: "Unreal requires a new general workspace" });
        }
        if (request.body?.exampleId) {
          const project = await examples.createProject(projects, request.body.exampleId, {
            type: request.body.type,
            name: request.body.name,
            workspacePath: request.body.workspacePath,
          });
          return reply.code(201).send(project);
        }
        // 注册的工作区未变的重新打开；将其连接到插件是连接面板的一个明确步骤。
        const existing = request.body?.workspacePath ? await projects.findByWorkspace(request.body.workspacePath) : undefined;
        if (existing) return reply.code(200).send(existing);
        const kindRequested = request.body?.type ?? "web-game";
        const canonicalType = projectTypeForCreation(kindRequested);
        const projectType = request.body?.projectType ?? (canonicalType !== kindRequested ? canonicalType : undefined);
        if (projectType) {
          const selected = (await availableProjectTypes(pluginServices)).find((type) => type.id === projectType);
          if (!selected?.plugin) return reply.code(400).send({ error: `${projectType} is not an available plugin project type` });
          // 已保存文件的选中目录将按原样处理；空的则从类型开始。
          const adopting = request.body.workspacePath ? (await readdir(request.body.workspacePath).catch(() => [])).some((item) => item !== ".DS_Store") : false;
          if (adopting) {
            try {
              await adoptTypedProject({ folder: request.body.workspacePath!, type: selected.id, services: pluginServices });
            } catch (cause) {
              throw new ExampleError(cause instanceof Error ? cause.message : String(cause), 400);
            }
          }
          const { kind, pluginType } = (adopting ? await projectKindAt(request.body.workspacePath!, pluginServices) : undefined) ?? projectKind(selected);
          const project = await projects.create(request.body.name, kind, request.body.workspacePath, pluginType);
          if (!adopting) {
            try {
              await createTypedProject({ folder: project.workspacePath, type: selected.id, name: project.name, services: pluginServices, plugins: { [selected.plugin.id]: selected.plugin.version } });
            } catch (cause) {
              // 只有注册被收回；选择的目录被保留下来。
              await projects.delete(project.id, { registrationOnly: true });
              throw new ExampleError(cause instanceof Error ? cause.message : String(cause), 400);
            }
          }
          await projects.storeSettings(project.id);
          return reply.code(201).send(project);
        }
        const initialize = input?.unreal ? await prepareUnreal(input.unreal).catch(cause => {
          throw new ExampleError(cause.message, 400);
        }) : undefined;
        const project = await projects.create(request.body?.name, kindRequested, request.body?.workspacePath, undefined, !!initialize, input?.parentDirectory);
        if (initialize) {
          try {
            project.unreal = await initialize(project.workspacePath);
            await pluginServices.ready();
            await pluginServices.setProjectPlugin(project.workspacePath, "ohmygame/unreal-engine", true, { initialType: "general" });
            await syncPluginType(project);
            await projects.storeSettings(project.id);
          } catch (cause) {
            await projects.delete(project.id, { registrationOnly: true });
            throw new ExampleError(cause instanceof Error ? cause.message : String(cause), 400);
          }
        }
        if (request.body?.wechatGame) {
          try {
            await createWeChatGame(project.workspacePath);
            const dir=path.join(project.workspacePath,".gamestudio");
            await mkdir(dir,{recursive:true});
            if(!(await lstat(dir)).isDirectory())throw Error("Invalid project directory");
            await writeFile(path.join(dir,"project.json"),JSON.stringify(gameDescriptor("wechat-game"),null,2)+"\n",{flag:"wx"});
            await pluginServices.ready();
            await pluginServices.setProjectPlugin(project.workspacePath, "ohmygame/wechat-minigame", true, { initialType: "general" });
            await syncPluginType(project);
          } catch (cause) {
            await projects.delete(project.id, { registrationOnly: true });
            throw new ExampleError(cause instanceof Error ? cause.message : String(cause), 400);
          }
        }
        return reply.code(201).send(project);
      } catch (cause) {
        if (cause instanceof ProjectWorkspaceError) {
          return reply.code(400).send({ error: cause.message });
        }
        return exampleErrorReply(request, reply, cause);
      }
    },
    list: async () => projects.list().filter((project) => project.type !== "plugin"),
  };
}
