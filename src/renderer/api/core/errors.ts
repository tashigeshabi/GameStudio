import { t } from "@/renderer/i18n.js";
import { NO_TEXT_MODEL } from "@/shared/contracts/contracts.js";
import { modelFailureText } from "@/renderer/features/agent/agent-error-presentation.js";
import { mediaMigrationError } from "@/renderer/features/asset/media-migration-errors.js";

/** Electron 的前缀是主进程与频道的错误；理由随之而来。 */
export function ipcError(cause: unknown): Error {
  const message = cause instanceof Error ? cause.message : String(cause);
  return new Error(message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ""));
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    /** 请求中的工作区路径被拒绝。 */
    readonly conflicts?: string[],
    /** 这些道路是不能退缩的，不管请求中说些什么。 */
    readonly blocked?: boolean,
    /** 插件面板 `publisher/name:panel`，可以解决拒绝问题。 */
    readonly panel?: string,
  ) {
    super(message);
  }
}

/**
 * 请求没有得到任何答复。不是 ApiError：服务可能仍然在采取行动，所以从丢失的请求中得知拒绝的呼叫者仍然可以。
 */
export class ServiceUnreachableError extends Error {
  constructor() {
    super(t("api.serviceUnavailable"));
  }
}

export async function responseError(response: Response): Promise<ApiError> {
  return bodyError(response.status, await response.json().catch(() => ({})));
}

/** 服务响应从状态和解析体中的错误。 */
export function bodyError(status: number, parsed: unknown): ApiError {
  const body = (parsed && typeof parsed === "object" ? parsed : {}) as { error?: string; message?: string; code?: string; errorCode?: unknown; conflicts?: unknown; blocked?: unknown; panel?: unknown };
  const conflicts = Array.isArray(body.conflicts) && body.conflicts.every((path) => typeof path === "string") ? body.conflicts as string[] : undefined;
  const message = body.code === NO_TEXT_MODEL ? t("api.noTextModel") : modelFailureText(body.errorCode) ?? mediaMigrationError(body.message ?? body.error ?? t("api.requestFailed", { status }));
  return new ApiError(message, status, body.code, conflicts, body.blocked === true || undefined, typeof body.panel === "string" ? body.panel : undefined);
}
