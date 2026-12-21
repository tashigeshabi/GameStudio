// 页面中可以显示一个素材源的输出结果的细节，例如3D查看器：只有从源插件要求连接的站点中才能显示。

/**
 * 插件的站点结果可能显示来自：它要求连接的主机，在标准的 https 端口上。个人在允许时看到它们。
 */
export function libraryEmbedHosts(network: readonly string[] | undefined): string[] {
  return [...new Set((network ?? []).flatMap((entry) => {
    const [host, port] = entry.split(":");
    return host && (port === undefined || port === "443") ? [host] : [];
  }))];
}

/**
 * 将结果的页面嵌入，当它是https的页面，没有证书，则嵌入到源主机之一；其他的都留了出来，结果仍然显示。
 */
export function embedOf(value: string, hosts: readonly string[]): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || !hosts.includes(url.hostname)) return undefined;
  return url.href;
}

/** https页面的源头是嵌入的，或没有其他任何内容。 */
export function embedOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 窗口的帧是否从 `from` 到 `to`。显示 `embedded` 起源之一的帧会留在其中，所以该页面不能成为应用内的另一个站点，其他帧会留给自己的规则。
 */
export function embedNavigationAllowed(from: string, to: string, embedded: ReadonlySet<string>): boolean {
  let origin: string;
  try {
    origin = new URL(from).origin;
  } catch {
    return true;
  }
  if (!embedded.has(origin)) return true;
  try {
    return new URL(to).origin === origin;
  } catch {
    return false;
  }
}
