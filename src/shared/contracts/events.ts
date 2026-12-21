import { EventEmitter } from "node:events";
import type { RuntimeEvent, RuntimeEventData, RuntimeEventType } from "./contracts.js";

// 一个符号不能与项目 ID 相撞。
const ALL_PROJECTS = Symbol("all projects");

/** 包含对话状态的事件，所以只有最新的需要重播。 */
const SNAPSHOT_EVENTS: ReadonlySet<RuntimeEventType> = new Set(["agent.nativeActivity.changed"]);

export class RuntimeEventBus {
  readonly #emitter = new EventEmitter();
  readonly #events: RuntimeEvent[] = [];
  readonly #droppedThrough = new Map<string, number>();
  #nextId = 1;

  constructor(private readonly capacity = 1_000, private readonly projectEvent?: (event: RuntimeEvent) => RuntimeEvent) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error("Event capacity must be a positive integer");
    }
  }

  publish<T extends RuntimeEventType>(
    projectId: string,
    type: T,
    data: RuntimeEventData[T],
    scope: { conversationId: string; turnId?: string } | undefined = undefined,
    replayData?: RuntimeEventData[T],
  ): RuntimeEvent<T> {
    const rawEvent = {
      id: this.#nextId++,
      projectId,
      ...scope,
      type,
      timestamp: new Date().toISOString(),
      data,
    } as RuntimeEvent<T>;
    const event = (this.projectEvent?.(rawEvent) ?? rawEvent) as RuntimeEvent<T>;
    // 更新的快照取代了最后一个，所以频繁的快照不会推掉其他事件。
    if (SNAPSHOT_EVENTS.has(type)) {
      const superseded = this.#events.findLastIndex((old) =>
        old.type === type && old.projectId === projectId && old.conversationId === scope?.conversationId);
      if (superseded >= 0) this.#events.splice(superseded, 1);
    }
    // 计划的事件已经有一个有限度的有效载荷，在重播时保留图像参考。
    this.#events.push(event !== rawEvent || replayData === undefined ? event : { ...event, data: replayData } as RuntimeEvent<T>);
    if (this.#events.length > this.capacity) {
      const dropped = this.#events.splice(0, this.#events.length - this.capacity);
      for (const oldEvent of dropped) this.#markDropped(oldEvent.projectId, oldEvent.id);
    }
    this.#emitter.emit(projectId, event);
    this.#emitter.emit(ALL_PROJECTS, event);
    return event;
  }

  since(projectId: string, cursor = 0): RuntimeEvent[] {
    return this.#events.filter((event) => event.projectId === projectId && event.id > cursor);
  }

  cursor(): number {
    return this.#nextId - 1;
  }

  canReplay(projectId: string, cursor: number): boolean {
    return cursor >= (this.#droppedThrough.get(projectId) ?? 0);
  }

  expireThrough(projectId: string, eventId: number): void {
    this.#markDropped(projectId, eventId);
  }

  /** 每个项目的活动，为观察员如活动日志。 */
  subscribeAll(listener: (event: RuntimeEvent) => void): () => void {
    this.#emitter.on(ALL_PROJECTS, listener);
    return () => this.#emitter.off(ALL_PROJECTS, listener);
  }

  subscribe(projectId: string, listener: (event: RuntimeEvent) => void): () => void {
    this.#emitter.on(projectId, listener);
    return () => this.#emitter.off(projectId, listener);
  }

  #markDropped(projectId: string, eventId: number): void {
    this.#droppedThrough.set(projectId, Math.max(eventId, this.#droppedThrough.get(projectId) ?? 0));
  }
}
