type DesktopSaveState = { closing: boolean; error?: string };

export class DesktopSaveCoordinator {
  #handlers = new Set<() => Promise<void>>();
  #listeners = new Set<() => void>();
  #saving?: Promise<void>;
  #state: DesktopSaveState = { closing: false };

  getSnapshot = () => this.#state;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
  register(handler: () => Promise<void>): () => void {
    this.#handlers.add(handler);
    return () => { this.#handlers.delete(handler); };
  }
  #publish(state: DesktopSaveState) {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }
  prepare(): Promise<void> {
    if (this.#state.closing && this.#saving) return this.#saving;
    this.#publish({ closing: true });
    // 已取消的尝试可能仍在完成导入或保存。排出它，然后在下次关闭时保存当前注册的工作区。
    const saving = (this.#saving ?? Promise.resolve()).catch(() => {}).then(() => this.flush())
      .finally(() => { if (this.#saving === saving) this.#saving = undefined; });
    this.#saving = saving;
    return saving;
  }
  /** 现在保存每个已注册的工作区，并拒绝第一个失败。 */
  async flush(): Promise<void> {
    const results = await Promise.allSettled([...this.#handlers].map((handler) => Promise.resolve().then(handler)));
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  }
  cancel(error?: string): void { this.#publish({ closing: false, error }); }
}

export const desktopSave = new DesktopSaveCoordinator();
export const isDesktopClosing = () => desktopSave.getSnapshot().closing;
