/**
 * 包件的 Windows 构建没有控制台，所以写 stdout 或 stderr 可以失败： EPIPE 当管道消失， EBADF 当手柄无效。没有 `error` 的监听器，失败是无法排除的例外，结束主进程。
 */
export function ignoreBrokenStdio(streams: NodeJS.EventEmitter[] = [process.stdout, process.stderr]): void {
  for (const stream of streams) {
    stream.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE" && error.code !== "EBADF") throw error;
    });
  }
}
