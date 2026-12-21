import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("./", import.meta.url);
const MODULES = ["index", "errors", "identity", "account", "account-protocol", "cloud", "cloud-protocol", "define-game", "host", "multiplayer-client", "multiplayer-protocol", "peers", "rules", "smoothing", "testing"];

/** client.js 模块载； multiplayer.js 从中导入，而不是捆绑副本。 */
const SHARED = new Set(["index", "errors", "identity", "account", "account-protocol", "cloud", "cloud-protocol", "define-game", "multiplayer-protocol"]);

/**
 * 将浏览器 SDK 与来自软件包的依赖性捆绑在一起。仅测试选项会被标记为 @ 内部，并且不加入声明。
 */
export async function buildBrowserSdk() {
  const [{ build }, ts, manifest] = await Promise.all([
    import("esbuild"),
    import("typescript"),
    readFile(new URL("package.json", root), "utf8").then(JSON.parse),
  ]);
  const banner = { js: `/* ${manifest.name} ${manifest.version} */` };
  const bundle = async (entry, options = {}) => {
    const result = await build({
      entryPoints: [fileURLToPath(new URL(`src/${entry}.ts`, root))],
      bundle: true,
      platform: "browser",
      format: "esm",
      target: "es2022",
      banner,
      write: false,
      ...options,
    });
    return result.outputFiles[0].text;
  };
  // 共享模块解析到 client.js 中的复制，所以两个文件都使用一个 OhMyGameError 类。
  const fromClient = {
    name: "ohmygame-shared-modules",
    setup(build) {
      build.onResolve({ filter: /^\.\/[a-z-]+\.js$/ }, ({ path, importer }) =>
        !SHARED.has(importer.split(/[\\/]/).pop().slice(0, -3)) && SHARED.has(path.slice(2, -3))
          ? { path: "./client.js", external: true }
          : undefined,
      );
    },
  };
  const declare = async (name) => {
    const source = await readFile(new URL(`src/${name}.ts`, root), "utf8");
    return ts.transpileDeclaration(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, stripInternal: true },
    }).outputText;
  };
  const [esm, multiplayer, iife, defineGame, testing, entry, ...declarations] = await Promise.all([
    bundle("bundle"),
    bundle("multiplayer-client", { plugins: [fromClient] }),
    // 游戏在自己的构建中将模块变焦；脚本标记构建船变焦。
    bundle("bundle-script", { format: "iife", globalName: "OhMyGame", minify: true }),
    // 规则文件从此副本导入 defineGame；它没有要加载服务所需的依赖性。
    bundle("define-game", { bundle: false }),
    // 测试一个游戏的规则在节点运行，所以本作的拷贝携带它所需要的所有东西，没有房间客户端。
    bundle("testing", { platform: "neutral" }),
    declare("bundle"),
    ...MODULES.map(declare),
  ]);
  return {
    esm,
    multiplayer,
    iife,
    defineGame,
    testing,
    declarations: {
      "client.d.ts": entry,
      "multiplayer.d.ts": 'export * from "./multiplayer-client.js";\n',
      ...Object.fromEntries(MODULES.map((name, index) => [`${name}.d.ts`, declarations[index]])),
    },
  };
}

/** 游戏在 src/ohmygame. 下接收的文件 */
export async function browserSdkResources() {
  const { esm, multiplayer, defineGame, testing, declarations } = await buildBrowserSdk();
  return { "client.js": esm, "multiplayer.js": multiplayer, "define-game.js": defineGame, "testing.js": testing, ...declarations };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { esm, multiplayer, iife } = await buildBrowserSdk();
  const directory = new URL("dist/browser/", root);
  await mkdir(directory, { recursive: true });
  // multiplayer.js 导入 ./client.js，所以两人同时保留这些名字。
  await Promise.all([
    writeFile(new URL("client.js", directory), esm),
    writeFile(new URL("multiplayer.js", directory), multiplayer),
    writeFile(new URL("ohmygame.iife.js", directory), iife),
  ]);
}
