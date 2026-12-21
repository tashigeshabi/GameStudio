import type { FastifyInstance } from "fastify";

/**
 * 守护进程pino选项。pino默认情况下将计算机名称添加到每行，并且经常包括人物名称。
 */
export function daemonLoggerOptions(stream?: { write(line: string): void }) {
  return {
    base: { pid: process.pid },
    ...(stream ? { stream } : {}),
  };
}

/**
 * 渲染器会投票守护进程，所以每个请求都有一个线条会隐藏什么。按路径模式记录一次失败的请求， IDs 并保留路径，守护进程不会预期的错错错错堆。
 */
export function logFailedRequests(app: FastifyInstance): void {
  const unexpected = new WeakMap<object, Error>();
  app.addHook("onError", async (request, _reply, error) => {
    if ((error.statusCode ?? 500) >= 500) unexpected.set(request, error);
  });
  app.addHook("onResponse", async (request, reply) => {
    if (reply.statusCode < 400) return;
    const details = {
      method: request.method,
      route: request.routeOptions.url ?? "(no route)",
      statusCode: reply.statusCode,
      responseTime: Math.round(reply.elapsedTime),
    };
    if (reply.statusCode < 500) {
      request.log.warn(details, "Request returned an error");
      return;
    }
    const error = unexpected.get(request);
    request.log.error(
      error ? { ...details, err: error } : details,
      "Request failed",
    );
  });
}
