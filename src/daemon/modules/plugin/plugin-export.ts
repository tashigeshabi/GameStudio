import { cp, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PERSONAL_PUBLISHER } from "../../../shared/plugins/plugin-manifest.js";
import { pluginPublishingFiles, pluginTemplateIssue } from "../../../shared/plugins/plugin-template.js";
import { PLUGIN_MANIFEST_PATH } from "../../../shared/plugins/plugins.js";
import { indexPluginPackage, pluginDisplayNameIssues, localizePluginString, type PluginIndexEntry } from "./plugin-index.js";

// "以包形式出口"：一个插件构建器 `personal/<name>` 中制作的插件，复制出来作为其作者可以发布的包：在他们的出版商下，由 package.json， README 和工作流程的新包开始。
// 无安装；个人可以从 Add 插件中开发目录。
// 发布到 GitHub ( `plugin-github.ts` )发布相同的软件包。

export class PluginExportError extends Error {
  readonly statusCode = 400;
}

/** npm 发布时会排除 `.gitignore`，因此模板中使用 `gitignore`。 */
const PUBLISHED_GITIGNORE = "gitignore";

/** 将插件复制到新目录 `<into>/<name>`，作为 `<publisher>/<name>`，并返回该目录。 */
export async function exportPlugin(entry: PluginIndexEntry, publisher: string, into: string): Promise<string> {
  const name = exportedName(entry, publisher);
  if (!path.isAbsolute(into)) throw new PluginExportError("Choose the folder by its full path.");
  const target = path.join(into, name);
  const present = await readdir(target).catch((cause: NodeJS.ErrnoException) => (cause.code === "ENOENT" ? [] : undefined));
  if (present?.length !== 0) throw new PluginExportError(`${target} already has files in it. Choose another folder.`);
  const staging = path.join(into, `.${name}-${process.pid}-${Date.now()}`);
  await mkdir(into, { recursive: true }).catch(() => {
    throw new PluginExportError(`Can't make a folder in ${into}.`);
  });
  try {
    await stageExport(entry, publisher, staging);
    // 只有空目录让位；一个文件同时保留原样。
    await rmdir(target).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code !== "ENOENT") throw new PluginExportError(`${target} already has files in it. Choose another folder.`);
    });
    await rename(staging, target);
    return target;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** 插件的名称，一旦检查后，可以导出为 `<publisher>/<name>`。 */
export function exportedName(entry: PluginIndexEntry, publisher: string): string {
  if (!entry.id.startsWith(`${PERSONAL_PUBLISHER}/`)) throw new PluginExportError("Only a plugin you made in the Plugin Builder can be exported.");
  const name = entry.id.slice(PERSONAL_PUBLISHER.length + 1);
  const issue = pluginTemplateIssue({ publisher, name });
  if (issue) throw new PluginExportError(issue);
  return name;
}

/** 将导出软件包写入 `staging`，此目录尚不存在。 */
export async function stageExport(entry: PluginIndexEntry, publisher: string, staging: string): Promise<void> {
  const name = exportedName(entry, publisher);
  await cp(entry.root, staging, { recursive: true, verbatimSymlinks: true });
  const manifestFile = path.join(staging, ...PLUGIN_MANIFEST_PATH.split("/"));
  const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as Record<string, unknown>;
  await writeFile(manifestFile, `${JSON.stringify({ ...manifest, id: `${publisher}/${name}` }, null, 2)}\n`);
  // 安装后，一个模板有它的。gitignore 返回；已发布，它需要名称 npm 保存。
  for (const type of entry.manifest.contributes?.projectTypes ?? [])
    if (type.template) await hideGitignores(path.join(staging, type.template));
  const published = (await readdir(staging)).filter((item) => !["package.json", "README.md", ".gitignore", ".github"].includes(item));
  const files = pluginPublishingFiles({
    publisher,
    name,
    displayName: localizePluginString(entry, entry.manifest.displayName, "en"),
    description: localizePluginString(entry, entry.manifest.description, "en"),
  }, entry.version, published);
  for (const [file, text] of Object.entries(files)) {
    const destination = path.join(staging, ...file.split("/"));
    // 插件已经保留了 README。
    if (file === "README.md" && (await readFile(destination).then(() => true, () => false))) continue;
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, text);
  }
  const checked = await indexPluginPackage(staging);
  const issues = checked.ok ? pluginDisplayNameIssues(checked.entry) : checked.issues;
  if (issues.length) throw new PluginExportError(`The exported package isn't valid: ${issues.slice(0, 3).map((item) => `${item.path} ${item.message}`.trim()).join("; ")}`);
}

async function hideGitignores(directory: string): Promise<void> {
  for (const item of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(directory, item.name);
    if (item.isDirectory()) await hideGitignores(full);
    else if (item.name === ".gitignore") await rename(full, path.join(directory, PUBLISHED_GITIGNORE));
  }
}
