import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// Windows 上 npm 将 CLI 安装为 .cmd 脚本，Node 只能通过 cmd.exe 启动这种脚本，传参存在风险。脚本通常通过 Node 执行一个 JavaScript 文件或包内程序。对于 npm 安装的智能体，直接启动目标文件。

/** 程序和主参数是 npm `.cmd` shim运行，或者 undefined 用于其他任何操作。 */
export function npmShimTarget(shim: string, env: Record<string, string | undefined> = process.env): { file: string; args: string[] } | undefined {
  if (!/\.cmd$/i.test(shim)) return undefined;
  let text: string;
  try {
    if (statSync(shim).size > 4096) return undefined;
    text = readFileSync(shim, "utf8");
  } catch {
    return undefined;
  }
  // `"%dp0%\node_modules\pkg\cli.js" %*`，或来自老 npm 的 `"%~dp0\…"`。
  const match = /"%~?dp0%?\\([^"%]+)"\s+%\*/.exec(text);
  if (!match) return undefined;
  const directory = path.dirname(shim);
  const target = path.resolve(directory, ...match[1]!.split("\\"));
  if (!existsSync(target)) return undefined;
  if (/\.exe$/i.test(target)) return { file: target, args: [] };
  // 另一个解释器，如sh，在 `_prog` 中命名；只有节点运行。
  const programs = [...text.matchAll(/SET\s+"_prog=([^"]*)"/gi)].map((found) => found[1]!);
  if (!programs.every((program) => /(?:^|\\)node(?:\.exe)?$/i.test(program))) return undefined;
  const node = [directory, ...(env.PATH ?? env.Path ?? "").split(path.delimiter)]
    .filter(Boolean)
    .map((folder) => path.join(folder, "node.exe"))
    .find((file) => existsSync(file));
  return node ? { file: node, args: [target] } : undefined;
}

/** `binaryPath` 的起始点是： npm shim在 Windows 上的目标，否则路径本身。 */
export function launchCommand(binaryPath: string, args: readonly string[], env: Record<string, string | undefined>): { file: string; args: string[] } {
  const target = process.platform === "win32" ? npmShimTarget(binaryPath, env) : undefined;
  return target ? { file: target.file, args: [...target.args, ...args] } : { file: binaryPath, args: [...args] };
}
