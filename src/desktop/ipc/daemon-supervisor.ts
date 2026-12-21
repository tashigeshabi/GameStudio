import {
  startDaemon,
  type ManagedDaemon,
  type StartDaemonOptions,
} from "./daemon-process.js";
import type { DesktopRuntimeState } from "../../shared/contracts/desktop-runtime.js";

interface SupervisorOptions extends StartDaemonOptions {
  onState?: (state: DesktopRuntimeState) => void;
  /** 以安全模式开始，没有插件运行，如 `--safe-mode` 所问。 */
  safeMode?: boolean;
  maxAutomaticRestarts?: number;
  restartWindowMs?: number;
}

/** 拥有世代服务，所以一个崩溃的守护进程不会用死地址离开 UI。 */
export class DaemonSupervisor {
  #daemon?: ManagedDaemon;
  #pending?: Promise<DesktopRuntimeState>;
  #state: DesktopRuntimeState = {
    status: "starting",
    generation: 0,
    recovered: false,
  };
  #stopped = false;
  #restarts: number[] = [];
  #safeMode: boolean;

  constructor(private readonly options: SupervisorOptions) {
    this.#safeMode = options.safeMode ?? false;
  }

  get runtime() {
    if (!this.#daemon || this.#state.status !== "ready")
      throw new Error("The background service is unavailable.");
    return this.#daemon.runtime;
  }

  async prepareEditorShutdown(): Promise<string | undefined> {
    await this.#pending;
    return this.#daemon?.prepareEditorShutdown();
  }

  state(): DesktopRuntimeState {
    return structuredClone(this.#state);
  }

  start(): Promise<DesktopRuntimeState> {
    return this.#launch(false);
  }

  /** 恢复服务，在安全模式下，或者在没有安全模式的情况下，通常；自动重启可以保持模式。 */
  restart(options: { safeMode?: boolean } = {}): Promise<DesktopRuntimeState> {
    this.#restarts = [];
    this.#safeMode = options.safeMode ?? false;
    return this.#launch(true);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await this.#pending?.catch(() => {});
    const daemon = this.#daemon;
    this.#daemon = undefined;
    await daemon?.stop();
    this.#publish({ ...this.#state, status: "stopped", runtime: undefined });
  }

  #launch(recovered: boolean): Promise<DesktopRuntimeState> {
    if (this.#pending) return this.#pending;
    if (this.#stopped)
      return Promise.reject(new Error("The background service has stopped."));
    const launch = this.#start(recovered);
    this.#pending = launch;
    void launch.then(
      () => {
        if (this.#pending === launch) this.#pending = undefined;
      },
      () => {
        if (this.#pending === launch) this.#pending = undefined;
      },
    );
    return launch;
  }

  async #start(recovered: boolean): Promise<DesktopRuntimeState> {
    const previous = this.#daemon;
    this.#daemon = undefined;
    const generation = this.#state.generation + 1;
    this.#publish({
      status: recovered ? "recovering" : "starting",
      generation,
      recovered,
      error: this.#state.error,
      ...(this.#safeMode ? { safeMode: true } : {}),
    });
    try {
      await previous?.stop();
      // 继承的设置从不会决定模式；主管会决定模式。
      const { OHMYGAME_SAFE_MODE: _inherited, ...environment } = this.options.environment ?? process.env;
      const daemon = await startDaemon({
        ...this.options,
        environment: this.#safeMode ? { ...environment, OHMYGAME_SAFE_MODE: "1" } : environment,
        onUnexpectedExit: (error) => {
          void this.#unexpectedExit(generation, error).catch(() => {});
        },
      });
      if (this.#stopped) {
        await daemon.stop();
        throw new Error("The background service has stopped.");
      }
      this.#daemon = daemon;
      this.#publish({
        status: "ready",
        generation,
        recovered,
        runtime: daemon.runtime,
        ...(this.#safeMode ? { safeMode: true } : {}),
      });
      return this.state();
    } catch (cause) {
      this.#publish({
        status: this.#stopped ? "stopped" : "error",
        generation,
        recovered,
        error: cause instanceof Error ? cause.message : String(cause),
        ...(this.#safeMode ? { safeMode: true } : {}),
      });
      throw cause;
    }
  }

  async #unexpectedExit(generation: number, error: Error): Promise<void> {
    if (this.#stopped || generation !== this.#state.generation) return;
    await this.#pending?.catch(() => {});
    if (this.#stopped || generation !== this.#state.generation) return;
    this.#daemon = undefined;
    const now = Date.now();
    this.#restarts = this.#restarts.filter(
      (time) => now - time < (this.options.restartWindowMs ?? 60_000),
    );
    this.#publish({
      ...this.#state,
      status: "error",
      runtime: undefined,
      error: error.message,
    });
    if (this.#restarts.length >= (this.options.maxAutomaticRestarts ?? 2))
      return;
    this.#restarts.push(now);
    await this.#launch(true);
  }

  #publish(state: DesktopRuntimeState): void {
    this.#state = state;
    this.options.onState?.(this.state());
  }
}
