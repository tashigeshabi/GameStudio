/**
 * 为什么请求失败。 `fetch` 只说"牵引失败"；有用的部分，如 ECONNRESET 或连接超时，则坐落在它的事业上。
 */
export function networkErrorDetail(cause: unknown): string {
  const inner = cause instanceof Error && cause.cause instanceof Error ? cause.cause : cause;
  if (!(inner instanceof Error)) return String(inner);
  const code = (inner as { code?: unknown }).code;
  return typeof code === "string" && !inner.message.includes(code) ? `${code}: ${inner.message}` : inner.message;
}

/** 错误的讯息，其原因为 `fetch` 失败。 */
export function errorMessageWithCause(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.message === "fetch failed" && error.cause instanceof Error ? `fetch failed (${networkErrorDetail(error)})` : error.message;
}
