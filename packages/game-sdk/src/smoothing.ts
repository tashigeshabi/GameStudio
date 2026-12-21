/**
 * 在房间两次状态更新之间平滑绘制其他玩家，避免收到坐标后直接跳到新位置。Smoother 用字符串（如 playerId）索引各对象的近期状态，并计算当前应绘制的值。
 *
 * - "interpolate"（默认）在 `delayMs` 毫秒前的相邻两次更新之间插值。若更新延迟，则沿最后的移动方向外推，最多 `maxExtrapolateMs` 毫秒。
 * - "extrapolate" 沿最近一次移动方向向前预测，最多 `maxExtrapolateMs` 毫秒，再平滑移向预测位置。延迟较低，但玩家停止或转向时会越过目标再回调。
 * - "damped" 平滑接近最新位置，不会越过目标，对移动物体约有 `smoothMs` 毫秒的延迟。
 *
 * 仅对数值字段做平滑处理，每次更新都应提供对应字段，如 { x, y }。计算只在页面端进行，不增加服务端开销。
 */

export type SmoothingMode = "interpolate" | "extrapolate" | "damped";

export interface SmoothingOptions {
  /** 如何在更新之间绘制。默认“ 插件 ”。 */
  mode?: SmoothingMode;
  /**
   * 以毫秒计的更新间隔时间，如房间的勾选： client.tickMs。下面的默认值来自它。默认 50。
   */
  intervalMs?: number;
  /** "插图"：过去画多远。默认 intervalMs：一个更新后面。 */
  delayMs?: number;
  /** "extrapolate"和"damped"：宽放时间常数以毫秒计。Default 50。 */
  smoothMs?: number;
  /** 移动最远经过最新更新。默认 intervalMs。 */
  maxExtrapolateMs?: number;
  /**
   * 跳跃大于此，在字段的单位中，是 teleport，如重生：它被立即绘制，而不是滑过。默认无限（永远不）。
   */
  snapDistance?: number;
  /** 弧度为角的球场，可以缓解短路的圆形。 */
  angles?: readonly string[];
}

type Values = Record<string, number>;
interface Sample {
  at: number;
  values: Values;
}
interface Track {
  samples: Sample[];
  shown?: Values;
  shownAt?: number;
}

/** 每个键保存的更新最多：插值需要两者在前后的时间。 */
const SAMPLES_KEPT = 8;

const now = () => (typeof performance === "undefined" ? Date.now() : performance.now());

export class Smoother {
  private readonly tracks = new Map<string, Track>();
  private readonly mode: SmoothingMode;
  private readonly delayMs: number;
  private readonly smoothMs: number;
  private readonly maxExtrapolateMs: number;
  private readonly snapDistance: number;
  private readonly angles: ReadonlySet<string>;

  constructor(options: SmoothingOptions = {}) {
    const interval = positive(options.intervalMs, 50);
    this.mode = options.mode ?? "interpolate";
    this.delayMs = nonNegative(options.delayMs, interval);
    this.smoothMs = nonNegative(options.smoothMs, 50);
    this.maxExtrapolateMs = nonNegative(options.maxExtrapolateMs, interval);
    this.snapDistance = options.snapDistance ?? Infinity;
    this.angles = new Set(options.angles ?? []);
  }

  /**
   * 默认从 `at` ( performance.now ( )) 收到的快照中记录 `key` 的更新，如 { x，y}。更新值与上一个相同，仍然被记录，因此停止的玩家会被绘制。
   */
  push(key: string, values: Readonly<Values>, at: number = now()): void {
    const fields: Values = {};
    for (const [field, value] of Object.entries(values)) if (Number.isFinite(value)) fields[field] = value;
    let track = this.tracks.get(key);
    if (!track) this.tracks.set(key, (track = { samples: [] }));
    const last = track.samples.at(-1);
    if (last) {
      if (at < last.at) at = last.at;
      for (const field of this.angles)
        if (field in fields && field in last.values) fields[field] = last.values[field]! + shortArc(fields[field]! - last.values[field]!);
      if (distance(last.values, fields, this.angles) > this.snapDistance) {
        track.samples = [];
        track.shown = undefined;
      }
    }
    track.samples.push({ at, values: fields });
    if (track.samples.length > SAMPLES_KEPT) track.samples.shift();
  }

  /** `key` 在 `time` ( performance.now ()默认情况下)，或 undefined 在第一次更新前要绘制的值。 */
  get(key: string, time: number = now()): Values | undefined {
    const track = this.tracks.get(key);
    const last = track?.samples.at(-1);
    if (!track || !last) return undefined;
    let values: Values;
    if (this.mode === "interpolate") values = this.interpolate(track.samples, time - this.delayMs);
    else {
      const target = this.mode === "extrapolate" ? this.ahead(track.samples, time) : last.values;
      values = this.ease(track, target, time);
    }
    for (const field of this.angles) if (field in values) values[field] = wrapAngle(values[field]!);
    return values;
  }

  /** 忘记 `key`，例如离开的玩家。 */
  delete(key: string): void {
    this.tracks.delete(key);
  }

  /** 忘记了 `keys` 中不包含的每个键，比如玩家不再出现在快照中。 */
  retain(keys: Iterable<string>): void {
    const kept = new Set(keys);
    for (const key of this.tracks.keys()) if (!kept.has(key)) this.tracks.delete(key);
  }

  private interpolate(samples: Sample[], time: number): Values {
    const first = samples[0]!;
    if (time <= first.at) return { ...first.values };
    for (let index = samples.length - 1; index > 0; index--) {
      const before = samples[index - 1]!;
      const after = samples[index]!;
      if (time >= before.at && time <= after.at) {
        const span = after.at - before.at;
        return mix(before.values, after.values, span > 0 ? (time - before.at) / span : 1);
      }
    }
    // 最新消息传到最近：更新时间已晚，。
    return this.ahead(samples, time);
  }

  /** 最新更新随着其最后的移动移动到 `time`，最多超过 maxExtrapolateMs。 */
  private ahead(samples: Sample[], time: number): Values {
    const last = samples.at(-1)!;
    const before = samples.at(-2);
    if (!before || last.at <= before.at) return { ...last.values };
    const reach = Math.min(Math.max(time - last.at, 0), this.maxExtrapolateMs) / (last.at - before.at);
    return mix(before.values, last.values, 1 + reach);
  }

  private ease(track: Track, target: Values, time: number): Values {
    const shown = track.shown;
    if (!shown || track.shownAt === undefined || this.smoothMs === 0) {
      track.shown = { ...target };
      track.shownAt = time;
      return { ...target };
    }
    const k = 1 - Math.exp(-Math.max(time - track.shownAt, 0) / this.smoothMs);
    track.shownAt = time;
    for (const [field, value] of Object.entries(target)) shown[field] = field in shown ? shown[field]! + (value - shown[field]!) * k : value;
    return { ...shown };
  }
}

function mix(from: Values, to: Values, t: number): Values {
  const result: Values = { ...to };
  for (const [field, value] of Object.entries(to)) if (field in from) result[field] = from[field]! + (value - from[field]!) * t;
  return result;
}

function distance(from: Values, to: Values, angles: ReadonlySet<string>): number {
  let sum = 0;
  for (const [field, value] of Object.entries(to)) if (field in from && !angles.has(field)) sum += (value - from[field]!) ** 2;
  return Math.sqrt(sum);
}

function shortArc(delta: number): number {
  return delta - 2 * Math.PI * Math.round(delta / (2 * Math.PI));
}

function wrapAngle(angle: number): number {
  return shortArc(angle);
}

function positive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function nonNegative(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}
