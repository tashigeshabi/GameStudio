import { parsePluginJson } from "../../../shared/plugins/plugin-json.js";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { SettingsWrites } from "../../storage/settings-writes.js";
import type { PluginConfigurationValues } from "../../../shared/contracts/extension-host-protocol.js";
import { configReferences, fillConfigReferences, mcpUrlIssue } from "../../../shared/plugins/plugin-manifest.js";
import type { PluginIndexEntry } from "./plugin-index.js";

// 人物对插件的 `configuration` 字段的值，每个插件一个文件，只有人物才能读（它拥有秘密）。
// 值是应用全局的，比如引擎的路径或账户密钥。
// 制作者永远得不到一个秘密，仅一个是否设定；本地代码只有在其显示的 `capabilities.secrets` 时才会获得秘密。
// 每个值都保留它所设置的字段类型：一个用另一个类型来宣告字段的版本看不到它，所以一个秘密永远不会变成纯文本。

/** 更长的值被拒绝；路径或键永远不会有那么长。 */
const VALUE_MAX_CHARS = 4096;

type Field = NonNullable<PluginIndexEntry["manifest"]["configuration"]>[string];

/** 设置页面显示一个字段的什么。 */
export type PluginConfigurationView = Record<
  string,
  | { type: Exclude<Field["type"], "secret">; value: string | boolean | null }
  | { type: "secret"; configured: boolean }
>;

export class PluginConfigurationError extends Error {
  readonly statusCode = 400;
}

interface StoredValue {
  type: Field["type"];
  value: string | boolean;
}

type Stored = Record<string, Record<string, StoredValue>>;

const FIELD_TYPES = new Set(["text", "secret", "path", "boolean", "select", "json"]);

export class PluginValues {
  #values: Stored = {};
  /** 文件以这个版本无法读取的形式持有值，例如较新的版本，所以写作会失去它们。 */
  #unreadable = false;
  #metadata: Record<string, unknown> = {};

  constructor(private readonly file: string, private readonly writes = new SettingsWrites()) {}

  /** 加载是否找到更新会丢失的数据。 */
  get readOnly(): boolean { return this.#unreadable; }

  /** 没有安装的运算表的 Approft 自主迁移检查。绝不将它发送到插件或渲染器。 */
  storedSecret(id: string, name: string): { occupied: boolean; value?: string } {
    const fields = this.#values[id] ?? {};
    const stored = fields[name];
    return {
      occupied: Object.hasOwn(fields, name),
      value: stored?.type === "secret" && typeof stored.value === "string" ? stored.value : undefined,
    };
  }

  load(): Promise<void> {
    return this.writes.run(this, () => this.#load());
  }

  async #load(): Promise<void> {
    this.#unreadable = true;
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.#values = {};
      this.#metadata = {};
      this.#unreadable = false;
      return;
    }
    const value: unknown = JSON.parse(text);
    if (!record(value) || value.version !== 1 || !record(value.plugins)) return;
    const plugins: Stored = Object.create(null);
    let unreadable = false;
    for (const [id, fields] of Object.entries(value.plugins)) {
      if (!record(fields)) { unreadable = true; continue; }
      const entries: Record<string, StoredValue> = Object.create(null);
      for (const [name, stored] of Object.entries(fields)) {
        if (!record(stored) || !FIELD_TYPES.has(String(stored.type)) ||
          (stored.type === "boolean" ? typeof stored.value !== "boolean" : typeof stored.value !== "string")) {
          unreadable = true;
          continue;
        }
        // 保留扩展元数据，包括此应用不解释的字段。
        entries[name] = stored as unknown as StoredValue;
      }
      plugins[id] = entries;
    }
    this.#values = plugins;
    const { plugins: _plugins, ...metadata } = value;
    this.#metadata = metadata;
    this.#unreadable = unreadable;
  }

  /** 插件的本地代码的呼叫，默认值。 */
  forNative(entry: PluginIndexEntry): PluginConfigurationValues {
    const secrets = entry.manifest.capabilities?.secrets === true;
    const values: PluginConfigurationValues = {};
    for (const [name, field] of Object.entries(entry.manifest.configuration ?? {})) {
      if (field.type === "secret" && !secrets) continue;
      const value = this.#value(entry, name, field) ?? field.default;
      if (value !== undefined) values[name] = value;
    }
    return values;
  }

  /** 存储值，只有在设定为此类型字段时，才仍然适合。 */
  #value(entry: PluginIndexEntry, name: string, field: Field) {
    const stored = this.#values[entry.id]?.[name];
    return stored && stored.type === field.type && !invalid(field, stored.value)
      ? stored.value
      : undefined;
  }

  /**
   * 一个秘密字段的值，用于应用的自身使用，如插件添加的模型提供者的密钥，插件的代码从来就没有这样得到过。
   */
  secret(entry: PluginIndexEntry, name: string): string | undefined {
    const field = entry.manifest.configuration?.[name];
    const value = field?.type === "secret" ? this.#value(entry, name, field) : undefined;
    return typeof value === "string" && value ? value : undefined;
  }

  /** 是否设定了字段，而不是回到默认状态。 */
  isSet(entry: PluginIndexEntry, name: string): boolean {
    const field = entry.manifest.configuration?.[name];
    return field !== undefined && this.#value(entry, name, field) !== undefined;
  }

  /** 插件的设置页面显示什么；秘密只表示是否设定了。 */
  view(entry: PluginIndexEntry): PluginConfigurationView {
    return Object.fromEntries(
      Object.entries(entry.manifest.configuration ?? {}).map(([name, field]) => [
        name,
        field.type === "secret"
          ? { type: "secret" as const, configured: this.#value(entry, name, field) !== undefined }
          : { type: field.type, value: this.#value(entry, name, field) ?? field.default ?? null },
      ]),
    );
  }

  /**
   * 设置一些字段； `null` 将一个值清除回默认值。每个值首先会与其字段相对应，因此一个差值不会改变任何结果。
   */
  update(
    entry: PluginIndexEntry,
    changes: Record<string, string | boolean | null>,
    expected?: PluginConfigurationValues,
  ): Promise<void> {
    const fields = entry.manifest.configuration ?? {};
    for (const [name, value] of Object.entries(changes)) {
      const field = fields[name];
      if (!field) throw new PluginConfigurationError(`${entry.id} has no setting ${name}`);
      if (value === null) continue;
      const problem = invalid(field, value);
      if (problem) throw new PluginConfigurationError(`${name} ${problem}`);
    }
    return this.#write((values) => {
      // HTTP MCP 服务器的 URL，一旦这些值填充，仍然必须允许。
      const configured: Record<string, unknown> = { ...this.forNative(entry) };
      for (const [name, value] of Object.entries(changes)) configured[name] = value === null ? fields[name]!.default : typeof value === "string" ? value.trim() : value;
      for (const server of entry.manifest.contributes?.mcpServers ?? []) {
        if (!("url" in server)) continue;
        const names = configReferences(server.url);
        if (!names.some((name) => name in changes) || names.some((name) => configured[name] === undefined)) continue;
        const url = fillConfigReferences(server.url, configured);
        const problem = mcpUrlIssue(url, entry.manifest.capabilities?.network);
        if (problem) throw new PluginConfigurationError(`${url} ${problem}`);
      }
      if (expected) {
        const actual = this.forNative(entry);
        const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
        if ([...keys].some((key) => actual[key] !== expected[key])) throw new PluginConfigurationError("Plugin settings changed; start the connection again");
      }
      const next = { ...values[entry.id] };
      for (const [name, value] of Object.entries(changes))
        if (value === null) delete next[name];
        else
          next[name] = {
            ...next[name],
            type: fields[name]!.type,
            value: typeof value === "string" ? value.trim() : value,
          };
      return { ...values, [entry.id]: next };
    });
  }

  /** 一个插件保存了秘密，所以它日志显示的内容将它们排除在外。 */
  secrets(id: string): string[] {
    return Object.values(this.#values[id] ?? {}).flatMap((stored) => stored.type === "secret" && typeof stored.value === "string" ? [stored.value] : []);
  }

  /** 插件保存了多少个值，用于取消其删除的选项。 */
  count(id: string): number {
    return Object.keys(this.#values[id] ?? {}).length;
  }

  /** 删除插件的值，如其上一个版本未安装时。 */
  forget(id: string): Promise<void> {
    return this.#write((values) => {
      const { [id]: _removed, ...rest } = values;
      return rest;
    }, true);
  }

  #write(change: (values: Stored) => Stored, skipUnreadable = false): Promise<void> {
    return this.writes.run(this, async () => {
      // 取消安装保存未知数据；在任何队列加载后决定。
      if (this.#unreadable && skipUnreadable) return;
      if (this.#unreadable) throw new PluginConfigurationError("Plugin settings are unreadable (saved by a newer OhMyGame or damaged); fix or update the file before changing settings");
      const values = change(this.#values);
      await mkdir(path.dirname(this.file), { recursive: true });
      const temporary = `${this.file}.${process.pid}.tmp`;
      await writeFile(
        temporary,
        `${JSON.stringify({ ...this.#metadata, version: 1, plugins: values }, null, 2)}\n`,
        { encoding: "utf8", mode: 0o600 },
      );
      await rename(temporary, this.file);
      // 仅发布于磁盘上一次。
      this.#values = values;
    });
  }
}

function invalid(field: Field, value: string | boolean): string | undefined {
  if (field.type === "boolean")
    return typeof value === "boolean" ? undefined : "must be true or false";
  if (typeof value !== "string") return "must be text";
  if (field.type === "json") {
    try { parsePluginJson(value); return undefined; }
    catch (cause) { return (cause as Error).message; }
  }
  if (value.length > VALUE_MAX_CHARS) return `is longer than ${VALUE_MAX_CHARS} characters`;
  if (/[\u0000-\u001f]/.test(value)) return "has control characters";
  if (field.type === "select" && !field.options?.includes(value))
    return `must be one of ${field.options?.join(", ")}`;
  if (field.type === "path" && value.trim() && !path.isAbsolute(value.trim()))
    return "must be an absolute path";
  return undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
