import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { writeAtomically } from "@/daemon/modules/history/checkpoint-objects.js";
import type { CheckpointStore } from "@/daemon/modules/history/checkpoints.js";
import type { ProjectWrites } from "@/daemon/modules/project/project-writes.js";
import { writeWorkspaceNotice } from "@/daemon/modules/project/workspace-notice.js";

// 插件在智能体轮次之外写：命令，然后是面板。
// 一个智能体电话在轮次内部，轮次的快照之间写一个工具，所以轮次的反转会覆盖它。
// 其他的在前后都会得到自己的检查点，在工作区被持有时运行，成为项目插件历史中可以自行撤销的条目。
//
// 接下来要进行的工作先写下来。
// 如果它的第二个检查点或进入时无法保存（一个完整的磁盘），或者应用停止了部分路段，便留有，并且下一次工作时会记录变化：当历史被打开，在下一个插件写或撤销之前，一个轮次快照或检查点恢复。
// 拒绝继续，直到它能够，或者取消晚入境也会收回他们所做的。
// 由于这期间保存的编辑部分内容，。
//
// 本地代码仍然可以在路径外写入，并启动稍后写入的程序（Godot 编辑器会这样做）。这些代码会在下一张快照中显示；这里没有东西保证会撤销它们。

/** 这么多的条目被丢掉最早的带着他们的快照。 */
const HISTORY_MAX_ENTRIES = 50;

export interface PluginChange {
  id: string;
  /** `publisher/name`. */
  plugin: string;
  /** 是什么跑的，作为 `command:<id>`。 */
  action: string;
  /** 人物化的名字是什么跑，用英语为智能体。 */
  title: string;
  before: string;
  after: string;
  changed: string[];
  at: string;
  undone?: boolean;
  /** 编写这些文件后命令失败；它们会留在它留下的状态。 */
  failed?: string;
  /**
   * 开放编辑器和运行中的游戏会通过这个变化及其撤销来进行，因为文件会跟随他们自己。
   */
  inPlace?: true;
  /** 记录在事实之后，因此可能进行其他修改。 */
  late?: true;
  /** 小兰，但还没有记录，所以还不能撤销。 */
  unrecorded?: true;
  /**
   * 在用户清除文件历史之前制作，所以它的快照已经消失。不存储：历史在读取时会说。
   */
  cleared?: true;
}

/** 一个开始的且尚未载入历史的插件写入。 */
type PendingChange = Pick<PluginChange, "id" | "plugin" | "action" | "title" | "before" | "at" | "failed" | "inPlace">;

interface History {
  changes: PluginChange[];
  pending?: PendingChange;
}

export class PluginChangeError extends Error {
  constructor(
    message: string,
    readonly statusCode = 409,
    cause?: unknown,
  ) {
    super(message, cause === undefined ? undefined : { cause });
  }
}

// 这些到达插件页面，因此它们不会在计算机上指定路径。磁盘是完全的可能是原因。
const RECORD_EARLIER = "An earlier plugin change still can't be recorded for Undo, so nothing was changed. Check that the disk has free space and that no other program has the project's files locked, then try again.";
const RECORD_START = "This change can't be recorded for Undo, so nothing was changed. Check that the disk has free space, then try again.";
const RECORD_AFTER = "The change was made, but it couldn't be recorded for Undo yet. Check that the disk has free space; it will then appear in Plugin changes.";

type Project = Pick<ProjectState, "id" | "workspacePath" | "storagePath">;

export interface PluginWritesOptions {
  writes: ProjectWrites;
  checkpoints: CheckpointStore;
  /**
   * 在此模块占据工作区时，抓图项目；它不能占用工作区本身。
   */
  snapshot: (project: ProjectState) => Promise<string>;
  /** 无论是智能体转折，工作还是出版都在使用项目。 */
  busy: (project: ProjectState) => boolean;
  /** 告诉编辑器重新加载已修改的路径。 */
  announce: (project: ProjectState, version: string, changed: string[]) => void;
}

export class PluginWrites {
  constructor(private readonly options: PluginWritesOptions) {}

  /**
   * 运行插件的写入为不可撤销的更改。当智能体在项目中工作时被拒绝，因此反转永远不会收回命令的写入或反之。
   */
  async run<T>(
    project: ProjectState,
    action: Pick<PluginChange, "plugin" | "action" | "title" | "inPlace">,
    operation: () => Promise<T>,
  ): Promise<{ result: T; change?: PluginChange }> {
    // 从第一张照片到通知，没有其他的写土地在变化中并撤销永远不会收回别人的编辑。
    return this.options.writes.exclusive(project.id, async () => {
      this.#assertIdle(project);
      // 每一个变化都是孤立的，所以在这之前就记录了早先的变化。
      await this.settle(project);
      const before = await this.options.snapshot(project);
      const pending: PendingChange = {
        id: randomUUID(),
        ...action,
        before,
        at: new Date().toISOString(),
      };
      try {
        await this.#updateHistory(project, (history) => ({ ...history, pending }));
      } catch (cause) {
        // 还没有跑，所以没有损失在这里停留。
        throw new PluginChangeError(RECORD_START, 500, cause);
      }
      let outcome: { ok: true; result: T } | { ok: false; error: unknown };
      try {
        outcome = { ok: true, result: await operation() };
      } catch (error) {
        outcome = { ok: false, error };
      }
      // 写到然后失败的命令仍然留下无法改变的改变。
      const failed = outcome.ok
        ? undefined
        : outcome.error instanceof Error
          ? outcome.error.message
          : String(outcome.error);
      let change: PluginChange | undefined;
      try {
        change = await this.#record(project, { ...pending, ...(failed === undefined ? {} : { failed }) }, false);
      } catch (cause) {
        // 注释会留下，所以这个记录会稍后。为什么命令失败比这个更重要。
        if (!outcome.ok) {
          await this.#updateHistory(project, (history) => ({ ...history, pending: { ...pending, failed: failed! } })).catch(() => {});
          throw outcome.error;
        }
        throw new PluginChangeError(RECORD_AFTER, 500, cause);
      }
      // 现在的史书中，所以不能写成的通告，不是没有记载的变动。
      const told = change ? this.#tellChange(project, change) : Promise.resolve();
      if (!outcome.ok) {
        await told.catch(() => {});
        throw outcome.error;
      }
      await told;
      return { result: outcome.result, ...(change ? { change } : {}) };
    });
  }

  /** 将历史的改变写成一篇文章带走笔记。 */
  async #record(project: ProjectState, pending: PendingChange, late: boolean): Promise<PluginChange | undefined> {
    const after = await this.options.snapshot(project);
    // 被锁定的文件可能是更改的一部分这是最后的机会记录，所以它的注释等待到可以读取。
    if (late && (await this.options.checkpoints.lostSight(project, pending.before, after)))
      throw new Error("A file that may be part of this change can't be read");
    const changed = (
      await this.options.checkpoints.diff(project, pending.before, after)
    ).map((change) => change.path);
    // 记录较晚，它可能持有的超过它所遵循的文件本身，因此不再通过开放编辑器进行。
    const { inPlace, ...rest } = pending;
    const change: PluginChange | undefined = changed.length
      ? {
          ...rest,
          ...(inPlace && !late ? { inPlace } : {}),
          after,
          changed,
          at: late ? pending.at : new Date().toISOString(),
          ...(late ? { late: true as const } : {}),
        }
      : undefined;
    await this.#updateHistory(project, ({ changes }) => ({
      changes: change ? [...changes, change].slice(-HISTORY_MAX_ENTRIES) : changes,
    }));
    return change;
  }

  #tellChange(project: ProjectState, change: PluginChange): Promise<void> {
    return this.#tell(
      project,
      change.changed,
      `The ${change.plugin} plugin's "${change.title}" ${change.failed === undefined ? "changed" : "failed after changing"} workspace files outside a conversation.${change.late ? " It was recorded late, so these paths may include other changes." : ""} Inspect them before continuing. Changed workspace paths: ${JSON.stringify(change.changed)}.`,
      change.inPlace,
    );
  }

  /** 记录一个未录入的更改。呼叫者持有工作区。 */
  async #settle(project: ProjectState): Promise<void> {
    // 不能读的历史，没有文字可做，不应该停止轮次或恢复；写下来仍然失败。
    const { pending } = await this.#read(project).catch((): Partial<History> => ({}));
    if (!pending) return;
    const change = await this.#record(project, pending, true);
    // 现在的史料，通知是否可以写出来，都是在史料中。
    if (change) await this.#tellChange(project, change).catch(() => {});
  }

  /**
   * 记录一个变化没有记录，在掌握工作区的呼叫者之前，让其他任何东西改变它，如果不能，就扔，然后呼叫者不得继续。
   */
  async settle(project: ProjectState): Promise<void> {
    try {
      await this.#settle(project);
    } catch (cause) {
      throw new PluginChangeError(RECORD_EARLIER, 409, cause);
    }
  }

  /** 插件写入是否会被拒绝，因为智能体、 工作或出版正在使用此项目。 */
  busy(project: ProjectState): boolean {
    return this.options.busy(project);
  }

  #assertIdle(project: ProjectState) {
    if (this.options.busy(project))
      throw new PluginChangeError(
        "Wait for the agent, generation jobs and publishing to finish first.",
      );
  }

  /** 项目插件的更改，是最新先进行的，首先尝试录制一个未录制的。 */
  async history(project: ProjectState): Promise<PluginChange[]> {
    // 写作现在也有条条条，没有被记录下来。
    const running = () => this.options.writes.isMutating(project.id);
    if (!running() && (await this.#read(project)).pending && !this.options.busy(project))
      await this.options.writes.exclusive(project.id, () => this.#settle(project)).catch(() => {});
    const { changes, pending } = await this.#read(project);
    const clearedBefore = await this.options.checkpoints.cleared(project);
    return [
      ...(pending && !running()
        ? [{ ...pending, after: pending.before, changed: [], unrecorded: true as const }]
        : []),
      ...changes.reverse().map((change) =>
        !change.undone && madeBefore(change, clearedBefore) ? { ...change, cleared: true as const } : change,
      ),
    ];
  }

  /**
   * 收回一个更改，并留下其他的工作区。当它写的文件再次改变时，拒绝，没有任何触动。
   */
  undo(project: ProjectState, id: string): Promise<PluginChange> {
    return this.options.writes.exclusive(project.id, async () => {
      this.#assertIdle(project);
      await this.settle(project);
      const change = (await this.#read(project)).changes.find(
        (entry) => entry.id === id,
      );
      if (!change) throw new PluginChangeError("No such plugin change", 404);
      if (change.undone)
        throw new PluginChangeError("This change was already undone");
      if (madeBefore(change, await this.options.checkpoints.cleared(project)))
        throw new PluginChangeError("The file history of this change was cleared, so it can no longer be undone", 404);
      const result = await this.options.checkpoints.undo(project, {
        before: change.before,
        after: change.after,
      });
      const undone = { ...change, undone: true };
      await this.#updateHistory(project, (history) => ({
        ...history,
        changes: history.changes.map((entry) => (entry.id === id ? undone : entry)),
      }));
      if (result.changed.length)
        await this.#tell(
          project,
          result.changed,
          `The user undid the ${change.plugin} plugin's "${change.title}". Inspect the current files before continuing. Changed workspace paths: ${JSON.stringify(result.changed)}.`,
          change.inPlace,
        );
      return undone;
    });
  }

  /**
   * 抓图历史名称，浏览它保存。使用 `since` 时，仅显示在它上或之后的更改，因为在它离开之前清除文件历史。更改的时间是使用的，而不是它的快照：更改始于工作区的快照，它可以更老一些。
   */
  async snapshots(project: Project, since?: number): Promise<Set<string>> {
    const { changes, pending } = await this.#read(project);
    return new Set([
      ...changes
        .filter((entry) => !madeBefore(entry, since))
        .flatMap((entry) => [entry.before, entry.after]),
      ...(pending ? [pending.before] : []),
    ]);
  }

  async #tell(project: ProjectState, changed: string[], notice: string, inPlace?: boolean) {
    if (inPlace) {
      await writeWorkspaceNotice(project, notice, this.options.writes.version(project.id));
      return;
    }
    const version = this.options.writes.changed(project.id);
    try {
      await writeWorkspaceNotice(project, notice, version);
    } finally {
      this.options.announce(project, version, changed);
    }
  }

  #file(project: Project) {
    return path.join(
      project.storagePath ?? path.join(project.workspacePath, ".data"),
      "plugin-changes.json",
    );
  }

  async #read(project: Project): Promise<History> {
    let text: string;
    try {
      text = await readFile(this.#file(project), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { changes: [] };
      throw error;
    }
    const value = JSON.parse(text) as { changes?: unknown; pending?: Partial<PendingChange> };
    const pending = value.pending;
    return {
      changes: Array.isArray(value.changes)
        ? (value.changes as PluginChange[]).filter(
            (entry) =>
              typeof entry?.id === "string" &&
              typeof entry.before === "string" &&
              typeof entry.after === "string" &&
              Array.isArray(entry.changed),
          )
        : [],
      ...(typeof pending?.id === "string" && typeof pending.before === "string"
        ? { pending: pending as PendingChange }
        : {}),
    };
  }

  /** 呼叫者持有项目的工作区，因此历史一次改变一个。 */
  async #updateHistory(
    project: Project,
    change: (history: History) => History,
  ): Promise<void> {
    const file = this.#file(project);
    await mkdir(path.dirname(file), { recursive: true });
    await writeAtomically(
      path.dirname(file),
      file,
      `${JSON.stringify({ version: 1, ...change(await this.#read(project)) }, null, 2)}\n`,
    );
  }
}

/** `time` 之前是否进行过更改。不表示何时更改的更改会被保留。 */
function madeBefore(change: Pick<PluginChange, "at">, time: number | undefined): boolean {
  const at = Date.parse(change.at);
  return time !== undefined && Number.isFinite(at) && at < time;
}
