import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ProjectState } from "../../../../shared/contracts/contracts.js";

const level = "ThirdPerson/Lvl_ThirdPerson";
type Inventory = Record<string, string>;

export function snapshotDir(project: ProjectState, id: string) {
  if (!project.storagePath || !/^[a-f0-9-]{36}$/.test(id)) throw Error("Invalid snapshot");
  return path.join(project.storagePath, "scenes", id);
}

// 只有级别及其外部包被恢复。可以共享导入的素材。
async function inventory(root: string, backup?: string) {
  const result: Inventory = {};
  async function visit(key: string, optional = false): Promise<void> {
    const file = path.join(root, key);
    const stat = await lstat(file).catch(error => {
      if (optional && error.code === "ENOENT") return;
      throw error;
    });
    if (!stat) return;
    if (stat.isDirectory()) {
      for (const name of (await readdir(file)).sort()) await visit(key + "/" + name);
      return;
    }
    if (!stat.isFile()) throw Error("Unsafe scene package");
    if (backup) {
      await mkdir(path.dirname(path.join(backup,key)), {recursive:true});
      await copyFile(file, path.join(backup,key));
    }
    result[key] = createHash("sha256").update(await readFile(path.join(backup ?? root,key))).digest("hex");
  }
  if (!(await lstat(root)).isDirectory() || !(await lstat(path.join(root,"ThirdPerson"))).isDirectory()) throw Error("Invalid content directory");
  await visit(level + ".umap");
  for (const parent of ["__ExternalActors__", "__ExternalObjects__"]) {
    for (const part of [parent, parent + "/ThirdPerson"]) {
      const stat = await lstat(path.join(root,part)).catch(e => { if (e.code !== "ENOENT") throw e; });
      if (stat && !stat.isDirectory()) throw Error("Invalid package directory");
    }
    await visit(parent + "/" + level, true);
  }
  return result;
}

export async function backupScene(project: ProjectState, id: string) {
  const dir = snapshotDir(project,id);
  await mkdir(path.dirname(dir), {recursive:true});
  await mkdir(dir);
  const content = path.join(project.workspacePath,"Content");
  const before = await inventory(content, path.join(dir,"before"));
  await writeFile(path.join(dir,"before.json"), JSON.stringify(before));
  return async () => {
    const after = JSON.stringify(await inventory(content));
    if (after !== JSON.stringify(before)) await writeFile(path.join(dir, "after.json"), after);
  };
}

export async function restoreScene(project: ProjectState, id: string) {
  const dir = snapshotDir(project,id);
  const content = path.join(project.workspacePath,"Content");
  const backup = path.join(dir,"before");
  const before = await inventory(backup);
  const current = await inventory(content);
  if (JSON.stringify(before) !== await readFile(path.join(dir,"before.json"),"utf8") ||
      JSON.stringify(current) !== await readFile(path.join(dir,"after.json"),"utf8")) throw Error("SCENE_CHANGED");
  const archived = path.join(dir,"undo-" + Date.now());
  const rollback: (() => Promise<void>)[] = [];
  try {
    for (const key of new Set([...Object.keys(current), ...Object.keys(before)])) {
      if (current[key] === before[key]) continue;
      const file = path.join(content,key);
      const saved = path.join(archived,key);
      await mkdir(path.dirname(saved),{recursive:true});
      if (current[key]) {
        await rename(file,saved);
        rollback.push(() => rename(saved,file));
      }
      if (before[key]) {
        await mkdir(path.dirname(file),{recursive:true});
        await copyFile(path.join(backup,key),file,constants.COPYFILE_EXCL);
        rollback.push(() => rename(file,saved + ".restored"));
      }
    }
    if (JSON.stringify(await inventory(content)) !== JSON.stringify(before)) throw Error("Restore verification failed");
  } catch (error) {
    for (const revert of rollback.reverse()) await revert();
    throw error;
  }
}

export async function checkSceneSnapshot(project:ProjectState,id:string){
 const current=await inventory(path.join(project.workspacePath,"Content"));
 if(JSON.stringify(current)!==await readFile(path.join(snapshotDir(project,id),"after.json"),"utf8")) throw Error("SCENE_CHANGED");
}
