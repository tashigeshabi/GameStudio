// 检查一个插件包，即作者想要听到它的方式，在任何人安装之前，为 `bun run plugin:check <folder>` 和插件 CLI 的 `check` 和 `pack` 检查。
// 首先检查每个安装运行，然后 npm 名称和版本，然后根据页面组件的合同和app的设计标志检查其页面。
// 错误是行不通的；警告是现在起作用的，但不会与应用匹配，也不会持久。
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { indexPluginPackage, pluginDisplayNameIssues } from "./plugin-index.js";
import { PluginPackError, stagePublished } from "./plugin-pack.js";
import { npmPackagePluginIds, PLUGIN_MANIFEST_PATH } from "../../../shared/plugins/plugins.js";
import { PERSONAL_PUBLISHER } from "../../../shared/plugins/plugin-manifest.js";
import { PAGE_TOKENS } from "../../../shared/plugins/plugin-ui-protocol.js";
import { PLUGIN_UI_MAJORS, PLUGIN_UI_PREVIEW_MAJORS, PLUGIN_UI_RETIRING } from "../../../shared/plugins/plugin-ui-versions.js";

interface Named {
  name: string;
  deprecated?: string;
}

/** 少校的"定制元素表"的部位检查内容。 */
export interface PluginComponentContract {
  modules: { declarations: (Named & { tagName: string; attributes: Named[]; events: Named[]; cssParts: Named[]; cssProperties: Named[] })[] }[];
}

export interface PluginCheckOptions {
  packing?: boolean;
  /** 少校的部件合同，它的 custom-elements.json ..。 */
  components: (major: string) => Promise<PluginComponentContract>;
}

export interface PluginCheckFinding {
  level: "error" | "warning";
  /** 相对于包，它所在的文件。 */
  file?: string;
  message: string;
}

/** 属性任何元素都包含，所以它们不是组件合同的一部分。 */
const GLOBAL_ATTRIBUTE = /^(?:id|class|slot|style|hidden|title|role|lang|dir|tabindex|part|inert|aria-.+|data-.+|on[a-z]+)$/;
const COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/;
/** CSS 声明，所以 `a:not(#top)` 这样的选择器不读作一个。 */
const DECLARATION = /(?:^|[{;])\s*([\w-]+)\s*:\s*([^;{}]+)(?=[;}]|$)/g;

/** 页面文件，没有软件包管理器或 Git 所保存的文件。 */
async function filesIn(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(
    entries.map((entry) => {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === ".git" ? Promise.resolve([]) : filesIn(full);
      return Promise.resolve(/\.(?:html|js|mjs|css)$/.test(entry.name) ? [full] : []);
    }),
  );
  return found.flat();
}

/** HTML 标签的属性通过小写名称，读取全数，所以 `data-src` 不是 `src`。 */
function attributesOf(text: string): Map<string, string> {
  return new Map([...text.matchAll(/([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)].map(([, name, double, single, bare]) => [name!.toLowerCase(), double ?? single ?? bare ?? ""]));
}

const scriptsIn = (html: string) => [...html.replace(/<(style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "").matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)].map(([, attributes]) => attributesOf(attributes!));

/** 组件主要显示一个文件真的加载：一个脚本地址，而不是在文本中提及。 */
function majorsIn(file: string, text: string): string[] {
  if (file.endsWith(".html")) return scriptsIn(text).flatMap((script) => /^(?:\.\.?\/)*\/?_ohmygame\/ui\/(\d+)\//.exec(script.get("src") ?? "")?.[1] ?? []);
  return [...text.matchAll(/["'`](?:\$\{[^}]*\})?(?:\.\.?\/)*\/?_ohmygame\/ui\/(\d+)\/[^"'`\s]*["'`]/g)].map(([, major]) => major!);
}

/** 文件的文本没有注释，可能给任何名称。 */
function withoutComments(file: string, text: string): string {
  const normal = text.replace(/\r\n/g, "\n");
  if (file.endsWith(".css")) return normal.replace(/\/\*[\s\S]*?\*\//g, "");
  if (file.endsWith(".html")) return normal.replace(/<!--[\s\S]*?-->/g, "");
  return normal.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** 运行时，没有 `src` 的脚本是什么；其他类型都是数据，而数据永远没有。 */
const RUNS = /^(?:|module|importmap|speculationrules|(?:text|application)\/(?:x-)?(?:java|ecma)script)$/;

/** 页面的标记，没有内容仅为文本的元素。 */
const markupOf = (text: string) => text.replace(/<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");

/** 每个 `<omg-…>` 标记在标记中，带有其属性的名称。 */
function tagsIn(text: string): { tag: string; attributes: string[] }[] {
  return [...text.matchAll(/<(omg-[a-z0-9-]+)((?:"[^"]*"|'[^']*'|\$\{[^}]*\}|[^'">])*)>/g)].map(([, tag, rest]) => ({
    tag: tag!,
    attributes: [...rest!.replace(/"[^"]*"|'[^']*'|\$\{[^}]*\}/g, "").matchAll(/([a-zA-Z_:@][\w:.-]*)/g)].map(([, name]) => name!),
  }));
}

/** 检查目录会出版什么： npm 文件会从它发送，副本。 */
export async function checkFolder(folder: string, options: PluginCheckOptions): Promise<PluginCheckFinding[]> {
  const staging = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-check-"));
  try {
    const root = path.join(staging, "package");
    try {
      await stagePublished(folder, root);
    } catch (cause) {
      if (cause instanceof PluginPackError) return [{ level: "error", message: cause.message }];
      throw cause;
    }
    // 目录中的文件， npm 被忽略是通常的错误，所以说为什么。
    const findings = await checkPlugin(root, options);
    const left = /^(?:\/\S*\s)?(\.\/\S+?|\.ohmygame-plugin\/plugin\.json) (?:is not in the package|is not a folder in the package|is missing or not JSON)/;
    for (const finding of findings) {
      const file = left.exec(finding.message)?.[1];
      if (file && await stat(path.join(folder, file)).then(() => true, () => false))
        finding.message += ", as npm leaves it out of what it publishes: check files in package.json, .npmignore and .gitignore";
    }
    return findings;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** 检查一个软件包； `root` 已安装的就是它的目录。 */
export async function checkPlugin(root: string, options: PluginCheckOptions): Promise<PluginCheckFinding[]> {
  const indexed = await indexPluginPackage(root);
  // 字段这个应用不知道被忽略，没有拒绝，所以没有这些字节会不被注意。
  const ignored = (indexed.ignored ?? []).map((issue): PluginCheckFinding => ({ level: "warning", file: PLUGIN_MANIFEST_PATH, message: `${issue.path} ${issue.message}` }));
  if (!indexed.ok) return [...indexed.issues.map((issue): PluginCheckFinding => ({ level: "error", message: `${issue.path} ${issue.message}`.trim() })), ...ignored];
  const findings: PluginCheckFinding[] = [...ignored, ...pluginDisplayNameIssues(indexed.entry).map(({ path, message }): PluginCheckFinding => ({ level: options.packing ? "error" : "warning", message: path + " " + message }))];
  const { manifest } = indexed.entry;
  if (!manifest.icon) findings.push({ level: "warning", file: PLUGIN_MANIFEST_PATH, message: "There is no icon, so the Plugins page shows the plugin's first letter: set \"icon\" to a square PNG, WebP or SVG in the package" });
  findings.push(...await npmFindings(root, indexed.entry.id, indexed.entry.version));
  const panels = manifest.contributes?.panels ?? [];
  if (!panels.length) return findings;

  const majors = new Map(await Promise.all(PLUGIN_UI_MAJORS.map(async (major) => [major, (await options.components(major)).modules.flatMap((module) => module.declarations)] as const)));
  // 应用为面板服务什么：它的目录，或者只在软件包根部时才使用，以及软件包的素材，一个页面可以从中加载。
  const panelFiles = await Promise.all(
    panels.map((panel) => {
      const folder = path.dirname(panel.entry);
      return folder === "." ? Promise.resolve([path.join(root, panel.entry)]) : filesIn(path.join(root, folder));
    }),
  );
  const assets = (await filesIn(path.join(root, "assets"))).filter((file) => !file.endsWith(".html"));
  const files = [...new Set([...panelFiles.flat(), ...assets])].sort();
  const sources = await Promise.all(files.map(async (file) => ({ file: path.relative(root, file), text: withoutComments(file, await readFile(file, "utf8").catch(() => "")) })));
  const page = sources.filter(({ file }) => /\.(?:html|js|mjs)$/.test(file));
  const add = (level: PluginCheckFinding["level"], file: string, message: string) => findings.push({ level, file, message });

  // 哪些是主要页面载荷，由其中的地址。
  const loaded = new Map<string, string>();
  for (const { file, text } of page) for (const major of majorsIn(file, text)) if (!loaded.has(major)) loaded.set(major, file);
  for (const [major, file] of loaded) {
    if (!majors.has(major)) add("error", file, `Page components ${major} aren't served by this version of OhMyGame`);
    else if (PLUGIN_UI_PREVIEW_MAJORS.has(major)) {
      if (manifest.ui?.preview) add("warning", file, `Page components ${major} are in preview: they can change between releases, and a featured plugin can't use them`);
      else add("error", file, `Page components ${major} are in preview, so they load only with "ui": { "preview": true }`);
    }
    const retiring = PLUGIN_UI_RETIRING[major];
    if (retiring) add("warning", file, `Page components ${major} are served until ${retiring.until}; move to a newer major`);
    if (manifest.ui?.major !== undefined && String(manifest.ui.major) !== major) add("warning", file, `The page loads components ${major}, but ui.major says ${manifest.ui.major}`);
  }
  if (loaded.size && manifest.ui?.major === undefined) add("warning", ".ohmygame-plugin/plugin.json", `Say which components the pages use with "ui": { "major": ${[...loaded.keys()][0]} }, so an app without them can tell the person to update`);

  // 网页使用什么，与他们装载的主要设备的合同相反：一个没有主要设备的名字的文件，可能与其中任何设备一起成为网页的一部分。
  const served = [...loaded.keys()].filter((major) => majors.has(major));
  const contract = (served.length ? served : [String(manifest.ui?.major ?? PLUGIN_UI_MAJORS[0])]).flatMap((major) => majors.get(major) ?? []);
  const contractFor = (file: string, text: string) => {
    const own = majorsIn(file, text);
    return own.length ? own.flatMap((major) => majors.get(major) ?? []) : contract;
  };
  const events = new Set(contract.flatMap((item) => item.events.map((event) => event.name)));
  const parts = new Set(contract.flatMap((item) => item.cssParts.map((part) => part.name)));
  const properties = new Set(contract.flatMap((item) => item.cssProperties.map((property) => property.name)));
  const tokens = new Set<string>([...PAGE_TOKENS, ...properties, "--omg-accent", "--omg-on-accent"]);
  for (const { file, text } of page) {
    const html = file.endsWith(".html");
    if (html) {
      for (const script of scriptsIn(text)) {
        const source = script.get("src");
        const type = (script.get("type") ?? "").trim().toLowerCase();
        if (!source && !RUNS.test(type)) continue;
        if (source && type !== "module" && majorsIn(file, `<script src="${source}">`).length) add("error", file, `${source} is a module, so it loads only with type="module"`);
        if (!source) add("error", file, "The page's policy allows no inline scripts; put the script in a file next to it");
        else if (/^(?:https?:)?\/\//.test(source)) add("error", file, `The page's policy allows no remote scripts: ${source}`);
      }
    }
    if (html)
      for (const [, attributes] of markupOf(text).matchAll(/<[a-zA-Z][^\s/>]*((?:"[^"]*"|'[^']*'|[^'">])*)>/g))
        for (const name of attributesOf(attributes!).keys())
          if (/^on[a-z]+$/.test(name)) add("error", file, `The page's policy allows no inline event handlers: ${name}`);
    if (!html)
      for (const [, address] of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'`]((?:https?:)?\/\/[^"'`]+)["'`]/g))
        add("error", file, `The page's policy allows no remote scripts: ${address}`);
    const known = new Map(contractFor(file, text).map((item) => [item.tagName, item]));
    // 只有页本身的标记才能确定是一个元素；一个脚本可能只是说出一个名字。而这个应用的主要功能是无法被检查的。
    const used = new Set<string>();
    const named = new Set<string>();
    if (!known.size) continue;
    for (const { tag, attributes } of tagsIn(html ? markupOf(text) : text)) {
      (html ? used : named).add(tag);
      const item = known.get(tag);
      if (!item) continue;
      const names = new Set(item.attributes.map((attribute) => attribute.name));
      for (const name of attributes) {
        if (!names.has(name) && !GLOBAL_ATTRIBUTE.test(name)) add("warning", file, `<${tag}> has no attribute ${name}`);
        const reason = item.attributes.find((attribute) => attribute.name === name)?.deprecated;
        if (reason) add("warning", file, `<${tag}>'s ${name} is deprecated: ${reason}`);
      }
    }
    // 它们也把组件命名为字符串，连同它们的事件。
    if (!html) for (const [, name] of text.matchAll(/["'`](omg-[a-z0-9-]+)["'`]/g)) if (!events.has(name!)) named.add(name!);
    for (const tag of [...used, ...named]) {
      const item = known.get(tag);
      if (!item) add(used.has(tag) ? "error" : "warning", file, `There is no component <${tag}>`);
      else if (item.deprecated) add("warning", file, `<${tag}> is deprecated: ${item.deprecated}`);
    }
  }

  // 每个页面都加载组件本身，因为另一页无法到达：通过脚本标记，或通过自己的脚本，这可能是应用在这里服务的任何一个。一个地址的脚本会加载一个无法命名的主干件。
  const scriptLoads = page.some(({ file, text }) => !file.endsWith(".html") && text.includes("/_ohmygame/ui/"));
  for (const { file, text } of page) {
    if (!file.endsWith(".html") || !/<omg-[a-z]/.test(markupOf(text)) || majorsIn(file, text).length) continue;
    if (!scriptLoads || !scriptsIn(text).some((script) => script.get("src"))) add("error", file, "The page uses page components but no script loads /_ohmygame/ui/<major>/index.js");
  }

  // 样式保持到应用的符号，所以一个页面会跟着它的主题。
  for (const { file, text } of sources.filter((source) => source.file.endsWith(".css") || source.file.endsWith(".html"))) {
    const css = file.endsWith(".css") ? text : [...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(([, body]) => body!).join("\n");
    const own = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(([, name]) => name!));
    const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, property, value] of body.matchAll(DECLARATION))
      if (COLOR.test(value!.replace(/url\([^)]*\)/g, "")) && !property!.startsWith("--")) add("warning", file, `${property}: ${value!.trim()} is a fixed colour, so it won't follow the app's themes; use a colour token`);
    for (const name of new Set([...body.matchAll(/var\(\s*(--[\w-]+)/g)].map(([, name]) => name!)))
      if (!tokens.has(name) && !own.has(name)) add("warning", file, `${name} isn't one of the app's tokens`);
    for (const name of new Set([...body.matchAll(/::part\(\s*([\w-]+)\s*\)/g)].map(([, name]) => name!)))
      if (!parts.has(name)) add("warning", file, `No component has a part named ${name}`);
  }
  return findings;
}

/** 从 npm 添加软件包会拒绝：一个它的范围不能保证的名称，或者另一个版本。 */
async function npmFindings(root: string, id: string, version: string): Promise<PluginCheckFinding[]> {
  const text = await readFile(path.join(root, "package.json"), "utf8").catch(() => undefined);
  if (text === undefined) return [{ level: "warning", file: "package.json", message: "There is no package.json, so this can be added from GitHub or this computer but not published to npm" }];
  let pkg: { name?: unknown; version?: unknown; private?: unknown };
  try {
    pkg = JSON.parse(text) as typeof pkg;
  } catch {
    return [{ level: "error", file: "package.json", message: "package.json isn't JSON" }];
  }
  if (pkg?.private === true) return [];
  const findings: PluginCheckFinding[] = [];
  const publisher = id.split("/")[0]!;
  // OhMyGame 的自己的出版商在 npm 上是罚款的，它只允许其组织发布到 `@ohmygame` 上。
  if (publisher === PERSONAL_PUBLISHER) findings.push({ level: "error", file: ".ohmygame-plugin/plugin.json", message: `The publisher ${publisher} is kept for OhMyGame, so a package can't use it; use your GitHub name, lowercased` });
  const allowed = typeof pkg.name === "string" ? npmPackagePluginIds(pkg.name) : undefined;
  if (!allowed) findings.push({ level: "error", file: "package.json", message: `The package's name must be scoped by the plugin's publisher: @${id}` });
  else if (!allowed.includes(id)) findings.push({ level: "error", file: "package.json", message: `${String(pkg.name)} can only hold the plugin ${allowed.at(-1)}, not ${id}; name it @${id}` });
  if (pkg.version !== version) findings.push({ level: "error", file: "package.json", message: `The package's version ${String(pkg.version)} isn't the plugin's ${version}` });
  return findings;
}

