import {gameDescriptor} from "../../../../shared/project/creation.js";
import { scenePrompt } from "../../../../shared/contracts/scene.js";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { blueprintTemplates, type BlueprintTemplate, type UnrealOptions, type UnrealProject } from "../../../../shared/contracts/unreal.js";
import type { ProjectState } from "../../../../shared/contracts/contracts.js";

const templates = { "third-person": "TP_ThirdPersonBP", blank: "TP_BlankBP" };
const descriptor = ".gamestudio/project.json";
const validName = /^[A-Za-z][A-Za-z0-9_]{0,19}$/;
const editor = "Engine/Binaries/Win64/UnrealEditor.exe";
const exists = (file: string) => lstat(file).then(s => s.isFile(), () => false);

async function templatePlan(root: string, template: BlueprintTemplate) {
  const name = templates[template];
  const source = path.join(root, "Templates", name);
  const defs = await readFile(path.join(source, "Config/TemplateDefs.ini"), "utf8");
  const packs = [...defs.matchAll(/^SharedContentPacks=\(MountName="(\w+)",DetailLevels=\("(\w+)"\)\)/gm)]
    .map(([, mount, level]) => ({ mount, dir: path.join(root, "Templates/TemplateResources", level, mount, "Content") }));
  if (template === "third-person" && (!packs.length || !(await exists(path.join(source, "Content/ThirdPerson/Lvl_ThirdPerson.umap"))))) throw Error("Incomplete third-person template");
  for (const pack of packs) if (!(await readdir(pack.dir)).length) throw Error("Missing UE resources: " + pack.mount);
  const data = JSON.parse(await readFile(path.join(source, name + ".uproject"), "utf8"));
  return { name, source, packs, data };
}

// 从本地安装中选择引擎可执行文件，从工作区文件中选择。
export async function installations() {
  const roots = new Set<string>();
  if (process.env.GAMESTUDIO_UE_ROOT) roots.add(process.env.GAMESTUDIO_UE_ROOT);
  const manifest = path.join(process.env.ProgramData ?? "C:/ProgramData", "Epic/UnrealEngineLauncher/LauncherInstalled.dat");
  try {
    for (const entry of JSON.parse(await readFile(manifest, "utf8")).InstallationList)
      if (/^UE_5\.\d+$/.test(entry.AppName) && typeof entry.InstallLocation === "string") roots.add(entry.InstallLocation);
  } catch { /* 自定义安装无需Epic Launger即可工作。 */ }
  const engines = [];
  for (const root of roots) {
    if (!path.isAbsolute(root) || !(await exists(path.join(root, editor)))) continue;
    const build = await readFile(path.join(root, "Engine/Build/Build.version"), "utf8").then(s => JSON.parse(s)).catch(() => null);
    if (build?.MajorVersion !== 5 || !Number.isInteger(build.MinorVersion)) continue;
    const version = "5." + build.MinorVersion;
    const available = [];
    for (const template of blueprintTemplates)
      if (await templatePlan(root, template).catch(() => undefined)) available.push(template);
    engines.push({ version, root, templates: available });
  }
  return engines.sort((a,b) => b.version.localeCompare(a.version, "en", { numeric: true }));
}

export async function prepareUnreal(options: UnrealOptions) {
  const engine = (await installations()).find(e => e.version === options.version && e.templates.includes(options.template));
  if (!engine) throw Error("UE version or Blueprint template unavailable");
  const projectName = options.projectName || "Game" + randomUUID().slice(0, 8);
  if (!validName.test(projectName) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(projectName)) throw Error("Invalid Unreal project name");
  const plan = await templatePlan(engine.root, options.template);
  const project: UnrealProject = { version: engine.version, template: options.template, projectName, projectFile: projectName + ".uproject" };
  return async (workspace: string) => {
    const dest = (file: string) => path.join(workspace, file);
    const copy = { recursive: true, force: false, errorOnExist: true };
    for (const folder of ["Config", ".gamestudio", "SourceAssets/Blender", "Exports", "Builds"])
      await mkdir(dest(folder), { recursive: true });
    for (const file of await readdir(path.join(plan.source, "Config"))) {
      if (!file.endsWith(".ini") || /^(TemplateDefs|config)\.ini$/i.test(file)) continue;
      const text = await readFile(path.join(plan.source, "Config", file), "utf8");
      await writeFile(dest("Config/" + file), text.replaceAll(plan.name, projectName)
        .replace(/^ProjectID=.*$/m, "ProjectID=" + randomUUID().replaceAll("-", "").toUpperCase())
        .replace(/^ProjectName=.*$/m, "ProjectName=" + projectName), { flag: "wx" });
    }
    const content = path.join(plan.source, "Content");
    if (await lstat(content).then(s => s.isDirectory(), () => false)) await cp(content, dest("Content"), copy);
    else await mkdir(dest("Content"));
    for (const pack of plan.packs) await cp(pack.dir, dest("Content/" + pack.mount), copy);
    const save = (file: string, value: unknown) => writeFile(dest(file), JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    await save(project.projectFile, { ...plan.data, EngineAssociation: engine.version });
    await save(descriptor,gameDescriptor("unreal-game",project));
    await writeFile(dest("AGENTS.md"), [
      "# Unreal Engine " + project.version + " / " + project.projectFile,
      "Use the " + project.template + " Blueprint project for Windows. Read .gamestudio/project.json first.",
      "Verify the active editor project before edits. Use Unreal editor tools for .uasset and .umap. Never edit their bytes directly.",
      "Keep Blender originals in SourceAssets/Blender and exchange files in Exports. Import via Unreal into /Game/GameStudio.",
      scenePrompt,
      "Do not run npm or start a web preview. Back up assets before bulk changes. Report unverified editor actions.",
    ].join("\n"), { flag: "wx" });
    const { ensureSceneBoard } = await import("./scene-init.js");
    await ensureSceneBoard(workspace,project.template === "third-person");
    return project;
  };
}

export async function attachUnreal(project: ProjectState) {
  if (project.type !== "general") return;
  const config = await readFile(path.join(project.workspacePath, descriptor), "utf8").then(s => JSON.parse(s)).catch(() => null);
  const e = config?.engine;
  if (config?.creationType !== "unreal-game" || e?.id !== "unreal" || !validName.test(e.projectName) ||
      e.projectFile !== e.projectName + ".uproject" || !blueprintTemplates.includes(e.template) || !/^5\.\d+$/.test(e.version)) return;
  project.unreal = { projectName: e.projectName, projectFile: e.projectFile, version: e.version, template: e.template };
  project.webPreviewEnabled = false;
}

export async function openUnreal(project: ProjectState) {
  const info = project.unreal;
  if (!info) throw Error("Not a GameStudio Unreal project");
  const file = path.join(project.workspacePath, info.projectFile);
  const engine = (await installations()).find(e => e.version === info.version);
  if (!engine || !await exists(file)) throw Error("Unreal editor or project file missing");
  if (JSON.parse(await readFile(file, "utf8")).EngineAssociation !== info.version) throw Error("UE version mismatch");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(path.join(engine.root, editor), [file], { cwd: engine.root, detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}
