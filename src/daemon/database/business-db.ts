import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import path from "node:path";

export const DATABASE_NAME = "gamestudio.sqlite";
const applicationId = 0x47535444;
const tables = ["projects", "assets", "tasks", "task_events", "snapshots", "releases", "platform_settings", "project_platform_settings"];

const migrations = [`
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, workspace TEXT NOT NULL,
    updated_at TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE TABLE assets (
    project_id TEXT NOT NULL REFERENCES projects, id TEXT NOT NULL, name TEXT NOT NULL,
    path TEXT NOT NULL, origin TEXT, PRIMARY KEY(project_id,id)
  ) STRICT;
  CREATE TABLE tasks (
    project_id TEXT NOT NULL REFERENCES projects, id TEXT NOT NULL, kind TEXT NOT NULL,
    status TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(project_id,id)
  ) STRICT;
  CREATE INDEX tasks_by_date ON tasks(project_id,created_at DESC);
  CREATE TABLE task_events (
    seq INTEGER PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT NOT NULL,
    status TEXT NOT NULL, observed_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY(project_id,task_id) REFERENCES tasks(project_id,id)
  ) STRICT;
  CREATE INDEX events_by_project ON task_events(project_id,seq);
  CREATE INDEX events_by_task ON task_events(project_id,task_id,seq);
  CREATE TRIGGER task_started AFTER INSERT ON tasks BEGIN
    INSERT INTO task_events(project_id,task_id,status) VALUES(new.project_id,new.id,new.status);
  END;
  CREATE TRIGGER task_changed AFTER UPDATE OF status ON tasks WHEN old.status <> new.status BEGIN
    INSERT INTO task_events(project_id,task_id,status) VALUES(new.project_id,new.id,new.status);
  END;
  CREATE TABLE snapshots (
    project_id TEXT NOT NULL REFERENCES projects, commit_id TEXT NOT NULL,
    indexed_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY(project_id,commit_id)
  ) STRICT;
  CREATE TABLE releases (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects, platform TEXT NOT NULL,
    version TEXT, status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT
  ) STRICT;
  CREATE INDEX snapshots_by_date ON snapshots(project_id,indexed_at DESC);
  CREATE INDEX releases_by_date ON releases(project_id,started_at DESC);
`, `
  ALTER TABLE projects ADD COLUMN history_indexed INTEGER NOT NULL DEFAULT 0;
`, `
  CREATE TABLE platform_settings (platform TEXT PRIMARY KEY, settings_json TEXT NOT NULL, schema_version INTEGER NOT NULL, updated_at TEXT NOT NULL) STRICT;
  CREATE TABLE project_platform_settings (project_id TEXT NOT NULL REFERENCES projects, platform TEXT NOT NULL, settings_json TEXT NOT NULL, schema_version INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(project_id,platform)) STRICT;
  ALTER TABLE releases ADD COLUMN description TEXT;
`, `
  ALTER TABLE projects ADD COLUMN platform TEXT;
  CREATE INDEX projects_by_platform ON projects(platform,active);
`];

export function transaction(db: DatabaseSync, work: () => void) {
  db.exec("BEGIN IMMEDIATE");
  try {
    work();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function check(db: DatabaseSync, allowMigration: boolean) {
  const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
  const identity = db.prepare("PRAGMA application_id").get()!.application_id;
  const empty = !identity && !version && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get();
  if (!(allowMigration && empty) && (identity !== applicationId || version < 1 ||
      version > migrations.length || (!allowMigration && version !== migrations.length))) {
    throw new Error("Unknown GameStudio database or incompatible schema version");
  }
  return version;
}

export function openDatabase(directory: string) {
  const db = new DatabaseSync(path.join(directory, DATABASE_NAME));
  try {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1500; PRAGMA trusted_schema=OFF");
    const version = check(db, true);
    if (version < migrations.length) transaction(db, () => {
      db.exec(`PRAGMA application_id=${applicationId}`);
      for (let i = version; i < migrations.length; i++) {
        db.exec(migrations[i]!);
        db.exec(`PRAGMA user_version=${i + 1}`);
      }
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function verify(file: string) {
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    check(copy, false);
    if (copy.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
        copy.prepare("PRAGMA foreign_key_check").get()) throw new Error("Invalid GameStudio backup");
    for (const table of tables) {
      if (!copy.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
        throw new Error("Missing backup table " + table);
    }
  } finally {
    copy.close();
  }
}

export function backupDatabase(db: DatabaseSync, destination: string) {
  if (existsSync(destination)) throw new Error("Backup destination already exists");
  db.prepare("VACUUM INTO ?").run(destination);
  verify(destination);
}

// 使用配置锁运行下线。保留实时计划，只复制已知的表格。
export function restoreDatabase(db: DatabaseSync, source: string, safetyCopy: string) {
  verify(source);
  backupDatabase(db, safetyCopy);
  db.prepare("ATTACH DATABASE ? AS saved").run(source);
  try {
    transaction(db, () => {
      for (const table of [...tables].reverse()) db.exec(`DELETE FROM main.${table}`);
      for (const table of tables) {
        // 插入任务触发历史。返回实际事件历史。
        if (table === "task_events") db.exec("DELETE FROM main.task_events");
        const columns = db.prepare(`PRAGMA main.table_info(${table})`).all().map(row => row.name).join(",");
        db.exec(`INSERT INTO main.${table} (${columns}) SELECT ${columns} FROM saved.${table}`);
      }
      if (db.prepare("PRAGMA main.foreign_key_check").get()) throw new Error("Broken references");
    });
  } finally {
    db.exec("DETACH DATABASE saved");
  }
}
