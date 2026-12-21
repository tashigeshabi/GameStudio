import path from "node:path";

/** 匹配 Vite 的优先级，不替换由父提供的变量。 */
export function loadEnvironmentFiles(
  repositoryRoot: string,
  mode: "development" | "production",
): void {
  for (const file of [
    `.env.${mode}.local`,
    `.env.${mode}`,
    ".env.local",
    ".env",
  ]) {
    try {
      process.loadEnvFile(path.join(repositoryRoot, file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
