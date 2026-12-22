import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { contentText, getCurrentSystemMessage, getCurrentTools, type TranscriptMessages } from "@earendil-works/pi-ai";
import { USER_INSTRUCTIONS_MAX_CHARACTERS, type ConversationInstructions } from "@/shared/agent/agent-instructions.js";

// 个人在每个项目中给智能体的指令，保存在app的数据目录中的 `agent-instructions.json` 中，一个这个版本不能读到的文件被保留到现在：指令停止执行并更改，直到它被固定或删除为止都被拒绝。

interface Stored {
  version: 1;
  text: string;
}

export class AgentInstructionsError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

export class AgentInstructionsStore {
  readonly #file: string | undefined;
  readonly #configFile: string | undefined;
  #limit: number = USER_INSTRUCTIONS_MAX_CHARACTERS;
  #text = "";
  #problem: string | undefined;
  #loading: Promise<void> | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  /** 没有数据目录，指令会持续到应用关闭。 */
  constructor(dataDirectory?: string) {
    this.#configFile = dataDirectory ? path.join(dataDirectory, "config", "agent.json") : undefined;
    this.#file = dataDirectory ? path.join(dataDirectory, "agent-instructions.json") : undefined;
  }

  /** 每次打开设置或保存时重新读取。无效文件沿用上次有效值，删除文件恢复默认值。 */
  async maxCharacters(): Promise<number> {
    if (!this.#configFile) return this.#limit;
    try {
      const config = JSON.parse((await readFile(this.#configFile, "utf8")).replace(/^\uFEFF/, ""));
      const limit = config?.instructions?.maxCharacters;
      if (Number.isSafeInteger(limit) && limit > 0) this.#limit = limit;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") this.#limit = USER_INSTRUCTIONS_MAX_CHARACTERS;
    }
    return this.#limit;
  }

  /** 指令，当没有文件或文件无法读取时为空。 */
  async get(): Promise<string> {
    await this.#load();
    return this.#problem ? "" : this.#text;
  }

  /** 所救之指示，何以不能用，当其不能用。 */
  async problem(): Promise<string | undefined> {
    await this.#load();
    return this.#problem;
  }

  /** 保存新指令；空白指令清除。 */
  set(text: string): Promise<string> {
    const run = this.#queue.then(async () => {
      await this.#load();
      if (this.#problem) throw new AgentInstructionsError(`${this.#problem} Fix or remove the file to change your instructions.`, 409);
      const next = text.replace(/\r\n?/g, "\n").trim();
      const limit = await this.maxCharacters();
      if (next.length > limit) throw new AgentInstructionsError(`Instructions can be at most ${limit} characters.`);
      if (this.#file) {
        await mkdir(path.dirname(this.#file), { recursive: true });
        const temporary = `${this.#file}.${process.pid}.tmp`;
        await writeFile(temporary, `${JSON.stringify({ version: 1, text: next } satisfies Stored, null, 2)}\n`);
        await rename(temporary, this.#file);
      }
      this.#text = next;
      return next;
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  #load(): Promise<void> {
    this.#loading ??= (async () => {
      if (!this.#file) return;
      let text: string;
      try {
        text = await readFile(this.#file, "utf8");
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code !== "ENOENT") this.#problem = `${this.#file} can't be read.`;
        return;
      }
      const stored = parseStored(text);
      if (stored) this.#text = stored.text;
      else this.#problem = `${this.#file} isn't a file this version of OhMyGame can read.`;
    })();
    return this.#loading;
  }
}

function parseStored(text: string): Stored | undefined {
  try {
    const value = JSON.parse(text) as unknown;
    if (typeof value !== "object" || value === null) return undefined;
    const { version, text: instructions } = value as Partial<Stored>;
    return version === 1 && typeof instructions === "string" ? { version, text: instructions } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * OhMyGame 的经纪人在一次谈话中最后一次被告知的是：系统及时并工具其记录稿重播，因为模型接收到这些记录稿。
 */
export function conversationInstructions(messages: TranscriptMessages): Extract<ConversationInstructions, { kind: "ohmygame" }> {
  const system = getCurrentSystemMessage(messages);
  if (!system) return { kind: "ohmygame", started: false, sections: [], tools: [] };
  const sections: Array<{ name: string; text: string }> = [];
  const base = contentText(system.content).trim();
  if (base) sections.push({ name: "base", text: base });
  for (const [name, text] of Object.entries(system.sections ?? {})) {
    if (text) sections.push({ name, text: unwrapSection(name, text) });
  }
  const tools = getCurrentTools(messages).map((tool) => ({ name: tool.name, description: tool.description }));
  return { kind: "ohmygame", started: true, sections, tools };
}

/** 以书写为主的一节，没有标注它为模型的标记。 */
function unwrapSection(name: string, text: string): string {
  const open = `<${name}>\n`;
  const close = `\n</${name}>`;
  return text.startsWith(open) && text.endsWith(close) ? text.slice(open.length, -close.length) : text;
}
