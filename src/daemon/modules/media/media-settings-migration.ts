import path from "node:path";
import { lstat, realpath } from "node:fs/promises";
import type { Snapshot } from "./media-settings-snapshot.js";

/** 呼叫者拥有该配置文件，没有构建任何现场设置消费者。 */
export async function migrateMediaSettings<
  File extends string,
  Report extends { blockers: string[] },
>(
  directory: string,
  safeMode: boolean,
  options: {
    sourceFiles: readonly File[];
    hasConfiguration(report: Report): boolean;
    label: string;
    snapshot(directory: string): Promise<Snapshot<File>>;
    inspect(directory: string): Promise<Report>;
    propose(
      original: Snapshot<File>,
      inspected: Report,
    ): { changes: Snapshot<File> };
    packageIssue(directory: string): Promise<string | undefined>;
    transaction: {
      recover(directory: string): Promise<boolean>;
      committed(directory: string): Promise<boolean>;
      prepare(
        directory: string,
        before: Snapshot<File>,
        changes: Snapshot<File>,
      ): Promise<void>;
      resume(directory: string): Promise<string>;
      commit(directory: string): Promise<void>;
    };
  },
): Promise<{
  status: "unchanged" | "deferred" | "migrated" | "committed";
  reasons: string[];
}> {
  const {
    sourceFiles,
    hasConfiguration,
    label,
    snapshot,
    inspect,
    propose,
    packageIssue,
    transaction,
  } = options;
  directory = await realpath(directory);
  await transaction.recover(directory);
  if (await transaction.committed(directory))
    return { status: "committed", reasons: [] };
  const sources = await Promise.all(
    sourceFiles.map((file) =>
      lstat(path.join(directory, file)).catch(
        (cause: NodeJS.ErrnoException) => {
          if (cause.code === "ENOENT") return undefined;
          throw cause;
        },
      ),
    ),
  );
  if (!sources.some(Boolean)) return { status: "unchanged", reasons: [] };
  const before = await snapshot(directory).catch(() => undefined);
  if (!before)
    return { status: "deferred", reasons: ["settings-files-unreadable"] };
  const inspected = await inspect(directory);
  if (inspected.blockers.length)
    return { status: "deferred", reasons: inspected.blockers };
  if (!hasConfiguration(inspected)) return { status: "unchanged", reasons: [] };
  const issue = safeMode ? "plugin-safe-mode" : await packageIssue(directory);
  if (issue) return { status: "deferred", reasons: [issue] };
  const plan = propose(before, inspected);
  await transaction.prepare(directory, before, plan.changes);
  try {
    await transaction.resume(directory);
    // 新的拥有商店在启用前验证新字节；还没有存在活的缓存。下一个应用构建只看到这个完整的状态。
    const after = await inspect(directory);
    if (
      after.blockers.length ||
      propose(await snapshot(directory), after).changes.size ||
      (await packageIssue(directory))
    )
      throw new Error(`${label} migration validation failed`);
    await transaction.commit(directory);
    return { status: "migrated", reasons: [] };
  } catch {
    await transaction.recover(directory);
    throw new Error(
      `${label} settings migration failed; original settings restored`,
    );
  }
}
