import { existsSync } from "node:fs";
import path from "node:path";
import { acquireProfileOwnership } from "../src/daemon/database/profile-ownership.ts";
import { backupDatabase, DATABASE_NAME, openDatabase, restoreDatabase } from "../src/daemon/database/business-db.ts";

const [, , command, folder, file] = process.argv;
if (!folder || !file || !["backup", "restore"].includes(command)) {
  throw new Error("Usage: node --import tsx scripts/business-db.mjs backup|restore <data-directory> <backup-file>");
}
const directory = path.resolve(folder);
const live = path.join(directory, DATABASE_NAME);
if (!existsSync(live) && command === "backup") throw new Error("No GameStudio database in this directory");
if (command === "restore" && (!existsSync(file) || path.resolve(file) === live)) throw new Error("Choose an existing backup file");
const release = acquireProfileOwnership([directory]);
try {
  const db = openDatabase(directory);
  try {
    if (command === "backup") {
      backupDatabase(db, path.resolve(file));
      console.log("Backup saved", path.resolve(file));
    } else {
      const safety = live + "." + Date.now() + ".bak";
      restoreDatabase(db, path.resolve(file), safety);
      console.log("Database restored. Previous data saved in", safety);
    }
  } finally {
    db.close();
  }
} finally {
  release();
}
