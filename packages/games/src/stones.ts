import { MATCH_WINS } from "./match-board.js";
import { compileGame, defineGame, type GameAdapter } from "@ohmygame/server";

export const STONES = 21;
export interface StonesState {
  remaining: number;
  /** 谁取石为最后；一旦堆空，胜者。 */
  lastTaker: string;
  [key: string]: unknown;
}

/** 外出赛：玩家按次取1-3石，谁夺得最后的胜利。 */
export const stonesRules = defineGame({
  players: { min: 2, max: 32 },
  setup: (): StonesState => ({ remaining: STONES, lastTaker: "" }),
  moves: {
    take(G, ctx, args: { count: 1 | 2 | 3 }) {
      const { count } = args;
      if (Object.keys(args).length !== 1 || !Number.isInteger(count) || count < 1 || count > 3)
        throw new Error("Take one to three stones.");
      if (count > G.remaining) throw new Error("There are not enough stones remaining.");
      G.remaining -= count;
      G.lastTaker = ctx.playerId;
    },
  },
  endIf: (G) => (G.remaining === 0 ? { winners: [G.lastTaker] } : undefined),
});

export function createStonesAdapter(): GameAdapter {
  return { ...compileGame(stonesRules), matchBoard: MATCH_WINS };
}
