import { isRecord, type RealtimeInput } from "@ohmygame/game-sdk/protocol";

/** 输入竞技场和漫游读取：每个轴上从 -1 到 1 的方向。 */
export interface DirectionInput {
  x: number;
  y: number;
}

export function validateDirection(input: RealtimeInput): void {
  const axis = (value: unknown) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1;
  if (!isRecord(input) || Object.keys(input).length !== 2 || !axis(input.x) || !axis(input.y))
    throw new Error("Send a direction as { x, y }, each from -1 to 1.");
}

/**
 * 将一个座位移动到 unitsPerSecond 秒，以百倍的距离在100 个世界之内。完全倾斜下输入的速度要慢，对角线不会比直线快。
 */
export function moveToward(
  player: { x: number; y: number },
  input: RealtimeInput,
  unitsPerSecond: number,
  dt: number,
): void {
  const { x, y } = input as unknown as DirectionInput;
  const length = Math.hypot(x, y);
  if (!length) return;
  const scale = (unitsPerSecond * dt * Math.min(1, length)) / length;
  player.x = Math.max(0, Math.min(100, player.x + x * scale));
  player.y = Math.max(0, Math.min(100, player.y + y * scale));
}
