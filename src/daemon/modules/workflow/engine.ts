import { randomUUID } from "node:crypto";
import {
  compileGraph,
  type Adapter,
  type Definition,
  type Graph,
  type RunState,
  type Step,
} from "../../../shared/workflow/graph.js";
import { adapters } from "./adapters.js";

export interface WorkflowEvent {
  project: string;
  run: string;
  step?: string;
  type: string;
  status: RunState;
}
export interface Context {
  step: Step;
  inputs: Record<string, unknown[]>;
  signal?: AbortSignal;
}
export type Handlers = Record<string, (context: Context) => Promise<unknown>>;
interface RunOptions {
  id?: string;
  signal?: AbortSignal;
  concurrency?: number;
  approved?: string[];
  cached?: ReadonlyMap<string, unknown>;
  onStep?: (step: Step) => void;
}

export class WorkflowEngine {
  private definitions = new Map<string, Definition>();
  private adapters = new Map<string, Adapter>();
  private busy = new Map<string, number>();

  constructor(
    private readonly record: (event: WorkflowEvent) => void = () => {},
  ) {
    for (const adapter of adapters) this.register(adapter);
  }
  register(definition: Adapter) {
    const adapter = structuredClone(definition);
    if (
      this.adapters.has(adapter.id) ||
      new Set(adapter.nodes.map((n) => n.type)).size !== adapter.nodes.length ||
      adapter.nodes.some(
        (n) =>
          this.definitions.has(n.type) || !n.type.startsWith(adapter.id + "."),
      )
    )
      throw Error("Invalid or duplicate adapter: " + adapter.id);
    this.adapters.set(adapter.id, adapter);
    for (const node of adapter.nodes) this.definitions.set(node.type, node);
  }
  catalog() {
    return structuredClone([...this.adapters.values()]);
  }
  isBusy(project: string) {
    return this.busy.has(project);
  }

  // 只有信任的服务器呼叫站点绑定处理器和授与效果。永远不要执行客户端代码。
  async run(
    project: string,
    type: string,
    graph: Graph,
    handlers: Handlers,
    options: RunOptions = {},
  ) {
    const order = compileGraph(structuredClone(graph), this.definitions);
    for (const step of order) {
      if (!Object.hasOwn(handlers, step.type))
        throw Error("Missing handler: " + step.type);
      const effect = this.definitions.get(step.type)!.effect;
      if (effect && !options.approved?.includes(step.type))
        throw Error("Action requires approval: " + step.type);
    }
    const run = options.id ?? randomUUID();
    const emit = (status: RunState, step?: Step) =>
      this.record({
        project,
        run,
        type: step?.type ?? type,
        step: step?.id,
        status,
      });
    const outputs = new Map<string, unknown>();
    const waiting = new Set(order);
    const ready = (step: Step) =>
      Object.values(step.inputs ?? {})
        .flat()
        .every((id) => outputs.has(id));
    const limit = Math.max(
      1,
      Math.min(8, Math.floor(options.concurrency ?? 1)),
    );
    this.busy.set(project, (this.busy.get(project) ?? 0) + 1);
    try {
      emit("running");
      while (waiting.size) {
        options.signal?.throwIfAborted();
        const batch: Step[] = [];
        for (const step of waiting) {
          if (ready(step)) batch.push(step);
          if (batch.length === limit) break;
        }
        if (!batch.length) throw Error("No runnable nodes");
        const results = await Promise.allSettled(
          batch.map(async (step) => {
            waiting.delete(step);
            if (options.cached?.has(step.id)) {
              outputs.set(step.id, options.cached.get(step.id));
              emit("reused", step);
              return;
            }
            emit("running", step);
            try {
              options.onStep?.(step);
              const inputs = Object.fromEntries(
                Object.entries(step.inputs ?? {}).map(([key, ids]) => [
                  key,
                  ids.map((id) => outputs.get(id)),
                ]),
              );
              const value = await handlers[step.type]!({
                step,
                inputs,
                signal: options.signal,
              });
              outputs.set(step.id, value);
              emit("succeeded", step);
            } catch (error) {
              emit(options.signal?.aborted ? "cancelled" : "failed", step);
              throw error;
            }
          }),
        );
        options.signal?.throwIfAborted();
        const failed = results.find((r) => r.status === "rejected");
        if (failed) throw failed.reason;
      }
      emit("succeeded");
      return outputs;
    } catch (error) {
      for (const step of waiting) emit("skipped", step);
      emit(options.signal?.aborted ? "cancelled" : "failed");
      throw error;
    } finally {
      const count = this.busy.get(project)! - 1;
      if (count) this.busy.set(project, count);
      else this.busy.delete(project);
    }
  }
}
