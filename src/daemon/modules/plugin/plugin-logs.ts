import type { PluginLogEntry } from "../../../shared/plugins/plugins.js";

// 每个插件都做错了什么，以及自应用启动以来它所打印的本地代码：仅保存在内存中，所以重新开始它，就像它做了隔离一样。每个插件都保留着它最后的 `PLUGIN_LOG_MAX_ENTRIES` 条目。

export const PLUGIN_LOG_MAX_ENTRIES = 500;
/** 更长的行被切到这么多字符。 */
export const PLUGIN_LOG_MAX_CHARS = 2_000;

export class PluginLogs {
  readonly #entries = new Map<string, PluginLogEntry[]>();
  /** 每个插件都添加了多少项，所以一个读者会发现那些虽然更老的被丢弃了，但过了一点后就会发现。 */
  readonly #added = new Map<string, number>();

  /** `secrets` 给出了插件现在保存的秘密。 */
  constructor(private readonly secrets: (plugin: string) => readonly string[] = () => []) {}

  add(plugin: string, entry: Omit<PluginLogEntry, "at">): void {
    // 其保存的修饰，切开前，所以一个秘密后来改变，或者切成一半，永远不显示。
    const redacted = redactCredentials(entry.text, this.secrets(plugin));
    const text = redacted.length > PLUGIN_LOG_MAX_CHARS ? `${redacted.slice(0, PLUGIN_LOG_MAX_CHARS - 1)}…` : redacted;
    const entries = this.#entries.get(plugin) ?? [];
    entries.push({ at: new Date().toISOString(), level: entry.level, source: entry.source, text });
    entries.splice(0, Math.max(0, entries.length - PLUGIN_LOG_MAX_ENTRIES));
    this.#entries.set(plugin, entries);
    this.#added.set(plugin, this.added(plugin) + 1);
  }

  /** 自上次被遗忘以来，插件增加了多少项，用于 `since`。 */
  added(plugin: string): number {
    return this.#added.get(plugin) ?? 0;
  }

  /** `added` 之后添加的条目数为 `count`，数量为保留的数量。 */
  since(plugin: string, count: number): PluginLogEntry[] {
    const fresh = this.added(plugin) - count;
    return fresh > 0 ? this.read(plugin).slice(-fresh) : [];
  }

  /** 插件的条目，最早是，现在又用它的秘密重新编辑，以防一行被保存后保存。 */
  read(plugin: string): PluginLogEntry[] {
    const secrets = this.secrets(plugin);
    return (this.#entries.get(plugin) ?? []).map((entry) => ({ ...entry, text: redactCredentials(entry.text, secrets) }));
  }

  forget(plugin: string): void {
    this.#entries.delete(plugin);
    this.#added.delete(plugin);
  }
}

const REDACTED = "[redacted]";

/**
 * 取出插件保存的秘密，无论它们在哪里出现，以及什么看起来像证书：无记名符号， `token=…`， URL 的密码，以及常见的密钥格式。它不能知道每一种格式，所以它是一个安全网，而不是一个承诺。
 */
export function redactCredentials(text: string, secrets: readonly string[] = []): string {
  const result = withoutSecrets(text, secrets.filter((value) => value.length >= 4));
  return result
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`)
    .replace(/\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|authorization)["']?\s*[:=]\s*["']?)[^\s"'&,;]+/gi, `$1${REDACTED}`)
    .replace(/(\/\/[^/\s:@]+:)[^@\s/]+@/g, `$1${REDACTED}@`)
    .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g, REDACTED)
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, REDACTED)
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, REDACTED)
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED)
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, REDACTED);
}

/**
 * 每个保存下来的秘密节目，无论是整个还是，扩展主机剪切一条线条，作为它的开始，它们都出现在文本中，当它来并合并时，所以相互重叠或包含的机密会一起发生。
 */
function withoutSecrets(text: string, secrets: readonly string[]): string {
  const ranges: Array<[number, number]> = [];
  for (const secret of secrets)
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) ranges.push([at, at + secret.length]);
  if (text.endsWith("…")) {
    const end = text.length - 1;
    const body = text.slice(0, end);
    for (const secret of secrets)
      for (let length = secret.length - 1; length > 0; length -= 1)
        if (body.endsWith(secret.slice(0, length))) {
          ranges.push([end - length, end]);
          break;
        }
  }
  if (!ranges.length) return text;
  ranges.sort((a, b) => a[0] - b[0]);
  let result = "";
  let from = 0;
  for (let index = 0; index < ranges.length; ) {
    const start = ranges[index]![0];
    let stop = ranges[index]![1];
    for (index += 1; index < ranges.length && ranges[index]![0] <= stop; index += 1) stop = Math.max(stop, ranges[index]![1]);
    result += `${text.slice(from, start)}${REDACTED}`;
    from = stop;
  }
  return result + text.slice(from);
}
