/**
 * 时间点页面最多发送一次一勾（实时输入，所有者室的玩家状态），所以在服务滴读完之前就到达服务。
 * 随机发送，它等待着服务上一个完整的滴答，它携带的是在滴答运行时比它要老得多；发送恰好及时，它等待着几毫秒。
 * 页面学习了服务滴答消息到达时滴答的去处，以及从打字机中滴答的往返。
 * 在它知道两者之前，它总是从自己的第一次发送中发出一次滴答，一滴答答。
 */

/** 进入阶段的滴答窗口被取自。 */
const ARRIVAL_WINDOW_MS = 2000;
/** 往返旅行一直保持，中间的一次算数。 */
const TRIP_SAMPLES = 5;
/** 多少时间，一个会加快它的页面发送量度的往返。 */
export const PING_INTERVAL_MS = 2000;

const clock = () => (typeof performance === "undefined" ? Date.now() : performance.now());

/** 服务时间的滴答落在这页的钟上，需要多久的旅程。 */
export class TickClock {
  private arrivals: number[] = [];
  private trips: number[] = [];

  constructor(private readonly tickMs: () => number) {}

  /** 服务在勾选上发送的信息到达 `at`。 */
  arrived(at: number = clock()): void {
    this.arrivals.push(at);
    while (this.arrivals.length > 1 && this.arrivals[0]! < at - ARRIVAL_WINDOW_MS) this.arrivals.shift();
  }

  /** 服务回复了在 `sentAt` 发送的此页面的一首ping。 */
  pong(sentAt: unknown, now: number = clock()): void {
    if (typeof sentAt !== "number" || !Number.isFinite(sentAt) || sentAt > now) return;
    this.trips.push(now - sentAt);
    if (this.trips.length > TRIP_SAMPLES) this.trips.shift();
  }

  get roundTrip(): number | undefined {
    if (!this.trips.length) return undefined;
    return [...this.trips].sort((a, b) => a - b)[Math.floor(this.trips.length / 2)];
  }

  /**
   * `earliest` 发出后或之后的第一时间，因此消息在它的某个勾点之前到达服务；在勾点或往返未知的情况下， undefined 到达服务。
   */
  nextSend(earliest: number): number | undefined {
    const trip = this.roundTrip;
    const tick = this.tickMs();
    if (trip === undefined || this.arrivals.length < 3) return undefined;
    // 滴答周期上到达时间的圆平均值：强到非滴答的奇异消息，和绕过一个简单平均值的滴答错误。
    let sin = 0;
    let cos = 0;
    for (const at of this.arrivals) {
      const angle = (2 * Math.PI * at) / tick;
      sin += Math.sin(angle);
      cos += Math.cos(angle);
    }
    if (Math.hypot(sin, cos) < 0.5 * this.arrivals.length) return undefined; // 散开太难看
    const arrival = ((Math.atan2(sin, cos) / (2 * Math.PI)) * tick + tick) % tick;
    // 滴答信息在滴答之后到达半途；滴答信息在滴答之后到达半途。因此，在到达之前发送整个行程，并在更早之前发送一个差值。
    const margin = Math.min(20, Math.max(8, tick * 0.15));
    const slot = arrival - trip - margin;
    return slot + Math.ceil((earliest - slot) / tick) * tick;
  }

  reset(): void {
    this.arrivals = [];
  }
}

/**
 * 最多每分两次发送某种信息，并持续发送一次，同时还有更多的信息：一次是最后一次发送至少半分之前，然后是计时钟时刻。
 */
export class TickPacer {
  private timer?: ReturnType<typeof setTimeout>;
  private lastSent = -Infinity;

  /** `flush` 发送等待的东西，并说有没有任何东西。 */
  constructor(
    private readonly tickClock: TickClock,
    private readonly tickMs: () => number,
    private readonly flush: () => boolean,
  ) {}

  get running(): boolean {
    return this.timer !== undefined;
  }

  /** 有东西可以寄：如果速度允许，现在就寄，然后继续。 */
  wake(): void {
    if (this.timer) return;
    if (clock() - this.lastSent >= this.tickMs() / 2) this.fire();
    else this.schedule();
  }

  /**
   * 现在发送，运行时，除非上次发送在半分秒之前：更改时不应等待下一个勾选的发送。表示是否发送。
   */
  hurry(): boolean {
    if (clock() - this.lastSent < this.tickMs() / 2) return false;
    clearTimeout(this.timer);
    this.fire();
    return true;
  }

  /** 某种东西走出去了另一种方式，比如再生反应，并且算向速度。 */
  sent(): void {
    this.lastSent = clock();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private fire(): void {
    this.timer = undefined;
    if (!this.flush()) return;
    this.lastSent = clock();
    this.schedule();
  }

  private schedule(): void {
    const tick = this.tickMs();
    const at = this.tickClock.nextSend(this.lastSent + tick / 2) ?? this.lastSent + tick;
    this.timer = setTimeout(() => this.fire(), Math.max(0, at - clock()));
  }
}
