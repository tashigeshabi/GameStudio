import { OhMyGameError, type OhMyGameErrorCode } from "./errors.js";
import { isRecord } from "./multiplayer-protocol.js";

/**
 * 玩家是谁，作为游戏服务的无记名符号，当没有玩家时，例如签入前，提供商返回 undefined。
 */
export interface IdentityProvider {
  getToken(): Promise<string | undefined>;
}

export interface GuestIdentityOptions {
  serverUrl: string;
  /** 默认为 localStorage，因此一个浏览器在标签和访问之间会保留一个客人。 */
  storage?: Storage;
  /** @internal 当 serverUrl 的测试运输到达时，请求会到哪里去。 */
  endpoint?: string;
}

/**
 * 游戏服务发行的嘉宾：没有账号，在浏览器存储中保存到到期为止。 SDK 在部署允许嘉宾时会回到它。
 */
export class GuestIdentity implements IdentityProvider {
  private readonly storage?: Storage;
  private readonly key: string;
  private issuing?: Promise<string>;

  constructor(private readonly options: GuestIdentityOptions) {
    this.storage = options.storage ?? browserStorage();
    this.key = `ohmygame:multiplayer:guest:${options.serverUrl}`;
  }

  async getToken(): Promise<string> {
    try {
      const value: unknown = JSON.parse(this.storage?.getItem(this.key) ?? "null");
      if (
        isRecord(value) &&
        typeof value.token === "string" &&
        typeof value.expiresAt === "number" &&
        value.expiresAt > Date.now() + 60_000
      )
        return value.token;
    } catch {
      /* 请求新的客人身份。 */
    }
    // 客户端的早期请求正在等待这个请求时，开始加入。
    this.issuing ??= this.issue().finally(() => {
      this.issuing = undefined;
    });
    return this.issuing;
  }

  private async issue(): Promise<string> {
    // 寄旧的代币，甚至过期的代币，保留着同一位客人和他们的储蓄。
    const previous = this.saved();
    const response = await serviceRequest(this.options.endpoint ?? this.options.serverUrl, "/v1/guests", {
      method: "POST",
      ...(previous ? { headers: { Authorization: `Bearer ${previous}` } } : {}),
    });
    const value: unknown = await response.json();
    if (!isRecord(value) || typeof value.token !== "string" || typeof value.expiresAt !== "number")
      throw new OhMyGameError("invalid_response", "Invalid guest session.");
    try {
      this.storage?.setItem(this.key, JSON.stringify(value));
    } catch {
      /* 客人可以不存贮就玩。 */
    }
    return value.token;
  }

  /** @internal 这个浏览器保存的客座符，是否过期； undefined 在它从未作为客座演奏时。 */
  saved(): string | undefined {
    try {
      const value: unknown = JSON.parse(this.storage?.getItem(this.key) ?? "null");
      return isRecord(value) && typeof value.token === "string" ? value.token : undefined;
    } catch {
      return undefined;
    }
  }
  /** @internal 忘记嘉宾，一旦他们的数据属于一个账户：下一个嘉宾是新嘉宾。 */
  forget(): void {
    try {
      this.storage?.removeItem(this.key);
    } catch {
      /* 没有东西保存。 */
    }
  }
}

/** 代码服务可能带有错误发送；其他代码则成为 request_failed。 */
const SERVICE_CODES = new Set<OhMyGameErrorCode>(["quota_exceeded", "rate_limited", "conflict"]);

/**
 * @internal 向游戏服务请求时，其错误正文变成了 OhMyGameError。接受状态会作为回复回来，例如 404 保存不存在。
 */
export async function serviceRequest(serverUrl: string, path: string, options?: RequestInit, accept: readonly number[] = []): Promise<Response> {
  let response: Response;
  try {
    // 服务通过无记名代号，而不是饼干来认识玩家。没有证书的请求与房间客户的配对共享一个连接。
    response = await fetch(new URL(path, serverUrl), { credentials: "omit", ...options, signal: AbortSignal.timeout(10_000) });
  } catch (cause) {
    const timedOut = isRecord(cause) && cause.name === "TimeoutError";
    throw new OhMyGameError(
      timedOut ? "timeout" : "offline",
      timedOut ? "The game service did not answer in time." : "The game service could not be reached.",
      { cause },
    );
  }
  if (!response.ok && !accept.includes(response.status)) {
    const value: unknown = await response.json().catch(() => undefined);
    const code = isRecord(value) && SERVICE_CODES.has(value.code as OhMyGameErrorCode) ? (value.code as OhMyGameErrorCode) : "request_failed";
    throw new OhMyGameError(
      code,
      isRecord(value) && typeof value.error === "string"
        ? value.error.slice(0, 300)
        : `The game service request failed (${response.status}).`,
    );
  }
  return response;
}

/** @internal */
export function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
