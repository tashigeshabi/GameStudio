import { AsyncLocalStorage } from "node:async_hooks";

interface Owner {
  active: boolean;
  stores: Set<object>;
  children: Set<Promise<unknown>>;
}

/** 一个守护进程设置的所有者。此选项不会锁定其他进程或同步读取器。 */
export class SettingsWrites {
  #pending: Promise<unknown> = Promise.resolve();
  #context = new AsyncLocalStorage<Owner>();

  /**
   * 在同一所有者下加载和变异，以引用顺序。商店的回调可能会等待另一个商店（撤消一个提供者也清除其证书）。重新进入活动商店是程序错误，而不是第二个编程器。
   */
  run<T>(store: object, operation: () => Promise<T>): Promise<T> {
    const current = this.#context.getStore();
    if (current?.active) return this.#enter(current, store, operation);
    const next = this.#pending.then(async () => {
      const owner: Owner = {
        active: true,
        stores: new Set(),
        children: new Set(),
      };
      return this.#context.run(owner, async () => {
        try {
          return await this.#enter(owner, store, operation);
        } finally {
          // 甚至早期的回调失败也决不能释放运行中的嵌套写。
          while (owner.children.size)
            await Promise.allSettled([...owner.children]);
          owner.active = false;
        }
      });
    });
    this.#pending = next.catch(() => {});
    return next;
  }

  #enter<T>(
    owner: Owner,
    store: object,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (owner.stores.has(store))
      return Promise.reject(
        new Error("Settings store is already active in this operation"),
      );
    owner.stores.add(store);
    const pending = Promise.resolve()
      .then(operation)
      .finally(() => {
        owner.stores.delete(store);
        owner.children.delete(pending);
      });
    owner.children.add(pending);
    return pending;
  }
}
