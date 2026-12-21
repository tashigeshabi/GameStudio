/**
 * 记录一个安装的，签名编码智能体 CLI 及其适配器之间的一个轮次，用于 test/agent-transcript-replay.test.ts. 的重播测试
 * 节点 --import tsx scripts/record-agent-transcript.ts claude-code-cli 编辑 [型号]
 * 在 / tmp/ohmygame-transcript 中运行，它首先会空出，并且可能使用账户的配额。适配器不读的人物自己设置的字段被忽略，并替换主目录、 用户名、 主机名和电子邮件地址；在全部执行之前读取记录稿。
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ClaudeCodeDriver } from "../src/daemon/agent-runtimes/claude-code.js";
import { CodexDriver } from "../src/daemon/agent-runtimes/codex.js";
import type { DriverContext } from "../src/daemon/agent-runtimes/driver-context.js";
import type { NativeDriver, NativeTurnSink } from "../src/daemon/agent-runtimes/native-session.js";
import { setAgentProcessSpawner, stopAgentProcesses } from "../src/daemon/agent-runtimes/process.js";
import { ToolBridge } from "../src/daemon/agent-runtimes/tool-bridge.js";
import { FULL_ACCESS_PERMISSION_MODES } from "../src/shared/agent/agent-runtimes.js";
import { recordingSpawner, scrub, serializeTranscript, type TranscriptEntry } from "../test/agent-transcripts.js";

/** 测试结果会重播，每张都短，所以录制成本很小。 */
const SCENARIOS = {
  edit: {
    readOnly: false,
    files: { "hello.txt": "Hello\n" },
    prompt: "In hello.txt, change Hello to Hi with your file editing tool. Then create notes.md containing the single line `done`. Do not run shell commands. Reply with one short sentence when finished.",
  },
  plan: {
    readOnly: true,
    files: { "game.js": "let player = { x: 0 };\nfunction update() {\n  player.x += 1;\n}\n" },
    prompt: "Plan how to add a score counter to game.js that goes up by one each update. Keep the plan to three short steps.",
  },
} as const;

/** Claude 代码的内置工具；其列表中的其他工具来自人物的插件和设置。 */
const CLAUDE_TOOLS = new Set(["Agent", "AskUserQuestion", "Bash", "BashOutput", "Edit", "EnterPlanMode", "ExitPlanMode", "Glob", "Grep", "KillShell", "MultiEdit", "NotebookEdit", "Read", "Task", "TodoWrite", "WebFetch", "WebSearch", "Write"]);

function pick(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((key) => key in value).map((key) => [key, value[key]]));
}

/**
 * 只保留适配器所读到的描述人物设置的信息：其命令，智能体，插件，技能， MCP 服务器和账号，将自己 MCP 服务器的行省掉，其余的笔录是转动本身。
 */
function withoutPersonalSetup(entry: TranscriptEntry): TranscriptEntry[] {
  if (!("line" in entry) || entry.from !== "cli" || !entry.line || typeof entry.line !== "object") return [entry];
  const line = entry.line as Record<string, any>;
  // 个人自己的 MCP 服务器是如何开始的，由名字决定。
  if (line.method === "mcpServer/startupStatus/updated" && !String(line.params?.name).startsWith("ohmygame")) return [];
  if (line.type === "system" && line.subtype === "init")
    return [{ ...entry, line: {
      ...pick(line, ["type", "subtype", "cwd", "session_id", "model", "permissionMode", "apiKeySource", "claude_code_version", "output_style", "uuid"]),
      tools: (line.tools ?? []).filter((tool: string) => CLAUDE_TOOLS.has(tool) || tool.startsWith("mcp__ohmygame")),
      mcp_servers: (line.mcp_servers ?? []).filter((server: { name?: string }) => server.name?.startsWith("ohmygame")),
    } }];
  const response = line.type === "control_response" ? line.response?.response : undefined;
  if (response && typeof response === "object" && "commands" in response)
    return [{ ...entry, line: { ...line, response: { ...line.response, response: pick(response, ["claude_code_version", "current_permission_mode", "output_style", "session_state"]) } } }];
  // Codex 的 `config/read`：适配器只读 OhMyGame 是否是人物的 MCP 服务器之一。
  if (line.result?.config && line.result?.origins)
    return [{ ...entry, line: { ...line, result: { config: { ...pick(line.result.config, ["model"]), mcp_servers: {} } } } }];
  return [{ ...entry, line: withoutIdentifiers(line) }];
}

const IDENTIFIERS = new Set(["accountId", "account_id", "userId", "user_id", "organizationId", "organization_id", "email"]);

/** 替换用于识别账户的字段的值，无论它们位于何处。 */
function withoutIdentifiers(value: unknown): any {
  if (Array.isArray(value)) return value.map(withoutIdentifiers);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, IDENTIFIERS.has(key) && typeof item === "string" ? key.toLowerCase().includes("email") ? "user@example.com" : "redacted" : withoutIdentifiers(item)]));
}

/** 流着的文字随处可见擦拭必须看清。 */
function streamedPiece(entry: TranscriptEntry): { stream: string; text: string; set(text: string): TranscriptEntry } | undefined {
  if (!("line" in entry) || entry.from !== "cli" || !entry.line || typeof entry.line !== "object") return undefined;
  const line = entry.line as Record<string, any>;
  const event = line.type === "stream_event" ? line.event : undefined;
  if (event?.type === "content_block_delta") {
    const field = ["text", "thinking", "partial_json"].find((key) => typeof event.delta?.[key] === "string");
    if (!field) return undefined;
    return {
      stream: `${entry.process}:claude:${event.index}:${field}`,
      text: event.delta[field],
      set: (text) => ({ ...entry, line: { ...line, event: { ...event, delta: { ...event.delta, [field]: text } } } }),
    };
  }
  if (typeof line.method === "string" && /delta$/i.test(line.method) && typeof line.params?.delta === "string")
    return {
      stream: `${entry.process}:${line.method}:${line.params.itemId}`,
      text: line.params.delta,
      set: (text) => ({ ...entry, line: { ...line, params: { ...line.params, delta: text } } }),
    };
  return undefined;
}

/**
 * 私有值可以被流块分割，在每个流块中替换它会错过它。这样流块在它的第一流中被给出了完整，而它的其他部分则被留空。
 */
function joinSplitPrivateValues(entries: TranscriptEntry[], isPrivate: (text: string) => boolean): TranscriptEntry[] {
  const streams = new Map<string, number[]>();
  entries.forEach((entry, index) => {
    const piece = streamedPiece(entry);
    if (piece) streams.set(piece.stream, [...streams.get(piece.stream) ?? [], index]);
    // Claude 消息再次启动其块索引。
    const line = "line" in entry ? entry.line as Record<string, any> : undefined;
    if (line?.type === "stream_event" && line.event?.type === "message_start")
      for (const key of [...streams.keys()]) {
        if (!key.startsWith(`${entry.process}:claude:`) || key.includes("#")) continue;
        streams.set(`${key}#${index}`, streams.get(key)!);
        streams.delete(key);
      }
  });
  const result = [...entries];
  for (const indexes of streams.values()) {
    const pieces = indexes.map((index) => streamedPiece(result[index]!)!);
    const whole = pieces.map((piece) => piece.text).join("");
    if (!isPrivate(whole)) continue;
    indexes.forEach((index, position) => { result[index] = pieces[position]!.set(position === 0 ? whole : ""); });
  }
  return result;
}

const DRIVERS = {
  "claude-code-cli": { binary: "claude", model: "sonnet", usual: "default", create: (context: DriverContext) => new ClaudeCodeDriver(context) },
  "codex-cli": { binary: "codex", model: "", usual: ":workspace", create: (context: DriverContext) => new CodexDriver(context) },
} as const;

const [runtime, scenarioName, modelArgument] = process.argv.slice(2);
if (!(runtime in DRIVERS)) throw new Error(`Choose ${Object.keys(DRIVERS).join(" or ")}`);
if (!(scenarioName in SCENARIOS)) throw new Error(`Choose a scenario: ${Object.keys(SCENARIOS).join(", ")}`);
const driver = DRIVERS[runtime as keyof typeof DRIVERS];
const scenario = SCENARIOS[scenarioName as keyof typeof SCENARIOS];
const model = modelArgument ?? driver.model;
if (!model) throw new Error(`Name the ${runtime} model to record with`);

const binaryPath = execFileSync(process.platform === "win32" ? "where" : "which", [driver.binary], { encoding: "utf8" }).split(/\r?\n/)[0]!.trim();
const version = execFileSync(binaryPath, ["--version"], { encoding: "utf8" }).trim();
// 固定的目录，所以记录稿中的路径对机器和重播没有提及，可以使用相同的。
const root = process.platform === "win32" ? path.join(os.tmpdir(), "ohmygame-transcript") : "/tmp/ohmygame-transcript";
await rm(root, { recursive: true, force: true });
const workspacePath = path.join(root, "workspace");
const privateDirectory = path.join(root, "private");
await mkdir(workspacePath, { recursive: true });
await mkdir(privateDirectory);
for (const [file, content] of Object.entries(scenario.files)) await writeFile(path.join(workspacePath, file), content);
execFileSync("git", ["init", "-q"], { cwd: workspacePath });

const permissionMode = scenario.readOnly ? driver.usual : FULL_ACCESS_PERMISSION_MODES[runtime as keyof typeof DRIVERS];
const entries: TranscriptEntry[] = [];
setAgentProcessSpawner(recordingSpawner(spawn, entries));
const native: NativeDriver = driver.create({
  binaryPath,
  workspacePath,
  env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
  privateDirectory,
  instructions: "",
  bridge: new ToolBridge([]),
  permissionMode,
  skillDirectories: [],
  model,
});

const log = (...parts: unknown[]) => console.error(...parts);
const sink: NativeTurnSink = {
  text: () => {},
  textDone: (_key, text) => text && log("text:", text.slice(0, 200)),
  thinking: () => {},
  thinkingDone: () => {},
  toolCall: (callId, name, args) => log("tool:", callId, name, JSON.stringify(args).slice(0, 200)),
  toolStarted: () => {},
  toolUpdate: () => {},
  toolResult: (callId, _result, isError) => log("result:", callId, isError ? "error" : "ok"),
  proposedPlan: (_callId, markdown) => log("plan:", markdown.slice(0, 200)),
  usage: () => {},
  spent: () => {},
  compaction: () => {},
  nativeSession: () => {},
  requestUserInput: async () => { throw new Error("The recorded scenarios ask no questions"); },
  // 以全程访问录制，或者在适配器拒绝修改时只读；其他要求的都会被拒绝。
  requestApproval: async (details) => {
    log("approval:", JSON.stringify(details).slice(0, 200));
    return "deny";
  },
};

try {
  const outcome = await native.runTurn({ text: scenario.prompt, images: [], readOnly: scenario.readOnly }, sink, new AbortController().signal);
  log("outcome:", JSON.stringify(outcome));
  if (outcome.status !== "completed") throw new Error("The turn did not complete; nothing was written");
} finally {
  await native.dispose();
  await stopAgentProcesses();
  setAgentProcessSpawner(undefined);
}

const replacements = [
  [os.homedir(), "/home/user"],
  [os.userInfo().username, "user"],
  [os.hostname(), "host"],
] as const;
const header = {
  transcript: 1 as const,
  runtime,
  version,
  scenario: scenarioName,
  model,
  permissionMode,
  readOnly: scenario.readOnly,
  prompt: scenario.prompt,
  workspacePath,
  privateDirectory,
  files: scenario.files,
};
const output = path.resolve("test/fixtures/agent-transcripts", runtime, `${scenarioName}.ndjson`);
await mkdir(path.dirname(output), { recursive: true });
const isPrivate = (text: string) => scrub(text, replacements) !== text;
await writeFile(output, scrub(serializeTranscript({ header, entries: joinSplitPrivateValues(entries.flatMap(withoutPersonalSetup), isPrivate) }), replacements));
await rm(root, { recursive: true, force: true });
console.log(output);
