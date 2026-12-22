import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PLUGIN_UI_MAJORS, PLUGIN_UI_PREVIEW_MAJORS } from "@/shared/plugins/plugin-ui-versions.js";
import type { PluginIndex } from "./plugin-index.js";
import { MIME } from "@/daemon/modules/preview/preview-static.js";

// 服务插件的页面到他们的沙盒框。
// 它是自己的服务器，在自己的端口上，没有守护进程符号，所以一个页面即使作为同一来源的请求也无法到达守护进程路线。
// 只有一个已声明的面板目录和包的 `assets/` 才得到服务，每个页面都得到一个 CSP，允许包自己的文件和app的插件-ui文件：没有远程脚本，没有 `eval`，没有表单，除了自己的文件 `fetch` 之外，没有网络（API 2.35.0.）。
//
//   /<publisher>/<name>/<version>/<file>   插件文件
//   /_copy/<project id>/<publisher>/<name>/<file>  项目正在使用的随附插件文件
//   /_draft/<workspace id>/<file>          插件构建器中的当前草稿文件
//   /_modules/<token>/<revision>/<file>    插件页面导入的项目模块（`ui.projectModules`）
//   /_ohmygame/plugin-ui.css, .js          共享样式和通信桥接脚本
//   /_ohmygame/ui/<major>/<file>.js        按主版本提供的页面组件

const SDK_FILES = new Set(["plugin-ui.css", "plugin-ui.js"]);
const SDK_SOURCES: Record<string, string> = {
  "plugin-ui.css": "plugin-ui.css",
  "plugin-ui.js": "index.js",
};
const UI_MAJORS = new Set(PLUGIN_UI_MAJORS);
const UI_FILE = /^[a-z0-9-]{1,64}\.js$/;
/** 网页可能从它的项目中导入什么：脚本，它不会读作数据。 */
const MODULE_FILE = /\.m?js$/i;

export interface PluginUiServer {
  url: string;
  /** 面板的页面是哪里，或者插件没有这样的面板时的 undefined。 */
  panelUrl(id: string, version: string, panel: string): string | undefined;
  /**
   * 页面地址的符號是 `modules`，所以页面可以导入项目模块：每个 `key`，如一个项目和一个插件的版本，只有 `owner` ( `publisher/name`，或 `_draft/<workspace id>` )的页面才会输入。 `resolve` 说它们在哪里，每次询问时，或者一旦页面可能不再导入， undefined 就可能导入它们。
   */
  modulesToken(key: string, owner: string, resolve: ModulesResolver): string;
  /** 当一个面板的页面在插件中时，项目会携带； `revision` 会再次使一个修改的页面负载。 */
  copyPanelUrl(projectId: string, entry: { id: string; digest: string; manifest: PluginManifest }, panel: string): string | undefined;
  /** 草稿面板的页面所在之处，在其工作区中； `revision` 再次使页面负载有所改变。 */
  draftPanelUrl(setupId: string, manifest: PluginManifest, panel: string, revision: string): string | undefined;
  close(): Promise<void>;
}

export async function startPluginUiServer({
  index,
  sdkDirectory,
  frameAncestors = [],
  port = 0,
  projectCopy = async () => undefined,
  draftPackage = async () => undefined,
}: {
  index: PluginIndex;
  /** 项目所携带的插件，而项目使用它。 */
  projectCopy?: (projectId: string, id: string) => Promise<{ root: string; manifest: PluginManifest } | undefined>;
  /** 插件构建器工作区的草稿，当它通过检查时。 */
  draftPackage?: (setupId: string) => Promise<{ root: string; manifest: PluginManifest } | undefined>;
  /** `@ohmygame/plugin-ui` 包目录。 */
  sdkDirectory: string;
  /** 该应用的起源，唯一可以框框插件页面的页面。 */
  frameAncestors?: readonly string[];
  port?: number;
}): Promise<PluginUiServer> {
  let origin = "";
  // 由unguessable sorder制作的项目模块，只有应用手持一个页面：页面服务器没有签名，而项目代码是人物的。
  const modules = new Map<string, { owner: string; resolve: ModulesResolver; checked?: { at: number; value: ReturnType<ModulesResolver> } }>();
  const tokens = new Map<string, string>();
  /**
   * 定位令牌对应的模块，每秒最多复查一次。一次导入可能涉及多个模块，它们共用同一次检查，包括尚未完成的检查。
   */
  const located = (token: string) => {
    const found = modules.get(token);
    if (!found) return undefined;
    if (!found.checked || Date.now() - found.checked.at >= 1_000)
      found.checked = { at: Date.now(), value: found.resolve().catch(() => undefined) };
    return found.checked.value;
  };
  const policy = (base: string, preview: boolean, modules?: string) =>
    [
      "default-src 'none'",
      // 预览中组件只为选择加入的插件加载。
      `script-src ${base} ${modules ? `${modules} ` : ""}${origin}/_ohmygame/plugin-ui.js ${[...UI_MAJORS]
        .filter((major) => preview || !PLUGIN_UI_PREVIEW_MAJORS.has(major))
        .map((major) => `${origin}/_ohmygame/ui/${major}/`)
        .join(" ")}`.trimEnd(),
      `style-src ${base} ${origin}/_ohmygame/plugin-ui.css 'unsafe-inline'`,
      `img-src ${base} data: blob:`,
      `media-src ${base} blob:`,
      `font-src ${base}`,
      // 其仅存自己的文件，如预设或随它而来的数据；服务器只答 GET 和 HEAD。
      `connect-src ${base}`,
      "form-action 'none'",
      "base-uri 'none'",
      `frame-ancestors ${frameAncestors.length ? frameAncestors.join(" ") : "'none'"}`,
    ].join("; ");

  const server = createServer((incoming, outgoing) => {
    void (async () => {
      // 页面的获取首先会用它自己的询问头；它可能读，如普通的获取可能。
      if (incoming.method === "OPTIONS" && incoming.headers.origin === "null" && incoming.headers["access-control-request-method"] && ["GET", "HEAD"].includes(incoming.headers["access-control-request-method"])) {
        const headers = incoming.headers["access-control-request-headers"];
        outgoing.writeHead(204, {
          "access-control-allow-origin": "null",
          "access-control-allow-methods": "GET, HEAD",
          ...(headers ? { "access-control-allow-headers": headers } : {}),
          "access-control-max-age": "600",
        }).end();
        return;
      }
      if (incoming.method !== "GET" && incoming.method !== "HEAD") {
        outgoing.writeHead(405).end();
        return;
      }
      const pathname = decodeURIComponent(
        new URL(incoming.url ?? "/", "http://localhost").pathname,
      );
      const parts = pathname.split("/").slice(1);
      if (parts.some((part) => !part || part.startsWith(".") || part.includes("\\"))) {
        outgoing.writeHead(404).end();
        return;
      }
      let file: string;
      let csp: string | undefined;
      /** 谁可以读它：任何人为安装的包的文件，这些文件是公开的；只有一个沙盒页面为项目或草稿的。 */
      let readers = "*";
      if (parts[0] === "_ohmygame") {
        const [, first, major, name] = parts;
        if (parts.length === 2 && SDK_FILES.has(first!))
          file = path.join(sdkDirectory, SDK_SOURCES[first!]!);
        else if (parts.length === 4 && first === "ui" && UI_MAJORS.has(major!) && UI_FILE.test(name!))
          file = path.join(sdkDirectory, "ui", major!, name!);
        else {
          outgoing.writeHead(404).end();
          return;
        }
      } else if (parts[0] === "_copy") {
        const [, projectId, publisher, name, ...rest] = parts;
        const relative = rest.join("/");
        const copy = projectId && publisher && name && rest.length ? await projectCopy(projectId, `${publisher}/${name}`) : undefined;
        if (!copy || !servable(copy.manifest, relative)) {
          outgoing.writeHead(404).end();
          return;
        }
        file = await packageFile(copy.root, rest);
        // 这个项目的，就像一个草稿：不是一个公布的包。
        readers = "null";
        csp = policy(`${origin}/_copy/${projectId}/${publisher}/${name}/`, copy.manifest.ui?.preview === true, modulesSource(incoming.url, `${publisher}/${name}`));
      } else if (parts[0] === "_modules") {
        // 修改是页面的自有，所以一页导入一个已修改的模块，再导入它所进口的东西。
        const [, token, revision, ...rest] = parts;
        const allowed = token && revision && rest.length && MODULE_FILE.test(rest.at(-1)!) ? await located(token) : undefined;
        const relative = rest.join("/");
        if (!allowed || !allowed.folders.some((folder) => relative.startsWith(`${folder}/`))) {
          outgoing.writeHead(404).end();
          return;
        }
        file = await packageFile(allowed.root, rest);
        readers = "null";
      } else if (parts[0] === "_draft") {
        const [, setupId, ...rest] = parts;
        const relative = rest.join("/");
        const draft = setupId && rest.length ? await draftPackage(setupId) : undefined;
        if (!draft || !servable(draft.manifest, relative)) {
          outgoing.writeHead(404).end();
          return;
        }
        file = await packageFile(draft.root, rest);
        // 草稿是个人在进行中的工作，而不是公布的一揽子计划。
        readers = "null";
        csp = policy(`${origin}/_draft/${setupId}/`, draft.manifest.ui?.preview === true, modulesSource(incoming.url, `_draft/${setupId}`));
      } else {
        const [publisher, name, version, ...rest] = parts;
        const entry =
          publisher && name && version
            ? index.get(`${publisher}/${name}`, version)
            : undefined;
        const relative = rest.join("/");
        if (!entry || !rest.length || !servable(entry.manifest, relative)) {
          outgoing.writeHead(404).end();
          return;
        }
        file = await packageFile(entry.root, rest);
        csp = policy(
          `${origin}/${publisher}/${name}/${version}/`,
          entry.manifest.ui?.preview === true,
          modulesSource(incoming.url, entry.id),
        );
      }
      const stats = await stat(file);
      if (!stats.isFile()) throw new Error("not a file");
      outgoing.writeHead(200, {
        "content-type":
          MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
        "content-length": String(stats.size),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "cross-origin-opener-policy": "same-origin",
        // 页面来源不透明，所以其模块脚本是 CORS 请求，这些文件是公开的，没有证书就发送。
        "access-control-allow-origin": readers,
        ...(csp ? { "content-security-policy": csp } : {}),
      });
      if (incoming.method === "HEAD") {
        outgoing.end();
        return;
      }
      const stream = createReadStream(file);
      stream.on("error", () => outgoing.destroy());
      outgoing.once("close", () => stream.destroy());
      stream.pipe(outgoing);
    })().catch(() => {
      if (!outgoing.headersSent) outgoing.writeHead(404);
      outgoing.end();
    });
  });
  /**
   * 模块的 CSP 源代码，当它们为它的插件时。是否可以导入它们，则该模块路由在每次导入时都表示，所以在页面加载时会失败，检查永远不会锁定它。
   */
  function modulesSource(url: string | undefined, owner: string) {
    const token = new URL(url ?? "/", "http://localhost").searchParams.get("modules");
    return token && modules.get(token)?.owner === owner ? `${origin}/_modules/${token}/` : undefined;
  }
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: origin,
    panelUrl(id, version, panel) {
      const entry = index.get(id, version);
      const declared = entry?.manifest.contributes?.panels?.find(
        (item) => item.id === panel,
      );
      return declared
        ? `${origin}/${id}/${version}/${declared.entry.replace(/^\.\//, "")}`
        : undefined;
    },
    modulesToken(key, owner, resolve) {
      let token = tokens.get(key);
      if (!token) {
        token = randomBytes(18).toString("base64url");
        tokens.set(key, token);
      }
      modules.set(token, { owner, resolve });
      return token;
    },
    copyPanelUrl(projectId, entry, panel) {
      const declared = entry.manifest.contributes?.panels?.find((item) => item.id === panel);
      return declared
        ? `${origin}/_copy/${encodeURIComponent(projectId)}/${entry.id}/${declared.entry.replace(/^\.\//, "")}?revision=${entry.digest.slice(0, 16)}`
        : undefined;
    },
    draftPanelUrl: (setupId, manifest, panel, revision) => {
      const declared = manifest.contributes?.panels?.find((item) => item.id === panel);
      return declared
        ? `${origin}/_draft/${encodeURIComponent(setupId)}/${declared.entry.replace(/^\.\//, "")}?revision=${revision}`
        : undefined;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

type PluginManifest = NonNullable<ReturnType<PluginIndex["get"]>>["manifest"];

/** 页面的项目模块是：项目目录及其中的目录可能从中导入。 */
export type ModulesResolver = () => Promise<{ root: string; folders: string[] } | undefined>;

/**
 * 包的文件按其路径的部件排列。链接可以指向任何地方；插件页面是普通文件和目录，因此路径中的任何部分都不可能是链接。
 */
async function packageFile(packageRoot: string, parts: readonly string[]): Promise<string> {
  let file = await realpath(packageRoot);
  for (const part of parts) {
    file = path.join(file, part);
    if ((await lstat(file)).isSymbolicLink()) throw new Error("link");
  }
  return file;
}

/** 已声明的面板目录和软件包的素材；从未显示或原生代码。 */
function servable(
  manifest: PluginManifest,
  relative: string,
): boolean {
  if (relative.startsWith("assets/")) return true;
  return (manifest.contributes?.panels ?? []).some((panel) => {
    const folder = path.posix.dirname(panel.entry.replace(/^\.\//, ""));
    return folder === "." ? relative === panel.entry.replace(/^\.\//, "") : relative.startsWith(`${folder}/`);
  });
}
