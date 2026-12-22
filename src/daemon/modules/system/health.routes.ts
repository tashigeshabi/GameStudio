
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "notices"
>;

export function registerSystemHealthRoutes(app: FastifyInstance, services: Dependencies) {
  const { notices } = services;

  app.get("/health", async () => ({ status: "ok" }));
  app.get<{ Querystring: { after?: string } }>("/agent-notices", async (request) => notices.read(Number(request.query.after ?? 0) || 0));
}
