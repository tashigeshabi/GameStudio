import { createPluginSetup, listArchivedConversations, listConversations, listPluginSetups, waitForRuntime } from "@/renderer/api/api.js";
import { pluginBuilderHash } from "@/renderer/app/routes.js";
import { NEW_PLUGIN_TITLE } from "@/shared/plugins/plugin-setup.js";

let opening: Promise<void> | undefined;
/** 提示在工作区的作曲者下次打开时，通过工作区进行。 */
const pendingPrompts = new Map<string, string>();

/** `openPluginBuilder` 的提示器离开工作区，一次。 */
export function takePendingBuilderPrompt(sessionId: string): string | undefined {
  const prompt = pendingPrompts.get(sessionId);
  pendingPrompts.delete(sessionId);
  return prompt;
}

/**
 * 打开插件 `pluginId` 的 AI 工作区，或者打开一个新的插件。一个 `prompt` 在其作曲中等待人物发送。
 */
export function openPluginBuilder(pluginId?: string, options: { prompt?: string } = {}): Promise<void> {
  // 要求给予工作区等待着已经在路上的开放，而不是被它迷路。
  if (opening && options.prompt) return opening.then(() => openPluginBuilder(pluginId, options));
  return opening ??= (async () => {
    await waitForRuntime();
    const sessions = await listPluginSetups();
    // 插件有一个工作区，就像一个项目，不管它从哪开始：它的最新，因为列表是最新的第一。
    // 一个新插件捡起一个工作区，却什么也没说，而不是留下另一个空的；一个命名失败的插件仍然说“ 新插件”，所以它的对话，存档的插件也被检查了。
    const existing = pluginId ? sessions.find(session => session.pluginId === pluginId)
      : await findAsync(sessions, async session => !session.pluginId && session.title === NEW_PLUGIN_TITLE && session.status === "idle"
        && (await Promise.all([listConversations(session.projectId), listArchivedConversations(session.projectId)]))
          .flat().every(conversation => conversation.messageCount === 0));
    const session = existing ?? await createPluginSetup(pluginId, pluginId ? "edit" : "create");
    if (options.prompt) pendingPrompts.set(session.id, options.prompt);
    window.location.hash = pluginBuilderHash(session.id);
  })().finally(() => { opening = undefined; });
}

async function findAsync<T>(items: readonly T[], test: (item: T) => Promise<boolean>): Promise<T | undefined> {
  for (const item of items) if (await test(item)) return item;
  return undefined;
}

/** 打开一个刚制作的工作区， `prompt` 正在等待它的作曲。 */
export function openPluginWorkspace(sessionId: string, prompt?: string): void {
  if (prompt) pendingPrompts.set(sessionId, prompt);
  window.location.hash = pluginBuilderHash(sessionId);
}

/** 记录的行数智能体得到一个请求修复它说什么。 */
const FIX_LOG_LINES = 30;

/**
 * 是什么要求插件的工作区智能体来修正它所安装的版本登录的内容：它的错误，最新的最后一个；英文，因为它的所有文本都发送到智能体。
 */
export function fixPluginPrompt(errors: readonly string[]): string {
  return [
    "The installed version of this plugin logged these errors. Find the cause in the draft, fix it, prepare it again, and say what you changed and how you checked it.",
    "",
    "```",
    ...errors.slice(-FIX_LOG_LINES),
    "```",
  ].join("\n");
}
