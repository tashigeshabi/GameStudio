import { type FastifyReply, type FastifyRequest } from "fastify";
import { AGENT_REASONING_LEVELS, type AgentReasoningLevel, type AssetCanvasTextGenerationRequest } from "../../../shared/contracts/contracts.js";
import { supportedReasoningLevels } from "../../../shared/agent/reasoning.js";
import { isAgentRuntimeId } from "../../../shared/agent/agent-runtimes.js";
import { generateCreativeText, generateDesignDocumentMarkdown, generateDesignTable, ModelAnswerError } from "../model/text-generation.js";
import { resolveCanvasTextReferences } from "./canvas-text-references.js";
import type { CanvasDocumentGenerationRequest, CanvasDocumentDetail } from "../../../shared/canvas/canvas-document.js";
import type { CanvasTableDetail, CanvasTableGenerationRequest } from "../../../shared/canvas/canvas-table.js";
import { CanvasError } from "./canvas-workspace.js";
import { NO_TEXT_MODEL } from "../../../shared/contracts/contracts.js";
import type { AppServices } from "../../app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "business" |
  "projects" | "canvasStore" | "providerEnabled" | "textModels" | "effectiveReasoningLevel" | "defaultReasoningLevel" | "piAgentDirectory"
>;

export function registerCanvasGenerationRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects, canvasStore, providerEnabled, textModels, effectiveReasoningLevel, defaultReasoningLevel, piAgentDirectory } = services;

  const textGenerationOptions = {
    schema: {
      body: {
        type: "object",
        additionalProperties: false,
        required: ["instruction"],
        properties: {
          instruction: { type: "string", minLength: 1, maxLength: 12_000 },
          referenceSource: {
            type: "object", additionalProperties: false, required: ["boardId", "nodeId"],
            properties: {
              boardId: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,100}$" },
              nodeId: { type: "string", minLength: 1, maxLength: 120 },
            },
          },
          reasoningLevel: { type: "string", enum: AGENT_REASONING_LEVELS },
          nativeReasoningLevel: { type: "string", minLength: 1, maxLength: 100 },
          model: {
            type: "object",
            additionalProperties: false,
            required: ["provider", "id"],
            properties: { provider: { type: "string", minLength: 1, maxLength: 100 }, id: { type: "string", minLength: 1, maxLength: 200 } },
          },
        },
      },
    },
    bodyLimit: 32_000,
  };
  const generateText = async (request: FastifyRequest<{ Params: { projectId: string; documentId?: string; tableId?: string }; Body: AssetCanvasTextGenerationRequest & { revision?: string } }>, reply: FastifyReply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    let document: CanvasDocumentDetail | undefined;
    let table: CanvasTableDetail | undefined;
    if (request.params.documentId) {
      try { document = await canvasStore.read(project.id, request.params.documentId); }
      catch (cause) { return reply.code(400).send({ error: cause instanceof Error ? cause.message : String(cause) }); }
      if (!document) return reply.code(404).send({ error: "Document not found" });
      if (document.revision !== request.body.revision) return reply.code(409).send({ error: "The document changed. Retry with the latest version." });
    }
    if (request.params.tableId) {
      try { table = await canvasStore.table(project.id, request.params.tableId); }
      catch (cause) { return reply.code(cause instanceof CanvasError ? cause.statusCode : 500).send({ error: cause instanceof Error ? cause.message : String(cause) }); }
      if (table.revision !== request.body.revision) return reply.code(409).send({ error: "The table changed. Retry with the latest version." });
    }
    if (request.body.model && !isAgentRuntimeId(request.body.model.provider) && !providerEnabled(request.body.model.provider))
      return reply.code(409).send({ error: "The selected provider is disabled. Enable it in Settings to continue." });
    const model = await textModels.choose(request.body.model, project.workspacePath);
    if (!model) return reply.code(409).send(request.body.model ? { error: "The selected language model is not available" } : { error: "No language model is set up. Connect a provider in Settings → Providers, or turn on a coding agent in Settings → Agents.", code: NO_TEXT_MODEL });
    const selected = model.ref;
    let effort: { reasoningLevel?: AgentReasoningLevel; nativeReasoningLevel?: string };
    if (model.kind === "pi") {
      if (request.body.nativeReasoningLevel !== undefined) return reply.code(400).send({ error: "Native reasoning is only available for coding agents" });
      if (request.body.reasoningLevel && !supportedReasoningLevels(model.model).includes(request.body.reasoningLevel)) {
        return reply.code(400).send({ error: "The selected language model does not support this reasoning level" });
      }
      effort = { reasoningLevel: effectiveReasoningLevel(model.model, request.body.reasoningLevel, defaultReasoningLevel(project.workspacePath, piAgentDirectory)) };
    } else {
      if (request.body.reasoningLevel !== undefined) return reply.code(400).send({ error: "Use nativeReasoningLevel for a coding agent's model" });
      const level = request.body.nativeReasoningLevel;
      if (level && !model.model.nativeReasoningLevels?.includes(level)) return reply.code(400).send({ error: "The selected language model does not support this reasoning level" });
      effort = level ? { nativeReasoningLevel: level } : {};
    }
    const finish = services.business.startGeneration(project.id, document ? "canvas:document" : table ? "canvas:table" : "canvas:text");
    let succeeded = false;
    try {
      const references = request.body.referenceSource ? await resolveCanvasTextReferences(project.workspacePath, request.body.referenceSource, request.params.documentId) : [];
      if (document) {
        const result = await generateDesignDocumentMarkdown(textModels, model, document.document, request.body.instruction, effort, references);
        succeeded = true;
        return { ...result, model: selected, revision: document.revision };
      }
      if (table) {
        const result = await generateDesignTable(textModels, model, table.table, request.body.instruction, effort);
        succeeded = true;
        return { ...result, model: selected, revision: table.revision };
      }
      const text = await generateCreativeText(textModels, model, request.body.instruction, effort, references);
      if (!text) return reply.code(502).send({ error: "The language model returned no text" });
      succeeded = true;
      return { text, model: selected };
    } catch (cause) {
      return reply.code(cause instanceof CanvasError ? cause.statusCode : 502).send({ error: cause instanceof Error ? cause.message : String(cause), ...(cause instanceof ModelAnswerError && cause.code ? { errorCode: cause.code } : {}) });
    } finally {
      finish(succeeded ? "succeeded" : "failed");
    }
  };
  app.post<{ Params: { projectId: string }; Body: AssetCanvasTextGenerationRequest }>(
    "/projects/:projectId/canvas/text/generate", textGenerationOptions,
    generateText,
  );
  const resourceGenerationOptions = { ...textGenerationOptions, schema: { body: { ...textGenerationOptions.schema.body, required: ["instruction", "revision"], properties: { ...textGenerationOptions.schema.body.properties, revision: { type: "string", minLength: 1, maxLength: 100 } } } } };
  app.post<{ Params: { projectId: string; documentId: string }; Body: CanvasDocumentGenerationRequest }>(
    "/projects/:projectId/canvas/documents/:documentId/generate",
    resourceGenerationOptions,
    generateText,
  );
  app.post<{ Params: { projectId: string; tableId: string }; Body: CanvasTableGenerationRequest }>(
    "/projects/:projectId/canvas/tables/:tableId/generate", resourceGenerationOptions, generateText,
  );
}
