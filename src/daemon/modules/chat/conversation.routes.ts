import { randomUUID } from "node:crypto";
import { type SessionEntry } from "@earendil-works/pi-coding-agent";
import { type AgentModelRef, type ConversationCapabilities, type ConversationDetail, type CreateConversationRequest, type RenameConversationRequest, type SetConversationFastModeRequest, type SetConversationModelRequest, type SetConversationReasoningRequest } from "@/shared/contracts/contracts.js";
import { groupThreadItems } from "@/shared/agent/turns.js";
import { supportedReasoningLevels } from "@/shared/agent/reasoning.js";
import { conversationItems, type RuntimeModel } from "@/daemon/modules/agent/agent.js";
import { CHECKPOINT_UNDONE_ENTRY, TURN_END_ENTRY } from "@/daemon/modules/history/checkpoint-extension.js";
import { ACCOUNT_RUNTIME_IDS, isAccountRuntimeId, isAgentRuntimeId, nativeEffort } from "@/shared/agent/agent-runtimes.js";
import { renameConversationSchema, setConversationModelSchema, setConversationReasoningSchema, setConversationFastModeSchema } from "./conversation.schema.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "projects" | "conversations" | "isCreateConversationRequest" | "agentRuntimes" | "defaultPiModel" | "firstAgentModel" | "availableModel" | "effectiveReasoningLevel" | "defaultReasoningLevel" | "dataDirectory" | "piAgentDirectory" | "conversationImages" | "getModelRuntime" | "resolveModel" | "agents" | "checkpoints" | "events" | "notices" | "scheduledMessages" | "conversationFastMode" | "mentionablePlugins" | "publishConversationRenamed" | "changeConversationModel" | "changeConversationReasoning" | "changeConversationFastMode"
>;

export function registerChatConversationRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects, conversations, isCreateConversationRequest, agentRuntimes, defaultPiModel, firstAgentModel, availableModel, effectiveReasoningLevel, defaultReasoningLevel, dataDirectory, piAgentDirectory, conversationImages, getModelRuntime, resolveModel, agents, checkpoints, events, notices, scheduledMessages, conversationFastMode, mentionablePlugins, publishConversationRenamed, changeConversationModel, changeConversationReasoning, changeConversationFastMode } = services;

  app.get<{ Params: { projectId: string } }>("/projects/:projectId/conversations", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    return conversations.list(project);
  });
  app.post<{ Params: { projectId: string }; Body: CreateConversationRequest }>(
    "/projects/:projectId/conversations",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      // 新的对话可以建立，没有任何身体，身体计划会拒绝。
      if (!isCreateConversationRequest(request.body)) {
        return reply.code(400).send({ error: "Invalid conversation request" });
      }
      const defaults = agentRuntimes.settings.defaultModel();
      const defaultModel = !request.body?.model && defaults ? await agentRuntimes.model(defaults.model.provider, defaults.model.id) : undefined;
      let requestedModel = request.body?.model ?? (defaultModel ? defaults?.model : undefined);
      const piModel = requestedModel ? undefined : await defaultPiModel();
      // 由于没有 Pi 型号，采摘者会显示第一个编码智能体的，所以也从那个开始。
      if (!requestedModel && !piModel) requestedModel = await firstAgentModel();
      if (requestedModel && isAgentRuntimeId(requestedModel.provider)) {
        const agentModel = await agentRuntimes.model(requestedModel.provider, requestedModel.id);
        if (!agentModel) return reply.code(400).send({ error: "Model is not available" });
        if (request.body?.reasoningLevel !== undefined) return reply.code(400).send({ error: "Use nativeReasoningLevel for a coding agent's model" });
        const matchingDefaults = defaults?.model.provider === agentModel.provider && defaults.model.id === agentModel.id;
        const nativeLevel = request.body?.nativeReasoningLevel ?? (matchingDefaults ? defaults?.nativeReasoningLevel : undefined);
        if (nativeLevel && !agentModel.nativeReasoningLevels?.includes(nativeLevel)) {
          return reply.code(400).send({ error: "Reasoning level is not available for this model" });
        }
        const conversation = await conversations.create(project, { provider: agentModel.provider, id: agentModel.id });
        if (isAccountRuntimeId(agentModel.provider)) conversations.setAccountProfile(project, conversation, agentModel.provider, agentRuntimes.settings.get(agentModel.provider).defaultProfileId ?? "system");
        if (nativeLevel) conversations.setNativeReasoningLevel(project, conversation, agentModel, nativeLevel);
        return reply.code(201).send(conversation.summary);
      }
      if (request.body?.nativeReasoningLevel !== undefined) return reply.code(400).send({ error: "Native reasoning is only available for coding agents" });
      let selectedModel: RuntimeModel | undefined;
      if (requestedModel) {
        selectedModel = await availableModel(requestedModel.provider, requestedModel.id);
      } else {
        selectedModel = piModel;
      }
      if (requestedModel && !selectedModel) {
        return reply.code(400).send({ error: "Model is not available" });
      }
      if (request.body?.reasoningLevel && selectedModel && !supportedReasoningLevels(selectedModel).includes(request.body.reasoningLevel)) {
        return reply.code(400).send({ error: "Reasoning level is not available for this model" });
      }
      const model = selectedModel ? { provider: selectedModel.provider, id: selectedModel.id } : undefined;
      const reasoningLevel = request.body?.reasoningLevel ?? (!requestedModel && selectedModel
        ? effectiveReasoningLevel(selectedModel, undefined, defaultReasoningLevel(dataDirectory, piAgentDirectory))
        : undefined);
      const conversation = await conversations.create(project, model, reasoningLevel);
      return reply.code(201).send(conversation.summary);
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string }; Body: { entryId: string } }>(
    "/projects/:projectId/conversations/:conversationId/branch",
    { schema: { body: { type: "object", additionalProperties: false, required: ["entryId"], properties: { entryId: { type: "string", minLength: 1, maxLength: 128 } } } } },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      try {
        const branched = await conversations.branch(project, conversation, request.body.entryId);
        return reply.code(201).send(branched.summary);
      } catch (cause) {
        return reply.code(400).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  app.get<{ Params: { projectId: string; imageId: string } }>("/projects/:projectId/conversation-images/:imageId", async (request, reply) => {
    if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
    const image = await conversationImages.read(request.params.projectId, request.params.imageId);
    if (!image) return reply.code(404).send({ error: "Image not found" });
    return reply.header("content-type", image.mediaType)
      .header("cache-control", "private, max-age=86400, immutable").send(image.data);
  });
  app.get<{ Params: { projectId: string; conversationId: string }; Querystring: { reset?: string } }>(
    "/projects/:projectId/conversations/:conversationId",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      const modelRef = await conversations.model(project, conversation);
      const agentRuntime = modelRef && isAgentRuntimeId(modelRef.provider) ? modelRef.provider : undefined;
      const accountProfiles = await conversations.accountProfiles(project, conversation);
      const runtime = modelRef && !agentRuntime ? await getModelRuntime() : undefined;
      const model = runtime && modelRef ? resolveModel(runtime, runtime.getModel(modelRef.provider, modelRef.id)) : undefined;
      // 对话设置已经包括了所选模式和努力。只有发现有此账户目录时，才会在此使用能力。
      const agentModel = agentRuntime && modelRef
        ? agentRuntimes.cachedModel(agentRuntime, modelRef.id, isAccountRuntimeId(agentRuntime) ? accountProfiles[agentRuntime] ?? "system" : undefined)
        : undefined;
      const storedLevel = model ? await conversations.reasoningLevel(project, conversation) : undefined;
      const fallbackLevel = defaultReasoningLevel(project.workspacePath, piAgentDirectory);
      const nativeStoredLevel = agentRuntime && modelRef ? await conversations.nativeReasoningLevel(project, conversation, modelRef) : undefined;
      // 缓慢发现不能抹去初始 UI 状态中一个持续选择。
      const nativeLevel = agentModel ? nativeEffort(agentModel, nativeStoredLevel) : nativeStoredLevel;
      // 与努力一样，存储的快速模式显示在发现时仍然有待完成。
      const fastMode = agentRuntime && modelRef && (!agentModel || agentModel.fastMode)
        ? await conversations.nativeFastMode(project, conversation, modelRef)
        : false;
      const settings = {
        ...(Object.values(accountProfiles).some((id) => id !== "system") ? { accountProfiles } : {}),
        ...(modelRef ? { model: modelRef } : {}),
        ...(model ? { reasoningLevel: effectiveReasoningLevel(model, storedLevel, fallbackLevel) } : {}),
        ...(nativeLevel ? { nativeReasoningLevel: nativeLevel } : {}),
        ...(fastMode ? { fastMode: true } : {}),
      };
      // 缓存读取在早期的读者和解后重新验证。只有在读取过程中运行或延迟的转折结束发生变化时才会重试，因此响应的事件光标不能跳过其分支中缺失的检查点元数据。
      let branch: SessionEntry[];
      let run = agents.activeStart(project.id, conversation.summary.id);
      let ends = agents.turnEndsRecorded(project.id, conversation.summary.id);
      for (;;) {
        branch = (await conversations.view(project, conversation)).getBranch();
        const now = agents.activeStart(project.id, conversation.summary.id);
        const endsNow = agents.turnEndsRecorded(project.id, conversation.summary.id);
        if ((!run || run.id === now?.id) && ends === endsNow) break;
        run = now;
        ends = endsNow;
      }
      // 同步读取后，捕获活态及其光标。
      const currentRun = agents.activeStart(project.id, conversation.summary.id);
      const activeItems = agents.activeItems(project.id, conversation.summary.id);
      // 早轮次的结束无论时间如何，都是在跑步结束的时候写成的，在等待的讯息中，它开始下一跑。
      const before = (entry: SessionEntry) => !currentRun || entry.timestamp < currentRun.timestamp || (entry.type === "custom" && (entry.customType === TURN_END_ENTRY || entry.customType === CHECKPOINT_UNDONE_ENTRY));
      const loadedItems = [
        ...conversationItems(branch.filter(before), !currentRun, await checkpoints.cleared(project)),
        // 重置必须是完整的快照。一旦聊天产生比重播缓冲器更多的事件，从活动回合开始重放是不安全的。
        ...(currentRun ? activeItems : []),
      ].map((item) => conversationImages.item(project.id, item));
      return {
        conversation: conversation.summary,
        agent: agents.agentState(conversation),
        settings,
        turns: groupThreadItems(
          conversation.summary.id,
          loadedItems,
          agents.activeTurnId(project.id, conversation.summary.id),
        ),
        cursor: events.cursor(),
        eventEpoch: notices.epoch,
        pendingPrompts: agents.pendingPrompts(project.id, conversation.summary.id).map((prompt) => ({
          ...prompt, images: prompt.images.map((image) => conversationImages.project(project.id, image)),
        })),
        scheduledMessages: scheduledMessages.list(project.id, conversation.summary.id),
        nativeActivity: agents.nativeActivity(project.id, conversation.summary.id),
      } satisfies ConversationDetail;
    },
  );
  app.put<{ Params: { projectId: string; conversationId: string }; Body: { runtime: string; profileId: string } }>(
    "/projects/:projectId/conversations/:conversationId/account-profile",
    { schema: { body: { type: "object", additionalProperties: false, required: ["runtime", "profileId"], properties: { runtime: { enum: ACCOUNT_RUNTIME_IDS }, profileId: { type: "string", minLength: 1, maxLength: 80 } } } } },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      const { runtime, profileId } = request.body;
      if (!isAccountRuntimeId(runtime) || !agentRuntimes.settings.profiles(runtime).some((profile) => profile.id === profileId)) return reply.code(400).send({ error: "Account configuration not found" });
      // 选择经常账户保持其本土背景。
      if (await conversations.accountProfileId(project, conversation, runtime) === profileId) return { runtime, profileId };
      // 另一个账户可能不提供聊天模式；移动到一个账户，而不是失败下一个消息。
      const modelRef = await conversations.model(project, conversation);
      const offered = modelRef?.provider === runtime ? await agentRuntimes.offeredModels(runtime, profileId) : undefined;
      const preferred = agentRuntimes.settings.defaultModel()?.model;
      const model = offered && !offered.some((candidate) => candidate.id === modelRef!.id)
        ? offered.find((candidate) => preferred?.provider === runtime && candidate.id === preferred.id) ?? offered[0]
        : undefined;
      const replacement = model && { model, ref: { provider: runtime, id: model.id } satisfies AgentModelRef };
      try {
        await agents.replaceSession(project.id, conversation.summary.id, () => {
          if (replacement) conversations.setModel(project, conversation, replacement.ref);
          conversations.setAccountProfile(project, conversation, runtime, profileId);
        });
        if (!replacement) return { runtime, profileId };
        if (conversation.summary.messageCount > 0) {
          const itemId = randomUUID();
          events.publish(project.id, "conversation.model.changed", {
            item: { id: itemId, turnId: itemId, type: "modelChange", model: replacement.ref, name: replacement.model.name },
          }, { conversationId: conversation.summary.id, turnId: itemId });
        }
        const effort = nativeEffort(replacement.model, await conversations.nativeReasoningLevel(project, conversation, replacement.ref));
        return { runtime, profileId, model: replacement.ref, ...(effort ? { nativeReasoningLevel: effort } : {}), ...await conversationFastMode(project, conversation, replacement.model) };
      } catch (cause) {
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  app.get<{ Params: { projectId: string; conversationId: string }; Querystring: { locale?: string } }>(
    "/projects/:projectId/conversations/:conversationId/capabilities",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      const [plugins, skills] = await Promise.all([
        mentionablePlugins(request.query.locale, project),
        agents.skills(project, conversation),
      ]);
      return { plugins, skills } satisfies ConversationCapabilities;
    },
  );
  app.patch<{ Params: { projectId: string; conversationId: string }; Body: RenameConversationRequest }>(
    "/projects/:projectId/conversations/:conversationId",
    { schema: renameConversationSchema },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      try {
        const conversation = await conversations.rename(project, request.params.conversationId, request.body.title);
        if (conversation) publishConversationRenamed(conversation);
        return conversation ?? reply.code(404).send({ error: "Conversation not found" });
      } catch (cause) {
        return reply.code(400).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/conversations/archived", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    return conversations.archived(project);
  });
  app.post<{ Params: { projectId: string; conversationId: string } }>(
    "/projects/:projectId/conversations/:conversationId/archive",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const { conversationId } = request.params;
      if (!await conversations.get(project, conversationId)) return reply.code(404).send({ error: "Conversation not found" });
      let busy = true;
      try {
        await agents.release(project.id, conversationId, async () => {
          busy = false;
          await conversations.archive(project, conversationId);
        });
      } catch (cause) {
        if (!busy) throw cause;
        return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
      return reply.code(204).send();
    },
  );
  app.post<{ Params: { projectId: string; conversationId: string } }>(
    "/projects/:projectId/conversations/:conversationId/unarchive",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      return await conversations.unarchive(project, request.params.conversationId) ?? reply.code(404).send({ error: "Conversation not found" });
    },
  );
  app.delete<{ Params: { projectId: string; conversationId: string } }>(
    "/projects/:projectId/conversations/archived/:conversationId",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      if (!await conversations.deleteArchived(project, request.params.conversationId)) return reply.code(404).send({ error: "Conversation not found" });
      return reply.code(204).send();
    },
  );
  app.put<{ Params: { projectId: string; conversationId: string }; Body: SetConversationModelRequest }>(
    "/projects/:projectId/conversations/:conversationId/model",
    { schema: setConversationModelSchema },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      return changeConversationModel(project, conversation, request.body).catch((cause: unknown) => reply.code((cause as { statusCode?: number }).statusCode ?? 409).send({ error: cause instanceof Error ? cause.message : String(cause) }));
    },
  );
  app.put<{ Params: { projectId: string; conversationId: string }; Body: SetConversationReasoningRequest }>(
    "/projects/:projectId/conversations/:conversationId/reasoning",
    { schema: setConversationReasoningSchema },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      return changeConversationReasoning(project, conversation, request.body.level).catch((cause: unknown) => reply.code((cause as { statusCode?: number }).statusCode ?? 409).send({ error: cause instanceof Error ? cause.message : String(cause) }));
    },
  );
  app.put<{ Params: { projectId: string; conversationId: string }; Body: SetConversationFastModeRequest }>(
    "/projects/:projectId/conversations/:conversationId/fast-mode",
    { schema: setConversationFastModeSchema },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const conversation = await conversations.get(project, request.params.conversationId);
      if (!conversation) return reply.code(404).send({ error: "Conversation not found" });
      return changeConversationFastMode(project, conversation, request.body.enabled).catch((cause: unknown) => reply.code((cause as { statusCode?: number }).statusCode ?? 409).send({ error: cause instanceof Error ? cause.message : String(cause) }));
    },
  );
}
