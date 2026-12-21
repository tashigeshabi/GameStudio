import {sceneRange} from "../../../../shared/contracts/scene-flow.js";
import {digest,hashes,saveProgress,validateProgress,type Progress} from "./scene-progress.js";
import type { WorkflowEngine } from "../../workflow/engine.js";
import { convertModels } from "../../tools/blender-convert.js";
import { backupScene } from "./scene-backup.js";
import { meshName, normalizeScene, validScene, sceneCount, type ScenePlan, type Model } from "../../../../shared/contracts/scene.js";
import { randomUUID } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProjectState } from "../../../../shared/contracts/contracts.js";
import { validForest, type ForestPlan, type ForestStage } from "../../../../shared/contracts/forest.js";
import { installations } from "./unreal.service.js";
import { findBlender } from "../../tools/blender.js";
import { placeForest, verifyForest } from "./forest-scripts.js";

export async function readPlan(workspace: string) {
  const dir = path.join(workspace, ".gamestudio");
  
  try {
    if (!(await lstat(dir)).isDirectory()) return { invalidPlan: true };
    const scene = path.join(dir, "scene.json");
    const modern = await lstat(scene).catch(e => { if (e.code !== "ENOENT") throw e; });
    const file = modern ? scene : path.join(dir, "forest.json");
    const stat = modern ?? await lstat(file);
    if (!stat.isFile() || stat.size > 2048) return { invalidPlan: true };
    const plan: unknown = JSON.parse(await readFile(file, "utf8"));
    return validScene(plan) || (!modern && validForest(plan)) ? { plan, invalidPlan: false } : { invalidPlan: true };
  } catch (error) {
    return { invalidPlan: (error as NodeJS.ErrnoException).code !== "ENOENT" };
  }
}

async function execute(exe: string, args: string[], cwd: string, timeout: number, job: string, marker?: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout,
      env: { ...process.env, GAMESTUDIO_JOB: job, PYTHONNOUSERSITE: "1" },
    });
    let tail = "";
    let found = !marker;
    let reason: string | undefined;
    const output = (data: Buffer) => {
      tail += data.toString();
      if (marker && tail.includes(marker)) found = true;
      reason ??= tail.match(/RuntimeError: (GS_NO_SPACE|GS_GROUND_MISSING)/)?.[1];
      tail = tail.slice(-32000);
    };
    child.stdout.on("data", output);
    child.stderr.on("data", output);
    child.once("error", reject);
    child.once("close", code => {
      if (code === 0 && found) return resolve();
      if (reason) return reject(Error(reason));
      const line = tail.split(/\r?\n/).filter(s => /Error:|AssertionError|Fatal error/i.test(s)).at(-1);
      reject(Error(path.basename(exe) + " (" + code + ") " + (line ?? (child.killed ? "Timed out" : "Missing completion marker")).slice(0, 260)));
    });
  });
}

export async function checkEditor(file: string) {
  if (process.platform !== "win32") throw Error("Windows required");
  const ps = path.join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  const { stdout } = await promisify(execFile)(ps, ["-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Filter \"Name='UnrealEditor.exe' OR Name='UnrealEditor-Cmd.exe'\" | ForEach-Object { if (!$_.CommandLine -or $_.CommandLine.ToLowerInvariant().Replace('/','\\').Contains($env:GS_UE_FILE)) { 'busy' } }"],
    { windowsHide: true, timeout: 12000, env: { ...process.env, GS_UE_FILE: file.toLowerCase() } });
  if (stdout.includes("busy")) throw Error("UE_EDITOR_BUSY");
}

export async function generateForest(project: ProjectState, plan: ForestPlan | ScenePlan, id: string, progress: (stage: ForestStage) => void, sources: Partial<Record<Model,Buffer>>, workflow:WorkflowEngine, end="play", resume?:Progress) {
  const info = project.unreal;
  if (info?.template !== "third-person" || !(validScene(plan) || validForest(plan))) throw Error("Invalid forest task");
  const root = project.workspacePath;
  const file = path.join(root, info.projectFile);
  if (!(await lstat(file)).isFile() || JSON.parse(await readFile(file, "utf8")).EngineAssociation !== info.version)
    throw Error("UE version mismatch");
  const engine = (await installations()).find(e => e.version === info.version);
  const blender = await findBlender();
  if (!engine || !blender) throw Error("Blender or UE not installed");
  const exe = path.join(engine.root, "Engine/Binaries/Win64/UnrealEditor-Cmd.exe");
  const level = path.join(root, "Content/ThirdPerson/Lvl_ThirdPerson.umap");
  if (!(await lstat(level)).isFile()) throw Error("Third-person level missing");
  await checkEditor(file);
  const dir = path.join(root, ".gamestudio");
  if (!(await lstat(dir)).isDirectory()) throw Error("Invalid workspace");
  const runs = path.join(dir, "runs");
  await mkdir(runs, {recursive:true});
  if (!(await lstat(runs)).isDirectory()) throw Error("Invalid runs folder");
  const job = path.join(runs, id);
  if(!resume) await mkdir(job);
  if(!(await lstat(job)).isDirectory())throw Error("Invalid run directory");
  const temp = await mkdtemp(path.join(tmpdir(), "gs-forest-"));
  try {
    const scene = normalizeScene(plan);
    const types = (Object.keys(scene.objects) as Model[]).filter(k => scene.objects[k]);
    if(!resume) for (const key of types) await writeFile(path.join(job,meshName(key)+".glb"),sources[key]!,{flag:"wx"});
    const instances = types.flatMap(k => Array<string>(scene.objects[k]!).fill(meshName(k)));
    const input=JSON.stringify({ ...scene, instances, count: sceneCount(scene), id: id.replaceAll("-", ""), workspace: root });
    const manifest=path.join(job,"input.json");
    const glb=types.map(k=>path.join(job,meshName(k)+".glb"));
    const fbx=types.map(k=>path.join(job,meshName(k)+".fbx"));
    const files=(done:number)=>[manifest,...glb,...(done>=2?fbx:[]),...(done>=3?[path.join(job,"placement.json")]:[])];
    const fingerprint=digest(JSON.stringify([input,info.version,...types.map(k=>digest(sources[k]!))]));
    const state:Progress=resume??{completed:0,blocked:false,fingerprint,files:[]};
    if(resume)await validateProgress(project,id,resume,fingerprint,files(resume.completed));
    else await writeFile(manifest,input,{flag:"wx"});
    const cached=new Map<string,unknown>();
    const steps=sceneRange(end,state.completed);
    [types,fbx,level,level].slice(0,state.completed).forEach((v,i)=>cached.set(steps[i]!.id,v));
    async function checkpoint<T>(completed:number,value:T){
      state.completed=completed;
      state.blocked=false;
      if(completed<=3)state.files=await hashes(files(completed));
      await saveProgress(project,id,state);
      return value;
    }
    const script = async (name: string, text: string) => {
      const target = path.join(temp, name + ".py");
      await writeFile(target, text);
      return target;
    };
    await checkEditor(file);

    const args = [file, "-unattended", "-nullrhi", "-nosound", "-nop4", "-stdout"];
    const editor = [...args, "-EnablePlugins=PythonScriptPlugin,EditorScriptingUtilities", "-run=pythonscript"];
    await workflow.run(project.id,"scene.build",{version:1,steps},{
      "unreal.sources":async()=>checkpoint(1,types),
      "blender.convert":({inputs})=>convertModels(blender,inputs.models![0] as Model[],job,temp,script,execute).then(result=>checkpoint(2,result)),
      "unreal.place":async({inputs})=>{
        if (!Array.isArray(inputs.models![0]) || inputs.models![0].length!==types.length) throw Error("Incomplete model batch");
        await checkEditor(file);
        state.blocked=true;
        await saveProgress(project,id,state);
        const finishBackup = await backupScene(project,id);
        await checkEditor(file);
        progress("import");
        try {
          await execute(exe, [...args, "-EnablePlugins=PythonScriptPlugin,EditorScriptingUtilities", "-nosplash", "-NoRestoreOpenAssetTabs", "-ExecutePythonScript=" + await script("place", placeForest)], engine.root, 300000, job, "GS_FOREST_SAVED");
        } finally {
          await finishBackup();
        }
        return checkpoint(3,level);
      },
      "unreal.verify":async({inputs})=>{
        if (inputs.level![0] !== level) throw Error("Wrong level");
        progress("verify");
        await execute(exe, [...editor, "-script=" + await script("verify", verifyForest)], engine.root, 300000, job, "GS_FOREST_VERIFIED");
        return checkpoint(4,level);
      },
      "unreal.play":async({inputs})=>{
        if (inputs.level![0] !== level) throw Error("Unverified level");
        progress("play");
        await execute(exe, [...args, "-game", "-benchmark", "-fps=30", "-seconds=4", "-FullStdOutLogOutput"], engine.root, 300000, job, "Bringing World /Game/ThirdPerson/Lvl_ThirdPerson");
        await checkpoint(5,true);
      },
    },{id:resume?randomUUID():id,cached,approved:["blender.convert","unreal.place"]});
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

export function forestId() { return randomUUID(); }
