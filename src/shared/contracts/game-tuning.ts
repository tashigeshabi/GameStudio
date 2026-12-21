// 游戏运行时值一个人的调值，保存在项目的文件中。请参见 docs/preview-runtime.md # game- tunch。

/** 项目保留其值的地方；使用第一个存在的值。 */
export const GAME_TUNING_FILES = ["public/tuning.json", "tuning.json"] as const;

export type GameTuningScalar = number | boolean;

export type GameTuningItem =
  | { id: string; label: string; value: number; min: number; max: number; step?: number }
  | { id: string; label: string; value: boolean };

export interface GameTuningState {
  /** 随每一变化而上升，因此读者可以降低一个比它老的状态。 */
  sequence: number;
  /** 文件的值来自，相对于项目。 */
  file?: string;
  /** 保存的值； `error` 设定时的最后一个好值。 */
  values: GameTuningItem[];
  /** 数值已改变，但尚未保存。 */
  draft: Record<string, GameTuningScalar>;
  /** 为什么文件不能被使用。 */
  error?: string;
  /** 游戏的一页正在收听值。 */
  connected: boolean;
}

/** 游戏应该使用的一个价值：它的草稿，或者其他保存的东西。 */
export function gameTuningValue(state: Pick<GameTuningState, "draft">, item: GameTuningItem): GameTuningScalar {
  return Object.hasOwn(state.draft, item.id) ? state.draft[item.id] : item.value;
}
