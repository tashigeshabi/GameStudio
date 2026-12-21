// 制作一个来自 Agent 技能库的插件包，用于应用从其他寄存器（scripts/prepare-preinstalled-plugins.ts） 带来的插件。
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PLUGIN_MANIFEST_SCHEMA_URL, type PluginCategory } from "../../../shared/plugins/plugin-manifest.js";
import type { ProjectType } from "../../../shared/contracts/contracts.js";
import type { PluginIcon } from "../../../shared/plugins/plugins.js";
import { indexPluginPackage, type PluginIndexEntry } from "./plugin-index.js";
import { Document, isMap, parseDocument } from "yaml";
import { parseSkillMetadata } from "../skills/skill-metadata.js";

/** 技能的存储器被包装成什么。 */
export interface SkillsSource {
  name: string;
  version?: string;
  description: string;
  /** 目录搜索到 `SKILL.md` 的深度，或者 `SKILL.md` 文件。 */
  skills: string | string[];
  interface?: {
    displayName?: string;
    shortDescription?: string;
    longDescription?: string;
    defaultPrompt?: string[];
    beta?: boolean;
    icon?: PluginIcon;
    projectTypes?: ProjectType[];
  };
}

function skillsManifest(
  source: SkillsSource,
  { id, categories }: { id: string; categories?: PluginCategory[] },
): { manifest: Record<string, unknown>; strings: Record<string, string> } {
  const face = source.interface ?? {};
  const strings: Record<string, string> = {
    displayName: face.displayName ?? source.name,
    description: face.shortDescription ?? source.description,
  };
  if (face.longDescription) strings.longDescription = face.longDescription;
  const examples = (face.defaultPrompt ?? []).slice(0, 5);
  examples.forEach((prompt, index) => (strings[`example.${index + 1}`] = prompt));
  const icon = face.icon?.type === "asset" ? face.icon.path : undefined;
  return {
    manifest: {
      $schema: PLUGIN_MANIFEST_SCHEMA_URL,
      id,
      version: source.version ?? "0.0.0",
      engines: { "ohmygame-api": "^2.0.0" },
      displayName: "%displayName%",
      description: "%description%",
      ...(strings.longDescription ? { longDescription: "%longDescription%" } : {}),
      ...(examples.length ? { examples: examples.map((_, index) => `%example.${index + 1}%`) } : {}),
      ...(face.beta ? { beta: true } : {}),
      ...(icon ? { icon } : {}),
      ...(categories?.length ? { categories } : {}),
      ...(face.projectTypes?.length ? { appliesTo: face.projectTypes } : {}),
      contributes: { skills: "./skills/" },
    },
    strings,
  };
}

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface ConvertedPackage {
  entry: PluginIndexEntry;
  /** 每一个Skill的旧路径在寄存器到它的新路径，两个 `a/b/SKILL.md`。 */
  skills: Record<string, string>;
  /** 除了布局，还有什么改变，人或一个日志。 */
  notes: string[];
}

export class PluginConversionError extends Error {}

/**
 * 将寄存器的“技能”插件包写入 `target`，此目录尚不存在：
 * - 每个 `SKILL.md` 其技能路径到达（一个目录，搜索到任何深度，或一个 `SKILL.md`；一个或几个） 成为 `skills/<name>/`，其目录被复制，减去技能嵌入内部，从而获得自己的；
 * - a Skill 名称是它的前题名称，它制作了一个目录名称，在两个匹配时编号，它的前题是该名称（以及插件没有时的描述）；
 * - 将 `SKILL.md` 链接复制到其 `_shared/` 目录和其中的链接点；
 * - 图标保存路径，缺少的版本是 `0.0.0`。软件包在此返回前已被检查。源代码仅读取。
 */
export async function packageSkills(
  source: { root: string; manifest: SkillsSource },
  target: string,
  { id, categories }: { id: string; categories?: PluginCategory[] },
): Promise<ConvertedPackage> {
  // 真正的目录，所以任何一条路径的链接都不能在它之外引导。
  const root = await realpath(path.resolve(source.root)).catch(() => {
    throw new PluginConversionError(`${source.root} doesn't exist`);
  });
  const parent = await realpath(path.dirname(path.resolve(target))).catch(() => {
    throw new PluginConversionError(`${path.dirname(target)} doesn't exist`);
  });
  const output = path.join(parent, path.basename(target));
  if (isWithin(root, output) || isWithin(output, root))
    throw new PluginConversionError("The converted package can't be written inside the package it comes from");
  const declared = [source.manifest.skills ?? []].flat().filter((item): item is string => typeof item === "string");
  if (!declared.length) throw new PluginConversionError(`${source.manifest.name} has no Skills to convert`);
  await mkdir(output);
  const copied = await copySkills(root, declared, path.join(output, "skills"), { label: source.manifest.name, description: source.manifest.description })
    .catch(async (cause: unknown) => {
      await rm(output, { recursive: true, force: true });
      throw cause;
    });
  const notes = copied.notes;
  const skills = Object.fromEntries(Object.entries(copied.skills).map(([from, name]) => [from, `skills/${name}/SKILL.md`]));

  const converted = skillsManifest(source.manifest, { id, ...(categories ? { categories } : {}) });
  const icon = typeof converted.manifest.icon === "string" ? converted.manifest.icon : undefined;
  if (icon) {
    const from = await inside(root, icon).catch(() => undefined);
    const stats = from ? await lstat(from).catch(() => undefined) : undefined;
    if (from && stats?.isFile()) {
      // 在包的路口，不论显示的拼写，除非一个Skill的文件降落在那里；然后在显示的目录旁边。
      let relative = posix(path.relative(root, from));
      if (await lstat(path.join(output, relative)).then(() => true, () => false)) relative = `icon${path.extname(from)}`;
      converted.manifest.icon = `./${relative}`;
      await mkdir(path.dirname(path.join(output, relative)), { recursive: true });
      await copyFile(from, path.join(output, relative));
    } else {
      delete converted.manifest.icon;
      notes.push(`The icon ${icon} is missing`);
    }
  }
  await mkdir(path.join(output, ".ohmygame-plugin"), { recursive: true });
  await writeFile(path.join(output, ".ohmygame-plugin", "plugin.json"), `${JSON.stringify(converted.manifest, null, 2)}\n`);
  await mkdir(path.join(output, "locales"), { recursive: true });
  await writeFile(path.join(output, "locales", "en.json"), `${JSON.stringify(converted.strings, null, 2)}\n`);
  const checked = await indexPluginPackage(output);
  if (!checked.ok)
    throw new PluginConversionError(`The converted package isn't valid: ${checked.issues.slice(0, 3).map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
  return { entry: checked.entry, skills, notes };
}

/**
 * 复制 `declared` 到达 `root` 内部的每个 Skill( 一个真实的目录) 到 `output/<name>/`：一个目录被搜索到任何深度， `SKILL.md` 是它自己的目录。
 * 每个名称都是前题名称，创建了一个目录名称，当两个匹配时编号，而前题被重写为（与 `description` 当它没有时）。 `output` 绝不能存在；其父则必须存在。
 * 一个嵌入到另一个目录中的 Skill 获得它自己的；一个文件一个 `SKILL.md` 链接到它的目录外边，被复制到它的 `_shared/` 目录中。
 * 返回每个 Skill 的旧 `SKILL.md` 路径及其名称。
 */
export async function copySkills(
  root: string,
  declared: readonly string[],
  output: string,
  { label, description: fallback }: { label: string; description?: string },
): Promise<{ skills: Record<string, string>; notes: string[] }> {
  const folders = new Set<string>();
  for (const item of declared) {
    const at = await inside(root, item);
    const stats = await lstat(at).catch(() => undefined);
    if (!stats) throw new PluginConversionError(`${item} is not in the package`);
    if (stats.isFile()) {
      if (path.basename(at) !== "SKILL.md") throw new PluginConversionError(`${item} must be a folder or SKILL.md`);
      folders.add(path.dirname(at));
    } else for (const folder of await skillFolders(at)) folders.add(folder);
  }
  if (!folders.size) throw new PluginConversionError(`${label}'s Skills paths hold no SKILL.md`);

  const notes: string[] = [];
  const ordered = [...folders].sort();
  // 名字先，所以可以跟随另一个Skill的目录的链接。
  const named = new Map<string, { name: string; text: string; description?: string }>();
  const names = new Set<string>();
  for (const folder of ordered) {
    const text = await readFile(path.join(folder, "SKILL.md"), "utf8");
    const metadata = (() => {
      try {
        return parseSkillMetadata(text);
      } catch {
        throw new PluginConversionError(`${posix(path.relative(root, folder), "SKILL.md")} has frontmatter that isn't valid YAML`);
      }
    })();
    const base = skillName(metadata.name) ?? skillName(path.basename(folder)) ?? "skill";
    let name = base;
    // 名字可能包含64个字符。
    for (let index = 2; names.has(name); index++) name = `${base.slice(0, 63 - String(index).length).replace(/-+$/, "")}-${index}`;
    names.add(name);
    if (metadata.name && metadata.name !== name) notes.push(`Skill "${metadata.name}" is named ${name}`);
    named.set(folder, { name, text, ...(metadata.description ? { description: metadata.description } : {}) });
  }
  const skills: Record<string, string> = {};
  await mkdir(output);
  for (const folder of ordered) {
    const { name, text, description } = named.get(folder)!;
    const destination = path.join(output, name);
    const nested = ordered.filter((other) => other !== folder && isWithin(folder, other));
    await copyFolder(folder, destination, nested);
    const linked = await copyLinked(text, { root, folder, destination, named });
    notes.push(...linked.notes);
    await writeFile(path.join(destination, "SKILL.md"), frontmatter(linked.text, name, description ? undefined : fallback));
    skills[posix(path.relative(root, folder), "SKILL.md")] = name;
  }

  return { skills, notes };
}

/** 路径列表或技能名称，以不链接方式存在于真实的软件包目录中。 */
async function inside(root: string, relative: string): Promise<string> {
  const at = path.resolve(root, relative);
  if (!isWithin(root, at)) throw new PluginConversionError(`${relative} is outside the package`);
  if (path.relative(root, at).split(path.sep).some(skipped)) throw new PluginConversionError(`${relative} is hidden or installed dependencies`);
  // 路上的每一个目录，和路径本身，都是它所说的。
  let current = root;
  for (const part of path.relative(root, at).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stats = await lstat(current).catch(() => undefined);
    if (!stats) break;
    if (stats.isSymbolicLink()) throw new PluginConversionError(`${relative} is a link`);
  }
  return at;
}

function isWithin(root: string, at: string): boolean {
  const relative = path.relative(root, at);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function posix(...parts: string[]): string {
  return parts.filter(Boolean).join("/").split(path.sep).join("/");
}

/** 标记下字符引用：一个路径将使用的命名字符，以及数字字符。 */
function entities(value: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
  return value.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g, (whole, decimal?: string, hex?: string, name?: string) => {
    const code = decimal ? Number(decimal) : hex ? Number.parseInt(hex, 16) : undefined;
    if (code !== undefined) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    return named[name!.toLowerCase()] ?? whole;
  });
}

/** 相对路径作为链接目的地：每个名称都逃脱，分离器保留。 */
function encodePath(value: string): string {
  return value.split("/").map((part) => (part === ".." || part === "." ? part : encodeURIComponent(part))).join("/");
}

function skillName(value: string | undefined): string | undefined {
  const name = value?.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "");
  return name && SKILL_NAME.test(name) ? name : undefined;
}

/** 隐藏的文件和目录，以及安装的依赖，不是技能的一部分。 */
function skipped(name: string): boolean {
  return name.startsWith(".") || name === "node_modules";
}

async function skillFolders(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (skipped(entry.name)) continue;
    if (entry.isSymbolicLink()) throw new PluginConversionError(`${entry.name} is a link`);
    if (entry.isDirectory()) found.push(...(await skillFolders(path.join(directory, entry.name))));
    else if (entry.isFile() && entry.name === "SKILL.md") found.push(directory);
  }
  return found;
}

async function copyFolder(from: string, to: string, skip: readonly string[]): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const at = path.join(from, entry.name);
    if (skipped(entry.name) || skip.includes(at)) continue;
    if (entry.isSymbolicLink()) throw new PluginConversionError(`${entry.name} is a link`);
    if (entry.isDirectory()) await copyFolder(at, path.join(to, entry.name), skip);
    else if (entry.isFile()) await copyFile(at, path.join(to, entry.name));
  }
}

/**
 * 将 `SKILL.md` 链接到当前文件所在位置：输入另一个 Skill 的新目录，或者，对于一个没有 Skill 目录的文件，复制到 `_shared/`。
 */
async function copyLinked(text: string, { root, folder, destination, named }: {
  root: string;
  folder: string;
  destination: string;
  named: ReadonlyMap<string, { name: string }>;
}) {
  const notes: string[] = [];
  const copied = new Map<string, string>();
  // 每个链接的目的地都坐落在原始文本中，以及它变成什么。
  const replacements: Array<{ start: number; end: number; to: string }> = [];
  const destinations = [
    // 内置： `[text](dest)` 或 `(<dest with spaces>)`，带有可选的"标题"，"标题"或（标题）。
    ...text.matchAll(/\]\(\s*(?:<([^>\n]+)>|((?:\\[()]|[^()\s<>]|\([^()\s<>]*\))+))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/dg),
    // 参考定义： `[label]: dest` 或 `[label]: <dest>`，目的地可能位于下行。
    ...text.matchAll(/^ {0,3}\[[^\]\n]+\]:[ \t]*(?:\r?\n[ \t]*)?(?:<([^>\n]+)>|([^\s<>]+))/dgm),
  ];
  // 副本以 `_shared/` 形式分发，或者在 Skill 拥有自己的 `_shared/` 时使用下一个免费名称。
  let sharedRoot: string | undefined;
  const sharedFolder = async () => {
    if (sharedRoot) return sharedRoot;
    let name = "_shared";
    for (let index = 2; await lstat(path.join(destination, name)).then(() => true, () => false); index++) name = `_shared-${index}`;
    return (sharedRoot = name);
  };
  // 代码块和代码中的例子在写时会停留。
  const code = [...text.matchAll(/^ {0,3}(([`~])\2{2,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1\2*[ \t]*$|(?![\s\S]))|`+[^`\n]+`+/gm)]
    .map((block) => [block.index, block.index + block[0].length] as const);
  for (const match of destinations) {
    if (code.some(([from, to]) => match.index >= from && match.index < to)) continue;
    const group = match[1] !== undefined ? 1 : 2;
    // 字符参考第一：目的地的 `&amp;` 为 `&`。
    const link = entities(match[group]!);
    const [start, end] = match.indices![group]!;
    if (/^[a-z][a-z0-9+.-]*:/i.test(link) || link.startsWith("#") || link.startsWith("/")) continue;
    const [file, anchor = ""] = link.split(/(?=#)/);
    // 每个名字都是自行解码的，所以一个逃脱的 `#` 或 `/` 是名字的一部分。
    let decoded: string;
    try {
      // 马克唐的反斜拉先逃跑，然后 URI 逃跑，一个开始不逃跑的 `%` 就是名字中的 `%`。
      decoded = file!.replace(/\\([!-/:-@[-`{-~])/g, "$1").split("/")
        .map((part) => part.replace(/(?:%[0-9A-Fa-f]{2})+/g, (escaped) => {
          try {
            return decodeURIComponent(escaped);
          } catch {
            return escaped;
          }
        }))
        .join("/");
    } catch {
      continue;
    }
    const at = path.resolve(folder, decoded);
    if (!isWithin(root, at)) continue;
    // 拥有它的知识库：深度最深，随着巢技能获得自己的知识。
    const owner = [...named.keys()].filter((candidate) => isWithin(candidate, at)).sort((a, b) => b.length - a.length)[0];
    if (owner) {
      const relative = posix(path.relative(owner, at));
      const pointed = owner === folder ? relative || "." : posix("..", named.get(owner)!.name, relative);
      // 除非它已经写了，否则会重写；一个通过 `..` 将命名旧目录。
      if (owner !== folder || decoded.split(/[\\/]/).includes(".."))
        replacements.push({ start, end, to: `${encodePath(pointed)}${anchor}` });
      continue;
    }
    const resolved = await inside(root, path.relative(root, at)).catch(() => undefined);
    if (!resolved) continue;
    const stats = await lstat(at).catch(() => undefined);
    if (!stats || stats.isSymbolicLink()) continue;
    let shared = copied.get(at);
    if (!shared) {
      shared = posix(await sharedFolder(), path.relative(root, at));
      if (stats.isDirectory()) await copyFolder(at, path.join(destination, shared), []);
      else if (stats.isFile()) {
        await mkdir(path.dirname(path.join(destination, shared)), { recursive: true });
        await copyFile(at, path.join(destination, shared));
      } else continue;
      copied.set(at, shared);
      notes.push(`${posix(path.relative(root, at))} is copied into the Skill`);
    }
    replacements.push({ start, end, to: `${encodePath(shared)}${anchor}` });
  }
  // 一个通过原来的文本，所以一个重写链接就再也不会重写了。
  let result = "";
  let at = 0;
  for (const { start, end, to } of replacements.sort((a, b) => a.start - b.start)) {
    if (start < at) continue;
    result += text.slice(at, start) + to;
    at = end;
  }
  return { text: result + text.slice(at), notes };
}

/** `SKILL.md` 的前题命名 Skill 作为其目录的名称，并有一个描述。 */
function frontmatter(text: string, name: string, description: string | undefined): string {
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---(?:[ \t]*\r?\n|$)/.exec(text);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  // 通过 YAML 结构，因此块状的scalars和引用的键仍然有效。
  const parsed = match ? parseDocument(match[1]!) : undefined;
  const document = parsed && isMap(parsed.contents) ? parsed : new Document({});
  document.set("name", name);
  if (description !== undefined) document.set("description", description);
  const yaml = document.toString({ lineWidth: 0 }).replace(/\n$/, "").split("\n").join(newline);
  const body = match ? text.slice(match[0].length) : text;
  return `---${newline}${yaml}${newline}---${newline}${body}`;
}
