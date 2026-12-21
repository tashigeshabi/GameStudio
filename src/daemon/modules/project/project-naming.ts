import type { AgentModelRef, ProjectState } from "../../../shared/contracts/contracts.js";
import type { ProjectManager } from "./project.service.js";

export type ProjectNameGenerator = (
  prompt: string,
  model: AgentModelRef | undefined,
  signal: AbortSignal,
) => Promise<string | undefined>;

/** 简短的独立请求绝不应延迟或辜负用户智能体转折。 */
export class ProjectNaming {
  readonly #pending = new Map<
    string,
    { controller: AbortController; done: Promise<void> }
  >();
  #closed = false;

  constructor(
    private readonly projects: ProjectManager,
    private readonly generate: ProjectNameGenerator,
    private readonly onRenamed: (project: ProjectState) => void,
  ) {}

  start(
    project: ProjectState,
    prompt: string,
    model: AgentModelRef | undefined,
  ): void {
    if (
      this.#closed ||
      project.nameSource !== "default" ||
      !prompt.trim() ||
      this.#pending.has(project.id)
    )
      return;
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      // 允许编码智能体开始程序。
      AbortSignal.timeout(45_000),
    ]);
    const done = this.#name(project.id, prompt, model, signal)
      .catch(() => {
        // 在提供者失败时保留默认名称；后期请求可能再次尝试。
      })
      .finally(() => {
        this.#pending.delete(project.id);
      });
    this.#pending.set(project.id, { controller, done });
  }

  async close(): Promise<void> {
    this.#closed = true;
    const pending = [...this.#pending.values()];
    for (const { controller } of pending) controller.abort();
    await Promise.all(pending.map(({ done }) => done));
  }

  async #name(
    id: string,
    prompt: string,
    model: AgentModelRef | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    let onAbort!: () => void;
    // 如果提供者忽略取消，也释放任务。
    const aborted = new Promise<undefined>((resolve) => {
      onAbort = () => resolve(undefined);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const name = await Promise.race([
        this.generate(prompt, model, signal),
        aborted,
      ]);
      if (!name || signal.aborted) return;
      const project = await this.projects.nameAutomatically(id, name);
      if (project) this.onRenamed(project);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
}
