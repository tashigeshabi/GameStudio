import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import {
  EXTERNAL_MCP_CONTRACT_VERSION,
  EXTERNAL_MCP_SERVER_NAME,
  type ExternalMcpCatalog,
  type ExternalMcpClientActivity,
  type ExternalMcpEndpoint,
} from "@/shared/contracts/external-mcp.js";
import { matchesBearerToken } from "@/daemon/middleware/access.js";
import { MEDIA_MODEL_QUERY } from "@/daemon/modules/agent/agent-media-models.js";
import { CANCEL_GENERATION } from "@/daemon/modules/agent/agent-tools.js";
import type { NativeToolResult } from "@/daemon/agent-runtimes/native-session.js";
import { ToolBridge, type BridgeTool } from "@/daemon/agent-runtimes/tool-bridge.js";

const MCP_PROTOCOL_VERSION = "2025-06-18";

/** 项目工具外部智能体可以打电话，他们的名字和计划是公共合同。 */
export const EXTERNAL_PROJECT_TOOLS = [
  "list_background_removal_models",
  MEDIA_MODEL_QUERY,
  "generate_image",
  "remove_image_background",
  "generate_video",
  "generate_3d_asset",
  "animate_3d_asset",
  "generate_audio",
  "canvas_read",
  "canvas_edit",
  "project_guide",
  "generate_canvas_media",
  "asset_search",
  "game_use",
  "browser_use",
  "panel_screenshot",
  "web_fetch",
  "fork_plugin",
] as const;

/** 给媒体供应商打电话的工具可能需要几分钟时间；它们作为活到请求为止的工作运行。 */
const JOB_TOOLS = new Set<string>([
  "generate_image",
  "remove_image_background",
  "generate_video",
  "generate_3d_asset",
  "animate_3d_asset",
  "generate_audio",
  "generate_canvas_media",
]);

/** 为何项目工具会漏掉公共工具。 */
const UNAVAILABLE_HINTS: Record<string, string> = {
  browser_use: "It needs this project open in the OhMyGame desktop app.",
  game_use:
    "It needs the OhMyGame desktop app and a project with a game preview.",
};

/** 低于 Codex 默认的 60秒 MCP 工具超时。 */
const DEFAULT_WAIT_MS = 45_000;
const SESSION_IDLE_MS = 6 * 60 * 60_000;
const FINISHED_JOB_RETENTION_MS = 6 * 60 * 60_000;

const INSTRUCTIONS = [
  "OhMyGame's tools for game projects: image, video, 3D and audio generation with the person's configured providers, the Design and Asset Canvas, and playtesting the game in a real window.",
  "Every tool except list_projects and open_project acts on one OhMyGame project. Working in a project folder selects it; otherwise call list_projects and open_project.",
  `Call ${MEDIA_MODEL_QUERY} when you need to know the selected project’s effective model or its capabilities.`,
  "Generation tools return their result when it is ready within about 45 seconds; otherwise they return a jobId. Call wait_job with it until the job finishes, and do not start the same generation again.",
  "Generated files are saved in the project workspace; results name each file's workspace-relative path. Read them with your own file tools.",
  "In a project with a canvas, media tools also put what they make on it and say which board and node; to redo one, call the tool again with that boardId and nodeId.",
].join("\n");

const OWN_TOOLS: BridgeTool[] = [
  {
    name: "list_projects",
    description:
      "List OhMyGame projects with their ID, name, type and workspace folder, and which one this session uses.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "open_project",
    description:
      "Use an OhMyGame project for the rest of this session, chosen by its ID or by a folder inside its workspace.",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          minLength: 1,
          maxLength: 4_096,
          description: "Project ID or absolute workspace path",
        },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "get_project",
    description:
      "Describe the project this session uses: ID, name, type and workspace folder.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "get_job",
    description:
      "Report a generation job's status, with its result once finished, without waiting.",
    inputSchema: jobSchema(),
  },
  {
    name: "wait_job",
    description:
      "Wait for a generation job to finish and return its result. Returns the status again if it is still running after the wait.",
    inputSchema: jobSchema({
      timeoutSeconds: {
        type: "integer",
        minimum: 1,
        maximum: 45,
        description: "How long to wait; defaults to 45",
      },
    }),
  },
  {
    name: "cancel_job",
    description:
      "Cancel a running generation job. A provider may still charge for work it already started.",
    inputSchema: jobSchema(),
  },
];

interface StoredSettings {
  version: 1;
  enabled: boolean;
}

interface Session {
  id: string;
  projectId?: string;
  /** 与 open_project 相选；根不再改变。 */
  explicit: boolean;
  usedAt: number;
  /** 客户端与 `initialize` 发送的 `clientInfo.name`。 */
  client?: string;
}

/** 在守护进程运行时被记住，为设置 ^ MCP 服务器最近的连接。 */
interface ClientActivity {
  name: string;
  usedAt: number;
  calls: number;
}

const RECENT_CLIENT_LIMIT = 8;

type JobStatus = "running" | "succeeded" | "failed" | "cancelled";

interface Job {
  id: string;
  tool: string;
  projectId: string;
  status: JobStatus;
  controller: AbortController;
  done: Promise<void>;
  outcome?: { result: NativeToolResult; isError: boolean };
  finishedAt?: number;
}

export interface ExternalMcpRequest {
  authorization: string | undefined;
  sessionId: string | undefined;
  roots: string | undefined;
  body: unknown;
  signal?: AbortSignal;
}

export interface ExternalMcpAnswer {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

import type { HostedToolHooks } from "@/daemon/modules/agent/tool-hooks.js";

export interface ExternalMcpOptions {
  toolHooks?: (project: ProjectState) => HostedToolHooks;
  dataDirectory: string;
  projects: () => ProjectState[];
  /** 项目用于一个外部会话的工具；会话保留其播放测试窗口。 */
  tools: (project: ProjectState, sessionId: string) => ToolDefinition[] | Promise<ToolDefinition[]>;
  /** 每个公共项目工具，在选定项目之前列出。 */
  catalog: () => ToolDefinition[];
  /**
   * 项目插件的工具，命名为 `publisher__name__tool`。当项目需要工具时，这些项目会场会使用这些工具。
   */
  pluginTools?: (project: ProjectState) => Promise<ToolDefinition[]>;
  /** 某会话结束或移至另一个项目。 */
  release?: (projectId: string, sessionId: string) => Promise<void> | void;
  waitMs?: number;
  now?: () => number;
}

/**
 * OhMyGame 作为应用外智能体的 MCP 服务器（Claude 代码， Codex， DeepSeek Harness），参见 docs/external-agents.md. 符号仅存守护进程，并在 `endpoint.json` 中发布给发射人。
 */
export class ExternalMcpService {
  readonly #options: ExternalMcpOptions;
  readonly #directory: string;
  readonly #sessions = new Map<string, Session>();
  readonly #jobs = new Map<string, Job>();
  readonly #clients = new Map<string, ClientActivity>();
  #enabled = false;
  #token?: string;
  #url?: string;
  #publishing: Promise<void> = Promise.resolve();

  constructor(options: ExternalMcpOptions) {
    this.#options = options;
    this.#directory = path.join(options.dataDirectory, "external-mcp");
  }

  async load(): Promise<void> {
    try {
      const value = JSON.parse(
        await readFile(this.#settingsPath, "utf8"),
      ) as Partial<StoredSettings>;
      this.#enabled = value.version === 1 && value.enabled === true;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
    }
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  async setEnabled(enabled: boolean): Promise<void> {
    if (enabled === this.#enabled) return;
    this.#enabled = enabled;
    await this.#write(this.#settingsPath, {
      version: 1,
      enabled,
    } satisfies StoredSettings);
    await this.#publish();
  }

  /** 守护进程接受 `url` 的连接；启用时公布结束点。 */
  async listening(url: string): Promise<void> {
    this.#url = url;
    await this.#publish();
  }

  async close(): Promise<void> {
    this.#url = undefined;
    await this.#publish();
    for (const job of this.#jobs.values()) job.controller.abort();
  }

  async handle(request: ExternalMcpRequest): Promise<ExternalMcpAnswer> {
    if (!this.#token || !matchesBearerToken(request.authorization, this.#token))
      return {
        status: 401,
        body: { error: "Unknown or revoked OhMyGame token" },
      };
    this.#prune();
    const messages = Array.isArray(request.body)
      ? request.body
      : [request.body];
    const initializing = messages.some(
      (message) => method(message) === "initialize",
    );
    let session: Session | undefined;
    if (initializing) {
      const client = clientName(messages.find((message) => method(message) === "initialize"));
      session = { id: randomUUID(), explicit: false, usedAt: this.#now(), ...(client ? { client } : {}) };
      this.#sessions.set(session.id, session);
    } else {
      if (!request.sessionId)
        return {
          status: 400,
          body: { error: "Mcp-Session-Id header is required" },
        };
      session = this.#sessions.get(request.sessionId);
      if (!session)
        return {
          status: 404,
          body: { error: "Session not found; initialize again" },
        };
    }
    session.usedAt = this.#now();
    const calls = messages.filter((message) => method(message) === "tools/call").length;
    if (session.client) this.#noteClient(session.client, calls);
    await this.#bindRoots(session, request.roots);
    const answers: unknown[] = [];
    for (const message of messages) {
      const answer = await this.#answer(session, message, request.signal);
      if (answer) answers.push(answer);
    }
    const headers = { "mcp-session-id": session.id };
    if (!answers.length) return { status: 202, headers };
    return {
      status: 200,
      headers,
      body: Array.isArray(request.body) ? answers : answers[0],
    };
  }

  /** 自守护进程启动以来连接的客户端，最近的是第一个。 */
  recentClients(): ExternalMcpClientActivity[] {
    this.#prune();
    const open = new Set([...this.#sessions.values()].map((session) => session.client));
    return [...this.#clients.values()]
      .sort((left, right) => right.usedAt - left.usedAt)
      .map((client) => ({ name: client.name, lastUsedAt: new Date(client.usedAt).toISOString(), calls: client.calls, active: open.has(client.name) }));
  }

  #noteClient(name: string, calls: number): void {
    const known = this.#clients.get(name);
    this.#clients.delete(name);
    this.#clients.set(name, { name, usedAt: this.#now(), calls: (known?.calls ?? 0) + calls });
    // 年龄最大的是按插入顺序排列的第一。
    if (this.#clients.size > RECENT_CLIENT_LIMIT) this.#clients.delete(this.#clients.keys().next().value!);
  }

  /** 结束一个会话，客户端用 DELETE 关闭。 */
  async end(
    authorization: string | undefined,
    sessionId: string | undefined,
  ): Promise<number> {
    if (!this.#token || !matchesBearerToken(authorization, this.#token))
      return 401;
    const session = sessionId ? this.#sessions.get(sessionId) : undefined;
    if (!session) return 404;
    await this.#endSession(session);
    return 204;
  }

  get #settingsPath(): string {
    return path.join(this.#directory, "settings.json");
  }

  get #endpointPath(): string {
    return path.join(this.#directory, "endpoint.json");
  }

  get #catalogPath(): string {
    return path.join(this.#directory, "tools.json");
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  /** 启用和守护进程开始聆听可能会重叠；一次一个让文件和符号步调一致。 */
  #publish(): Promise<void> {
    const next = this.#publishing.then(() => this.#publishNow());
    this.#publishing = next.catch(() => {});
    return next;
  }

  async #publishNow(): Promise<void> {
    if (!this.#enabled || !this.#url) return this.#revoke();
    if (this.#token) return;
    // 发射机在 OhMyGame 关闭时列出这些，因此一个客户端启动时不会启动应用。
    await this.#write(this.#catalogPath, {
      version: 1,
      contractVersion: EXTERNAL_MCP_CONTRACT_VERSION,
      instructions: INSTRUCTIONS,
      tools: this.tools(),
    } satisfies ExternalMcpCatalog);
    this.#token = randomBytes(32).toString("base64url");
    await this.#write(this.#endpointPath, {
      version: 1,
      url: this.#url,
      token: this.#token,
      contractVersion: EXTERNAL_MCP_CONTRACT_VERSION,
      pid: process.pid,
    } satisfies ExternalMcpEndpoint);
  }

  /** 关闭特性或关闭守护进程，结束每个会话；运行任务继续进行。 */
  async #revoke(): Promise<void> {
    this.#token = undefined;
    // 留下一个不再接受的符号的文件，所以它不能打开会话。
    await rm(this.#endpointPath, { force: true }).catch((cause: unknown) =>
      console.warn("Could not remove the endpoint file for outside agents", cause),
    );
    await Promise.allSettled(
      [...this.#sessions.values()].map((session) => this.#endSession(session)),
    );
  }

  async #write(file: string, value: unknown): Promise<void> {
    await mkdir(this.#directory, { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
        mode: 0o600,
      });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  async #endSession(session: Session): Promise<void> {
    this.#sessions.delete(session.id);
    if (session.projectId)
      await this.#options.release?.(session.projectId, session.id);
  }

  #prune(): void {
    const now = this.#now();
    for (const session of this.#sessions.values())
      if (now - session.usedAt > SESSION_IDLE_MS)
        void this.#endSession(session);
    for (const job of this.#jobs.values())
      if (
        job.finishedAt !== undefined &&
        now - job.finishedAt > FINISHED_JOB_RETENTION_MS
      )
        this.#jobs.delete(job.id);
  }

  async #bind(session: Session, projectId: string | undefined): Promise<void> {
    if (session.projectId === projectId) return;
    if (session.projectId)
      await this.#options.release?.(session.projectId, session.id);
    session.projectId = projectId;
  }

  async #bindRoots(
    session: Session,
    header: string | undefined,
  ): Promise<void> {
    if (session.explicit || !header) return;
    let roots: unknown;
    try {
      roots = JSON.parse(header);
    } catch {
      return;
    }
    if (!Array.isArray(roots)) return;
    for (const root of roots) {
      const project =
        typeof root === "string" ? await this.#projectAt(root) : undefined;
      if (project) return this.#bind(session, project.id);
    }
  }

  /** 工作区包含 `location`，一个绝对路径或文件 URL 的项目。 */
  async #projectAt(location: string): Promise<ProjectState | undefined> {
    let target: string;
    try {
      target = await realpath(
        location.startsWith("file:") ? fileURLToPath(location) : location,
      );
    } catch {
      return undefined;
    }
    for (const project of this.#options.projects()) {
      const workspace = await realpath(project.workspacePath).catch(
        () => undefined,
      );
      if (!workspace) continue;
      const relative = path.relative(workspace, target);
      if (!relative.startsWith("..") && !path.isAbsolute(relative))
        return project;
    }
    return undefined;
  }

  #project(session: Session): ProjectState | undefined {
    return session.projectId
      ? this.#options
          .projects()
          .find((project) => project.id === session.projectId)
      : undefined;
  }

  async #answer(
    session: Session,
    message: unknown,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown> | undefined> {
    const request =
      message && typeof message === "object"
        ? (message as { id?: unknown; method?: unknown; params?: unknown })
        : {};
    if (request.id === undefined || request.id === null) return undefined;
    const id = request.id;
    const params =
      request.params && typeof request.params === "object"
        ? (request.params as Record<string, unknown>)
        : {};
    switch (request.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion:
              typeof params.protocolVersion === "string"
                ? params.protocolVersion
                : MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: EXTERNAL_MCP_SERVER_NAME,
              version: String(EXTERNAL_MCP_CONTRACT_VERSION),
            },
            instructions: INSTRUCTIONS,
          },
        };
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            tools: [...this.tools(), ...(await this.#pluginTools(session))],
          },
        };
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const outcome = await this.#call(
          session,
          name,
          params.arguments,
          `${session.id}:${String(id)}`,
          signal,
        );
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: outcome.result.content,
            ...(outcome.result.structuredContent !== undefined
              ? { structuredContent: outcome.result.structuredContent }
              : {}),
            ...(outcome.isError ? { isError: true } : {}),
          },
        };
      }
      case "resources/list":
        return { jsonrpc: "2.0", id, result: { resources: [] } };
      case "prompts/list":
        return { jsonrpc: "2.0", id, result: { prompts: [] } };
      default:
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Method not found: ${String(request.method)}`,
          },
        };
    }
  }

  /** 会话项目插件工具；在它使用项目之前没有任何工具。 */
  async #pluginTools(session: Session): Promise<BridgeTool[]> {
    const project = this.#project(session);
    if (!project || !this.#options.pluginTools) return [];
    const tools = await this.#options.pluginTools(project).catch(() => []);
    return new ToolBridge(tools)
      .list("all")
      .map(({ _meta: _, ...tool }) => tool);
  }

  /** 公共工具列表：每场会话相同，无论它使用哪个项目。 */
  tools(): BridgeTool[] {
    const catalog = new ToolBridge(publicTools(this.#options.catalog())).list(
      "all",
    );
    return [...OWN_TOOLS, ...catalog.map(({ _meta: _, ...tool }) => tool)];
  }

  async #call(
    session: Session,
    name: string,
    args: unknown,
    callId: string,
    signal?: AbortSignal,
  ): Promise<{ result: NativeToolResult; isError: boolean }> {
    const input =
      args && typeof args === "object" && !Array.isArray(args)
        ? (args as Record<string, unknown>)
        : {};
    switch (name) {
      case "list_projects":
        return json({
          projects: this.#options.projects().map((project) => ({
            ...describe(project),
            current: project.id === session.projectId,
          })),
        });
      case "open_project": {
        const value = typeof input.project === "string" ? input.project : "";
        const project =
          this.#options
            .projects()
            .find((candidate) => candidate.id === value) ??
          (path.isAbsolute(value) || value.startsWith("file:")
            ? await this.#projectAt(value)
            : undefined);
        if (!project)
          return failure(
            `No OhMyGame project has the ID or contains the folder ${value}. Call list_projects to see them.`,
          );
        session.explicit = true;
        await this.#bind(session, project.id);
        return json(describe(project));
      }
      case "get_project": {
        const project = this.#project(session);
        return project ? json(describe(project)) : failure(noProject());
      }
      case "get_job":
      case "wait_job":
      case "cancel_job":
        return this.#jobCall(name, input);
    }
    if (isPluginToolName(name) && this.#options.pluginTools) {
      const project = this.#project(session);
      if (!project) return failure(noProject());
      const tools = await this.#options.pluginTools(project);
      if (!tools.some((tool) => tool.name === name))
        return failure(
          `Tool ${name} is not available for project ${project.name}. Its plugin may be off, not allowed in this project, or not installed.`,
        );
      return new ToolBridge(tools, this.#options.toolHooks?.(project), "external").call(name, input, callId, signal);
    }
    if (!(EXTERNAL_PROJECT_TOOLS as readonly string[]).includes(name))
      return failure(`Tool ${name} is not available`);
    const project = this.#project(session);
    if (!project) return failure(noProject());
    const tools = publicTools(await this.#options.tools(project, session.id));
    if (!tools.some((tool) => tool.name === name))
      return failure(
        `Tool ${name} is not available for project ${project.name} (${project.type}). ${UNAVAILABLE_HINTS[name] ?? ""}`.trim(),
      );
    const bridge = new ToolBridge(tools, this.#options.toolHooks?.(project), "external");
    if (!JOB_TOOLS.has(name)) return bridge.call(name, input, callId, signal);
    // 任务在请求结束时会持续运行：提供者可能已经为它收费。
    const controller = new AbortController();
    const job: Job = {
      id: randomUUID(),
      tool: name,
      projectId: project.id,
      status: "running",
      controller,
      done: Promise.resolve(),
    };
    job.done = bridge
      .call(name, input, callId, controller.signal)
      .then((outcome) => {
        job.outcome = outcome;
        if (job.status === "running")
          job.status = outcome.isError ? "failed" : "succeeded";
        job.finishedAt = this.#now();
      });
    this.#jobs.set(job.id, job);
    return this.#settle(job, this.#options.waitMs ?? DEFAULT_WAIT_MS);
  }

  async #jobCall(
    name: "get_job" | "wait_job" | "cancel_job",
    input: Record<string, unknown>,
  ) {
    const job =
      typeof input.jobId === "string" ? this.#jobs.get(input.jobId) : undefined;
    if (!job)
      return failure(
        "Generation job not found. Jobs end when OhMyGame closes.",
      );
    if (name === "cancel_job" && job.status === "running") {
      job.status = "cancelled";
      job.finishedAt = this.#now();
      job.controller.abort(CANCEL_GENERATION);
    }
    if (name !== "wait_job") return this.#settle(job, 0);
    const seconds =
      typeof input.timeoutSeconds === "number"
        ? Math.min(Math.max(input.timeoutSeconds, 1), 45)
        : undefined;
    return this.#settle(
      job,
      seconds !== undefined
        ? seconds * 1_000
        : (this.#options.waitMs ?? DEFAULT_WAIT_MS),
    );
  }

  async #settle(
    job: Job,
    waitMs: number,
  ): Promise<{ result: NativeToolResult; isError: boolean }> {
    if (job.status === "running" && waitMs > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        job.done,
        new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs))),
      ]);
      clearTimeout(timer);
    }
    if (job.status === "running")
      return {
        result: {
          content: [
            {
              type: "text",
              text: `${job.tool} is still running as job ${job.id}. Call wait_job with {"jobId":"${job.id}"} to wait for the result.`,
            },
          ],
        },
        isError: false,
      };
    if (job.status === "cancelled")
      return failure(`Job ${job.id} was cancelled`);
    return job.outcome ?? failure(`Job ${job.id} ended without a result`);
  }
}

/** 插件工具是 `publisher__name__tool`； OhMyGame 的自有工具从不包含 `__`。 */
function isPluginToolName(name: string): boolean {
  return /^[a-z0-9-]+__[a-z0-9-]+__[a-z0-9_]+$/.test(name);
}

function publicTools(tools: readonly ToolDefinition[]): ToolDefinition[] {
  return tools.filter((tool) =>
    (EXTERNAL_PROJECT_TOOLS as readonly string[]).includes(tool.name),
  );
}

function describe(project: ProjectState) {
  return {
    id: project.id,
    name: project.name,
    type: project.type,
    workspacePath: project.workspacePath,
  };
}

function clientName(message: unknown): string | undefined {
  const params = message && typeof message === "object" ? (message as { params?: unknown }).params : undefined;
  const info = params && typeof params === "object" ? (params as { clientInfo?: unknown }).clientInfo : undefined;
  const name = info && typeof info === "object" ? (info as { name?: unknown }).name : undefined;
  return typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : undefined;
}

function method(message: unknown): unknown {
  return message && typeof message === "object"
    ? (message as { method?: unknown }).method
    : undefined;
}

function jobSchema(
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      jobId: {
        type: "string",
        minLength: 1,
        description: "The jobId a generation tool returned",
      },
      ...extra,
    },
    required: ["jobId"],
    additionalProperties: false,
  };
}

function noProject(): string {
  return "No OhMyGame project is selected. Work in a project folder, or call list_projects and open_project.";
}

function json(value: unknown): { result: NativeToolResult; isError: boolean } {
  return {
    result: {
      content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    },
    isError: false,
  };
}

function failure(text: string): { result: NativeToolResult; isError: boolean } {
  return { result: { content: [{ type: "text", text }] }, isError: true };
}
