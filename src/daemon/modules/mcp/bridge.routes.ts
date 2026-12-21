import { EXTERNAL_MCP_PATH, EXTERNAL_MCP_ROOTS_HEADER } from "../../../shared/contracts/external-mcp.js";
import { AGENT_RUNTIME_BRIDGE_PATH } from "./bridge-path.js";
import type { AppServices } from "../../app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "agentRuntimes" | "externalMcp" | "firstHeader"
>;

export function registerMcpBridgeRoutes(app: FastifyInstance, services: Dependencies) {
  const { agentRuntimes, externalMcp, firstHeader } = services;

  app.post(AGENT_RUNTIME_BRIDGE_PATH, { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
    const answer = await agentRuntimes.handleBridgeRequest(request.headers.authorization, request.body);
    if (answer.body === undefined) return reply.code(answer.status).send();
    return reply.code(answer.status).type("application/json").send(answer.body);
  });
  // 可流的 HTTP 客户端可能打开事件流；此服务器没有可推的。
  app.get(AGENT_RUNTIME_BRIDGE_PATH, async (_request, reply) => reply.code(405).header("allow", "POST").send());
  app.delete(AGENT_RUNTIME_BRIDGE_PATH, async (_request, reply) => reply.code(405).header("allow", "POST").send());
  app.post(EXTERNAL_MCP_PATH, { bodyLimit: 8 * 1024 * 1024 }, async (request, reply) => {
    // 断开连接的客户端停止其快速工具；生成工作持续运行。
    const abort = new AbortController();
    reply.raw.once("close", () => { if (!reply.raw.writableFinished) abort.abort(); });
    const answer = await externalMcp.handle({
      authorization: request.headers.authorization,
      sessionId: firstHeader(request.headers["mcp-session-id"]),
      roots: firstHeader(request.headers[EXTERNAL_MCP_ROOTS_HEADER]),
      body: request.body,
      signal: abort.signal,
    });
    reply.code(answer.status).headers(answer.headers ?? {});
    return answer.body === undefined ? reply.send() : reply.type("application/json").send(answer.body);
  });
  // 没有什么被推向外部智能体，所以没有事件流可以打开。
  app.get(EXTERNAL_MCP_PATH, async (_request, reply) => reply.code(405).header("allow", "POST, DELETE").send());
  app.delete(EXTERNAL_MCP_PATH, async (request, reply) =>
    reply.code(await externalMcp.end(request.headers.authorization, firstHeader(request.headers["mcp-session-id"]))).send());
}
