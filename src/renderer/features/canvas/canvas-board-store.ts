import { applyCanvasOps, type CanvasBoardContent, type CanvasOp } from "@/shared/canvas-core/ops.js";
import type { CanvasOpsEvent } from "@/shared/canvas/canvas-workspace.js";

/** 板店怎么到达守护进程。 */
export interface CanvasBoardTransport {
  /** 守护进程现在拥有的棋盘； undefined 当它仍然在 `knownRevision` 时。 */
  load(knownRevision?: string): Promise<{ board: CanvasBoardContent; revision: string } | undefined>;
  send(ops: readonly CanvasOp[], batch: string): Promise<{ from: string; revision: string }>;
}

export interface CanvasBoardState {
  board: CanvasBoardContent;
  canUndo: boolean;
  canRedo: boolean;
}

interface Batch { id: string; ops: CanvasOp[]; state: "waiting" | "sending" | "sent"; coalesce?: string }
interface Step { ops: CanvasOp[]; inverse: CanvasOp[]; coalesce?: string }

/** 输入要等多久才能发出，收集后续内容，以进行同样的更改。 */
const COALESCE_DELAY = 400;
/** 应用的守护进程在重新读取棋盘之前，可能要等待多久才能进行更改。 */
const EVENT_DELAY = 2_000;
const MAX_UNDO = 200;

/**
 * 最后一个守护进程有一个板确认了它，这个编辑器的更改在顶部直到守护进程应用了它们。
 * 更改一次显示，一次一次去守护进程一个批次，作为操作；其他人更改的，作为守护进程的事件到达，按顺序排列。
 * 这些事件的漏洞，或者董事会文件的更改，再次读取董事会。
 * 尚未发送的更改再次在顶端应用，不再应用的更改则放弃并报告。
 * 撤消和重做发送逆变的操作。
 */
export class CanvasBoardStore {
  readonly #transport: CanvasBoardTransport;
  readonly #session = crypto.randomUUID();
  readonly #onError: (message: string) => void;
  readonly #listeners = new Set<() => void>();
  readonly #seen: string[] = [];
  #confirmed: CanvasBoardContent;
  #revision: string;
  #pending: Batch[] = [];
  #undo: Step[] = [];
  #redo: Step[] = [];
  #state: CanvasBoardState;
  #count = 0;
  #sending: Promise<void> | undefined;
  #loading: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stall: ReturnType<typeof setTimeout> | undefined;
  #closed = false;

  constructor(transport: CanvasBoardTransport, initial: { board: CanvasBoardContent; revision: string }, onError: (message: string) => void) {
    this.#transport = transport;
    this.#onError = onError;
    this.#confirmed = initial.board;
    this.#revision = initial.revision;
    this.#remember(initial.revision);
    this.#state = this.#snapshot(initial.board);
  }

  static async open(transport: CanvasBoardTransport, onError: (message: string) => void): Promise<CanvasBoardStore> {
    const initial = await transport.load();
    if (!initial) throw new Error("The board could not be read");
    return new CanvasBoardStore(transport, initial, onError);
  }

  get boardId(): string { return this.#confirmed.id; }
  readonly subscribe = (listener: () => void): (() => void) => { this.#listeners.add(listener); return () => this.#listeners.delete(listener); };
  readonly state = (): CanvasBoardState => this.#state;

  /**
   * 一次显示更改并发送。扔出、 更改任何内容，当无法应用到显示的棋盘时。使用相同的 `coalesce` 键在一行中更改，如输入，会被一起发送并被撤销。
   */
  apply(ops: readonly CanvasOp[], { coalesce, undoable = true }: { coalesce?: string; undoable?: boolean } = {}): void {
    if (!ops.length) return;
    const { board, inverse } = applyCanvasOps(this.#state.board, ops);
    const last = this.#pending.at(-1);
    if (coalesce && last?.state === "waiting" && last.coalesce === coalesce) last.ops.push(...ops);
    else this.#pending.push({ id: `${this.#session}:${++this.#count}`, ops: [...ops], state: "waiting", ...(coalesce ? { coalesce } : {}) });
    if (undoable) {
      const top = this.#undo.at(-1);
      if (coalesce && top?.coalesce === coalesce) { top.ops.push(...ops); top.inverse.unshift(...inverse); }
      else { this.#undo.push({ ops: [...ops], inverse, ...(coalesce ? { coalesce } : {}) }); if (this.#undo.length > MAX_UNDO) this.#undo.shift(); }
      this.#redo = [];
    }
    this.#show(board);
    this.#schedule(coalesce ? COALESCE_DELAY : 0);
  }

  undo(): void { this.#step(this.#undo, this.#redo, "inverse"); }
  redo(): void { this.#step(this.#redo, this.#undo, "ops"); }
  /** 以一个 `coalesce` 键结束一系列更改，因此下一个则会自行撤销。 */
  settle(): void {
    const top = this.#undo.at(-1);
    if (top?.coalesce) delete top.coalesce;
    const last = this.#pending.at(-1);
    if (last?.coalesce) delete last.coalesce;
    this.#schedule(0);
  }

  /** 来自守护进程的事件：又一次更改此板，或这个编辑器的之一，现在应用了。 */
  receive(event: CanvasOpsEvent): void {
    if (this.#closed || event.boardId !== this.boardId) return;
    if (event.from === this.#revision) {
      this.#confirmed = applyCanvasOps(this.#confirmed, event.ops, { check: false }).board;
      this.#advance(event.revision);
      if (event.batch) this.#pending = this.#pending.filter((batch) => batch.id !== event.batch);
      this.#rebase();
    } else if (!this.#seen.includes(event.revision)) void this.refresh();
  }

  /** 重新读取棋盘，如文件更改后，更改发送到时。 */
  refresh(): Promise<void> {
    this.#loading ??= (async () => {
      try {
        await this.#sending;
        const loaded = await this.#transport.load(this.#revision);
        if (!loaded || this.#closed) return;
        this.#confirmed = loaded.board;
        this.#advance(loaded.revision);
        // 寄出的东西现在磁盘上。
        this.#pending = this.#pending.filter((batch) => batch.state === "waiting");
        this.#rebase();
      } finally { this.#loading = undefined; }
    })();
    return this.#loading;
  }

  /** 等守护进程完成后再发送和关闭前一样。 */
  async flush(): Promise<void> {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = undefined; }
    while (this.#pending.some((batch) => batch.state === "waiting") || this.#sending) {
      void this.#send();
      await this.#sending;
    }
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#timer);
    clearTimeout(this.#stall);
    this.#listeners.clear();
  }

  #step(from: Step[], to: Step[], direction: "ops" | "inverse"): void {
    const step = from.pop();
    if (!step) return;
    try { this.apply(step[direction], { undoable: false }); }
    catch (cause) {
      this.#show(this.#state.board);
      this.#onError(cause instanceof Error ? cause.message : String(cause));
      return;
    }
    delete step.coalesce;
    to.push(step);
    this.#show(this.#state.board);
  }

  #schedule(delay: number): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = setTimeout(() => { this.#timer = undefined; void this.#send(); }, delay);
  }

  #send(): Promise<void> | undefined {
    if (this.#sending || this.#closed) return this.#sending;
    // 按顺序：一批仍在收集打字的，会挡住后面的打字。
    const batch = this.#pending.find((candidate) => candidate.state === "waiting");
    if (!batch || (batch.coalesce && this.#timer)) return undefined;
    batch.state = "sending";
    this.#sending = (async () => {
      try {
        const { from, revision } = await this.#transport.send(batch.ops, batch.id);
        if (!this.#pending.includes(batch)) return;
        batch.state = "sent";
        if (from === this.#revision) {
          this.#confirmed = applyCanvasOps(this.#confirmed, batch.ops, { check: false }).board;
          this.#advance(revision);
          this.#pending = this.#pending.filter((candidate) => candidate !== batch);
          this.#rebase();
        } else {
          // 其他人的改变是先来的；他们的事件也带来了这个，或者董事会再次被读到。
          clearTimeout(this.#stall);
          this.#stall = setTimeout(() => { if (this.#pending.includes(batch)) void this.refresh(); }, EVENT_DELAY);
        }
      } catch (cause) {
        this.#pending = this.#pending.filter((candidate) => candidate !== batch);
        this.#rebase();
        this.#onError(cause instanceof Error ? cause.message : String(cause));
        // 守护进程板可能与这个编辑所假设的有所不同。
        if ((cause as { status?: number }).status === 409) void this.refresh();
      } finally { this.#sending = undefined; }
      if (this.#pending.some((candidate) => candidate.state === "waiting")) void this.#send();
    })();
    return this.#sending;
  }

  /** 显示上面有此编辑器更改的确认板，并放弃不再应用的更改。 */
  #rebase(): void {
    let board = this.#confirmed;
    const dropped: string[] = [];
    this.#pending = this.#pending.filter((batch) => {
      try { board = applyCanvasOps(board, batch.ops).board; return true; }
      catch (cause) {
        // 已发送的更改会一直停留到守护进程回复；守护进程会决定是否应用它。
        if (batch.state !== "waiting") return true;
        dropped.push(cause instanceof Error ? cause.message : String(cause));
        return false;
      }
    });
    this.#show(board);
    if (dropped.length) this.#onError(dropped[0]!);
  }

  #advance(revision: string): void {
    this.#revision = revision;
    this.#remember(revision);
  }

  #remember(revision: string): void {
    this.#seen.push(revision);
    if (this.#seen.length > 50) this.#seen.shift();
  }

  #show(board: CanvasBoardContent): void {
    this.#state = this.#snapshot(board);
    for (const listener of [...this.#listeners]) listener();
  }

  #snapshot(board: CanvasBoardContent): CanvasBoardState {
    return { board, canUndo: this.#undo.length > 0, canRedo: this.#redo.length > 0 };
  }
}
