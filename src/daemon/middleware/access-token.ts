import type { Readable } from "node:stream";

const MAX_TOKEN_CHARS = 4_096;

/**
 * 取出守护进程开始的进入符号。
 * 桌面应用将其写入 stdin，因为同一用户的其他进程可以读取一个进程的启动环境；一个自发启动的守护进程可能仍然会在 `OHMYGAME_DAEMON_TOKEN` 中给出。
 * 无论哪种方式，它都会离开环境，守护进程开始继承环境。
 */
export async function takeAccessToken(environment: NodeJS.ProcessEnv, input: Readable): Promise<string | undefined> {
  const fromEnvironment = environment.OHMYGAME_DAEMON_TOKEN;
  const fromInput = environment.OHMYGAME_DAEMON_TOKEN_STDIN === "1";
  delete environment.OHMYGAME_DAEMON_TOKEN;
  delete environment.OHMYGAME_DAEMON_TOKEN_STDIN;
  if (!fromInput) return fromEnvironment;
  let token = "";
  for await (const chunk of input.setEncoding("utf8")) {
    token += chunk;
    if (token.length > MAX_TOKEN_CHARS) throw new Error("The daemon access token is too long");
  }
  // 发送一个符号的应用绝不能得到一个接受请求的守护进程，而不需要一个。
  if (!token) throw new Error("The daemon access token was not received");
  return token;
}
