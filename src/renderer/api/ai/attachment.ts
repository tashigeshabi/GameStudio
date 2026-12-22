import type { PromptAttachment } from "@/shared/contracts/contracts.js";
import { apiUrl, projectRuntimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";

export async function uploadProjectAttachment(
  projectId: string,
  batchId: string,
  file: File,
  relativePath?: string,
): Promise<PromptAttachment> {
  const query = new URLSearchParams({ batchId, name: file.name });
  if (relativePath) query.set("relativePath", relativePath);
  const response = await fetch(apiUrl(`/projects/${encodeURIComponent(projectId)}/attachments?${query}`), {
    method: "POST",
    headers: { "content-type": "application/vnd.ohmygame.attachment", ...projectRuntimeHeaders(projectId) },
    body: file,
  });
  if (!response.ok) throw await responseError(response);
  return response.json() as Promise<PromptAttachment>;
}
