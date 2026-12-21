// `bun run plugin:check <folder>`：请检查 npm 从插件目录中将公布什么，页面组件的合同从源中读取。当出错时，退出 1。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkFolder as checkFolderWith, checkPlugin as checkPluginWith, type PluginCheckFinding } from "../src/daemon/modules/plugin/plugin-check.js";
import { componentManifest } from "./plugin-ui-contract.js";

export type { PluginCheckFinding };
const options = { components: componentManifest };
export const checkPlugin = (root: string): Promise<PluginCheckFinding[]> => checkPluginWith(root, options);
export const checkFolder = (folder: string): Promise<PluginCheckFinding[]> => checkFolderWith(folder, options);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  if (!folder) {
    console.error("Usage: bun run plugin:check <folder>");
    process.exit(2);
  }
  const findings = await checkFolder(path.resolve(folder));
  for (const { level, file, message } of findings) console[level === "error" ? "error" : "log"](`${level}: ${file ? `${file}: ` : ""}${message}`);
  const errors = findings.filter((finding) => finding.level === "error").length;
  console.log(findings.length ? `${errors} errors, ${findings.length - errors} warnings` : "No problems found");
  if (errors) process.exit(1);
}
