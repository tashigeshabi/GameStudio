import {gameInstructions} from "../src/daemon/modules/project/workbench.js";
import { expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../src/daemon/app.js";

it("creates a native Blueprint workspace and restores the engine without enabling web preview", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "studio-ue-"));
  const original = process.env.GAMESTUDIO_UE_ROOT;
  const config = { dataDirectory: path.join(dir, "data"), preinstalledPluginsDirectory: path.resolve(".runtime/preinstalled-plugins") };
  let app = createApp(config);
  try {
    process.env.GAMESTUDIO_UE_ROOT = dir;
    for (const [file, content] of Object.entries({
      "Engine/Binaries/Win64/UnrealEditor.exe": "",
      "Engine/Build/Build.version": '{"MajorVersion":5,"MinorVersion":99}',
      "Templates/TP_BlankBP/TP_BlankBP.uproject": '{"FileVersion":3}',
      "Templates/TP_BlankBP/Config/TemplateDefs.ini": "",
      "Templates/TP_BlankBP/Config/DefaultEngine.ini": "GameName=TP_BlankBP",
    })) {
      const target = path.join(dir, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    const unreal = { version: "5.99", template: "blank", projectName: "StudioDemo" };
    const create = (extra: object) => app.inject({ method: "POST", url: "/projects", payload: { type: "general", unreal, ...extra } });
    expect((await create({ wechatGame: true })).statusCode).toBe(400);
    expect((await create({ workspacePath: dir })).statusCode).toBe(400);
    expect((await create({ unreal: { ...unreal, projectName: "../bad" } })).statusCode).toBe(400);
    const res = await create({ name: "森林" });
    expect(res.statusCode, res.body).toBe(201);
    const project = res.json();
    expect(project.webPreviewEnabled).toBe(false);
    const read = (file: string) => readFile(path.join(project.workspacePath, file), "utf8");
    const descriptor=JSON.parse(await read(".gamestudio/project.json"));
    expect(descriptor).toMatchObject({engine:{id:"unreal",version:"5.99"},template:"blank",targets:[{id:"windows",primary:true}]});
    const report=(await app.inject({method:"GET",url:"/projects/"+project.id+"/workflows"})).json();
    expect(report.canAddWechat).toBe(true);
    expect(report.adapters.map((a:{id:string})=>a.id)).toEqual(["canvas","unreal"]);
    expect(report.adapters[1].nodes.map((n:{type:string})=>n.type)).toEqual(["unreal.detect","unreal.open"]);
    expect(report.platforms).toContainEqual(expect.objectContaining({type:"windows"}));
    await writeFile(path.join(project.workspacePath,".gamestudio/project.json"),JSON.stringify({schemaVersion:1,creationType:descriptor.creationType,engine:descriptor.engine,platforms:["windows"]}));
    expect(JSON.parse(await read("StudioDemo.uproject")).EngineAssociation).toBe("5.99");
    expect(await read("Config/DefaultEngine.ini")).toBe("GameName=StudioDemo");
    expect(await read("AGENTS.md")).toContain("StudioDemo.uproject");
    const forest = "/projects/" + project.id + "/unreal/forest";
    const canvas = "/projects/" + project.id + "/canvas";
    const boardUrl = canvas + "/boards/ue-scene";
    const workspace = async () => (await app.inject({method:"GET",url:canvas+"/workspace"})).json();
    expect((await workspace()).boards[0].id).toEqual("ue-scene");
    expect((await workspace()).assets).toHaveLength(0);
    const initial = (await app.inject({method:"GET",url:boardUrl})).json();
    expect(initial.board.nodes.map((n:{id:string})=>n.id)).toEqual(["brief"]);
    expect(initial.board.edges).toHaveLength(0);
    const scene = {version:1,objects:{pine:7,rock:4},radius:19,seed:33};
    const save = () => app.inject({method:"PUT",url:forest+"/canvas",payload:{revision:initial.revision,plan:scene}});
    const saved = await save();
    expect(saved.statusCode,saved.body).toBe(200);
    expect(saved.json().canvasPlan).toEqual(scene);
    const graph = (await app.inject({method:"GET",url:boardUrl})).json().board;
    expect(graph.nodes.map((n:{id:string})=>n.id).sort()).toEqual(["brief","build","count-pine","count-rock","layout","model-pine","model-rock"]);
    expect(graph.edges).toHaveLength(7);
    const model = graph.nodes.find((n:{id:string})=>n.id==="model-pine");
    const custom = { ...scene,objects:{ ["asset-"+model.data.assetId]: 2 } };
    const update = await app.inject({method:"PUT",url:forest+"/canvas",payload:{revision:saved.json().boardRevision,plan:custom}});
    expect(update.statusCode,update.body).toBe(200);
    expect(update.json().canvasPlan).toEqual(custom);
    const restore = await app.inject({method:"PUT",url:forest+"/canvas",payload:{revision:update.json().boardRevision,plan:scene}});
    expect(restore.statusCode,restore.body).toBe(200);
    expect((await save()).statusCode).toBe(409);
    const plan = { count: 9, seed: 21, radius: 8 };
    expect((await app.inject({ method: "POST", url: forest, payload: plan })).statusCode).toBe(400);
    const planFile = path.join(project.workspacePath, ".gamestudio/forest.json");
    await writeFile(planFile, JSON.stringify({ ...plan, script: "untrusted" }));
    expect((await app.inject({ method: "GET", url: forest })).json().invalidPlan).toBe(true);
    await writeFile(planFile, JSON.stringify(plan));
    expect((await app.inject({ method: "GET", url: forest })).json()).toMatchObject({ plan, invalidPlan: false, runs: [] });
    const view = await app.inject({ method: "GET", url: "/projects/" + project.id + "/plugins?locale=en" });
    expect(view.json().plugins).toContainEqual(expect.objectContaining({
      id: "ohmygame/unreal-engine", startsGame: true, used: expect.any(String),
    }));
    const url="/projects/"+project.id+"/workflows";
    const add=(confirm:boolean)=>app.inject({method:"POST",url:url+"/wechat",payload:{confirm}});
    expect((await add(false)).statusCode).toBe(400);
    const added=await add(true);
    expect(added.statusCode,added.body).toBe(200);
    expect((await add(true)).statusCode).toBe(409);
    expect(JSON.parse(await read(".gamestudio/project.json")).platforms).toEqual(["windows","wechat"]);
    expect((await gameInstructions(project)).join(" ")).toContain("separate implementations");
    await app.close();
    app = createApp(config);
    const mixed=(await app.inject({method:"GET",url})).json();
    expect(mixed.platforms.map((p:{type:string})=>p.type)).toEqual(["windows","wechat"]);
    expect(mixed.canAddWechat).toBe(false);
    expect((await workspace()).boards.map((b:{id:string})=>b.id)).toEqual(["ue-scene","wechat-plan"]);
    const items = (await app.inject({ method: "GET", url: "/projects" })).json();
    expect((await app.inject({method:"GET",url:forest})).json().canvasPlan).toEqual(scene);
    expect((await workspace()).assets).toHaveLength(2);
    expect(items.find((p: {id: string}) => p.id === project.id)).toMatchObject({ unreal, webPreviewEnabled: false });
  } finally {
    if (original === undefined) delete process.env.GAMESTUDIO_UE_ROOT;
    else process.env.GAMESTUDIO_UE_ROOT = original;
    await app.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}, 30000);
