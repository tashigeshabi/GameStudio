import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// 一个永久的，空文件： deleting/replacing 它可以让两个进程锁定不同的inode。 SQLite 供给 OS - 后置锁，而不是心跳过期。
export const PROFILE_OWNERSHIP_FILE = ".ohmygame-owner-v1.sqlite";

/** 合作守护进程在加载设置前必须拥有两个目录。 */
export function acquireProfileOwnership(
  directories: readonly string[],
): () => void {
  const owners: DatabaseSync[] = [];
  const seen = new Set<string>();
  const release = () => {
    for (const owner of owners) if (owner.isOpen) owner.close();
  };
  try {
    for (const directory of directories) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const canonical = realpathSync(directory);
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      const file = path.join(canonical, PROFILE_OWNERSHIP_FILE);
      try {
        // 永远不要打开和关闭带有 fs APIs 的现有锁：上面的 POSIX，它可以在此过程中释放 SQLite 的锁。只有 SQLite 打开它。
        closeSync(openSync(file, "wx", 0o600));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const info = lstatSync(file);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.nlink !== 1 ||
        info.size !== 0
      )
        throw new Error(
          `Invalid profile ownership file; leave it intact and check the data directory: ${file}`,
        );
      // 同时 BEGINs 在独家发布前，短暂地使用共享读取锁。给它一个限定的等待，而不是拒绝两者。
      const owner = new DatabaseSync(file, { timeout: 1_000 });
      owners.push(owner);
      try {
        // 没有 schema/data 写法，没有日记。 OS 会在进程退出时发布此交易，包括崩溃；暂停的进程会保存其锁。
        owner.exec("BEGIN EXCLUSIVE");
      } catch (error) {
        if ((error as { errcode?: number }).errcode === 5)
          throw new Error(
            `OhMyGame data directory is already in use. Close the other instance before starting: ${canonical}`,
            { cause: error },
          );
        throw error;
      }
    }
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
