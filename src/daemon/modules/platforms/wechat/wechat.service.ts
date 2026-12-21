import { appName, wechat } from "../../../../shared/config/index.js";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  lstat,
  rm,
  access,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";


const game = `// WeChat Mini Game: tap the kiwi to score.
const canvas = wx.createCanvas();
const ctx = canvas.getContext("2d");
const screen = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
const w = screen.windowWidth, h = screen.windowHeight;
const ratio = screen.pixelRatio || 1;
canvas.width = w * ratio;
canvas.height = h * ratio;
ctx.scale(ratio, ratio);
let score = 0, x = w / 2, y = h / 2;
function circle(cx, cy, radius, fill) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, 2 * Math.PI);
  ctx.fill();
}
function draw() {
  ctx.fillStyle = "#172e27";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.font = "bold 26px sans-serif";
  ctx.fillText("点点猕猴桃  " + score, w / 2, 115);
  circle(x,y,37,"#cb9065");
  circle(x,y,32,"#c4eb78");
  circle(x,y,11,"#fffbdc");
  for (let i=0; i<12; i++) circle(x+17*Math.cos(i*Math.PI/6),y+17*Math.sin(i*Math.PI/6),2,"#493d35");
}
wx.onTouchStart(({touches}) => {
  const p = touches[0];
  if (!p || Math.hypot(p.clientX-x,p.clientY-y)>37) return;
  score++;
  x = 40 + Math.random() * (w - 80);
  y = 165 + Math.random() * (h - 210);
  draw();
});
draw();
`;

const config = (appid: string) =>
  JSON.stringify(
    {
      appid,
      compileType: "game",
      projectname: appName,
      setting: { es6: true, minified: true },
    },
    null,
    2,
  );
export async function createWeChatGame(workspace: string) {
  const folder = path.join(workspace, "wechat-game");
  await mkdir(folder);
  await writeFile(path.join(folder, "game.js"), game);
  await writeFile(
    path.join(folder, "game.json"),
    JSON.stringify({ deviceOrientation: wechat.deviceOrientation }) + "\n",
  );
  await writeFile(
    path.join(folder, "project.config.json"),
    config(wechat.appId),
  );
  await writeFile(
    path.join(folder, "AGENTS.md"),
    "Develop a native WeChat Mini Game here. Keep game.js, game.json and project.config.json. Use wx APIs, not DOM or HTML. Do not upload or publish.\n",
  );
}

async function findTools() {
  const dirs = [
    process.env.WECHAT_DEVTOOLS_DIR,
    "D:/微信web开发者工具",
    "C:/Program Files (x86)/Tencent/微信web开发者工具",
    "C:/Program Files/Tencent/微信web开发者工具",
  ];
  for (const dir of dirs) {
    if (!dir || !path.isAbsolute(dir)) continue;
    try {
      await access(path.join(dir, "cli.bat"));
      return dir;
    } catch {
      /* 试下个安装。 */
    }
  }
}

async function check(folder: string) {
  if (!(await lstat(folder)).isDirectory())
    throw Error("Expected a regular game directory");
  for (const file of ["game.js", "game.json", "project.config.json"]) {
    if (!(await lstat(path.join(folder, file))).isFile())
      throw Error("Invalid " + file);
  }
  const settings = JSON.parse(
    await readFile(path.join(folder, "project.config.json"), "utf8"),
  );
  if (
    settings.compileType !== "game" ||
    (settings.miniprogramRoot && settings.miniprogramRoot !== "./")
  )
    throw Error("Expected a root-level WeChat Mini Game");
  const options = JSON.parse(
    await readFile(path.join(folder, "game.json"), "utf8"),
  );
  if (!options || Array.isArray(options) || typeof options !== "object")
    throw Error("Invalid game.json");
  if (!(await readFile(path.join(folder, "game.js"), "utf8")).trim())
    throw Error("Empty game.js");
  return settings;
}

// 阶段性只包含游戏素材。绝不包括工作区、 代理设置或本地 IDE 首选项。
async function stage(src: string, dest: string) {
  for (const entry of await readdir(src, { withFileTypes: true })) {
    const name = entry.name;
    if (
      name.startsWith(".") ||
      [
        "node_modules",
        "AGENTS.md",
        "project.private.config.json",
        "project.config.json",
      ].includes(name)
    )
      continue;
    const file = path.join(src, name),
      out = path.join(dest, name);
    if (entry.isSymbolicLink()) throw Error("Links are unsupported: " + name);
    if (entry.isDirectory()) {
      await mkdir(out);
      await stage(file, out);
    } else if (
      entry.isFile() &&
      /\.(js|json|png|jpe?g|gif|webp|mp3|wav|ogg|m4a|ttf|woff2?|wasm|bin|atlas|fnt)$/i.test(
        name,
      )
    ) {
      if ((await lstat(file)).nlink !== 1) throw Error("Linked file: " + name);
      await writeFile(out, await readFile(file));
    } else throw Error("Unsupported game asset: " + name);
  }
}

export async function wechatAction(
  folder: string,
  action: "open" | "upload" | "check",
  appid = "",
  version = "",
  run = runCli,
  remove = rm,
) {
  const settings = await check(folder);
  const configured = /^wx[a-f0-9]{16}$/i.test(settings.appid)
    ? settings.appid
    : "";
  if (action !== "check" && configured && configured !== appid)
    throw Error("AppID does not match project.config.json");
  if (action === "open") {
    if (!/^wx[a-f0-9]{16}$/i.test(appid)) throw Error("Invalid AppID");
    if (!configured) {
      const configPath = path.join(folder, "project.config.json");
      if ((await lstat(configPath)).nlink !== 1)
        throw Error("Linked project config");
      await writeFile(
        configPath,
        JSON.stringify({ ...settings, appid }, null, 2) + "\n",
      );
    }
    return run(["open", "--project", folder]);
  }
  if (
    action === "upload" &&
    (!/^wx[a-f0-9]{16}$/i.test(appid) ||
      !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version))
  )
    throw Error("Invalid AppID or version");
  const tmp = await mkdtemp(path.join(os.tmpdir(), "gamestudio-wechat-"));
  try {
    await stage(folder, tmp);
    await writeFile(
      path.join(tmp, "project.config.json"),
      JSON.stringify({
        ...settings,
        appid: action === "upload" ? appid : settings.appid,
      }),
    );
    await check(tmp);
    if (action === "upload")
      await run([
        "upload",
        "--project",
        tmp,
        "--version",
        version,
        "--desc",
        `${appName} ` + version,
      ]);
  } finally {
    // DevTools 可以在 CLI 退出后保持一个 Windows 手柄的打开。清除绝不能取代 CLI 结果或原始的中转错误。
    try {
      await remove(tmp, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 150,
      });
    } catch (error) {
      console.warn("Could not remove WeChat staging directory", tmp, error);
    }
  }
}

async function runCli(args: string[]) {
  const dir = await findTools();
  if (!dir) throw Error(`Set WECHAT_DEVTOOLS_DIR and restart ${appName}`);
  await new Promise<void>((resolve, reject) => {
    // 使用供应商启动器：最近 DevTools 从节点切换到 Electron。引用每个参数并拒绝 shell扩展，包括来自导入项目的路径。
    if (args.some((arg) => /["%!?^&|<>\r\n]/.test(arg)))
      throw Error("Unsupported characters in WeChat project path");
    const command =
      ".\\cli.bat " + args.map((arg) => '"' + arg + '"').join(" ");
    const child = execFile(
      path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "cmd.exe"),
      ["/d", "/v:off", "/s", "/c", '"' + command + '"'],
      {
        cwd: dir,
        windowsVerbatimArguments: true,
        windowsHide: true,
        timeout: 120000,
      },
      (error, stdout, stderr) => {
        const output = stdout + "\n" + stderr;
        if (
          /service port disabled|服务端口已关闭|Enable IDE Service/i.test(
            output,
          )
        )
          return reject(Error("WECHAT_PORT_DISABLED"));
        if (error || /\[error\]|^× (?:upload|open)/im.test(output))
          return reject(
            Error(
              output.trim().slice(0, 450) ||
                error?.message ||
                "WeChat DevTools failed",
            ),
          );
        resolve();
      },
    );
    // GUI 无法回答交互 CLI 提示。绝不默认启用服务。
    child.stdout?.on("data", (chunk) => {
      if (
        /service port disabled|服务端口已关闭|Enable IDE Service/i.test(
          String(chunk),
        )
      ) {
        reject(Error("WECHAT_PORT_DISABLED"));
        child.kill();
      }
    });
    child.stdin?.end();
  });
}

async function isDirectory(folder: string) {
  return lstat(folder).then((stat) => stat.isDirectory(), () => false);
}

// 创建者项目仍然可以包含由 GameStudio 创建的本地启动器。
export async function wechatTarget(workspace: string) {
  const native = path.resolve(workspace, "wechat-game");
  const manifest = path.resolve(workspace, "package.json");
  const file = await lstat(manifest).catch(() => undefined);
  const creator = file?.isFile() && await readFile(manifest, "utf8")
    .then((text) => JSON.parse(text).creator?.version)
    .catch(() => undefined);
  const enabled = await isDirectory(native);
  if (!creator) return { folder: native, enabled, needsBuild: false, engine:"javascript" };

  const build = path.resolve(workspace, "build");
  const folder = path.join(build, "wechatgame");
  const ready = await isDirectory(build) && await isDirectory(folder)
    && await check(folder).then(() => true, () => false);
  return { folder, enabled: enabled || ready, needsBuild: !ready, engine:"cocos" };
}

export async function wechatStatus(workspacePath: string) {
  const target = await wechatTarget(workspacePath);
  const config = target.enabled && !target.needsBuild
    ? await check(target.folder).catch(() => undefined)
    : undefined;
  return {
    ...target,
    appid: /^wx[a-f0-9]{16}$/i.test(config?.appid) ? config.appid : "",
    tools: !!(await findTools()),
  };
}
