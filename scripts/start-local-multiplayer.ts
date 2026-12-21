import { createBuiltInAdapters } from "@ohmygame/games";
import { startDevServer } from "@ohmygame/server";

const workspace = process.argv[2];
if (!workspace)
  throw new Error("Usage: bun run multiplayer:local <game-workspace>");
// OhMyGame 的游戏既可以玩内置规则，也可以玩自己的游戏。
const server = await startDevServer({ workspace, adapters: createBuiltInAdapters() });
process.once("SIGINT", () => void server.stop());
process.once("SIGTERM", () => void server.stop());
