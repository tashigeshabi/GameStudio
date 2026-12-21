import { MATCH_WINS } from "./match-board.js";
import { compileGame, defineGame, type GameAdapter } from "@ohmygame/server";
import {
  GOMOKU_SIZE,
  gomokuWinningLine,
  initialGomokuState,
  isGomokuPoint,
  type GomokuPoint,
  type GomokuState,
} from "./gomoku-board.js";

/** 玩家发送坐标；只有服务方会放置石头，决定胜利。 */
export const gomokuRules = defineGame({
  // 黑白：棋盘，颜色和分数没有第三名席位。
  players: { min: 2, max: 2 },
  // 另一对比赛保持得分；黑色，第一个座位，再次移动。
  setup: (_ctx, previous?: GomokuState): GomokuState => ({
    ...initialGomokuState(),
    blackWins: previous?.blackWins ?? 0,
    whiteWins: previous?.whiteWins ?? 0,
  }),
  moves: {
    move(G, ctx, args: { point: GomokuPoint }) {
      if (Object.keys(args).length !== 1 || !isGomokuPoint(args.point))
        throw new Error("Choose a valid board coordinate.");
      const { point } = args;
      if (G.board[point.r * GOMOKU_SIZE + point.c] !== 0)
        throw new Error("This intersection is occupied.");
      const cell = ctx.players[0] === ctx.playerId ? 1 : 2;
      G.board[point.r * GOMOKU_SIZE + point.c] = cell;
      G.history.push({ ...point });
      G.winningLine = gomokuWinningLine(G.board, point);
      if (G.winningLine.length) {
        if (cell === 1) G.blackWins++;
        else G.whiteWins++;
      }
    },
  },
  // 时间流逝会输掉比赛；跳过轮次会给其他颜色的两块石头。
  timeout(G, ctx) {
    const cell = ctx.players[0] === ctx.playerId ? 1 : 2;
    G.forfeit = cell;
    if (cell === 1) G.whiteWins++;
    else G.blackWins++;
  },
  endIf(G, ctx) {
    if (G.forfeit) return { winners: [G.forfeit === 1 ? ctx.players[1]! : ctx.players[0]!] };
    const [first] = G.winningLine;
    if (first) return { winners: [G.board[first.r * GOMOKU_SIZE + first.c] === 1 ? ctx.players[0]! : ctx.players[1]!] };
    if (G.history.length === GOMOKU_SIZE ** 2) return { winners: [], draw: true };
    return undefined;
  },
});

/** 大厅里是空的，所以玩家在主人开始前会看到。 */
export function createGomokuAdapter(): GameAdapter {
  const rules = compileGame(gomokuRules);
  return { ...rules, matchBoard: MATCH_WINS, initialState: () => ({ ...rules.initialState(), game: initialGomokuState() }) };
}
