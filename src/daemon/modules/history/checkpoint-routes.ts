import { isUtf8 } from "node:buffer";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type {
  CheckpointFile,
  CheckpointFileView,
  CheckpointHistory,
  CheckpointUndoRequest,
  ProjectState,
} from "@/shared/contracts/contracts.js";
import type { RuntimeEventBus } from "@/shared/contracts/events.js";
import { CheckpointNotFoundError, type AgentManager } from "@/daemon/modules/agent/agent.js";
import { workspaceMediaInfo } from "@/daemon/modules/project/workspace.js";
import type { ConversationManager } from "@/daemon/modules/chat/conversations.js";
import type { ProjectManager } from "@/daemon/modules/project/project.service.js";
import type { PreviewManager } from "@/daemon/modules/preview/preview.js";
import {
  CheckpointConflictError,
  CheckpointIncompleteError,
  CheckpointStore,
} from "./checkpoints.js";
import { CheckpointFileTooLargeError } from "./checkpoint-objects.js";
import { ProjectWriteError, ProjectWrites } from "@/daemon/modules/project/project-writes.js";
import {
  turnRange,
  type StoredCheckpointUndone,
} from "./checkpoint-extension.js";
import {
  readWorkspaceNotice,
  writeWorkspaceNotice,
} from "@/daemon/modules/project/workspace-notice.js";
import { migrateProjectLayout } from "@/daemon/modules/project/project-layout.js";

export function registerCheckpointRoutes(
  app: FastifyInstance,
  options: {
    store: CheckpointStore;
    writes: ProjectWrites;
    projects: ProjectManager;
    conversations: ConversationManager;
    agents: AgentManager;
    previews: PreviewManager;
    events: RuntimeEventBus;
    busy: (id: string) => boolean;
    pageToolRunning: (projectId: string, plugin: string, panel: string) => boolean;
    snapshot: (project: ProjectState) => Promise<string>;
    /** 记录一个插件更改未录入，或丢出。呼叫者持有工作区。 */
    settle: (project: ProjectState) => Promise<void>;
    /** 要保持整体的快照：那些项目的对话和插件会从一个时间开始更改名称。时间也随之改变，也开始于它之前的转折。 */
    history: (project: ProjectState, before?: number) => Promise<{ named: Set<string>; turns: number }>;
  },
) {
  const { store, writes, projects, conversations, agents, previews, events } =
    options;
  // 取消在等待生成时仍然可用。
  // 插件命令和撤消更改时也会这样；插件页面的存储和列表不是工作区文件。
  // 保存调制值，其草稿不是工作区文件，在快照时移动。
  // 一个请示模型的插件，或者制作一个图像或音频，在项目中不写，可能要花几分钟；一个添加到项目媒体中，只写它自己的新文件在那里。
  // 一个面板的助手会像命令一样，为每个工具调用工作区。
  const exempt = (url: string) =>
    /\/checkpoints\/|\/events(?:\?|$)/.test(url) ||
    /\/cancel(?:\?|$)/.test(url) ||
    /\/plugin-(?:commands|changes|storage|panels|page-tools|models|library|media)(?:\/|\?|$)/.test(url);
  // 路由：一个生的 URL 可以另拼路径。Screenshot答复不会触动工作区，即使它们在插件命令中到达。
  const exemptRequest = (request: FastifyRequest) => {
    const route = request.routeOptions.url ?? "";
    // 项目清除会获得自己的工作区锁。
    if (request.method === "DELETE" && route === "/projects/:projectId") return true;
    if (exempt(request.url) || /^\/projects\/:projectId\/(?:tuning|plugin-changes|plugin-panel-captures|plugin-assistant)(?:\/|$)/.test(route)) return true;
    // 复制插件到项目中，或者删除副本，则将工作区作为插件更改。
    if (route === "/projects/:projectId/plugins/:publisher/:name/fork") return true;
    if (!route.startsWith("/projects/:projectId/plugin-files/")) return false;
    // 这些写作会自己拿走工作区，或者加入工具持有。
    if (request.method !== "GET" && request.method !== "HEAD") return true;
    // 其他读取正常等待。所声称的页面工具必须能够阅读，而无需等待自己的调用者来释放工作区。
    const panel = request.headers["x-plugin-panel"];
    const { projectId, publisher, name } = request.params as { projectId: string; publisher: string; name: string };
    return typeof panel === "string" && options.pageToolRunning(projectId, `${publisher}/${name}`, panel);
  };
  app.addHook("preHandler", async (request, reply) => {
    const id = (request.params as { projectId?: string }).projectId;
    if (!id) return;
    reply.header("x-workspace-version", writes.version(id));
    if (exemptRequest(request)) return;
    try {
      const project = projects.get(id);
      if (
        project &&
        (request.method !== "GET" ||
          /\/(?:canvas|preview)(?:\/|\?|$)/.test(request.url)) &&
        (await store.unfinished(project))
      ) {
        return reply.code(409).send({
          error:
            "Recover the interrupted file restore before changing this workspace.",
          code: "workspace_recovery",
        });
      }
      if (/\/conversations(?:\/|\?|$)/.test(request.url)) {
        if (
          request.method !== "GET" &&
          writes.isMutating(id) &&
          !agents.isProjectBusy(id)
        )
          throw new ProjectWriteError(
            "Another workspace operation is running.",
            "workspace_busy",
          );
        if (request.method !== "GET")
          writes.assertVersion(
            id,
            request.headers["x-workspace-version"] as string | undefined,
          );
        return;
      }
      // 进入排水槽集前等待：关闭轮次的快照需要此集空置，而 publish/build 则需要该快照完成。
      if (/\/(?:publish|build)(?:\?|$)/.test(request.url))
        await agents.turnsClosed(id);
      // 导出读取当前工作区，包括未观察到其版本的项目列表。仍然在恢复前排空。
      const read = request.method === "GET" || request.method === "HEAD" ||
        (request.method === "POST" && request.routeOptions.url === "/projects/:projectId/export");
      writes.track(
        request,
        await writes.enter(
          id,
          read,
          read ? undefined : (request.headers["x-workspace-version"] as string | undefined),
        ),
      );
    } catch (cause) {
      return failure(cause, reply);
    }
  });

  app.addHook("onSend", async (request, reply) => {
    const id = (request.params as { projectId?: string }).projectId;
    // 普通读取的内容属于其预处理器版本。恢复可以在处理器解决后，然后再发送此响应。
    if (id && exemptRequest(request))
      reply.header("x-workspace-version", writes.version(id));
  });

  /**
   * 项目，谈话和快照都绕着一个弯，因为对话的当前分支给他们取名。
   * 用户清理项目文件历史前开始的转折没有留下，而且被说成是对话所言；一个商店在被要求时，因为另一个原因失去了一个商店，用自己的词回答。
   */
  async function target(
    projectId: string,
    conversationId: string,
    turnId: string,
  ) {
    const project = projects.get(projectId);
    if (!project)
      throw Object.assign(new Error("Project not found"), { statusCode: 404 });
    const conversation = await conversations.get(project, conversationId);
    if (!conversation)
      throw Object.assign(new Error("Conversation not found"), {
        statusCode: 404,
      });
    const entries = (await conversations.view(project, conversation)).getBranch();
    const range = turnRange(entries, turnId);
    if (!range) throw new CheckpointNotFoundError();
    // 明确而有意地将最近的对象保留在宽限期内。这不会使旧的转折再次被推翻：持久的明确边界是真理的来源，即使其物体仍然存在。
    const taken = Date.parse(entries.find((entry) => entry.id === turnId)?.timestamp ?? "");
    const clearedBefore = await store.cleared(project);
    if (clearedBefore !== undefined && taken < clearedBefore)
      throw Object.assign(
        new Error("The file history of this turn was cleared"),
        { statusCode: 404, code: "checkpoint_cleared" },
      );
    return { project, conversation, range };
  }

  type AfterUnlock = (notify: () => void) => void;
  type WorkspaceChange = {
    kind: "undo" | "reapply" | "restore" | "recovery";
    checkpointId?: string;
    conversationId?: string;
  };

  async function announce(
    project: ProjectState,
    changed: string[],
    context: WorkspaceChange,
    afterUnlock: AfterUnlock,
    incomplete = false,
  ) {
    const { checkpointId, conversationId } = context;
    const recovery = incomplete || context.kind === "recovery";
    const restore = context.kind === "restore";
    const version = writes.changed(project.id);
    // 在以后的每个模型请求中，包括重新启动后加载的其他对话和会话，都注入一个持久的项目通知。
    const content = `The user ${recovery ? "recovered an interrupted file restore" : restore ? "restored the workspace and rewound one conversation" : context.kind === "reapply" ? "reapplied previously undone file changes" : "undid file changes from an earlier turn"}. ${restore ? "Other conversations were preserved." : "The conversation was preserved."} Inspect the current files before continuing. Changed workspace paths: ${JSON.stringify(changed)}.`;
    try {
      await writeWorkspaceNotice(project, content, version);
    } finally {
      // 即使是通知 I/O 错误也必须在文件突变后使编辑器无效。
      afterUnlock(() =>
        events.publish(
          project.id,
          "workspace.restored",
          {
            version,
            changed,
            ...(recovery ? { recovery } : {}),
            ...(checkpointId ? { checkpointId } : {}),
          },
          conversationId ? { conversationId } : undefined,
        ),
      );
    }
  }
  const assertIdle = (id: string) => {
    if (agents.isProjectBusy(id) || options.busy(id))
      throw new ProjectWriteError(
        "Wait for agents, generation jobs and publishing to finish before undoing files.",
        "workspace_busy",
      );
  };

  type CheckpointParams = {
    projectId: string;
    conversationId: string;
    checkpointId: string;
  };
  const checkpointBase =
    "/projects/:projectId/conversations/:conversationId/checkpoints/:checkpointId";

  async function protect<T>(
    projectId: string,
    operation: (
      project: ProjectState,
      track: (changed: string[]) => void,
      afterUnlock: AfterUnlock,
    ) => Promise<T>,
    context: WorkspaceChange,
  ): Promise<T> {
    const { kind } = context;
    // 关闭轮次本身可能需要写锁来进行最后的快照。
    await agents.turnsClosed(projectId);
    const notifications: Array<() => void> = [];
    const afterUnlock: AfterUnlock = (notify) => notifications.push(notify);
    try {
      return await writes.exclusive(projectId, async () => {
        assertIdle(projectId);
        const project = projects.get(projectId);
        if (!project)
          throw Object.assign(new Error("Project not found"), {
            statusCode: 404,
          });
        if (kind !== "recovery" && (await store.unfinished(project)))
          throw new ProjectWriteError(
            "Recover the interrupted file restore first.",
            "workspace_busy",
          );
        // 稍后录制的插件更改也会抓住这个，并取消它会收回这个。已输入一个未完成的恢复，并且没有留下任何内容。
        if (kind !== "recovery") await options.settle(project);
        await previews.stop(project);
        const previousNotice = await readWorkspaceNotice(project);
        const changed = new Set<string>();
        let incomplete = false;
        let announced = false;
        await writeWorkspaceNotice(
          project,
          `A workspace ${kind} was requested. Inspect current files before continuing.`,
        );
        try {
          const result = await operation(
            project,
            (paths) => paths.forEach((file) => changed.add(file)),
            afterUnlock,
          );
          // compat：自β.5.5起，从β.7和2026-12-06。中移除。之前的检查站可以带回 `.data/`。
          if (changed.size > 0) await migrateProjectLayout(project.workspacePath);
          if (changed.size > 0 || kind === "recovery" || kind === "restore") {
            announced = true;
            await announce(project, [...changed], context, afterUnlock);
          } else
            await writeWorkspaceNotice(
              project,
              previousNotice ??
                "The workspace and conversation were preserved.",
              writes.version(project.id),
            );
          return result;
        } catch (cause) {
          incomplete = cause instanceof CheckpointIncompleteError;
          if (!announced && (incomplete || changed.size > 0))
            await announce(
              project,
              [...changed],
              context,
              afterUnlock,
              incomplete,
            );
          else if (!announced)
            await writeWorkspaceNotice(
              project,
              previousNotice ??
                "The workspace operation was refused or rolled back.",
              writes.version(project.id),
            );
          throw cause;
        } finally {
          if (changed.size > 0 || incomplete) {
            agents.invalidateProjectSessions(project.id);
            await projects.refreshPreviewReadiness(project.id);
            await projects.touch(project.id);
          }
        }
      });
    } finally {
      // 编辑器立即对这些事件作出反应；他们的读数必须在工作区锁定和元数据清理完成后才能开始。
      for (const notify of notifications) notify();
    }
  }

  app.get<{ Params: CheckpointParams }>(
    `${checkpointBase}/changes`,
    async (request, reply) => {
      try {
        await agents.turnsClosed(request.params.projectId);
        const { project, range } = await target(
          request.params.projectId,
          request.params.conversationId,
          request.params.checkpointId,
        );
        const changes =
          (await store.summarize(project, range.before, range.after)).items ??
          [];
        if (agents.isProjectBusy(project.id) || options.busy(project.id))
          return { changes };
        const now = await options.snapshot(project);
        const differing = async (commit: string) =>
          new Set(
            (await store.diff(project, commit, now)).map(
              (change) => change.path,
            ),
          );
        const [sinceEnd, sinceStart] = await Promise.all([
          differing(range.after),
          differing(range.before),
        ]);
        return {
          changes: changes.map((change) => ({
            ...change,
            state: !sinceEnd.has(change.path)
              ? "applied"
              : !sinceStart.has(change.path)
                ? "undone"
                : "changed",
          })),
        };
      } catch (cause) {
        return failure(cause, reply);
      }
    },
  );

  app.get<{ Params: CheckpointParams; Querystring: { path?: string } }>(
    `${checkpointBase}/file`,
    async (request, reply) => {
      if (!request.query.path)
        return reply.code(400).send({ error: "File path is required" });
      try {
        const { project, range } = await target(
          request.params.projectId,
          request.params.conversationId,
          request.params.checkpointId,
        );
        const filePath = request.query.path;
        const change = (
          await store.diff(project, range.before, range.after)
        ).find((change) => change.path === filePath);
        if (!change) return reply.code(404).send({ error: "File not found" });
        const media = Boolean(workspaceMediaInfo(filePath));
        const side = async (
          commit: string,
          held: boolean,
        ): Promise<CheckpointFile | null> => {
          if (!held) return null;
          if (media) return { binary: true };
          try {
            const content = await store.read(
              project,
              commit,
              filePath,
              256 * 1024,
            );
            if (!content) return null;
            if (!isUtf8(Buffer.from(content)) || content.includes(0))
              return { binary: true };
            return {
              binary: false,
              content: Buffer.from(content).toString("utf8"),
            };
          } catch (cause) {
            if (cause instanceof CheckpointFileTooLargeError) {
              let content = cause.preview;
              // UTF -8 代码点可能跨越显示边界。
              for (let cut = 0; cut <= 3 && !isUtf8(content); cut++)
                content = cause.preview.subarray(
                  0,
                  cause.preview.length - cut - 1,
                );
              return isUtf8(content) && !content.includes(0)
                ? {
                    binary: false,
                    content: content.toString("utf8"),
                    truncated: true,
                  }
                : { binary: true, truncated: true };
            }
            throw cause;
          }
        };
        const [before, after] = await Promise.all([
          side(range.before, change.kind !== "added"),
          side(range.after, change.kind !== "removed"),
        ]);
        return { path: filePath, before, after } satisfies CheckpointFileView;
      } catch (cause) {
        return failure(cause, reply);
      }
    },
  );

  for (const direction of ["undo", "reapply"] as const)
    app.post<{ Params: CheckpointParams; Body: CheckpointUndoRequest }>(
      `${checkpointBase}/${direction}`,
      {
        schema: {
          body: {
            type: "object",
            additionalProperties: false,
            properties: {
              conflicts: { enum: ["keep", "overwrite"] },
              expected: { type: "array", items: { type: "string" } },
            },
          },
        },
      },
      async (request, reply) => {
        const { conflicts, expected } = request.body ?? {};
        if (conflicts === "overwrite" && !expected)
          return reply
            .code(400)
            .send({ error: "The files to overwrite are required" });
        try {
          // 翻转文件历史被清除的轮次，没有东西可以放回去，或者重新申请。
          await target(
            request.params.projectId,
            request.params.conversationId,
            request.params.checkpointId,
          );
          return await protect(
            request.params.projectId,
            async (project, track, afterUnlock) => {
              const conversation = await conversations.get(
                project,
                request.params.conversationId,
              );
              if (!conversation)
                throw Object.assign(new Error("Conversation not found"), {
                  statusCode: 404,
                });
              const changeFiles = async (
                range: { before: string; after: string },
                state?: StoredCheckpointUndone,
              ) => {
                let pending = new Map(Object.entries(state?.reapply ?? {}));
                if (state && state.reapply === undefined) {
                  // 旧记录缺少路径目标。只有路径仍然在抓图前被确认为无法猜测的已撤销。
                  const now = await store.snapshot(project);
                  const changed = new Set(
                    (await store.diff(project, range.before, now)).map(
                      (file) => file.path,
                    ),
                  );
                  pending = new Map(
                    (await store.diff(project, range.before, range.after))
                      .filter((file) => !changed.has(file.path))
                      .map((file) => [file.path, state.previous]),
                  );
                }
                const result = await store.undo(project, range, {
                  ...(direction === "reapply"
                    ? { reapply: Object.fromEntries(pending) }
                    : {}),
                  conflicts:
                    conflicts === "overwrite"
                      ? { overwrite: expected! }
                      : conflicts,
                });
                track(result.changed);
                const kept = result.conflicts.filter(
                  (file) => !result.changed.includes(file),
                );
                if (direction === "reapply")
                  for (const file of pending.keys()) {
                    if (!kept.includes(file)) pending.delete(file);
                  }
                // AgentManager 拥有Undo目标累积；单独重新应用可删除已恢复或已经匹配的目标。
                let remaining = 0;
                if (
                  pending.size ||
                  (direction === "undo" && result.changed.length)
                ) {
                  const turnPaths = new Set(
                    (await store.diff(project, range.before, range.after)).map(
                      (file) => file.path,
                    ),
                  );
                  // 忽略的冲突在当前的diff中不存在，但仍然被这一行动所保持。
                  const remainingPaths = new Set(
                    kept.filter((file) => turnPaths.has(file)),
                  );
                  for (const file of await store.diff(
                    project,
                    range.before,
                    await store.snapshot(project),
                  ))
                    if (turnPaths.has(file.path)) remainingPaths.add(file.path);
                  remaining = remainingPaths.size;
                }
                return {
                  ...result,
                  kept: remaining,
                  ...(direction === "reapply"
                    ? { reapply: Object.fromEntries(pending) }
                    : {}),
                  conflicts: kept,
                };
              };
              const result = await agents.undoCheckpoint(
                project,
                conversation,
                request.params.checkpointId,
                changeFiles,
                direction,
              );
              if (result.changed.length || !result.conflicts.length)
                afterUnlock(() => {
                  const status = {
                    checkpointId: request.params.checkpointId,
                    kept: result.kept ?? result.conflicts.length,
                  };
                  const scope = { conversationId: conversation.summary.id };
                  const undone = Object.keys(result.reapply ?? {}).length > 0;
                  if (direction === "undo")
                    events.publish(
                      project.id,
                      "workspace.undone",
                      { ...status, ...(!undone ? { undone: false } : {}) },
                      scope,
                    );
                  else
                    events.publish(
                      project.id,
                      "workspace.reapplied",
                      { ...status, undone },
                      scope,
                    );
                });
              return {
                changed: result.changed,
                conflicts: result.conflicts,
                undone: Object.keys(result.reapply ?? {}).length > 0,
                kept: result.kept,
              };
            },
            { kind: direction },
          );
        } catch (cause) {
          if (cause instanceof CheckpointConflictError) {
            const blocked = cause.blocked.length > 0;
            return reply.code(409).send({
              error: cause.message,
              conflicts:
                conflicts === "overwrite" && blocked
                  ? cause.blocked
                  : cause.conflicts,
              ...(blocked ? { blocked: true } : {}),
            });
          }
          return failure(cause, reply);
        }
      },
    );

  app.post<{ Params: CheckpointParams }>(
    `${checkpointBase}/restore`,
    async (request, reply) => {
      try {
        await protect(
          request.params.projectId,
          async (project, track) => {
            const conversation = await conversations.get(
              project,
              request.params.conversationId,
            );
            if (!conversation)
              throw Object.assign(new Error("Conversation not found"), {
                statusCode: 404,
              });
            await agents.restoreCheckpoint(
              project,
              conversation,
              request.params.checkpointId,
              async (commit, rewind) => {
                const result = await store.restore(project, commit, rewind);
                track(result.changed);
                return result.previous;
              },
            );
          },
          {
            kind: "restore",
            checkpointId: request.params.checkpointId,
            conversationId: request.params.conversationId,
          },
        );
        return reply.code(204).send();
      } catch (cause) {
        return failure(cause, reply);
      }
    },
  );

  // 用户手写文件历史。工作区中没有任何内容被读写，被删除的不是编辑器：转动文件列表，以及当它们完成时它会请求它。
  const historyTime = { type: "integer", minimum: 0 };
  app.get<{ Params: { projectId: string }; Querystring: { before?: string } }>(
    "/projects/:projectId/checkpoints/history",
    {
      schema: {
        // 查询字符串是文本：其数字读作下面的时间。
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: { before: { type: "string", pattern: "^[0-9]{1,16}$" } },
        },
      },
    },
    async (request, reply) => {
      try {
        const project = projects.get(request.params.projectId);
        if (!project)
          throw Object.assign(new Error("Project not found"), {
            statusCode: 404,
          });
        const before = request.query.before === undefined ? undefined : Number(request.query.before);
        const history = await options.history(project, before);
        const usage = await store.usage(project, before === undefined ? undefined : async () => history.named);
        return {
          bytes: usage.held,
          // 时间：它释放前的历史是什么，以及无法再逆转的转折。
          ...(before === undefined
            ? {}
            : { removableBytes: usage.bytes, turns: history.turns }),
        } satisfies CheckpointHistory;
      } catch (cause) {
        return failure(cause, reply);
      }
    },
  );
  app.post<{ Params: { projectId: string }; Body: { before: number } }>(
    "/projects/:projectId/checkpoints/history/clear",
    {
      schema: {
        body: {
          type: "object",
          required: ["before"],
          additionalProperties: false,
          properties: { before: historyTime },
        },
      },
    },
    async (request, reply) => {
      const { projectId } = request.params;
      const { before } = request.body;
      try {
        // 用户最多现在只能选择一个时间：一个前面的路，就过去的一个路口来说，每个路口都要经过。
        if (before > Date.now())
          return reply.code(400).send({
            error: "The time to clear the file history before is ahead of now",
          });
        assertIdle(projectId);
        const project = projects.get(projectId);
        if (!project)
          throw Object.assign(new Error("Project not found"), {
            statusCode: 404,
          });
        const result = await store.clear(
          project,
          async () => (await options.history(project, before)).named,
          {
            before,
            // 至于一个小板：工作区，在这里或从编辑那里，工作是第一。
            proceed: () =>
              !!projects.get(projectId) &&
              !agents.isProjectBusy(projectId) &&
              !writes.isMutating(projectId) &&
              !options.busy(projectId),
          },
        );
        if (!result)
          throw new ProjectWriteError(
            "Wait for the workspace to be free before clearing its file history.",
            "workspace_busy",
          );
        // 公开对话显示那个时代的转折，是无法再逆转的转折。
        events.publish(project.id, "history.cleared", { before });
        return result;
      } catch (cause) {
        return failure(cause, reply);
      }
    },
  );

  app.get<{ Params: { projectId: string } }>(
    "/projects/:projectId/checkpoints/unfinished",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      try {
        return { unfinished: Boolean(await store.unfinished(project)) };
      } catch (cause) {
        return failure(cause, reply);
      }
    },
  );
  app.get<{ Params: { projectId: string } }>(
    "/projects/:projectId/checkpoints/unfinished/changes",
    async (request, reply) => {
      try {
        const project = projects.get(request.params.projectId);
        if (!project)
          return reply.code(404).send({ error: "Project not found" });
        const previous = await store.unfinished(project);
        if (!previous)
          return reply
            .code(404)
            .send({ error: "No restore or undo was left unfinished" });
        // 恢复期间允许检查；创意写作被屏蔽。
        const now = await writes.exclusive(project.id, () =>
          store.snapshot(project),
        );
        return { changes: await store.diff(project, now, previous) };
      } catch (cause) {
        return failure(cause, reply);
      }
    },
  );
  app.post<{ Params: { projectId: string } }>(
    "/projects/:projectId/checkpoints/unfinished/restore",
    async (request, reply) => {
      try {
        await protect(
          request.params.projectId,
          async (project, track) => {
            const previous = await store.unfinished(project);
            if (!previous)
              throw Object.assign(
                new Error("No restore or undo was left unfinished"),
                { statusCode: 404 },
              );
            await agents.restoreUnfinished(project, async () => {
              track((await store.restore(project, previous)).changed);
            });
          },
          { kind: "recovery" },
        );
        return reply.code(204).send();
      } catch (cause) {
        return failure(cause, reply);
      }
    },
  );
}

function failure(cause: unknown, reply: FastifyReply) {
  if (cause instanceof CheckpointConflictError)
    return reply.code(409).send({
      error: cause.message,
      code: "checkpoint_conflict",
      conflicts: cause.conflicts,
    });
  if (cause instanceof CheckpointIncompleteError)
    return reply.code(409).send({
      error: cause.message,
      code: "CHECKPOINT_INCOMPLETE",
    });
  if (cause instanceof CheckpointNotFoundError)
    return reply.code(404).send({ error: cause.message });
  const error = cause as { statusCode?: number; code?: string };
  return reply.code(error.statusCode ?? 409).send({
    error: cause instanceof Error ? cause.message : String(cause),
    ...(error.code ? { code: error.code } : {}),
  });
}
