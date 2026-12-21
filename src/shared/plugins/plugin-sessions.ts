/** API 2.5原生：只有应用主机提供课程资助。 */
export interface SessionTarget {
  projectId: string;
  conversationId: string;
}

export type PluginSessionRequest =
  | { operation: "projects" }
  | { operation: "conversations" | "create"; projectId: string }
  | ({ operation: "read" | "settings" } & SessionTarget)
  | ({ operation: "stop"; turnId?: string } & SessionTarget)
  | ({
      operation: "model";
      model: { provider: string; id: string };
    } & SessionTarget)
  | ({
      operation: "reasoning";
      model: { provider: string; id: string };
      level: string;
    } & SessionTarget)
  | ({ operation: "send"; text: string } & SessionTarget)
  | { operation: "events"; projectId: string; after?: string; waitMs?: number };

export interface PluginSessionMessage {
  id: string;
  turnId: string;
  role: "user" | "assistant";
  text: string;
  source?: { plugin: string };
  /** 即使在文本为空时，助理结果也会保留。 */
  status?: "inProgress" | "completed" | "cancelled" | "interrupted" | "failed";
  error?: { message: string; code?: string };
}

export interface PluginSessionResults {
  /** API 2.6：为本次对话的账户配置，可见模型。 */
  settings: {
    models: {
      provider: string;
      id: string;
      name: string;
      providerName: string;
      levels: string[];
    }[];
    model?: { provider: string; id: string };
    level?: string;
    busy: boolean;
    loading: boolean;
    truncated: boolean;
  };
  model: { changed: true };
  reasoning: { changed: true };
  projects: { projects: { id: string; name: string }[]; truncated: boolean };
  conversations: {
    conversations: { id: string; title: string }[];
    truncated: boolean;
  };
  create: { id: string };
  read: {
    messages: PluginSessionMessage[];
    truncated: boolean;
    status: string;
    /** 有待作出决定者必须是 OhMyGame 中的人。 */
    needsApproval: boolean;
    cursor: string;
  };
  /** 接受，而不是完成。丢失回复后，永远不要自动重试。 */
  send: { turnId: string };
  stop: { stopped: boolean };
  events: {
    cursor: string;
    /** 重新读取快照：光标比此守护进程或重播缓冲器早。 */
    reset: boolean;
    events: {
      type: string;
      conversationId?: string;
      turnId?: string;
      timestamp: string;
    }[];
  };
}

export interface PluginSessions {
  /** 取消放弃请求；接受的智能体转折继续。 */
  request<R extends PluginSessionRequest>(
    request: R,
    options?: { signal?: AbortSignal },
  ): Promise<PluginSessionResults[R["operation"]]>;
}
