import { delay, apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { t } from "@/renderer/i18n.js";
import { type WorkspaceRequestInit, workspaceVersion, assertWorkspaceVersion, observeWorkspaceVersion } from "@/renderer/features/workspace/workspace-version.js";
import { ServiceUnreachableError, responseError } from "@/renderer/api/core/errors.js";

export async function waitForRuntime(timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await request<{ status: "ok" }>("/health");
      return;
    } catch {
      await delay(200);
    }
  }
  throw new Error(t("api.runtimeUnreachable"));
}

export async function request<T>(path: string, init: WorkspaceRequestInit = {}): Promise<T> {
  const projectId = /^\/projects\/([^/?]+)/.exec(path)?.[1];
  const observedVersion = projectId ? workspaceVersion(projectId) : undefined;
  if (projectId && init.workspaceVersion !== undefined) assertWorkspaceVersion(projectId, init.workspaceVersion);
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...runtimeHeaders(),
      ...(projectId ? { "x-workspace-version": init.workspaceVersion ?? observedVersion! } : {}),
      ...init.headers,
    },
  }).catch((error: unknown) => {
    // 浏览器的"未接"表示服务没有回答；用人物语言说。
    if (error instanceof TypeError) throw new ServiceUnreachableError();
    throw error;
  });
  const version = response.headers.get("x-workspace-version");
  if (projectId && version && (!init.method || init.method === "GET") && workspaceVersion(projectId) === observedVersion) observeWorkspaceVersion(projectId, version);
  if (!response.ok) throw await responseError(response);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
