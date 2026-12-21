import { copyFile, lstat, mkdir, readdir, readFile, rename } from "node:fs/promises";
import path from "node:path";
import packlist from "npm-packlist";
import { ZipFile } from "yazl";
import { PLUGIN_ARCHIVE_MAX_BYTES, PLUGIN_ARCHIVE_MAX_ENTRIES } from "../../../shared/plugins/plugins.js";
import { extractTarball } from "../../storage/archive-extraction.js";
import { indexPluginPackage } from "./plugin-index.js";

// 一个插件目录所出版的，按照 npm 自己的规则（`files`， `.npmignore`，其他 `.gitignore`，以及 npm 总是遗漏的），所以从这个计算机中添加的，开发中或不开发的目录是 `npm publish` 会发送的。

/** npm 发布时会排除 `.gitignore`，因此模板中使用 `gitignore`。 */
const PUBLISHED_GITIGNORE = "gitignore";

export class PluginPackError extends Error {}

/** 文件 `npm pack` 将按排序的 `/` 分隔路径放入包中。 */
export async function publishedFiles(root: string): Promise<string[]> {
  const text = await readFile(path.join(root, "package.json"), "utf8").catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return undefined;
    throw cause;
  });
  let manifest: Record<string, unknown> = {};
  if (text !== undefined) {
    try {
      manifest = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new PluginPackError("package.json isn't JSON");
    }
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new PluginPackError("package.json isn't an object");
  }
  const files = await packlist(await packageNode(root, manifest, true, new Map()));
  // npm 无法打包缺少 package.json 的目录。普通目录不应套用 npm 包的文件排除规则。
  const kept = text === undefined ? files.filter((file) => !/^(?:node_modules\/|(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb)$)/.test(file)) : files;
  return [...kept].sort();
}

interface PackageNode {
  path: string;
  target: PackageNode;
  isLink: false;
  isProjectRoot: boolean;
  package: Record<string, unknown>;
  edgesOut: Map<string, { to: PackageNode; dev: boolean; peer: boolean }>;
}

const names = (value: unknown): string[] => value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];

/**
 * npm 的包树包列表部分内容为：目录，它的 package.json，以及对于它捆绑的，在每个依赖安装的地方，发现了节点找到它的方式，在这里的 `node_modules` 或上面的目录中，在根部内部。
 */
async function packageNode(directory: string, manifest: Record<string, unknown>, isProjectRoot: boolean, seen: Map<string, PackageNode>, root = directory): Promise<PackageNode> {
  const known = seen.get(directory);
  if (known) return known;
  // 包单在它的承诺之外扔到一个不正确的列表，这将停止应用。
  if (manifest.files !== undefined && !(Array.isArray(manifest.files) && manifest.files.every((item) => typeof item === "string")))
    throw new PluginPackError(`${isProjectRoot ? "package.json" : `${path.relative(root, directory).split(path.sep).join("/")}/package.json`}: files must be a list of paths`);
  const node = { path: directory, isLink: false, isProjectRoot, package: { ...manifest }, edgesOut: new Map() } as PackageNode;
  node.target = node;
  seen.set(directory, node);
  const dependencies = names(manifest.dependencies);
  const optional = names(manifest.optionalDependencies);
  let bundled: string[];
  if (isProjectRoot) {
    const declared = manifest.bundleDependencies ?? manifest.bundledDependencies;
    bundled = declared === true ? dependencies : Array.isArray(declared) ? declared.filter((name): name is string => typeof name === "string") : [];
    node.package.bundleDependencies = bundled;
  } else bundled = [...dependencies, ...optional];
  for (const name of bundled) {
    const found = await installed(directory, name, root);
    if (!found) continue;
    const child = await packageNode(found.folder, found.manifest, false, seen, root);
    node.edgesOut.set(name, {
      to: child,
      dev: isProjectRoot && !dependencies.includes(name) && !optional.includes(name) && names(manifest.devDependencies).includes(name),
      peer: isProjectRoot && !dependencies.includes(name) && !optional.includes(name) && names(manifest.peerDependencies).includes(name),
    });
  }
  return node;
}

async function installed(from: string, name: string, root: string): Promise<{ folder: string; manifest: Record<string, unknown> } | undefined> {
  for (let directory = from; ; directory = path.dirname(directory)) {
    const folder = path.join(directory, "node_modules", ...name.split("/"));
    const text = await readFile(path.join(folder, "package.json"), "utf8").catch(() => undefined);
    if (text !== undefined) {
      try {
        const manifest = JSON.parse(text) as unknown;
        if (manifest && typeof manifest === "object" && !Array.isArray(manifest)) return { folder, manifest: manifest as Record<string, unknown> };
      } catch {
        // npm 也无法读取该文件，因此不会打包其中的内容。
      }
      return undefined;
    }
    if (path.relative(root, directory) === "" || path.dirname(directory) === directory) return undefined;
  }
}

/**
 * 复制目录所出版的 `target`，一个新目录，并像添加已公布的软件包一样，将项目模板带回他们的 `.gitignore`。
 */
export async function stagePublished(root: string, target: string): Promise<void> {
  const files = await publishedFiles(root);
  if (files.length > PLUGIN_ARCHIVE_MAX_ENTRIES) throw new PluginPackError("too many files");
  let bytes = 0;
  for (const file of files) {
    const info = await lstat(path.join(root, file));
    if (!info.isFile()) continue;
    bytes += info.size;
    if (bytes > PLUGIN_ARCHIVE_MAX_BYTES) throw new PluginPackError("package is too large");
  }
  await mkdir(target, { recursive: true });
  for (const file of files) {
    const destination = path.join(target, ...file.split("/"));
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(root, file), destination);
  }
  await restoreTemplateGitignores(target);
}

/**
 * 目录所出版的发行档案，当插件市场包：一个 ZIP，文件位于它的顶端，日期相同，所以相同的文件会让同样的档案，一个可执行文件保存可执行文件。
 */
export async function packRelease(root: string): Promise<{ archive: Buffer; files: string[] }> {
  const files = await publishedFiles(root);
  const zip = new ZipFile();
  for (const file of files) {
    const at = path.join(root, ...file.split("/"));
    const executable = ((await lstat(at)).mode & 0o111) !== 0;
    // 读到这里，因为Yazl会报告一个文件它不能只读在 ZipFile 上。
    zip.addBuffer(await readFile(at), file, { mtime: new Date(Date.UTC(2026, 0, 1)), mode: executable ? 0o100755 : 0o100644 });
  }
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream as AsyncIterable<Buffer>) chunks.push(chunk);
  return { archive: Buffer.concat(chunks), files };
}

/** 解包为 `folder`，返回包的根：一个归档包包在其中的目录。 */
export async function unpackPlugin(
  archive: string,
  folder: string,
  { published, error }: { published: boolean; error: (reason: string) => Error },
): Promise<string> {
  const destination = path.join(folder, "package");
  await mkdir(destination);
  await extractTarball(archive, destination, {
    maxEntries: PLUGIN_ARCHIVE_MAX_ENTRIES,
    maxBytes: PLUGIN_ARCHIVE_MAX_BYTES,
    error,
  });
  const items = await readdir(destination, { withFileTypes: true });
  const root = items.length === 1 && items[0]!.isDirectory() && items[0]!.name !== ".ohmygame-plugin"
    ? path.join(destination, items[0]!.name)
    : destination;
  if (published) await restoreTemplateGitignores(root);
  return root;
}

/** 将已发布的包的项目模板带回他们的 `.gitignore` 文件， npm 的包装规则将其排除在外。 */
export async function restoreTemplateGitignores(root: string): Promise<void> {
  const checked = await indexPluginPackage(root);
  if (!checked.ok) return;
  for (const projectType of checked.entry.manifest.contributes?.projectTypes ?? [])
    if (projectType.template) await renameGitignores(path.join(root, projectType.template));
}

async function renameGitignores(directory: string): Promise<void> {
  const items = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const names = new Set(items.map((item) => item.name));
  for (const item of items) {
    if (item.isDirectory()) await renameGitignores(path.join(directory, item.name));
    else if (item.name === PUBLISHED_GITIGNORE && !names.has(".gitignore"))
      await rename(path.join(directory, item.name), path.join(directory, ".gitignore"));
  }
}
