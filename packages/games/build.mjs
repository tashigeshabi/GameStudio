import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("./", import.meta.url);

/**
 * 浏览器帮助 SDK 旁边的游戏副本，用于它所玩的内置规则，由 adapterId。每个模块都是自己捆绑的，没有导入。
 */
export async function builtInGameResources() {
  const [{ build }, ts] = await Promise.all([import("esbuild"), import("typescript")]);
  const source = new URL("src/gomoku-board.ts", root);
  const [bundled, declaration] = await Promise.all([
    build({
      entryPoints: [fileURLToPath(source)],
      bundle: true,
      platform: "browser",
      format: "esm",
      target: "es2022",
      // 解析 SDK 来源，就像浏览器 SDK 构建时所做的那样。
      conditions: ["ohmygame-source"],
      write: false,
    }).then((result) => result.outputFiles[0].text),
    readFile(source, "utf8").then(
      (text) => ts.transpileDeclaration(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
    ),
  ]);
  return { gomoku: { "gomoku.js": bundled, "gomoku.d.ts": declaration } };
}
