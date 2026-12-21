import { afterEach, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../src/daemon/app.js";
import { backupDatabase, DATABASE_NAME, openDatabase, restoreDatabase } from "../src/daemon/database/business-db.js";
import { BusinessStore } from "../src/daemon/database/business-store.js";
import { ProjectManager } from "../src/daemon/modules/project/project.service.js";
import { registerProjectAsset, removeProjectAssets } from "../src/daemon/modules/project/project-assets.js";
import { writeMediaJob } from "../src/daemon/modules/media/media-jobs.js";
import { CheckpointStore } from "../src/daemon/modules/history/checkpoints.js";

const folders: string[] = [];
async function temp() {
  const directory = await mkdtemp(path.join(tmpdir(), "studio-sqlite-"));
  folders.push(directory);
  return directory;
}
afterEach(async () => {
  for (const directory of folders.splice(0)) await rm(directory, { recursive: true, force: true, maxRetries: 3 });
});

it("indexes an existing workspace and follows asset, job, snapshot and release changes across restarts", async () => {
  const root = await temp();
  const p = await new ProjectManager(root).create("Game", "general");
  const errors: unknown[] = [];
  const store = new BusinessStore(e => errors.push(e));
  const job = { id: "job-1", toolId: "plugin-node", title: "art", createdAt: new Date().toISOString(), status: "running" } as const;
  await writeMediaJob(p.workspacePath, job);
  await registerProjectAsset(p.workspacePath, { name: "Cover", path: "cover.png" });
  store.open(root, [p]);
  try {
    expect((await store.history(p.id))?.assets).toMatchObject([{ name: "Cover" }]);
    await removeProjectAssets(p.workspacePath, "cover.png");
    await writeMediaJob(p.workspacePath, { ...job, status: "succeeded" });
    const checkpoints = new CheckpointStore((workspace, commit) => store.snapshotSaved(workspace, commit));
    const commit = await checkpoints.snapshot(p);
    store.startRelease(p.id, "wechat", "1.2.3")("uploaded");
    store.startGeneration(p.id, "canvas:text")("failed");
    const history = await store.history(p.id);
    expect(history?.snapshots).toMatchObject([{ commit_id: commit }]);
    expect(history?.assets).toEqual([]);
    expect(history?.events.map(row => row.status)).toEqual(["failed", "running", "succeeded", "running"]);
    store.startRelease(p.id, "wechat", "1.2.4");
  } finally { await store.close(); }
  store.open(root, [p]);
  try {
    const history = await store.history(p.id);
    expect(history?.events).toHaveLength(4);
    expect(history?.releases.map(row => row.status)).toEqual(["interrupted", "uploaded"]);
    expect(errors).toEqual([]);
  } finally { await store.close(); }
});

it("backs up, validates and restores with an exact event log and a safety copy", async () => {
  const directory = await temp();
  const db = openDatabase(directory);
  const copy = path.join(directory, "backup.sqlite");
  const safety = path.join(directory, "safety.sqlite");
  try {
    db.exec("INSERT INTO projects(id,name,type,workspace,updated_at) VALUES('p','A','general','workspace','now'); INSERT INTO tasks VALUES('p','a','image','running','now'); UPDATE tasks SET status='failed'");
    backupDatabase(db, copy);
    expect(() => backupDatabase(db, copy)).toThrow();
    db.exec("UPDATE projects SET name='B'");
    const invalid = path.join(directory, "bad.sqlite");
    await writeFile(invalid, "broken");
    expect(() => restoreDatabase(db, invalid, safety)).toThrow();
    expect(db.prepare("SELECT name FROM projects").get()?.name).toBe("B");
    restoreDatabase(db, copy, safety);
    expect(db.prepare("SELECT name FROM projects").get()?.name).toBe("A");
    expect(db.prepare("SELECT status FROM task_events ORDER BY seq").all().map(row => row.status)).toEqual(["running", "failed"]);
    const old = new DatabaseSync(safety, { readOnly: true });
    try { expect(old.prepare("SELECT name FROM projects").get()?.name).toBe("B"); }
    finally { old.close(); }
  } finally { db.close(); }
});

it("leaves an incompatible database untouched", async () => {
  const directory = await temp();
  const file = path.join(directory, DATABASE_NAME);
  const db = openDatabase(directory);
  db.exec("PRAGMA user_version=999");
  db.close();
  const before = await readFile(file);
  expect(() => openDatabase(directory)).toThrow();
  expect(await readFile(file)).toEqual(before);
});

it("records a rejected WeChat upload without calling a real developer tool", async () => {
  const dataDirectory = await temp();
  const app = createApp({ dataDirectory, preinstalledPluginsDirectory: path.resolve(".runtime/preinstalled-plugins") });
  try {
    const created = await app.inject({ method: "POST", url: "/projects", payload: { type: "general", wechatGame: true, name: "Kiwi" } });
    expect(created.statusCode).toBe(201);
    const url = "/projects/" + created.json().id;
    const upload = await app.inject({ method: "POST", url: url + "/wechat-game", payload: { action: "upload", appid: "invalid", version: "1.0.0" } });
    expect(upload.statusCode).toBe(400);
    const response = await app.inject({ method: "GET", url: url + "/business-history" });
    expect(response.statusCode).toBe(200);
    expect(response.json().project).toMatchObject({ name: "Kiwi" });
    expect(response.json().releases).toMatchObject([{ status: "failed", platform: "wechat", version: "1.0.0" }]);
  } finally { await app.close(); }
});


it("tracks project renames and removal, preserving the history under its original id", async () => {
  const directory = await temp();
  const errors: unknown[] = [];
  const store = new BusinessStore(e => errors.push(e));
  const manager = new ProjectManager(directory, undefined, {}, (id, p) => store.projectChanged(id, p));
  store.open(directory, []);
  try {
    const project = await manager.create("One", "general");
    await manager.rename(project.id, "Two");
    expect((await store.history(project.id))?.project?.name).toBe("Two");
    await manager.remove(project.id);
    expect((await store.history(project.id))?.project).toBeUndefined();
    expect(errors).toEqual([]);
  } finally { await store.close(); }
});

it("keeps the last good asset index if the registry becomes unreadable", async () => {
  const root = await temp();
  const p = await new ProjectManager(root).create("Game", "general");
  const errors: unknown[] = [];
  const store = new BusinessStore(e => errors.push(e));
  await registerProjectAsset(p.workspacePath, { name: "Cover", path: "cover.png" });
  store.open(root, [p]);
  await store.history(p.id);
  await store.close();
  const registry = path.join(p.workspacePath, ".ohmygame", "assets.json");
  await writeFile(registry, "{broken");
  store.open(root, [p]);
  try {
    expect((await store.history(p.id))?.assets).toMatchObject([{ name: "Cover" }]);
    expect(await readFile(registry, "utf8")).toBe("{broken");
    expect(errors).toHaveLength(1);
  } finally { await store.close(); }
});
