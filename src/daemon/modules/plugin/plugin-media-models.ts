import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { PLUGIN_MEDIA_KINDS, pluginMediaModelProblem, type PluginMediaKind, type PluginMediaModels } from "../../../shared/plugins/plugin-manifest.js";

// 个人在设置（docs/media-provider-plugins.md） 中打开或关闭的每个插件提供者的哪些媒体模型。一个列出的适配器一旦打开，就会保持完整，所以它可以继续使用，而不再列出供应商的模型；除非关闭，否则会有一个模型开始运行。

export interface PluginMediaModelChoice<K extends PluginMediaKind = PluginMediaKind> {
  /** 模拟已打开的适配器。 */
  added: Array<PluginMediaModels[K]>;
  /** 被关掉的模型的IDs。 */
  hidden: string[];
  /** 手动3D定义和预设的覆盖，独立于发现和可见度。 */
  definitions?: Array<{ custom: boolean; model: PluginMediaModels["3d"] }>;
}

interface Stored {
  [key: string]: unknown;
  version: 2;
  providers: Record<string, Partial<Record<PluginMediaKind, PluginMediaModelChoice>>>;
}

export class PluginMediaModelChoiceError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

const EMPTY = (): Stored => ({ version: 2, providers: {} });

export class PluginMediaModelChoices {
  readonly #file: string | undefined;
  #state: Stored = EMPTY();
  #loading: Promise<void> | undefined;
  /** 为什么文件不能被读取：然后它就永远没有被写完。 */
  #unreadable: string | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  /** 没有数据目录，选择会持续到应用关闭。 */
  constructor(dataDirectory?: string) {
    this.#file = dataDirectory ? path.join(dataDirectory, "plugin-media-models.json") : undefined;
  }

  async get<K extends PluginMediaKind>(providerId: string, kind: K): Promise<PluginMediaModelChoice<K>> {
    await this.#load();
    if (this.#unreadable) throw new PluginMediaModelChoiceError(this.#unreadable, 409);
    const choice = this.#state.providers[providerId]?.[kind];
    return structuredClone({ added: (choice?.added ?? []) as Array<PluginMediaModels[K]>, hidden: choice?.hidden ?? [], ...(kind === "3d" && choice?.definitions ? { definitions: choice.definitions } : {}) });
  }

  /** 改变一个提供者的选择一种，一次改变。 */
  update<K extends PluginMediaKind>(providerId: string, kind: K, change: (choice: PluginMediaModelChoice<K>) => PluginMediaModelChoice<K> | Promise<PluginMediaModelChoice<K>>): Promise<void> {
    const run = this.#queue.then(async () => {
      await this.#load();
      if (this.#unreadable) throw new PluginMediaModelChoiceError(`${this.#unreadable} Fix or remove the file to change which models are on.`, 409);
      const next = await change(await this.get(providerId, kind));
      if (kind !== "3d" && next.definitions !== undefined) throw new PluginMediaModelChoiceError("Only 3D model definitions can be edited");
      const previous = this.#state.providers[providerId];
      const providers = { ...this.#state.providers, [providerId]: { ...previous, [kind]: { ...previous?.[kind], added: next.added, hidden: next.hidden, ...(next.definitions ? { definitions: next.definitions } : {}) } } };
      const text = JSON.stringify({ ...this.#state, providers }, null, 2);
      const parsed = parseStored(text);
      if (!parsed) throw new PluginMediaModelChoiceError("The updated model choices are invalid.");
      await this.#write(text);
      this.#state = parsed.state;
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  async #write(text: string): Promise<void> {
    if (!this.#file) return;
    await mkdir(path.dirname(this.#file), { recursive: true });
    const temporary = `${this.#file}.${process.pid}.tmp`;
    await writeFile(temporary, `${text}\n`);
    await rename(temporary, this.#file);
  }

  #load(): Promise<void> {
    this.#loading ??= (async () => {
      if (!this.#file) return;
      let text: string;
      try {
        text = await readFile(this.#file, "utf8");
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
        this.#unreadable = `${this.#file} can't be read.`;
        return;
      }
      const parsed = parseStored(text);
      if (parsed) {
        if (parsed.migrated) await this.#write(JSON.stringify(parsed.state, null, 2));
        this.#state = parsed.state;
      } else this.#unreadable = `${this.#file} isn't a file this version of OhMyGame can read.`;
    })();
    return this.#loading;
  }
}

/** 保留扩展逐字记录；如果无法读取已知的选择，则拒绝整个商店。 */
function parseStored(text: string): { state: Stored; migrated: boolean } | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || (value.version !== 1 && value.version !== 2) || !isRecord(value.providers)) return undefined;
  for (const kinds of Object.values(value.providers)) {
    if (!isRecord(kinds)) return undefined;
    for (const kind of PLUGIN_MEDIA_KINDS) {
      const choice = kinds[kind];
      if (choice === undefined) continue;
      if (!isRecord(choice) || !Array.isArray(choice.added) || !Array.isArray(choice.hidden) || !choice.hidden.every((id) => typeof id === "string")) return undefined;
      if (!choice.added.every((model) => pluginMediaModelProblem(kind, model) === undefined)) return undefined;
      if (kind === "3d" && choice.definitions !== undefined) {
        // 版本 1 并不拥有此键：永远不要重新解释或覆盖扩展名。
        if (value.version === 1 || !Array.isArray(choice.definitions) || choice.definitions.length > 2000) return undefined;
        const ids = new Set<string>();
        for (const definition of choice.definitions) {
          if (!isRecord(definition) || Object.keys(definition).some(key => key !== "custom" && key !== "model") || typeof definition.custom !== "boolean" || pluginMediaModelProblem("3d", definition.model) !== undefined) return undefined;
          const id = (definition.model as PluginMediaModels["3d"]).id;
          if (ids.has(id)) return undefined;
          ids.add(id);
        }
      }
    }
  }
  // compat：自β.5.7起，从β.7和2026-12-14中删除。V1在手动模型定义之前就已经设定了，形状是添加剂；在标记新拥有的定义键的同时保留每个扩展。
  return { state: { ...value, version: 2 } as unknown as Stored, migrated: value.version === 1 };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
