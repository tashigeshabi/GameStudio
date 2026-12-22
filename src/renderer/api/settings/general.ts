import type { OnboardingState, UpdateOnboardingRequest } from "@/shared/types/onboarding.js";
import { request } from "@/renderer/api/core/request.js";
import type { NetworkSettingsState, NetworkSettings, NetworkConnectionTest } from "@/shared/types/network-settings.js";
import type { WebSearchSettings, UpdateWebSearchSettings } from "@/shared/types/web-search.js";
import type { UsageStats } from "@/shared/contracts/usage-stats.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";
import { diagnosticsFileName } from "@/shared/utils/diagnostics.js";

export function getOnboardingState(): Promise<OnboardingState> {
  return request("/settings/onboarding");
}

export function updateOnboardingState(state: UpdateOnboardingRequest): Promise<OnboardingState> {
  return request("/settings/onboarding", { method: "PUT", body: JSON.stringify(state) });
}

export function getNetworkSettings(): Promise<NetworkSettingsState> {
  return request("/settings/network");
}

export function updateNetworkSettings(settings: NetworkSettings): Promise<NetworkSettingsState> {
  return request("/settings/network", { method: "PUT", body: JSON.stringify(settings) });
}

export function detectNetworkProxy(): Promise<NetworkSettingsState> {
  return request("/settings/network/detect", { method: "POST" });
}

export function testNetworkConnection(settings: NetworkSettings): Promise<NetworkConnectionTest> {
  return request("/settings/network/test", { method: "POST", body: JSON.stringify(settings) });
}

export async function getWebSearchSettings(): Promise<WebSearchSettings> {
  return request("/settings/web-search");
}

export async function updateWebSearchSettings(input: UpdateWebSearchSettings): Promise<WebSearchSettings> {
  return request("/settings/web-search", { method: "PUT", body: JSON.stringify(input) });
}

/**
 * 用于错误报告，编辑过的桌面日志和系统信息的 ZIP。当背景服务无法构建时，桌面应用会创建一个带有日志和服务器状态的桌面日志。
 */
/** 按日，项目和模型，将 OhMyGame 的智能体设备用于跨项目。 */
export async function getUsageStats(): Promise<UsageStats> {
  return request("/usage");
}

export async function exportDiagnostics(): Promise<{ blob: Blob; fileName: string }> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(apiUrl("/diagnostics/export"), { method: "POST", headers: runtimeHeaders(), signal: controller.signal });
    if (!response.ok) throw await responseError(response);
    const fileName = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1];
    return { blob: await response.blob(), fileName: fileName ?? diagnosticsFileName(new Date()) };
  } catch (cause) {
    const desktopExport = window.ohMyGameDesktop?.exportDiagnostics;
    if (!desktopExport) throw cause;
    const bytes = await desktopExport();
    return { blob: new Blob([bytes], { type: "application/zip" }), fileName: diagnosticsFileName(new Date()) };
  } finally {
    window.clearTimeout(timeout);
  }
}

export function getQuestionSettings(): Promise<{ delaySeconds: number; problem?: string }> {
  return request("/settings/questions");
}

export function setQuestionSettings(delaySeconds: number): Promise<{ delaySeconds: number }> {
  return request("/settings/questions", { method: "PUT", body: JSON.stringify({ delaySeconds }) });
}
