/**
 * App所有本地二进制不得凌驾于项目自身的依赖，守护进程本身的设置，如它的访问符，则不能用于项目代码。
 */
export function projectProcessEnvironment(environment: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const result = { ...environment };
  delete result.ESBUILD_BINARY_PATH;
  for (const name of Object.keys(result)) {
    const key = name.toUpperCase();
    if (key.startsWith("OHMYGAME_") || key === "DAEMON_HOST" || key === "DAEMON_PORT") delete result[name];
  }
  return result;
}
