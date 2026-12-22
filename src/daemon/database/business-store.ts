import type { WorkflowEvent } from "@/daemon/modules/workflow/engine.js";
import type { RecordRow } from "@/shared/workflow/graph.js";
import type { ForestRun } from "@/shared/contracts/forest.js";
import { stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectState, ToolJob } from "@/shared/contracts/contracts.js";
import type { ProjectAssets } from "@/shared/project/project-assets.js";
import { inspectMediaJobs } from "@/daemon/modules/media/media-jobs.js";
import { readProjectAssets } from "@/daemon/modules/project/project-assets.js";
import { referencedSnapshots } from "@/daemon/modules/history/checkpoint-extension.js";
import { readHead } from "@/daemon/modules/history/checkpoint-objects.js";
import { checkpointDirectory } from "@/daemon/modules/history/checkpoints.js";
import { sessionDirectory } from "@/daemon/modules/chat/conversations.js";
import { watchStorage } from "@/daemon/storage/storage-events.js";
import { openDatabase, transaction } from "./business-db.js";

export class BusinessStore {
  private db?: DatabaseSync;
  private stop?: () => void;
  private pending = Promise.resolve();
  private readonly indexing = new Map<string, Promise<void>>();
  private readonly workspaces = new Map<string, string>();
  private readonly dirty = new Set<string>();

  constructor(private readonly warn: (error: unknown) => void) {}

  // 索引更新失败时，绝不能取消一个工作区文件的写成功。
  private write(action: (db: DatabaseSync) => void) {
    if (!this.db) return;
    try { action(this.db); } catch (error) { this.warn(error); }
  }

  open(directory: string, projects: ProjectState[]) {
    try {
      const db = this.db = openDatabase(directory);
      transaction(db, () => {
        db.exec("UPDATE tasks SET status='interrupted' WHERE status='running' AND (kind LIKE 'canvas:%' OR kind LIKE 'workflow:%'); UPDATE tasks SET status='interrupted' WHERE kind LIKE 'unreal:forest:%' AND status IN ('blender','import','verify','play'); UPDATE projects SET active=0; UPDATE releases SET status='interrupted',finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE status='running'");
        for (const project of projects) this.saveProject(db, project);
      });
    } catch (error) {
      this.db?.close();
      this.db = undefined;
      this.warn(error);
      return;
    }
    this.stop = watchStorage((workspace, change) => {
      const id = this.workspaces.get(workspace);
      if (!id) return;
      this.write(db => {
        if ("assets" in change) this.assets(db, id, change.assets);
        else {
          this.dirty.add(id);
          this.task(db, id, change.job);
        }
      });
    });
    for (const project of projects) this.enqueue(project);
  }

  private saveProject(db: DatabaseSync, p: ProjectState) {
    db.prepare(`INSERT INTO projects(id,name,type,workspace,updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,type=excluded.type,
      workspace=excluded.workspace,updated_at=excluded.updated_at,active=1`)
      .run(p.id, p.name, p.type, p.workspacePath, p.updatedAt);
    this.workspaces.set(p.workspacePath, p.id);
  }

  projectChanged(id: string, project?: ProjectState) {
    this.write(db => {
      if (!project) {
        db.prepare("UPDATE projects SET active=0 WHERE id=?").run(id);
        for (const [workspace, key] of this.workspaces) if (key === id) this.workspaces.delete(workspace);
        return;
      }
      const added = !this.workspaces.has(project.workspacePath);
      this.saveProject(db, project);
      if (added) this.enqueue(project);
    });
  }

  private assets(db: DatabaseSync, id: string, assets: ProjectAssets["assets"]) {
    transaction(db, () => {
      db.prepare("DELETE FROM assets WHERE project_id=?").run(id);
      const insert = db.prepare("INSERT INTO assets(project_id,id,name,path,origin) VALUES(?,?,?,?,?)");
      for (const [key, asset] of Object.entries(assets))
        insert.run(id, key, asset.name, asset.path, asset.origin ?? null);
    });
  }

  private task(db: DatabaseSync, id: string, job: ToolJob) {
    db.prepare(`INSERT INTO tasks(project_id,id,kind,status,created_at) VALUES(?,?,?,?,?)
      ON CONFLICT(project_id,id) DO UPDATE SET status=excluded.status WHERE status<>excluded.status`)
      .run(id, job.id, job.toolId, job.status, job.createdAt);
  }

  snapshotSaved(workspace: string, commit: string) {
    const id = this.workspaces.get(workspace);
    if (id) this.write(db => this.snapshot(db, id, commit));
  }

  private snapshot(db: DatabaseSync, id: string, commit: string) {
    db.prepare("INSERT OR IGNORE INTO snapshots(project_id,commit_id) VALUES(?,?)").run(id, commit);
  }

  // 一次一个工作区，离开启动路径。永远不要在现场写作中重放 stable job station。
  private enqueue(p: ProjectState) {
    const current = () => this.workspaces.get(p.workspacePath) === p.id;
    this.pending = this.pending.then(async () => {
      if (!current()) return;
      const pub = p.publication;
      if (pub) this.write(db => {
        if (db.prepare("SELECT 1 FROM releases WHERE project_id=? AND version=? AND platform IN ('web','local')").get(p.id, pub.deploymentId)) return;
        db.prepare(`INSERT OR IGNORE INTO releases(id,project_id,platform,version,status,started_at,finished_at) VALUES(?,?,'web',?,'published',?,?)`)
          .run("legacy:" + p.id + ":" + pub.deploymentId, p.id, pub.deploymentId, pub.publishedAt, pub.publishedAt);
      });
      if (!(await stat(p.workspacePath)).isDirectory()) return;
      await readProjectAssets(p.workspacePath, true).then(registry => {
        if (current()) this.write(db => this.assets(db, p.id, registry.assets));
      }).catch(this.warn);
      if (!current()) return;
      this.dirty.delete(p.id);
      await inspectMediaJobs(p.workspacePath).then(jobs => {
        if (!current()) return;
        this.write(db => transaction(db, () => {
          for (const job of jobs) {
            if (this.dirty.has(p.id) && db.prepare("SELECT 1 FROM tasks WHERE project_id=? AND id=?").get(p.id, job.id)) continue;
            this.task(db, p.id, job);
          }
        }));
      }).catch(this.warn);
      const head = await readHead(checkpointDirectory(p));
      if (!current()) return;
      // 现场检查点在写时会编制索引。每个项目扫描一次旧的会话记录。
      const indexed = this.db?.prepare("SELECT history_indexed FROM projects WHERE id=?").get(p.id)?.history_indexed;
      const commits = indexed ? new Set<string>() : await referencedSnapshots(sessionDirectory(p));
      if (head) commits.add(head);
      if (current()) this.write(db => transaction(db, () => {
        for (const commit of commits) this.snapshot(db, p.id, commit);
        if (!indexed) db.prepare("UPDATE projects SET history_indexed=1 WHERE id=?").run(p.id);
      }));
    }).catch(this.warn);
    this.indexing.set(p.id, this.pending);
  }

  workflowEvent(event:WorkflowEvent) {
    const key = event.step ? event.run+"/"+event.step : event.run;
    this.write(db=>db.prepare("INSERT INTO tasks(project_id,id,kind,status,created_at) VALUES(?,?,?,?,?) ON CONFLICT(project_id,id) DO UPDATE SET status=excluded.status")
      .run(event.project,"wf/"+key,"workflow:"+event.type,event.status,new Date().toISOString()));
  }

  workflowHistory(project:string):RecordRow[] {
    return (this.db?.prepare(`WITH recent AS (
      SELECT id FROM tasks WHERE project_id=? AND kind LIKE 'workflow:%' AND id NOT LIKE 'wf/%/%'
      ORDER BY created_at DESC,rowid DESC LIMIT 20
    )
    SELECT id,substr(kind,10) AS kind,status,created_at AS created FROM tasks
    WHERE project_id=? AND kind LIKE 'workflow:%' AND substr(id,1,39) IN (SELECT id FROM recent)
    ORDER BY created_at DESC,rowid DESC`)
      .all(project,project) ?? []) as unknown as RecordRow[];
  }

  saveForest(project: string, run: ForestRun) {
    if (!this.db) throw Error("Task database unavailable");
    this.db.prepare("INSERT INTO tasks(project_id,id,kind,status,created_at) VALUES(?,?,?,?,?) ON CONFLICT(project_id,id) DO UPDATE SET status=excluded.status")
      .run(project, run.id, "unreal:forest:" + run.count, run.stage, run.created);
  }

  forestHistory(project: string): ForestRun[] {
    return (this.db?.prepare("SELECT id,status AS stage, created_at AS created, CAST(substr(kind,length('unreal:forest:')+1) AS INTEGER) AS count FROM tasks WHERE project_id=? AND kind LIKE 'unreal:forest:%' ORDER BY created_at DESC LIMIT 10")
      .all(project) ?? []) as unknown as ForestRun[];
  }

  startGeneration(project: string, kind: string) {
    const id = randomUUID();
    this.write(db => db.prepare("INSERT INTO tasks VALUES(?,?,?,'running',?)")
      .run(project, id, kind, new Date().toISOString()));
    return (status: "succeeded" | "failed") => this.write(db =>
      db.prepare("UPDATE tasks SET status=? WHERE project_id=? AND id=?").run(status, project, id));
  }

  startRelease(project: string, platform: string, version?: string) {
    const id = randomUUID();
    this.write(db => db.prepare("INSERT INTO releases(id,project_id,platform,version,status,started_at,finished_at) VALUES(?,?,?,?,'running',?,NULL)")
      .run(id, project, platform, version ?? null, new Date().toISOString()));
    return (status: "uploaded" | "published" | "failed", deployment?: string) => {
      this.write(db => db.prepare("UPDATE releases SET status=?,finished_at=?,version=coalesce(?,version) WHERE id=?")
        .run(status, new Date().toISOString(), deployment ?? null, id));
    };
  }

  async history(id: string) {
    await this.indexing.get(id);
    if (!this.db) return;
    const rows = (table: string, order: string) => this.db!.prepare(
      `SELECT * FROM ${table} WHERE project_id=? ORDER BY ${order} DESC,rowid DESC LIMIT 100`).all(id);
    return {
      project: this.db.prepare("SELECT id,name,type,updated_at FROM projects WHERE id=? AND active=1").get(id),
      tasks: rows("tasks", "created_at"), events: rows("task_events", "seq"),
      snapshots: rows("snapshots", "indexed_at"), releases: rows("releases", "started_at"),
      assets: rows("assets", "rowid"),
    };
  }

  async close() {
    this.stop?.();
    this.workspaces.clear();
    this.indexing.clear();
    this.dirty.clear();
    await this.pending;
    this.db?.close();
    this.db = undefined;
  }
}
