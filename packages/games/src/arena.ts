import { MATCH_WINS } from "./match-board.js";
import type { MultiplayerGameState, RealtimeInput } from "@ohmygame/game-sdk/protocol";
import { createRoomAdapter, finishMatch, type GameAdapter } from "@ohmygame/server/adapters";
import { moveToward, validateDirection } from "./direction.js";

const ARENA_SPAWN_RADIUS = 35;
/** 连续的座位由金色角度轮次，因此任意数量的玩家都会在环球圈周围分布。 */
export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
/** 地图单位每秒一个赛车手覆盖；环距球门35个单位。 */
export const ARENA_UNITS_PER_SECOND = 20;

/** 速度，竞技场的界限和胜利都是服务器规则，每个在同一勾选中达到目标的人一起获胜。 */
export function stepArena(
  state: MultiplayerGameState,
  inputs: ReadonlyMap<string, { input: RealtimeInput; at: number }>,
  _now: number,
  dt: number,
): MultiplayerGameState {
  const next = structuredClone(state);
  for (const player of next.players) {
    const entry = inputs.get(player.playerId);
    if (!player.connected || !entry) continue;
    moveToward(player, entry.input, ARENA_UNITS_PER_SECOND, dt);
  }
  // 座位顺序不能决定平局：此勾选动作后，每个进球的选手都会获胜。
  const arrived = next.players.filter((player) => player.connected && Math.hypot(player.x - 50, player.y - 50) < 4);
  if (arrived.length) finishMatch(next, arrived.map((player) => player.playerId));
  return next;
}

/** 每个座位都从中心球门开始相同距离，包括一个落地的后进球。 */
export function spawnArenaPlayers(state: MultiplayerGameState, only?: string): MultiplayerGameState {
  const next = structuredClone(state);
  next.players.forEach((player, index) => {
    if (only !== undefined && player.playerId !== only) return;
    player.x = 50 + ARENA_SPAWN_RADIUS * Math.cos(index * GOLDEN_ANGLE);
    player.y = 50 + ARENA_SPAWN_RADIUS * Math.sin(index * GOLDEN_ANGLE);
  });
  return next;
}

/** 实时竞速到中心；到达它就结束了回合。 */
export function createArenaAdapter(): GameAdapter {
  return {
    ...createRoomAdapter("realtime"),
    matchBoard: MATCH_WINS,
    step: stepArena,
    validateInput: validateDirection,
    onPlayerJoin: (state, playerId) => spawnArenaPlayers(state, playerId),
    onRoundStart: (state) => spawnArenaPlayers(state),
  };
}
