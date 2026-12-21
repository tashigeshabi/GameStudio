import { storageSaved } from "../../storage/storage-events.js";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RunToolRequest, ToolJob } from "../../../shared/contracts/contracts.js";
import { MEDIA_JOBS_DIRECTORY } from "../../../shared/project/project-layout.js";
import { migrateLegacyAudioJob } from "../../../shared/media/audio-legacy.js";
import { CanvasError, canvasPath, readCanvasFile } from "../canvas/canvas-files.js";
import { replaceFile } from "../../storage/replace-file.js";

// 生成历史： `.ohmygame/jobs/` 中每个任务一个文件，所以保存一个任务永远不会重写其他任务。项目目录中的工作就是该项目的。

/** 守护进程的工作保留它：同样如何恢复它的提供者任务和它读到什么。 */
export type StoredJob = ToolJob & { recoveryId?: string; inputRevision?: string; pluginOutput?: string };

const STATUSES = new Set(["running", "succeeded", "failed", "cancelled"]);
const JOB_ID = /^[a-zA-Z0-9-]{1,120}$/;
/** 失败和被取消的工作被保留；成功的工作留下，因为它有所作为。 */
const UNSUCCESSFUL_KEPT = 80;

const isJob = (value: unknown): value is StoredJob => {
  const job = value as Partial<StoredJob> | null;
  return Boolean(job && typeof job === "object" && typeof job.id === "string" && JOB_ID.test(job.id) && typeof job.toolId === "string"
    && typeof job.createdAt === "string" && STATUSES.has(job.status ?? "") && (job.context === undefined || typeof job.context?.nodeId === "string"));
};

/**
 * 项目的工作，首先是将一个较老的 `canvas/jobs.json` 移动到目录中后，这个版本无法读取的工作文件被忽略，并留下它。
 */
export async function readMediaJobs(workspace: string): Promise<StoredJob[]> {
  await moveCanvasHistory(workspace);
  return readFolder(workspace);
}

/** 每一份工作，包括一个 `canvas/jobs.json` 老的仍然保留着的工作，都没有任何改变。一个无法读取的工作文件会失败。 */
export async function inspectMediaJobs(workspace: string): Promise<HistoricalJob[]> {
  const jobs = await readFolder(workspace, true), known = new Set(jobs.map((job) => job.id));
  return [...jobs, ...(await readCanvasHistory(workspace) ?? []).filter((job) => !known.has(job.id))];
}

export async function writeMediaJob(workspace: string, job: StoredJob): Promise<void> {
  const directory = await jobsDirectory(workspace, true);
  const destination = path.join(directory, `${job.id}.json`), temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(job)}\n`, { flag: "wx" });
    await replaceFile(temporary, destination);
    storageSaved(workspace, { job });
  } finally {
    await rm(temporary, { force: true });
  }
}

/** 忘记失败和取消的工作，超出保存的最新任务； `jobs` 是最新的第一。返回剩下的任务；下次无法删除的文件会去掉。 */
export async function pruneMediaJobs(workspace: string, jobs: readonly StoredJob[]): Promise<StoredJob[]> {
  const dropped = new Set(jobs.filter((job) => job.status === "failed" || job.status === "cancelled").slice(UNSUCCESSFUL_KEPT).map((job) => job.id));
  if (!dropped.size) return [...jobs];
  const directory = await jobsDirectory(workspace, false).catch(() => undefined);
  if (directory) for (const id of dropped) await rm(path.join(directory, `${id}.json`), { force: true }).catch(() => {});
  return jobs.filter((job) => !dropped.has(job.id));
}

async function jobsDirectory(workspace: string, create: true): Promise<string>;
async function jobsDirectory(workspace: string, create: false): Promise<string | undefined>;
async function jobsDirectory(workspace: string, create: boolean): Promise<string | undefined> {
  let directory = workspace;
  for (const part of MEDIA_JOBS_DIRECTORY.split("/")) {
    directory = path.join(directory, part);
    if (create) await mkdir(directory).catch((cause: NodeJS.ErrnoException) => { if (cause.code !== "EEXIST") throw cause; });
    const stats = await lstat(directory).catch((cause: NodeJS.ErrnoException) => { if (cause.code === "ENOENT" && !create) return undefined; throw cause; });
    if (!stats) return undefined;
    if (stats.isSymbolicLink() || !stats.isDirectory()) throw new CanvasError(`${MEDIA_JOBS_DIRECTORY} must be a folder, not a link`, 409);
  }
  return directory;
}

async function readFolder(workspace: string, strict = false): Promise<StoredJob[]> {
  const directory = await jobsDirectory(workspace, false);
  if (!directory) return [];
  const jobs: StoredJob[] = [];
  for (const name of await readdir(directory)) {
    if (!name.endsWith(".json")) continue;
    const job = await readFile(path.join(directory, name), "utf8").then((text) => JSON.parse(text) as unknown).catch(() => undefined);
    if (isJob(job) && name === `${job.id}.json`) jobs.push(job);
    else if (strict) throw new CanvasError(`${MEDIA_JOBS_DIRECTORY}/${name} can't be read`, 409);
  }
  // 工作开始在一起绑定；其顺序不能取决于磁盘如何列出文件。
  return jobs.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

// compat：自β.5.13起，从β.7和2027-01-05中删除。画布保持了 `canvas/jobs.json` 的每一个工作。

/** `canvas/jobs.json` 的工作可能持有：β.5.12之前的版本也保留了未完成的工作的输入，以进行重试。 */
export type HistoricalJob = StoredJob & { input?: RunToolRequest; resuming?: true };

async function readCanvasHistory(workspace: string): Promise<HistoricalJob[] | undefined> {
  let value: unknown;
  try {
    // 保存用于重试的输入可以持有内置图像，超出其他画布文件的大小。
    const text = await readCanvasFile(workspace, "jobs.json", Infinity);
    if (text === undefined) return undefined;
    value = JSON.parse(text);
  } catch (cause) {
    throw new CanvasError(`canvas/jobs.json can't be read, so it is left as it is: ${cause instanceof Error ? cause.message : String(cause)}`, 409);
  }
  if (!Array.isArray(value) || value.length > 1000 || !value.every((job) => isJob(job) && typeof job.context?.boardId === "string"
    && [undefined, true].includes((job as HistoricalJob).resuming))) throw new CanvasError("canvas/jobs.json is from another version of OhMyGame or damaged, so it is left as it is.", 409);
  return value as HistoricalJob[];
}

async function moveCanvasHistory(workspace: string): Promise<void> {
  const history = await readCanvasHistory(workspace);
  if (!history) return;
  // 已经存在的文件，甚至一个这个版本无法读取的文件，都被保存了下来。
  const directory = await jobsDirectory(workspace, false);
  const present = new Set(directory ? await readdir(directory) : []);
  for (const { input: _input, resuming: _resuming, ...job } of history) if (!present.has(`${job.id}.json`)) await writeMediaJob(workspace, migrateLegacyAudioJob(job));
  await rm(await canvasPath(workspace, "jobs.json"), { force: true });
}
