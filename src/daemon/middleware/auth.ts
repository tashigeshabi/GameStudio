import type { FastifyInstance } from "fastify";
import { matchesBearerToken } from "./access.js";
import { AGENT_RUNTIME_BRIDGE_PATH } from "@/daemon/modules/mcp/bridge-path.js";
import { EXTERNAL_MCP_PATH } from "@/shared/contracts/external-mcp.js";

export function registerAuth(app: FastifyInstance, options: { allowedOrigins?: string[]; accessToken?: string }) {
  const allowedOrigins = new Set(options.allowedOrigins ?? []);
  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (origin && allowedOrigins.has(origin)) {
      reply.header("access-control-allow-origin", origin);
      reply.header("access-control-allow-headers", "authorization, content-type, last-event-id, x-workspace-version, x-publish-access-token, x-plugin-panel");
      reply.header("access-control-expose-headers", "x-workspace-version");
      reply.header("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      reply.header("vary", "Origin");
    }
    if (request.method === "OPTIONS") return reply.code(204).send();
    if (!options.accessToken) return;
    // 编码智能体工具的呼叫中携带的是他们会话的自有代号，从不携带该应用；路由检查。
    if (request.url === AGENT_RUNTIME_BRIDGE_PATH) return;
    // 外部智能体携带在 endpoint.json 中发布的符号；路线检查。
    if (request.url === EXTERNAL_MCP_PATH) return;
    if (!matchesBearerToken(request.headers.authorization, options.accessToken)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
  });
}
