import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { ProjectState } from "../src/shared/contracts/contracts.js";
import { normalizeScene, validScene } from "../src/shared/contracts/scene.js";
import { backupScene, restoreScene, snapshotDir } from "../src/daemon/modules/engines/unreal/scene-backup.js";
import { readPlan } from "../src/daemon/modules/engines/unreal/forest.js";

const plan = { version: 1, seed: 0, radius: 5, objects: { pine: 20, bush: 20, rock: 8 } };
it("accepts registered types and limits the whole batch", () => {
  expect(validScene(plan)).toBe(true);
  expect(validScene(normalizeScene({ count: 5, radius: 7, seed: 42 }))).toBe(true);
  for (const objects of [{}, {pine: 0}, {rock: 1.1}, {pine: 48, rock: 1}, {constructor: 1}, {script: 1}])
    expect(validScene({...plan,objects})).toBe(false);
  expect(validScene({...plan,version: 2})).toBe(false);
  expect(validScene({...plan,script: "x"})).toBe(false);
});

it("prefers scene.json and reports a broken plan instead of silently using legacy data", async () => {
  const root = await mkdtemp(path.join(tmpdir(),"scene-plan-"));
  try {
    const dir = path.join(root,".gamestudio");
    await mkdir(dir);
    await writeFile(path.join(dir,"forest.json"),JSON.stringify({count:1,radius:5,seed:0}));
    await writeFile(path.join(dir,"scene.json"),JSON.stringify(plan));
    expect((await readPlan(root)).plan).toEqual(plan);
    await writeFile(path.join(dir,"scene.json"),"{");
    expect((await readPlan(root)).invalidPlan).toBe(true);
  } finally { await rm(root,{recursive:true,force:true}); }
});

it("guards subsequent edits and damaged backups, restores changed and external packages", async () => {
  const root = await mkdtemp(path.join(tmpdir(),"scene-undo-"));
  const project = {workspacePath:root,storagePath:path.join(root,"storage")} as ProjectState;
  const id = randomUUID();
  const level = "ThirdPerson/Lvl_ThirdPerson.umap";
  const map = path.join(root,"Content",level);
  const actor = path.join(root,"Content/__ExternalActors__/ThirdPerson/Lvl_ThirdPerson/A/test.uasset");
  try {
    await mkdir(path.dirname(map),{recursive:true});
    await writeFile(map,"original");
    const finish = await backupScene(project,id);
    await mkdir(path.dirname(actor),{recursive:true});
    await writeFile(actor,"generated");
    await writeFile(map,"batch");
    await finish();
    await writeFile(actor,"manual");
    await expect(restoreScene(project,id)).rejects.toThrow("SCENE_CHANGED");
    expect(await readFile(map,"utf8")).toBe("batch");
    await writeFile(actor,"generated");
    const saved = path.join(snapshotDir(project,id),"before",level);
    await writeFile(saved,"broken");
    await expect(restoreScene(project,id)).rejects.toThrow("SCENE_CHANGED");
    await writeFile(saved,"original");
    await restoreScene(project,id);
    expect(await readFile(map,"utf8")).toBe("original");
    await expect(readFile(actor)).rejects.toMatchObject({code:"ENOENT"});
  } finally { await rm(root,{recursive:true,force:true}); }
});
