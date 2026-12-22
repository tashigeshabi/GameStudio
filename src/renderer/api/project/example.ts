import type { ExampleSummary } from "@/shared/types/examples.js";
import { request } from "@/renderer/api/core/request.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";

export async function listExamples(): Promise<ExampleSummary[]> {
  return request("/examples");
}

export async function playExample(exampleId: string): Promise<{ url: string }> {
  return request(`/examples/${encodeURIComponent(exampleId)}/play`, { method: "POST" });
}

export async function getExampleCover(exampleId: string): Promise<Blob | undefined> {
  const response = await fetch(apiUrl(`/examples/${encodeURIComponent(exampleId)}/cover`), { headers: runtimeHeaders() });
  if (response.status === 404) return undefined;
  if (!response.ok) throw await responseError(response);
  return response.blob();
}
