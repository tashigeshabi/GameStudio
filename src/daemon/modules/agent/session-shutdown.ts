import type { AgentSession } from "@earendil-works/pi-coding-agent";

/** 分会话的扩展要多久才能被处理掉。 */
export const EXTENSION_SHUTDOWN_MS = 5_000;

/**
 * 停止会话的工作并告诉其扩展已结束。永远无法完成的扩展不能让对话或守护进程等待。
 */
export async function shutDownExtensions(session: Pick<AgentSession, "abort" | "extensionRunner">): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await session.abort();
    await Promise.race([
      session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }),
      new Promise((resolve) => { timer = setTimeout(resolve, EXTENSION_SHUTDOWN_MS); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pi 自己的 `dispose` 表示会话的扩展已结束，而会话的扩展会一直听的话会将会话的全部记录记录保存在记忆中。然后处理后返回一个承诺，承诺一旦消失就解决。
 */
export function shutDownExtensionsOnDispose(session: Pick<AgentSession, "abort" | "dispose" | "extensionRunner">): void {
  const dispose = session.dispose.bind(session);
  let closing: Promise<void> | undefined;
  session.dispose = () => (closing ??= (async () => {
    try {
      await shutDownExtensions(session);
    } catch {
      console.warn("Could not shut down a session's extensions");
    } finally {
      dispose();
    }
  })());
}
