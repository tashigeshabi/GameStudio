import {gameInstructions} from "../src/daemon/modules/project/workbench.js";
import { it, expect, vi } from "vitest";
import { mkdir, cp, mkdtemp, writeFile, readFile, access, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { createApp } from "../src/daemon/app.js";
import { createWeChatGame, wechatAction } from "../src/daemon/modules/platforms/wechat/wechat.service.js";

it("creates and plays a WeChat game and stages only its files for the CLI", async () => {
  const dataDirectory = await mkdtemp(path.join(tmpdir(), "wechat-studio-"));
  const app = createApp({
    dataDirectory,
    preinstalledPluginsDirectory: path.resolve(".runtime/preinstalled-plugins"),
  });
  try {
    const parentDirectory=await mkdtemp(path.join(tmpdir(),"game-creation-"));
    try{
      const custom=await app.inject({method:"POST",url:"/projects",payload:{type:"general",wechatGame:true,parentDirectory,name:"LocalGame"}});
      expect(custom.statusCode,custom.body).toBe(201);
      expect(path.dirname(custom.json().workspacePath)).toBe(parentDirectory);
      await access(path.join(custom.json().workspacePath,"wechat-game","game.js"));
    }finally{await rm(parentDirectory,{recursive:true,force:true})}
    const res = await app.inject({
      method: "POST",
      url: "/projects",
      payload: { type: "general", wechatGame: true, name: "Kiwi" },
    });
    expect(res.statusCode, res.body).toBe(201);
    const { id, workspacePath } = res.json();
    expect(path.dirname(workspacePath)).not.toBe(parentDirectory);
    const descriptor=path.join(workspacePath,".gamestudio","project.json");
    expect(JSON.parse(await readFile(descriptor,"utf8"))).toMatchObject({engine:{id:"javascript"},template:"blank",targets:[{id:"wechat",primary:true}]});
    await rm(descriptor);
    const folder = path.join(workspacePath, "wechat-game");
    const url = "/projects/" + id + "/wechat-game";
    expect((await app.inject({ method: "GET", url })).json().enabled).toBe(
      true,
    );
    const checked = await app.inject({
      method: "POST",
      url,
      payload: { action: "check" },
    });
    expect(checked.statusCode, checked.body).toBe(200);
    const report = (await app.inject({method:"GET",url:"/projects/"+id+"/workflows"})).json();
    expect(report.adapters.map((a:{id:string})=>a.id)).toEqual(["canvas","wechat"]);
    const rules=(await gameInstructions(res.json())).join(" ");
    expect(rules).toContain("wx APIs");
    expect(rules).not.toContain("Unreal");
    const workspace=(await app.inject({method:"GET",url:"/projects/"+id+"/canvas/workspace"})).json();
    expect(workspace.boards[0].id).toBe("wechat-plan");
    const plan=(await app.inject({method:"GET",url:"/projects/"+id+"/canvas/boards/wechat-plan"})).json();
    expect(plan.board.nodes).toHaveLength(4);
    expect(plan.board.edges).toHaveLength(3);
    expect(report.engines).toContainEqual(expect.objectContaining({type:"javascript"}));
    await expect(access(descriptor)).rejects.toMatchObject({code:"ENOENT"});
    expect(report.platforms).toContainEqual(expect.objectContaining({type:"wechat"}));
    expect(report.history).toContainEqual(expect.objectContaining({kind:"wechat.check",status:"succeeded"}));
    expect(report.history).toContainEqual(expect.objectContaining({kind:"wechat",status:"succeeded"}));
    let touch!: (event: unknown) => void;
    const titles: string[] = [];
    const canvas = {
      getContext: () => ({
        scale() {},
        fillRect() {},
        fillText(text: string) {
          titles.push(text);
        },
        beginPath() {},
        arc() {},
        fill() {},
      }),
    };
    runInNewContext(await readFile(path.join(folder, "game.js"), "utf8"), {
      wx: {
        createCanvas: () => canvas,
        getWindowInfo: () => ({ windowWidth: 360, windowHeight: 720 }),
        onTouchStart: (fn: typeof touch) => (touch = fn),
      },
    });
    touch({ touches: [{ clientX: 180, clientY: 360 }] });
    expect(titles.at(-1)).toMatch(/1$/);
    await writeFile(path.join(folder, "project.private.config.json"), "{}");
    const appid = "wx0123456789abcdef";
    let calls = 0;
    await expect(
      wechatAction(folder, "open", "", "", async () => {
        calls++;
      }),
    ).rejects.toThrow("Invalid AppID");
    await wechatAction(folder, "upload", appid, "1.0.0", async (args) => {
      const out = args[2];
      expect(args).toEqual([
        "upload",
        "--project",
        out,
        "--version",
        "1.0.0",
        "--desc",
        "GameStudio 1.0.0",
      ]);
      expect(out).not.toBe(folder);
      expect(
        JSON.parse(
          await readFile(path.join(out, "project.config.json"), "utf8"),
        ).appid,
      ).toBe(appid);
      await expect(
        access(path.join(out, "project.private.config.json")),
      ).rejects.toThrow();
      calls++;
    });
    expect(calls).toBe(1);
    expect(
      JSON.parse(
        await readFile(path.join(folder, "project.config.json"), "utf8"),
      ).appid,
    ).toBe("touristappid");
    await wechatAction(folder, "open", appid, "", async (args) => {
      expect(args).toEqual(["open", "--project", folder]);
      calls++;
    });
    expect((await app.inject({ method: "GET", url })).json().appid).toBe(appid);
    await expect(
      wechatAction(
        folder,
        "upload",
        "wxabcdef0123456789",
        "1.0.0",
        async () => {
          calls++;
        },
      ),
    ).rejects.toThrow("AppID does not match");
    expect(calls).toBe(2);

    // 切换到创建者决不能回到本地启动器。
    await writeFile(path.join(workspacePath, "package.json"), JSON.stringify({
      creator: { version: "3.8.8" },
    }));
    const build = path.join(workspacePath, "build", "wechatgame");
    const check = () => app.inject({ method: "POST", url, payload: { action: "check" } });
    expect((await check()).json().error).toBe("WECHAT_BUILD_REQUIRED");
    await mkdir(build, { recursive: true });
    expect((await check()).json().error).toBe("WECHAT_BUILD_REQUIRED");
    await cp(folder, build, { recursive: true });
    expect((await check()).json()).toEqual({ ok: true, folder: build });
    const status = (await app.inject({ method: "GET", url })).json();
    expect(status.folder).toBe(build);
    await wechatAction(status.folder, "open", appid, "", async (args) => {
      expect(args).toEqual(["open", "--project", build]);
    });
  } finally {
    await app.close();
    await rm(dataDirectory, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30000);

it("keeps both success and failure from the CLI when Windows locks the staging folder", async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), "wechat-lock-"));
  const folder = path.join(workspace, "wechat-game");
  const staged = new Set<string>();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const locked = Object.assign(new Error("locked"), { code: "EBUSY" });
  const remove = vi.fn<typeof rm>().mockRejectedValue(locked);
  const upload = (failure?: Error) =>
    wechatAction(folder, "upload", "wx0123456789abcdef", "1.0.0", async (args) => {
      staged.add(args[2]);
      if (failure) throw failure;
    }, remove);
  try {
    await createWeChatGame(workspace);
    await expect(upload()).resolves.toBeUndefined();
    const failure = new Error("DevTools rejected upload");
    await expect(upload(failure)).rejects.toBe(failure);
    expect(staged.size).toBe(2);
    for (const dir of staged) {
      expect(remove).toHaveBeenCalledWith(dir, expect.objectContaining({
        recursive: true, force: true, maxRetries: 5, retryDelay: 150,
      }));
      expect(warn).toHaveBeenCalledWith(expect.any(String), dir, locked);
    }
  } finally {
    warn.mockRestore();
    for (const dir of [workspace, ...staged]) {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});
