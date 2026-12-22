import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { replaceFile } from "@/daemon/storage/replace-file.js";
import { Model3DGenerationError, Model3DRequestNotSent, type Model3DExecution } from "./model3d.js";

type Entry = { fingerprint: string; credentials?: Record<string, string> };
type Journal = { version: 1; entries: Record<string, Entry> };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const validId = (id: string) => /^[a-zA-Z0-9-]{1,120}$/.test(id);
function readJournal(text: string): { journal: Journal; legacy: boolean } {
  // 解析器错误可以包含私有任务证书。仅显示一个固定消息。
  const invalid = () => new Model3DGenerationError("The 3D task record is unreadable or unsupported. It was left unchanged; no new task was submitted.", 409);
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw invalid(); }
  if (!object(value)) throw invalid();
  // compat：自β.5.8起，从β.7和2026-12-18中删除。装载旧工作时保留未转换的本地立体阶段收据和模棱两可的提交。
  const legacy = !Object.hasOwn(value, "version");
  if (!legacy && value.version !== 1) throw invalid();
  const { version: _version, ...entries } = value;
  for (const [stage, entry] of Object.entries(entries)) {
    if (!validId(stage) || !object(entry) || typeof entry.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(entry.fingerprint)
      || Object.keys(entry).some(key => !["fingerprint", "credentials"].includes(key))) throw invalid();
    if (Object.hasOwn(entry, "credentials") && (!object(entry.credentials) || !Object.keys(entry.credentials).length
      || Object.values(entry.credentials).some(value => typeof value !== "string" || !value))) throw invalid();
  }
  return { journal: { version: 1, entries: entries as Record<string, Entry> }, legacy };
}
// 原始和复制的任务可能共享一个回收 ID。将进程中的所有日志实例中仅包含提交内容，而不是投票或下载内容。
const submissions = new Map<string, Promise<unknown>>();
/** 每次提交之前和之后都会坚持不懈。无法安全地重新提交丢失的 POST 响应。 */
export async function model3DJournal(directory: string, id: string, options: { requireExistingStage?: boolean } = {}): Promise<Model3DExecution> {
  if (!validId(id)) throw new Model3DGenerationError("Invalid task recovery ID", 400);
  await mkdir(directory, { recursive: true });
  const file = path.resolve(directory, `${id}.json`);
  // 仅回收的拥有者必须首先证明原始阶段和指纹。以后阶段（如纹理精细）可能需要首次提交。
  let confirmedExistingStage = false;
  return {
    async submitted<T extends Record<string, string>>(stage: string, scope: string, input: unknown, create: () => Promise<T>): Promise<T> {
      if (!validId(stage) || stage === "version") throw new Model3DGenerationError("Invalid task stage ID", 400);
      const pending = (submissions.get(file) ?? Promise.resolve()).catch(() => undefined).then(async () => {
        // 锁下读：可能已经完成了这个阶段的另类实例。
        let loaded: ReturnType<typeof readJournal> = { journal: { version: 1, entries: {} }, legacy: false };
        try { loaded = readJournal(await readFile(file, "utf8")); }
        catch (cause) { if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause; }
        const { journal, legacy } = loaded, { entries } = journal;
        const save = async () => {
          try {
            // 保留顶级阶段，这样一个老守护进程在降级后仍然能找到有薪收据。
            await writeFile(`${file}.tmp`, JSON.stringify({ version: journal.version, ...entries }), { mode: 0o600 });
            await replaceFile(`${file}.tmp`, file);
          } catch (cause) {
            await rm(`${file}.tmp`, { force: true }).catch(() => undefined);
            throw cause;
          }
        };
        const fingerprint = createHash("sha256").update(scope).update(JSON.stringify(input)).digest("hex");
        const previous = Object.hasOwn(entries, stage) ? entries[stage] : undefined;
        if (options.requireExistingStage && !confirmedExistingStage && !previous)
          throw new Model3DGenerationError("The original 3D task stage is missing. Recovery did not submit a new task.", 409);
        // 仅在了解完整记录后，在同一提交文件锁下升级。
        if (legacy) await save();
        if (previous) {
          if (previous.fingerprint !== fingerprint) throw new Model3DGenerationError("Provider connection or input changed. Check the provider dashboard before starting a new generation.", 409);
          if (!previous.credentials) throw new Model3DGenerationError("Submission could not be confirmed. Check the provider dashboard before starting a new generation.", 409);
          confirmedExistingStage = true;
          return previous.credentials as T;
        }
        entries[stage] = { fingerprint };
        await save();
        let credentials: T;
        try { credentials = await create(); }
        catch (cause) {
          // 发送前拒绝或确定 API 拒绝的宿主没有产生任务。网络错误和无效的成功响应仍然模糊不清。
          if (cause instanceof Model3DRequestNotSent || cause instanceof Model3DGenerationError && [400, 429].includes(cause.statusCode)) { delete entries[stage]; await save(); }
          throw cause;
        }
        if (!object(credentials) || !Object.keys(credentials).length || Object.values(credentials).some(value => typeof value !== "string" || !value)) {
          // 请求可能已被接受：留下提交前的标记。
          throw new Model3DGenerationError("The provider returned invalid task credentials. Check the provider dashboard before starting a new generation.", 502);
        }
        entries[stage] = { fingerprint, credentials };
        await save();
        return credentials;
      });
      submissions.set(file, pending);
      try { return await pending; }
      finally { if (submissions.get(file) === pending) submissions.delete(file); }
    },
  };
}
