/**
 * 编码智能体的 CLI 与其适配器之间录音的对白，以及一个假 CLI 的回放。 `scripts/record-agent-transcript.ts` 根据安装的 CLI 记录；驱动测试重放，因此根据 CLI 的真发送量来检查一个适配器的更改。
 */
import type { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { PassThrough } from "node:stream";
import readline from "node:readline";

/** 笔录档案的第一行。 */
export interface TranscriptHeader {
  transcript: 1;
  runtime: string;
  /** CLI 的 `--version` 输出在录制时。 */
  version: string;
  scenario: string;
  model: string;
  permissionMode: string;
  readOnly: boolean;
  prompt: string;
  /** 轮次运行的地方；重放给适配器同样的目录。 */
  workspacePath: string;
  privateDirectory: string;
  /** 将旋转前的工作区按路径进行归档。 */
  files: Record<string, string>;
}

/**
 * CLI 的stdout( `cli` )的一行，适配器写给它的stdin( `adapter` )的一行，或 CLI 的退出。 `process` 计算了开始的 CLIs。
 */
export type TranscriptEntry =
  | { process: number; from: "cli" | "adapter"; line: unknown }
  | { process: number; from: "cli"; exit: number | null };

export interface Transcript {
  header: TranscriptHeader;
  entries: TranscriptEntry[];
}

export async function readTranscript(file: string): Promise<Transcript> {
  const [header, ...entries] = (await readFile(file, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  if (header?.transcript !== 1) throw new Error(`${file} is not a transcript`);
  return { header: header as TranscriptHeader, entries: entries as TranscriptEntry[] };
}

export function serializeTranscript(transcript: Transcript): string {
  return [transcript.header, ...transcript.entries].map((line) => JSON.stringify(line)).join("\n") + "\n";
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * 包装真正的产卵器，所以适配器和 CLI 之间的每条线都添加到 `entries` 中。 CLI 运行时照常。
 */
export function recordingSpawner(real: typeof spawn, entries: TranscriptEntry[]): typeof spawn {
  let count = 0;
  return ((file: string, args: readonly string[], options: object) => {
    const process = ++count;
    const child = real(file, args, options as never);
    if (child.stdout) readline.createInterface({ input: child.stdout }).on("line", (line) => entries.push({ process, from: "cli", line: parsed(line) }));
    const stdin = child.stdin;
    if (stdin) {
      let pending = "";
      const write = stdin.write.bind(stdin) as (...args: unknown[]) => boolean;
      stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
        pending += typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8");
        for (let end = pending.indexOf("\n"); end >= 0; end = pending.indexOf("\n")) {
          entries.push({ process, from: "adapter", line: parsed(pending.slice(0, end)) });
          pending = pending.slice(end + 1);
        }
        return write(chunk, ...rest);
      }) as typeof stdin.write;
    }
    child.on("close", (code: number | null) => entries.push({ process, from: "cli", exit: code }));
    return child;
  }) as typeof spawn;
}

/** 将每个私有值替换为站位值，最长的值，所以路径在父目录之前被替换。 */
export function scrub(text: string, replacements: ReadonlyArray<readonly [string, string]>): string {
  let result = text;
  for (const [value, replacement] of [...replacements].filter(([value]) => value.length > 0).sort(([a], [b]) => b.length - a.length))
    result = result.split(value).join(replacement);
  return result.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "user@example.com");
}

/**
 * 适配器写到的线条的识别方式：它的协议消息类型，没有在运行之间变化的值，如ID和路径。
 */
export function lineKind(line: unknown): string {
  if (!line || typeof line !== "object") return "text";
  const value = line as Record<string, any>;
  // JSON - RPC ( Codex )：按方法提出的请求或通知，以此类方式作出答复。
  if (typeof value.method === "string") return `method:${value.method}`;
  if ("result" in value || "error" in value) return "reply";
  // Claude 代码的溪-json。
  if (value.type === "control_request") return `control_request:${value.request?.subtype}`;
  if (value.type === "control_response") return `control_response:${value.response?.subtype}`;
  return `type:${value.type}`;
}

/** ID 适配器的请求中包含 CLI 的回复名称。 */
function requestId(line: unknown): string | number | undefined {
  if (!line || typeof line !== "object") return undefined;
  const value = line as Record<string, any>;
  if (value.type === "control_request" && typeof value.request_id === "string") return value.request_id;
  if (typeof value.method === "string" && (typeof value.id === "string" || typeof value.id === "number")) return value.id;
  return undefined;
}

/** 给出一个录音回复，即适配器实际发送的请求的ID。 */
function withRequestIds(line: unknown, ids: Map<string | number, string | number>): unknown {
  if (!line || typeof line !== "object") return line;
  const value = line as Record<string, any>;
  if (value.type === "control_response" && ids.has(value.response?.request_id))
    return { ...value, response: { ...value.response, request_id: ids.get(value.response.request_id) } };
  if (typeof value.method !== "string" && ("result" in value || "error" in value) && ids.has(value.id))
    return { ...value, id: ids.get(value.id) };
  return line;
}

export interface Replay {
  /** 适配器写道，记录稿没有预料到的；测试时没有预料到的。 */
  unexpected: string[];
  /** 适配器的线记录有，适配器从来没有写。 */
  missing(): string[];
}

/**
 * 播放一个记录片回作为 CLI。
 * 每个产卵过程都得到相同数量的过程线条。
 * CLI 的行是按适配器在录制时所写的下一行发送的，其余的则等待适配器写出这种行。
 * 适配器比记录的要早写行与下一条记录的行的同类匹配，它跳过的一条记录行则由 `missing` 报告。
 */
export function replaySpawner(transcript: Transcript, setSpawner: (spawner: typeof spawn | undefined) => void): Replay {
  const unexpected: string[] = [];
  const consumed = new Set<TranscriptEntry>();
  let count = 0;
  setSpawner(((_file: string, _args: readonly string[]) => {
    const process = ++count;
    const entries = transcript.entries.filter((entry) => entry.process === process);
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(child, { stdin, stdout, stderr, pid: undefined, exitCode: null, signalCode: null, killed: false, kill: () => true });
    const ids = new Map<string | number, string | number>();
    let position = 0;
    let sending = false;
    const exit = (code: number | null) => {
      if (child.exitCode !== null) return;
      child.exitCode = code ?? 0;
      stdout.end();
      child.emit("close", code, null);
    };
    // 将 CLI 的行发送到适配器尚未写入的下一个行，每条勾选线会像流一样。
    const send = () => {
      if (sending) return;
      sending = true;
      const step = () => {
        // 适配器不再写出的行，一旦写了之后的一行，即被通过； `missing` 命名它。
        const passed = entries.findLastIndex((entry) => entry.from === "adapter" && consumed.has(entry));
        while (position < entries.length && (consumed.has(entries[position]!) || (entries[position]!.from === "adapter" && position < passed))) position += 1;
        const entry = entries[position];
        if (!entry || entry.from === "adapter" || child.exitCode !== null) {
          sending = false;
          return;
        }
        position += 1;
        if ("exit" in entry) exit(entry.exit);
        else stdout.write(`${typeof entry.line === "string" ? entry.line : JSON.stringify(withRequestIds(entry.line, ids))}\n`);
        setImmediate(step);
      };
      setImmediate(step);
    };
    readline.createInterface({ input: stdin }).on("line", (text) => {
      const line = parsed(text);
      const kind = lineKind(line);
      const match = entries.find((entry, index) => index >= position - 1 && entry.from === "adapter" && !consumed.has(entry) && "line" in entry && lineKind(entry.line) === kind)
        ?? entries.find((entry) => entry.from === "adapter" && !consumed.has(entry) && "line" in entry && lineKind(entry.line) === kind);
      if (!match || !("line" in match)) {
        unexpected.push(`process ${process}: ${kind}`);
        return;
      }
      consumed.add(match);
      const recorded = requestId(match.line);
      const actual = requestId(line);
      if (recorded !== undefined && actual !== undefined) ids.set(recorded, actual);
      send();
    });
    stdin.on("finish", () => exit(0));
    send();
    return child;
  }) as never);
  return {
    unexpected,
    missing: () => transcript.entries.flatMap((entry) =>
      entry.from === "adapter" && !consumed.has(entry) && "line" in entry ? [`process ${entry.process}: ${lineKind(entry.line)}`] : []),
  };
}
