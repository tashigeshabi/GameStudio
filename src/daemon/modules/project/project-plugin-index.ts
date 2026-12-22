import { readdir } from "node:fs/promises";
import path from "node:path";
import { isPluginId, type PluginManifestIssue } from "@/shared/plugins/plugin-manifest.js";
import { PROJECT_PLUGINS_DIRECTORY } from "@/shared/project/project-layout.js";
import { indexPluginPackage, type PluginIndexEntry } from "@/daemon/modules/plugin/plugin-index.js";
import { realFolders } from "./project-layout.js";

// 项目所携带的插件，在 `.ohmygame/plugins/<publisher>/<name>/` 中。
// 每个都是一个完整的包，按安装的包读取（链接拒绝，大小限制相同），但只有插件页显示的内容除外。
// 它在其项目中用其id替换已安装的插件；其他都看不到。
// 它们没有保存在插件索引中： `PluginServices` 当目录更改时再次读取它们。

/** `.ohmygame/plugins/` 下的目录不是应用可以使用的插件，以及原因。 */
export interface ProjectPluginProblem {
  id: string;
  issues: PluginManifestIssue[];
}

export interface ProjectPluginPackages {
  entries: PluginIndexEntry[];
  problems: ProjectPluginProblem[];
}

/** 在项目目录（其真实路径）中读取插件。 */
export async function readProjectPlugins(folder: string): Promise<ProjectPluginPackages> {
  const entries: PluginIndexEntry[] = [];
  const problems: ProjectPluginProblem[] = [];
  if (!(await realFolders(folder, PROJECT_PLUGINS_DIRECTORY))) return { entries, problems };
  const base = path.join(folder, ...PROJECT_PLUGINS_DIRECTORY.split("/"));
  for (const publisher of await folders(base)) {
    for (const name of await folders(path.join(base, publisher))) {
      const id = `${publisher}/${name}`;
      if (!isPluginId(id)) {
        problems.push({ id, issues: [{ path: "", message: `${PROJECT_PLUGINS_DIRECTORY}/${id} isn't named as a plugin id, publisher/name in lowercase letters, digits and hyphens` }] });
        continue;
      }
      const result = await indexPluginPackage(path.join(base, publisher, name), { project: true });
      if (!result.ok) problems.push({ id, issues: result.issues });
      else if (result.entry.id !== id) problems.push({ id, issues: [{ path: "/id", message: `the manifest says ${result.entry.id}, so it belongs in ${PROJECT_PLUGINS_DIRECTORY}/${result.entry.id}` }] });
      else entries.push(result.entry);
    }
  }
  return { entries, problems };
}

/** 目录中的真实目录，以名称命名；链接被传递。 */
async function folders(directory: string): Promise<string[]> {
  const items = await readdir(directory, { withFileTypes: true }).catch(() => []);
  return items.filter((item) => item.isDirectory()).map((item) => item.name).sort();
}
