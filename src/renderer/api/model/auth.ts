import type { ModelAuthMethod, ModelAuthEvent } from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";
import { streamModelAuthEvents } from "@/renderer/api/core/stream.js";

export async function startModelProviderLogin(providerId: string, method: ModelAuthMethod): Promise<string> {
  const result = await request<{ operationId: string }>(`/settings/models/providers/${encodeURIComponent(providerId)}/login`, {
    method: "POST",
    body: JSON.stringify({ method }),
  });
  return result.operationId;
}

export async function respondToModelAuth(operationId: string, promptId: string, value: string): Promise<void> {
  await request(`/settings/model-auth/${encodeURIComponent(operationId)}/respond`, {
    method: "POST",
    body: JSON.stringify({ promptId, value }),
  });
}

export async function cancelModelAuth(operationId: string): Promise<void> {
  await request(`/settings/model-auth/${encodeURIComponent(operationId)}`, { method: "DELETE" });
}

export function subscribeToModelAuth(
  operationId: string,
  handlers: { onEvent: (event: ModelAuthEvent) => void; onError: () => void },
): () => void {
  const controller = new AbortController();
  void streamModelAuthEvents(operationId, controller.signal, handlers);
  return () => controller.abort();
}
