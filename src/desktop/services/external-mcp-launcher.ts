import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  EXTERNAL_MCP_CONTRACT_VERSION,
  EXTERNAL_MCP_ROOTS_HEADER,
  EXTERNAL_MCP_SERVER_NAME,
  type ExternalMcpCatalog,
  type ExternalMcpEndpoint,
} from "../../shared/contracts/external-mcp.js";

const MCP_PROTOCOL_VERSION = "2025-06-18";
const START_TIMEOUT_MS = 30_000;
const START_POLL_MS = 500;

/** 只有这些工具调用在回复丢失时才能重播。未知的工具被作为写作处理。 */
const READ_ONLY_TOOLS = new Set([
  "list_projects",
  "get_project",
  "get_job",
  "wait_job",
  "canvas_read",
]);
const PROJECT_INDEPENDENT_TOOLS = new Set([
  "list_projects",
  "open_project",
  "get_job",
  "wait_job",
  "cancel_job",
]);

interface Connection {
  url: string;
  token: string;
  session: string;
  projectId?: string;
}

interface ToolResult {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

export type Message = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
};

export interface LauncherOptions {
  dataDirectory: string;
  /** 启动 OhMyGame 应用；当发射机无法启动时启动 undefined。 */
  startApp?: () => void;
  write: (message: Message) => void;
  fetch?: typeof fetch;
  environment?: NodeJS.ProcessEnv;
  cwd?: string;
  isAlive?: (pid: number) => boolean;
  startTimeoutMs?: number;
}

/**
 * stdio MCP 服务器 Claude 代码， Codex 等客户端开始。
 * 它从保存的守护进程列表中回答了 `initialize` 和 `tools/list` 本身，所以在任意目录中打开会话的客户端不会启动 OhMyGame；如果需要，第一个工具调用启动应用并转发到守护进程 `/external-mcp`。
 * 见 docs/external-agents.md.
 */
export class ExternalMcpLauncher {
  readonly #options: LauncherOptions;
  readonly #directory: string;
  readonly #inFlight = new Map<string | number, AbortController>();
  #initialize: Record<string, unknown> = {};
  #rootsSupported = false;
  #roots: string[] = [];
  #rootsRequest = 0;
  #connection?: Connection;
  #connecting?: Promise<Connection>;
  /** 拒绝连接的终点：重启守护进程旧的，直到写出新的一个。 */
  #refused?: string;
  /** Canonical ID 通过成功的明确选择返回，独立于守护进程会话。 */
  #projectId?: string;

  constructor(options: LauncherOptions) {
    this.#options = options;
    this.#directory = path.join(options.dataDirectory, "external-mcp");
  }

  /** 处理客户端的一条消息。请求会同时得到回答。 */
  async receive(message: Message): Promise<void> {
    if (message.method === undefined) return this.#clientAnswer(message);
    if (message.id === undefined || message.id === null)
      return this.#notification(message);
    const id = message.id;
    try {
      const result = await this.#request(message);
      if (result !== undefined)
        this.#options.write({ jsonrpc: "2.0", id, result });
    } catch (cause) {
      const code =
        typeof (cause as { code?: unknown }).code === "number"
          ? (cause as { code: number }).code
          : -32603;
      this.#options.write({
        jsonrpc: "2.0",
        id,
        error: { code, message: errorMessage(cause) },
      });
    } finally {
      this.#inFlight.delete(id);
    }
  }

  /** 当客户端消失时结束守护进程。 */
  async close(): Promise<void> {
    for (const controller of this.#inFlight.values()) controller.abort();
    const connection = this.#connection;
    if (!connection) return;
    await this.#fetch(connection.url, {
      method: "DELETE",
      headers: {
        authorization: `Bearer ${connection.token}`,
        "mcp-session-id": connection.session,
      },
      signal: AbortSignal.timeout(2_000),
    }).catch(() => undefined);
  }

  async #request(message: Message): Promise<unknown> {
    const params = message.params ?? {};
    switch (message.method) {
      case "initialize": {
        this.#initialize = params;
        const capabilities = (params.capabilities ?? {}) as Record<
          string,
          unknown
        >;
        this.#rootsSupported = !!capabilities.roots;
        const catalog = await this.#catalog();
        return {
          protocolVersion:
            typeof params.protocolVersion === "string"
              ? params.protocolVersion
              : MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: {
            name: EXTERNAL_MCP_SERVER_NAME,
            version: String(EXTERNAL_MCP_CONTRACT_VERSION),
          },
          ...(catalog?.instructions
            ? { instructions: catalog.instructions }
            : {}),
        };
      }
      case "ping":
        return {};
      case "tools/list": {
        const catalog = await this.#catalog();
        if (catalog) return { tools: catalog.tools };
        // 尚未从运行中的应用连接到：问它是否打开。
        return (
          (await this.#forward(message, false).catch(() => undefined)) ?? {
            tools: [],
          }
        );
      }
      case "tools/call":
        try {
          return await this.#forward(message, true);
        } catch (cause) {
          // 智能体器可以读取和中继的工具错误，而不是协议失败。
          return {
            content: [{ type: "text", text: errorMessage(cause) }],
            isError: true,
          };
        }
      case "resources/list":
        return { resources: [] };
      case "prompts/list":
        return { prompts: [] };
      default:
        throw Object.assign(new Error(`Method not found: ${message.method}`), {
          code: -32601,
        });
    }
  }

  #notification(message: Message): void {
    if (
      message.method === "notifications/initialized" ||
      message.method === "notifications/roots/list_changed"
    ) {
      if (this.#rootsSupported) this.#requestRoots();
    } else if (message.method === "notifications/cancelled") {
      const id = message.params?.requestId;
      if (typeof id === "string" || typeof id === "number")
        this.#inFlight.get(id)?.abort();
    }
  }

  #requestRoots(): void {
    this.#options.write({
      jsonrpc: "2.0",
      id: `ohmygame-roots-${++this.#rootsRequest}`,
      method: "roots/list",
    });
  }

  #clientAnswer(message: Message): void {
    if (
      typeof message.id !== "string" ||
      !message.id.startsWith("ohmygame-roots-")
    )
      return;
    const roots = (
      message.result as { roots?: Array<{ uri?: unknown }> } | undefined
    )?.roots;
    if (Array.isArray(roots))
      this.#roots = roots
        .map((root) => root.uri)
        .filter((uri): uri is string => typeof uri === "string");
  }

  /** 客户端的目录：其 MCP 根，其它项目目录它报告或它开始我们的目录。 */
  #folders(): string[] {
    if (this.#roots.length) return this.#roots;
    const environment = this.#options.environment ?? process.env;
    return [
      environment.CLAUDE_PROJECT_DIR,
      this.#options.cwd ?? process.cwd(),
    ].filter((folder): folder is string => !!folder);
  }

  async #catalog(): Promise<ExternalMcpCatalog | undefined> {
    try {
      const catalog = JSON.parse(
        await readFile(path.join(this.#directory, "tools.json"), "utf8"),
      ) as ExternalMcpCatalog;
      return catalog.version === 1 && Array.isArray(catalog.tools)
        ? catalog
        : undefined;
    } catch {
      return undefined;
    }
  }

  async #forward(message: Message, start: boolean): Promise<unknown> {
    const controller = new AbortController();
    if (message.id !== undefined && message.id !== null)
      this.#inFlight.set(message.id, controller);
    const tool =
      message.method === "tools/call"
        ? String(message.params?.name ?? "")
        : undefined;
    for (let attempt = 0; ; attempt++) {
      let connection: Connection | undefined;
      let dispatched = false;
      try {
        connection = await this.#connect(start);
        if (
          this.#projectId &&
          connection.projectId !== this.#projectId &&
          tool &&
          !PROJECT_INDEPENDENT_TOOLS.has(tool)
        ) {
          const restored = (await this.#rpc(
            connection,
            {
              jsonrpc: "2.0",
              id: 0,
              method: "tools/call",
              params: {
                name: "open_project",
                arguments: { project: this.#projectId },
              },
            },
            controller.signal,
          )) as ToolResult;
          // 保持选择，所以后调不能默默地回到 cwd 项目中。
          if (restored.isError) return restored;
          connection.projectId = this.#projectId;
        }
        dispatched = true;
        const result = await this.#rpc(connection, message, controller.signal);
        if (tool === "open_project" && !(result as ToolResult).isError) {
          const text = (result as ToolResult).content?.find(
            (item) => item.type === "text",
          )?.text;
          const project = JSON.parse(text ?? "{}") as { id?: unknown };
          if (typeof project.id !== "string" || !project.id)
            throw new Error("OhMyGame returned no selected project ID");
          this.#projectId = connection.projectId = project.id;
        }
        return result;
      } catch (cause) {
        if (cause instanceof UnavailableError || controller.signal.aborted)
          throw cause;
        if (this.#connection === connection) this.#connection = undefined;
        if (connection && refused(cause)) this.#refused = endpointKey(connection);
        // 401/404 执行前拒绝请求。发送后的任何其他失败都可能意味着已支付代号或编辑已经发生。拒绝连接（重新启动于另一个端口的守护进程） 也从未到达。
        if (
          dispatched &&
          tool &&
          !READ_ONLY_TOOLS.has(tool) &&
          !(cause instanceof SessionExpiredError) &&
          !refused(cause)
        )
          throw new Error(
            `OhMyGame's response to ${tool} was lost or failed (${errorMessage(cause)}). Execution status is unknown; the call was not automatically retried. Check the project before starting it again.`,
          );
        if (attempt === 0) continue;
        throw new Error(
          `Could not reach OhMyGame (${errorMessage(cause)}). ${NOT_RUNNING}`,
        );
      }
    }
  }

  async #rpc(
    connection: Connection,
    message: Message,
    signal: AbortSignal,
  ): Promise<unknown> {
    const response = await this.#post(connection, message, signal);
    if (response.status === 401 || response.status === 404)
      throw new SessionExpiredError(`OhMyGame answered ${response.status}`);
    if (!response.ok)
      throw new Error(
        `OhMyGame answered ${response.status}: ${await response.text()}`,
      );
    const answer = (await response.json()) as Message;
    if (answer.error) throw new Error(errorMessage(answer.error));
    return answer.result;
  }

  #connect(start: boolean): Promise<Connection> {
    if (this.#connection) return Promise.resolve(this.#connection);
    this.#connecting ??= (async () => {
      try {
        const endpoint = await this.#endpoint(start);
        const response = await this.#post(
          { ...endpoint, session: "" },
          {
            jsonrpc: "2.0",
            id: 0,
            method: "initialize",
            params: {
              ...this.#initialize,
              protocolVersion: MCP_PROTOCOL_VERSION,
            },
          },
        ).catch((cause: unknown) => {
          if (refused(cause)) this.#refused = endpointKey(endpoint);
          throw cause;
        });
        this.#refused = undefined;
        const session = response.headers.get("mcp-session-id");
        if (!response.ok || !session)
          throw new Error(
            `OhMyGame refused the connection (${response.status})`,
          );
        this.#connection = { ...endpoint, session };
        return this.#connection;
      } finally {
        this.#connecting = undefined;
      }
    })();
    return this.#connecting;
  }

  /** 运行守护进程终点，关闭时开始 OhMyGame。 */
  async #endpoint(start: boolean): Promise<{ url: string; token: string }> {
    const current = await this.#liveEndpoint();
    if (current) return current;
    if (!(await this.#enabled())) throw new UnavailableError(TURNED_OFF);
    if (!start) throw new UnavailableError(NOT_RUNNING);
    // 一个正在启动或重新启动它的守护进程的程序等待，从未启动过两次。
    if (!(await this.#appRunning())) {
      if (!this.#options.startApp) throw new UnavailableError(NOT_RUNNING);
      this.#options.startApp();
    }
    const deadline =
      Date.now() + (this.#options.startTimeoutMs ?? START_TIMEOUT_MS);
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, START_POLL_MS));
      const started = await this.#liveEndpoint();
      if (started) return started;
    }
    throw new UnavailableError(`OhMyGame could not be started. ${NOT_RUNNING}`);
  }

  async #appRunning(): Promise<boolean> {
    try {
      const app = JSON.parse(
        await readFile(path.join(this.#directory, "app.json"), "utf8"),
      ) as { pid?: unknown };
      return (
        typeof app.pid === "number" &&
        (this.#options.isAlive ?? isAlive)(app.pid)
      );
    } catch {
      return false;
    }
  }

  async #liveEndpoint(): Promise<{ url: string; token: string } | undefined> {
    try {
      const endpoint = JSON.parse(
        await readFile(path.join(this.#directory, "endpoint.json"), "utf8"),
      ) as ExternalMcpEndpoint;
      if (endpoint.version !== 1 || !endpoint.url || !endpoint.token)
        return undefined;
      // 一个重新启动守护进程旧文件，直到它的替换者写出一个新的文件。
      if (endpointKey(endpoint) === this.#refused) return undefined;
      // 一个崩溃的守护进程留下了文件。
      if (!(this.#options.isAlive ?? isAlive)(endpoint.pid)) return undefined;
      return { url: endpoint.url, token: endpoint.token };
    } catch {
      return undefined;
    }
  }

  async #enabled(): Promise<boolean> {
    try {
      const settings = JSON.parse(
        await readFile(path.join(this.#directory, "settings.json"), "utf8"),
      ) as { enabled?: unknown };
      return settings.enabled === true;
    } catch {
      return false;
    }
  }

  #post(
    connection: { url: string; token: string; session: string },
    message: Message,
    signal?: AbortSignal,
  ): Promise<Response> {
    return this.#fetch(connection.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${connection.token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(connection.session ? { "mcp-session-id": connection.session } : {}),
        // HTTP 头无法携带任意的 Unicode。 JSON 逃脱会保存路径， URIs 正好当守护进程解析头部时。
        [EXTERNAL_MCP_ROOTS_HEADER]: JSON.stringify(this.#folders()).replace(
          /[\u007f-\uffff]/g,
          (character) =>
            `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
        ),
      },
      body: JSON.stringify(message),
      ...(signal ? { signal } : {}),
    });
  }

  #fetch(url: string, init: RequestInit): Promise<Response> {
    return (this.#options.fetch ?? fetch)(url, init);
  }
}

/**
 * 启动 OhMyGame 的命令。包装的 macOS app通过 LaunchServices 打开：直接由运行在 macOS 沙盒中的智能体启动，例如 Codex，它继承了该沙盒，并在发射时坠毁。
 */
export function appStartCommand(
  executable: string,
  appPath?: string,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[] } {
  if (platform === "darwin" && !appPath) {
    // Windows 上模拟平台时， macOS 路径会保持 POSIX。
    // <name>.app/Contents/MacOS/<name>
    const bundle = path.posix.resolve(executable, "../../..");
    if (bundle.endsWith(".app"))
      return { command: "/usr/bin/open", args: [bundle] };
  }
  return { command: executable, args: appPath ? [appPath] : [] };
}

const TURNED_OFF =
  "OhMyGame is not accepting other agents. Open OhMyGame and turn on the MCP Server switch in Settings → MCP Server.";
const NOT_RUNNING = "Open the OhMyGame app and try again.";

/** OhMyGame 关闭或关闭；重试请求将无济于事。 */
class UnavailableError extends Error {}

/** Authentication/session 拒绝在任何工具执行之前发生。 */
class SessionExpiredError extends Error {}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    // EPERM：进程存在，但属于他人。
    return (cause as NodeJS.ErrnoException).code === "EPERM";
  }
}

const endpointKey = (endpoint: { url: string; token: string }) =>
  `${endpoint.token} ${endpoint.url}`;

/** `fetch` 是否完全没有连接，所以没有发送任何信息。 */
function refused(cause: unknown): boolean {
  const reason = (cause as { cause?: unknown } | undefined)?.cause as
    | { code?: unknown; errors?: Array<{ code?: unknown }> }
    | undefined;
  // 有了几个主机地址，节点在 `errors` 中每一次报告拒绝。
  return (
    reason?.code === "ECONNREFUSED" ||
    (Array.isArray(reason?.errors) &&
      reason.errors.length > 0 &&
      reason.errors.every((error) => error?.code === "ECONNREFUSED"))
  );
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (
    cause &&
    typeof cause === "object" &&
    typeof (cause as { message?: unknown }).message === "string"
  )
    return (cause as { message: string }).message;
  return String(cause);
}
