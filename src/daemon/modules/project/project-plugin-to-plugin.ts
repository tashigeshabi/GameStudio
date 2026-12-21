import { cp, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { PERSONAL_PUBLISHER } from "../../../shared/plugins/plugin-manifest.js";
import { PLUGIN_MANIFEST_PATH } from "../../../shared/plugins/plugins.js";

// 一个为自己制作的插件 `project/<name>` 项目，被制作成每个项目的插件：其包在一个 `personal/` id 下被复制整件，因此插件构建器从一个已经通过检查的包开始，工作区的智能体被要求完成它。

/** 普通的瓦片，所以插件有已安装的插件标签需要的图标，直到智能体绘制更好的标签。 */
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#4f5bd5"/><rect x="14" y="16" width="36" height="32" rx="5" fill="none" stroke="#ffffff" stroke-width="4"/><path d="M14 26h36" stroke="#ffffff" stroke-width="4"/></svg>
`;
/** 其自己的名字，所以包中不为图标取任何文件。 */
const ICON_PATH = "assets/plugin-icon.svg";

/** `taken` 说的第一个 `personal/<name>` id是免费的：插件的名字，然后是数字。 */
export function personalPluginId(name: string, taken: (id: string) => boolean): string {
  for (let index = 1; ; index += 1) {
    const id = `${PERSONAL_PUBLISHER}/${index === 1 ? name : `${name}-${index}`}`;
    if (!taken(id)) return id;
  }
}

/**
 * 将项目插件在 `source` 到 `root` 复制为 `id`：相同的文件，并更改了 explete id，作为项目插件不需要，当它没有时，则需要一个普通图标。
 */
export async function writeProjectPluginCopy(root: string, source: string, id: string): Promise<void> {
  // 链接被留下，因为一个包不能持有一个；一个是读过它后制作的，会引出工作区。
  await cp(source, root, { recursive: true, filter: async (file) => !(await lstat(file)).isSymbolicLink() });
  const file = path.join(root, ...PLUGIN_MANIFEST_PATH.split("/"));
  const manifest = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  if (manifest.icon === undefined) {
    const icon = path.join(root, ...ICON_PATH.split("/"));
    await mkdir(path.dirname(icon), { recursive: true });
    await writeFile(icon, ICON);
  }
  await writeFile(file, `${JSON.stringify({ ...manifest, id, ...(manifest.icon === undefined ? { icon: `./${ICON_PATH}` } : {}) }, null, 2)}\n`);
}

/** 工作区的智能体被请求与插件做什么；英文，如所有文本发送到智能体中一样。 */
export function projectPluginPrompt(folder: string, from: string): string {
  return [
    `This plugin was made from ${from}, a plugin one project made for itself; its package is in ${folder}/.`,
    "Read it, give the plugin a description and an icon that fit every project, check it with plugin_manage prepare and look at it in the preview.",
    "Then say what changed and what I should check.",
  ].join(" ");
}
