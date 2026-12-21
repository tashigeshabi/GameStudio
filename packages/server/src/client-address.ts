import type { IncomingHttpHeaders, IncomingMessage, Server } from "node:http";

/**
 * 请求真正来自何处，用于每个地址的限制。在反向代理后面，每个连接都来自代理，因此服务必须从代理写的信头读取客户端；并且它绝不能相信来自其他人的这样的信头，或者客户端可以给它喜欢的任何地址命名。
 */
export interface ClientAddressOptions {
  /**
   * 将入侵者与连接地址覆盖起来，如在铁路上的 x- real- ip。仅在客户端无法到达服务时才设置。
   */
  clientIpHeader?: string;
  /**
   * 附加到 X- Forwarded- For的服务前的可信任代理数；客户端是他们中最外侧的地址。0 或未设置的无信任。
   */
  trustProxyHops?: number;
}

const FORWARDING_HEADERS = ["x-real-ip", "x-forwarded-for", "x-client-ip"];

export function checkClientAddressOptions(options: ClientAddressOptions): void {
  if (options.clientIpHeader !== undefined && !/^[a-z0-9-]{1,64}$/i.test(options.clientIpHeader))
    throw new Error("clientIpHeader must be a header name.");
  if (options.trustProxyHops !== undefined && (!Number.isInteger(options.trustProxyHops) || options.trustProxyHops < 0 || options.trustProxyHops > 5))
    throw new Error("trustProxyHops must be a whole number from 0 to 5.");
  if (options.clientIpHeader && options.trustProxyHops)
    throw new Error("Set clientIpHeader or trustProxyHops, not both.");
}

/** 客户端的地址，通过配置的信托；连接本身的地址。 */
export function clientAddress(
  headers: IncomingHttpHeaders,
  socketAddress: string | undefined,
  options: ClientAddressOptions,
): string {
  const read = (name: string) => {
    const value = headers[name.toLowerCase()];
    return (Array.isArray(value) ? value.join(",") : value)?.trim() || undefined;
  };
  if (options.clientIpHeader) {
    const value = read(options.clientIpHeader)?.split(",")[0]?.trim();
    if (value) return value.slice(0, 64);
  } else if (options.trustProxyHops) {
    const hops = read("x-forwarded-for")?.split(",").map((part) => part.trim()).filter(Boolean) ?? [];
    // 每个信任的代理附件附加它看到的地址；不信任的条目会出现在他们面前。
    const client = hops[hops.length - options.trustProxyHops];
    if (client) return client.slice(0, 64);
  }
  return socketAddress ?? "unknown";
}

/**
 * Colyseus 从转发头读取 WebSocket 客户端的地址，而不询问信任谁。在这样做之前，这会在每次更新到服务信任地址时重写，因此 context.ip 键上的限制不能被伪造头所回避。
 */
export function trustForwardingHeaders(server: Server, options: ClientAddressOptions): void {
  server.prependListener("upgrade", (request: IncomingMessage) => {
    const address = clientAddress(request.headers, request.socket.remoteAddress, options);
    for (const name of FORWARDING_HEADERS) delete request.headers[name];
    request.headers["x-real-ip"] = address;
  });
}
