import {gameInstructions} from "@/daemon/modules/project/workbench.js";
import { readWorkspaceNotice } from "@/daemon/modules/project/workspace-notice.js";
import { type AgentContextUsage, type AnswerQuestionnaireRequest, type PromptImage, type PromptRequest, type ReviseLastPromptRequest, ScheduleMessageRequest } from "@/shared/contracts/contracts.js";
import { nativeAgentInstructions } from "@/daemon/agent-runtimes/service.js";
import { appendSystemPromptForProject } from "./agent-prompts.js";
import { conversationInstructions } from "./agent-instructions.js";
import { type ConversationInstructions } from "@/shared/agent/agent-instructions.js";
import { isAccountRuntimeId, isAgentRuntimeId, type AnswerApprovalRequest } from "@/shared/agent/agent-runtimes.js";
import { CanvasError } from "@/daemon/modules/canvas/canvas-workspace.js";
import { gameDesignReference } from "@/daemon/modules/project/game-design-context.js";
import { promptContextBlock } from "./prompt-context.js";
import { ProjectAssetError } from "@/daemon/modules/project/project.service.js";
import { hasPluginMentionToken, pluginMentionToken } from "@/shared/plugins/plugins.js";
import { validateWorkspaceFile, WorkspaceError } from "@/daemon/modules/project/workspace.js";
import { AgentAttachmentError } from "./agent-attachments.js";
import { promptSchema, answerQuestionnaireSchema, answerApprovalSchema, reviseLastPromptSchema } from "@/daemon/modules/chat/conversation.schema.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "projects" | "attachments" | "conversations" | "modelProviderEnabled" | "agents" | "startConversationOnDefault" | "validateMentions" | "pluginServices" | "canvasStore" | "addConversationImageToProject" | "engageProject" | "previews" | "publishConversationRenamed" | "projectNaming" | "scheduledMessages" | "limitContinuations" | "agentInstructions" | "agentRuntimes" | "availableModel"
>;

export function registerAgentTurnRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects, attachments, conversations, modelProviderEnabled, agents, startConversationOnDefault, validateMentions, pluginServices, canvasStore, addConversationImageToProject, engageProject, previews, publishConversationRenamed, projectNaming, scheduledMessages, limitContinuations, agentInstructions, agentRuntimes, availableModel } = services;

  app.post<{ Params: { projectId: string }; Querystring: { batchId: string; name: string; relativePath?: string }; Body: AsyncIterable<Buffer | string> }>(
    "/projects/:projectId/attachments",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["batchId", "name"],
          properties: {
            batchId: { type: "string", pattern: "^[a-fA-F0-9-]{36}$" },
            name: { type: "string", minLength: 1, maxLength: 255 },
            relativePath: { type: "string", minLength: 1, maxLength: 1_000 },
          },
        },
      },
    },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      try {
        return reply.code(201).send(await attachments.store(project, {
          batchId: request.query.batchId,
          name: request.query.name,
          relativePath: request.query.relativePath,
          contents: request.body,
        }));
      } catch (cause) {
        const error = cause instanceof Error ? cause.message : String(cause);
        return reply.code(cause instanceof AgentAttachmentError ? cause.statusCode : 500).send({ error });
      }
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string }; Querystring: { locale?: string }; Body: PromptRequest }>(
    "/projects/:projectId/conversations/:conversationId/turns",
    { schema: promptSchema, bodyLimit: Number.MAX_SAFE_INTEGER },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      let selectedModel = await conversations.model(project, conversation);
      if (selectedModel && !modelProviderEnabled(selectedModel.provider)) return reply.code(409).send({ error: "The selected provider is disabled. Enable it in Settings to continue." });
      // 要求拯救一个技能的人自己会说该怎么做。
      if (!request.body?.prompt?.trim() && !request.body?.images?.length && !request.body?.attachments?.length
        && !request.body?.contexts?.some((context) => context.kind === "skill-request")) return reply.code(400).send({ error: "Prompt or attachment is required" });
      // 任何模型都还没出现之前就开始交谈了正在它的选手节目上进行。
      if (!selectedModel && !agents.sessionRuntime(project.id, conversation.summary.id)) selectedModel = await startConversationOnDefault(project, conversation);
      let mentions;
      try {
        mentions = await validateMentions(request.body.mentions ?? []);
        if (mentions.some((mention) => !hasPluginMentionToken(request.body.prompt, mention))) {
          return reply.code(400).send({ error: "Plugin mention is missing from the prompt" });
        }
      } catch (cause) {
        return reply.code(400).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      if (mentions.length) {
        // 上面提到的插件首先打开；作曲者在选中时会这样做。
        const resolved = await pluginServices.resolve(project.workspacePath).catch(() => undefined);
        const off = mentions.find((mention) => !(resolved?.ok && resolved.plugins.some((plugin) => plugin.id === `${mention.marketplaceId}/${mention.name}` && plugin.status === "active")));
        if (off) return reply.code(409).send({ error: `Turn ${off.displayName} on in this project first` });
      }
      // 一个插件类型可以将提示拖回，直到其项目建立起来，例如签名和绑定。
      if (project.pluginType) {
        const ready = await pluginServices.projectReady(project.workspacePath, project.pluginType.id, request.query.locale === "zh-CN" ? "zh-CN" : "en");
        if (!ready.ready) return reply.code(409).send({ error: ready.message ?? "Finish setting up this project in its panel first", code: "project-not-ready", panel: ready.panel });
      }
      let references;
      try {
        references = await Promise.all((request.body.references ?? []).map(async (reference) => ({
          type: reference.type,
          path: await validateWorkspaceFile(project.workspacePath, reference.path),
        })));
      } catch (cause) {
        if (cause instanceof WorkspaceError) return reply.code(400).send({ error: cause.message });
        throw cause;
      }
      const contexts = (request.body.contexts ?? []).filter((context) => context.kind !== "design-document");
      if (request.body.contexts?.some((context) => context.kind === "design-document")) {
        try {
          const documentPath = references.find((reference) => /^canvas\/documents\/[a-zA-Z0-9_-]{1,100}\.md$/.test(reference.path))?.path;
          const detail = await canvasStore.read(project.id, documentPath?.split("/").at(-1)?.slice(0, -3));
          if (!detail) throw new CanvasError("This project does not have a game design document yet", 404);
          contexts.push(gameDesignReference(detail));
          const source = `canvas/documents/${detail.document.id}.md`;
          if (!references.some((reference) => reference.path === source)) references.push({ type: "workspace-file", path: source });
        } catch (cause) {
          return reply.code(cause instanceof CanvasError ? cause.statusCode : 500).send({ error: cause instanceof Error ? cause.message : String(cause) });
        }
      }
      let resolvedAttachments;
      try {
        resolvedAttachments = await Promise.all((request.body.attachments ?? []).map((attachment) => attachments.resolve(project, attachment)));
      } catch (cause) {
        const error = cause instanceof Error ? cause.message : String(cause);
        return reply.code(cause instanceof AgentAttachmentError ? cause.statusCode : 400).send({ error });
      }
      let attachmentImages: PromptImage[];
      try {
        attachmentImages = (await Promise.all(resolvedAttachments.map((attachment) => attachments.promptImage(attachment))))
          .flatMap((image) => image ? [image] : []);
      } catch (cause) {
        return reply.code(400).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      try {
        await Promise.all([...(request.body.images ?? []), ...attachmentImages].map((image, index) => (
          addConversationImageToProject(projects, project.id, image, index)
        )));
      } catch (cause) {
        const statusCode = cause instanceof ProjectAssetError ? cause.statusCode : 400;
        return reply.code(statusCode).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      await projects.touch(project.id);
      // 一个消息是项目中的工作人，所以现在可以从其他地方运行。首先录制，所以这个回合的会话已经装有项目所携带的插件。
      const engaged = await engageProject(project);
      let turn;
      try {
        // 另一段聊天可能已经结束，。
        await agents.turnsClosed(project.id);
        turn = agents.prompt(
          project,
          conversation,
          request.body.prompt,
          references,
          [...(request.body.images ?? []), ...attachmentImages],
          request.body.mode ?? "normal",
          mentions,
          undefined,
          `${attachments.promptContext(project, resolvedAttachments)}${promptContextBlock(contexts)}`,
          attachments.conversationAttachments(resolvedAttachments),
        );
      } catch (cause) {
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      if (engaged) void previews.automatic(project).catch(() => {});
      try {
        await attachments.claim(project, resolvedAttachments);
      } catch (cause) {
        request.log.warn({ err: cause }, "failed to retain agent attachments");
      }
      if (turn.queued) {
        try {
          await turn.result;
        } catch (cause) {
          return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
        }
      }
      const titled = conversations.setInitialTitle(project, conversation.summary.id, request.body.prompt);
      if (titled) publishConversationRenamed(titled);
      const namingPrompt = mentions.reduce((prompt, mention) => prompt.replaceAll(pluginMentionToken(mention), " "), request.body.prompt);
      projectNaming.start(project, namingPrompt, selectedModel);
      return reply.code(202).send({ turnId: turn.turnId, queued: turn.queued });
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string }; Body: ScheduleMessageRequest }>(
    "/projects/:projectId/conversations/:conversationId/scheduled-messages",
    { schema: { body: { type: "object", additionalProperties: false, required: ["prompt", "at"], properties: { prompt: { type: "string", pattern: "\\S" }, at: { type: "integer", minimum: 0, maximum: 8_640_000_000_000_000 } } } } },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      if (!await conversations.get(project, request.params.conversationId)) return reply.code(404).send({ error: "Conversation not found" });
      scheduledMessages.add(project.id, request.params.conversationId, request.body.prompt, request.body.at);
      return reply.code(204).send();
    },
  );
  app.delete<{ Params: { projectId: string; conversationId: string; messageId: string } }>(
    "/projects/:projectId/conversations/:conversationId/scheduled-messages/:messageId",
    async (request, reply) => {
      const { projectId, conversationId, messageId } = request.params;
      if (!scheduledMessages.remove(projectId, conversationId, messageId)) return reply.code(404).send({ error: "Scheduled message not found" });
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string } }>(
    "/projects/:projectId/conversations/:conversationId/limit-resume/skip",
    async (request, reply) => {
      limitContinuations.skip(request.params.projectId, request.params.conversationId);
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string }; Body: { instructions?: string } }>(
    "/projects/:projectId/conversations/:conversationId/compact",
    {
      schema: {
        body: {
          type: "object",
          additionalProperties: false,
          properties: { instructions: { type: "string", maxLength: 4_000 } },
        },
      },
    },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      const selectedModel = await conversations.model(project, conversation);
      if (selectedModel && !modelProviderEnabled(selectedModel.provider)) return reply.code(409).send({ error: "The selected provider is disabled. Enable it in Settings to continue." });
      try {
        const turn = await agents.compact(project, conversation, request.body?.instructions?.trim() || undefined);
        await turn.result;
        return reply.code(204).send();
      } catch (cause) {
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  // 对话的智能体被告知什么。对于 OhMyGame 的智能体，系统提示器和工具作为模型最后收到它们，从记录中读取而不加载会话；编码智能体自己的指令是自己的，所以只显示 OhMyGame 添加的内容。
  app.get<{ Params: { projectId: string; conversationId: string } }>(
    "/projects/:projectId/conversations/:conversationId/instructions",
    async (request, reply): Promise<ConversationInstructions | undefined> => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      const provider = (await conversations.model(project, conversation))?.provider;
      if (isAgentRuntimeId(provider)) {
        const text = nativeAgentInstructions(appendSystemPromptForProject({ ...project, gameInstructions:await gameInstructions(project), pluginInstructions: await pluginServices.instructions(project.workspacePath), userInstructions: await agentInstructions.get() }).join("\n\n"));
        return { kind: "coding-agent", runtime: provider, text };
      }
      const instructions = conversationInstructions((await conversations.view(project, conversation)).buildSessionContext().messages);
      // 恢复通知会加入每个请求的系统，而不输入记录。
      const notice = instructions.started ? await readWorkspaceNotice(project).catch(() => undefined) : undefined;
      return notice ? { ...instructions, sections: [...instructions.sections, { name: "restore_notice", text: notice }] } : instructions;
    },
  );
  app.get<{ Params: { projectId: string; conversationId: string }; Querystring: { passive?: string } }>(
    "/projects/:projectId/conversations/:conversationId/context-usage",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      try {
        const model = await conversations.model(project, conversation);
        const provider = model?.provider;
        const native = isAgentRuntimeId(provider);
        // 显示本地用法时，决不能创建会话或探测选中的账户；作曲者的状态行从不加载会话。
        const usage = await agents.contextUsage(project, conversation, { loadSession: !native && request.query.passive !== "1" });
        const limits = native ? agentRuntimes.cachedLimits(provider, isAccountRuntimeId(provider) ? await conversations.accountProfileId(project, conversation, provider) : undefined) : undefined;
        const { contextTokens, ...lastResponse } = await conversations.lastResponse(project, conversation) ?? {};
        // 没有会议，最新的反应说明背景是多么全面。
        const contextWindow = !usage && contextTokens && model && !native ? (await availableModel(model.provider, model.id))?.contextWindow : undefined;
        const estimated = contextWindow ? { tokens: contextTokens!, contextWindow, percent: (contextTokens! / contextWindow) * 100 } : undefined;
        const base: AgentContextUsage | undefined = usage ?? estimated ?? (limits?.length || "outputTokens" in lastResponse ? { tokens: null, contextWindow: 0, percent: null } : undefined);
        const limitResume = await limitContinuations.status(project.id, conversation.summary.id);
        return { contextUsage: base && { ...base, ...(limits?.length && !base.limits ? { limits } : {}), ...(limitResume ? { limitResume } : {}), ...("outputTokens" in lastResponse ? { lastResponse } : {}) } };
      } catch (cause) {
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string; requestId: string } }>(
    "/projects/:projectId/conversations/:conversationId/questionnaire/:requestId/hold",
    async (request, reply) => {
      try {
        agents.holdQuestionnaire(request.params.projectId, request.params.conversationId, request.params.requestId);
        return reply.code(204).send();
      } catch (cause) {
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string }; Body: AnswerQuestionnaireRequest }>(
    "/projects/:projectId/conversations/:conversationId/questionnaire",
    { schema: answerQuestionnaireSchema },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      try {
        await agents.answerQuestionnaire(
          project.id,
          conversation.summary.id,
          request.body.requestId,
          request.body.answers,
          request.body.cancelled,
        );
        return reply.code(204).send();
      } catch (cause) {
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string; requestId: string }; Body: AnswerApprovalRequest }>(
    "/projects/:projectId/conversations/:conversationId/approvals/:requestId",
    { schema: answerApprovalSchema },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      try {
        agents.answerApproval(project.id, conversation.summary.id, request.params.requestId, request.body.decision);
        return reply.code(204).send();
      } catch (cause) {
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string; taskId: string } }>(
    "/projects/:projectId/conversations/:conversationId/native-tasks/:taskId/cancel",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      try {
        await agents.cancelNativeTask(project.id, conversation.summary.id, request.params.taskId);
        return reply.code(204).send();
      } catch (cause) {
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string }; Body: ReviseLastPromptRequest }>(
    "/projects/:projectId/conversations/:conversationId/revise-last",
    { schema: reviseLastPromptSchema },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      const selectedModel = await conversations.model(project, conversation);
      if (selectedModel && !modelProviderEnabled(selectedModel.provider)) return reply.code(409).send({ error: "The selected provider is disabled. Enable it in Settings to continue." });
      if (!request.body.prompt.trim()) return reply.code(400).send({ error: "Prompt is required" });
      try {
        const turn = await agents.reviseLast(project, conversation, request.body.prompt, async (reference) => ({
          type: reference.type,
          path: await validateWorkspaceFile(project.workspacePath, reference.path),
        }), request.body.mode);
        await projects.touch(project.id);
        return reply.code(202).send({ turnId: turn.turnId, queued: false });
      } catch (cause) {
        if (cause instanceof WorkspaceError) return reply.code(400).send({ error: cause.message });
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  app.delete<{ Params: { projectId: string; conversationId: string; turnId: string } }>(
    "/projects/:projectId/conversations/:conversationId/queue/:turnId",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      try {
        if (!(await agents.removePending(project.id, conversation.summary.id, request.params.turnId))) {
          return reply.code(409).send({ error: "Queued message has already started" });
        }
      } catch (cause) {
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string; turnId: string } }>(
    "/projects/:projectId/conversations/:conversationId/queue/:turnId/steer",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      try {
        if (!(await agents.steerPending(project.id, conversation.summary.id, request.params.turnId))) {
          return reply.code(409).send({ error: "Queued message has already started" });
        }
      } catch (cause) {
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string; turnId: string } }>(
    "/projects/:projectId/conversations/:conversationId/turns/:turnId/cancel",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      await agents.cancel(project.id, conversation.summary.id, request.params.turnId);
      return reply.code(202).send({ accepted: true });
    },
  );
}
