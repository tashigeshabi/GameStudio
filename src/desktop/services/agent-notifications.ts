import type { AgentNotice, AgentNoticeKind, AgentNoticesResponse } from "../../shared/agent/agent-notices.js";
import { DEFAULT_AGENT_NOTIFICATION_PREFERENCES, type AgentNotificationPermission, type AgentNotificationPreferences, type AgentNotificationTarget, type AgentResultRead } from "../../shared/agent/agent-notifications.js";

const POLL_MS = 2_000;

export interface AgentNotificationHost {
  /** `after` 之后的通知，或者在守护进程无法回答时的 `undefined`。 */
  notices(after: number): Promise<AgentNoticesResponse | undefined>;
  /** 主窗口是否打开，可见和焦点。 */
  focused(): boolean;
  /** 系统权限，在显示新通知前读取。 */
  permission(): Promise<AgentNotificationPermission>;
  show(notification: { title: string; body: string }, onClick: () => void): { close(): void } | undefined;
  /**
   * 等待用户的谈话次数，如 macOS 上的Dock徽章或 Windows 上的任务栏覆盖； `description` 为屏幕阅读器命名。
   */
  showWaiting(count: number, description: string): void;
  /**
   * 有多少个完成或失败的轮次在窗子处于背景时到达，而没有被读取，为躲藏窗子的徽章。
   */
  showUnread?(count: number, description: string): void;
  /** 曾要求关注一次，例如Dock图标的一次反弹。 */
  requestAttention(): void;
  open(target: AgentNotificationTarget): void;
  /** 每条通知一条，只有 IDs，用于桌面日志。 */
  log?(message: string): void;
}

interface Shown {
  notification: { close(): void };
  target: AgentNotificationTarget;
  waitingId?: string;
}

/**
 * 将守护进程智能体通知转换为系统通知。它运行在主进程，因此通知仍然在窗口关闭时到达。
 * 除非用户查看该对话，否则将显示请求或问题；只有在窗口不在前方时，才显示已完成或失败的转动，因为对话已经显示它。
 */
export class AgentNotifications {
  #cursor: { epoch: string | null; after: number } = { epoch: null, after: 0 };
  #view: AgentNotificationTarget | null = null;
  #preferences: AgentNotificationPreferences = DEFAULT_AGENT_NOTIFICATION_PREFERENCES;
  /** 每一次谈话都要通知一次：更新通知取代旧通知。 */
  readonly #shown = new Map<string, Shown>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running = false;
  #badge = 0;
  #unreadBadge = 0;
  /** 完成或失败的轮次用户未读，每段对话一个条目。 */
  readonly #unread = new Map<string, number>();
  /** 渲染器可以在桌面民意测验之前观察到结果或新的守护进程时代。 */
  readonly #seen = new Map<string, Map<string, number>>();

  constructor(private readonly host: AgentNotificationHost, private readonly pollMs = POLL_MS) {}

  start(): void {
    if (this.#running) return;
    this.#running = true;
    const tick = async () => {
      try {
        await this.poll();
      } catch (cause) {
        // 不管什么徽章或通知错过剩下的会更糟。
        this.host.log?.(`The notice poll failed: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      if (this.#running) this.#timer = setTimeout(() => void tick(), this.pollMs);
    };
    void tick();
  }

  stop(): void {
    this.#running = false;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  async poll(): Promise<void> {
    let page: AgentNoticesResponse | undefined;
    try {
      page = await this.host.notices(this.#cursor.after);
    } catch {
      return;
    }
    if (!page) return;
    if (page.epoch !== this.#cursor.epoch) {
      // 守护进程重新开始：它在这个读者听之前所录的不是新闻。
      const first = this.#cursor.epoch === null;
      this.#cursor = { epoch: page.epoch, after: page.latestSeq };
      for (const epoch of this.#seen.keys()) {
        if (epoch !== page.epoch) this.#seen.delete(epoch);
      }
      if (!first) this.#closeAll();
    } else {
      const fresh = page.notices.filter((notice) => notice.seq > this.#cursor.after);
      this.#cursor = { epoch: page.epoch, after: Math.max(this.#cursor.after, page.latestSeq) };
      const waiting = new Set(page.waiting.map((item) => item.id));
      // 由于上一次民调不再是新闻，一个请求被回答或取消。
      const news = fresh.filter((notice) => !notice.waitingId || waiting.has(notice.waitingId));
      const permission = news.length && this.#preferences.enabled ? await this.#permission() : undefined;
      for (const notice of news) this.#announce(notice, page.epoch, permission);
    }
    this.#sync(page.waiting);
  }

  /** 主窗口显示的对话，或者 `null` 当它显示无时。 */
  setView(view: AgentNotificationTarget | null): void {
    this.#view = view;
    this.focusChanged();
  }

  /** 当主窗口增减焦点时调用。 */
  focusChanged(): void {
    if (this.#view && this.host.focused()) this.#close(conversationKey(this.#view));
  }

  markResultRead(result: AgentResultRead): void {
    const { epoch, eventId } = result;
    const key = conversationKey(result);
    let seen = this.#seen.get(epoch);
    if (!seen) this.#seen.set(epoch, seen = new Map());
    if (eventId <= (seen.get(key) ?? 0)) return;
    seen.set(key, eventId);
    if (epoch !== this.#cursor.epoch) return;
    const unread = this.#unread.get(key);
    if (unread === undefined || unread > eventId) return;
    this.#unread.delete(key);
    this.#setUnread(this.#unread.size);
  }

  setPreferences(preferences: AgentNotificationPreferences): void {
    this.#preferences = preferences;
    if (!preferences.enabled) {
      this.#closeAll();
      this.#setBadge(0);
    }
  }

  async #permission(): Promise<AgentNotificationPermission | undefined> {
    try {
      return await this.host.permission();
    } catch {
      return undefined;
    }
  }

  #announce(notice: AgentNotice, epoch: string, permission: AgentNotificationPermission | undefined): void {
    const label = `Agent notice ${notice.seq} (${notice.kind}, project ${notice.projectId})`;
    if (!this.#preferences.enabled) {
      this.host.log?.(`${label} not shown: notifications are off`);
      return;
    }
    if (permission === "denied") {
      // 系统会默不作声地放弃它，而 Electron 仍然如所示地报告。
      this.host.log?.(`${label} not shown: the system blocks notifications`);
    }
    const focused = this.host.focused();
    const waits = isWaiting(notice.kind);
    const target = { projectId: notice.projectId, conversationId: notice.conversationId };
    const key = conversationKey(target);
    if (!waits && notice.resultEventId !== undefined) {
      const seen = this.#seen.get(epoch)?.get(key) ?? 0;
      // 阅读可以在本次民意测验之前；延迟的结果可以跟随更新的结果。
      if (notice.resultEventId <= Math.max(seen, this.#unread.get(key) ?? 0)) return;
      if (!focused) {
        this.#unread.set(key, notice.resultEventId);
        this.#setUnread(this.#unread.size);
      }
    }
    if (permission === "denied") return;
    if (focused && (!waits || this.#viewing(notice))) {
      this.host.log?.(`${label} not shown: the window is in front`);
      return;
    }
    this.#close(key);
    const text = this.#preferences.text;
    const notification = this.host.show({
      title: notice.projectName ?? text.fallbackTitle,
      body: text[notice.kind],
    }, () => {
      this.#shown.delete(key);
      this.host.open(target);
    });
    if (!notification) {
      this.host.log?.(`${label} not shown: notifications are not supported`);
      return;
    }
    this.host.log?.(`${label} sent to the system`);
    this.#shown.set(key, { notification, target, ...(notice.waitingId ? { waitingId: notice.waitingId } : {}) });
    if (waits && !focused) this.host.requestAttention();
  }

  /** 撤销在别处被答复的通知，并计算仍在等待的。 */
  #sync(waiting: AgentNoticesResponse["waiting"]): void {
    const ids = new Set(waiting.map((item) => item.id));
    for (const [key, shown] of this.#shown) {
      if (shown.waitingId && !ids.has(shown.waitingId)) this.#close(key);
    }
    this.#setBadge(this.#preferences.enabled ? new Set(waiting.map(conversationKey)).size : 0);
  }

  #viewing(notice: AgentNotice): boolean {
    return this.#view?.projectId === notice.projectId && this.#view.conversationId === notice.conversationId;
  }

  #setBadge(count: number): void {
    if (count === this.#badge) return;
    this.#badge = count;
    this.host.showWaiting(count, this.#preferences.text.waiting);
  }

  #setUnread(count: number): void {
    if (count === this.#unreadBadge || !this.host.showUnread) return;
    this.#unreadBadge = count;
    this.host.showUnread(count, this.#preferences.text.unread);
  }

  #close(key: string): void {
    const shown = this.#shown.get(key);
    if (!shown) return;
    this.#shown.delete(key);
    shown.notification.close();
  }

  #closeAll(): void {
    for (const key of [...this.#shown.keys()]) this.#close(key);
    this.#unread.clear();
    this.#setUnread(0);
  }
}

/**
 * 一个紧凑的重音点作为预先多倍化的 BGRA 位图。 Windows 将这个覆盖在任务栏图标上，因此将点中心保持在覆盖槽内避免了第二个超大小的图标。
 */
export function waitingDotBitmap(size = 16): Buffer {
  const pixels = Buffer.alloc(size * size * 4);
  const center = size / 2;
  for (let y = Math.max(0, Math.floor(center - 3)); y <= Math.min(size - 1, Math.ceil(center + 3)); y += 1) {
    for (let x = Math.max(0, Math.floor(center - 3)); x <= Math.min(size - 1, Math.ceil(center + 3)); x += 1) {
      // 一个像素的软边缘可以防止圆形看起来被划断。
      const coverage = Math.min(1, Math.max(0, 3 - Math.hypot(x + 0.5 - center, y + 0.5 - center)));
      if (!coverage) continue;
      const offset = (y * size + x) * 4;
      pixels[offset] = Math.round(0x4d * coverage);
      pixels[offset + 1] = Math.round(0x48 * coverage);
      pixels[offset + 2] = Math.round(0xe5 * coverage);
      pixels[offset + 3] = Math.round(0xff * coverage);
    }
  }
  return pixels;
}

/**
 * 原图标上方有一个小的重音点。托盘图标太小，无法读取，所以精确的计数包含在托盘工具提示中。
 * `width` 和 `height` 是位图的像素尺寸，随着 Windows 显示缩放（例如24×24 at 150%）而增长。错配的位图返回 `undefined`，因此一个糟糕的图标会花费徽章而不是通知。
 */
export function trayBadgeBitmap(base: Buffer, { width, height }: { width: number; height: number }): Buffer | undefined {
  if (width <= 0 || height <= 0) return undefined;
  const pixels = Buffer.from(base);
  if (pixels.length !== width * height * 4) return undefined;
  const scale = Math.min(width, height) / 16;
  const centerX = width - 4 * scale;
  const centerY = 4 * scale;
  const radius = 3 * scale;
  for (let y = Math.max(0, Math.floor(centerY - radius)); y <= Math.min(height - 1, Math.ceil(centerY + radius)); y += 1) {
    for (let x = Math.max(0, Math.floor(centerX - radius)); x <= Math.min(width - 1, Math.ceil(centerX + radius)); x += 1) {
      if (Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY) > radius) continue;
      const at = (y * width + x) * 4;
      pixels[at] = 0x4d;
      pixels[at + 1] = 0x48;
      pixels[at + 2] = 0xe5;
      pixels[at + 3] = 0xff;
    }
  }
  return pixels;
}

function isWaiting(kind: AgentNoticeKind): boolean {
  return kind === "approval" || kind === "question";
}

function conversationKey(target: AgentNotificationTarget): string {
  return `${target.projectId}:${target.conversationId}`;
}
