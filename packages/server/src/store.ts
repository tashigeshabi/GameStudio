import { DatabaseSync } from "node:sqlite";
import type {
  MultiplayerManifestConfig,
  MultiplayerSnapshot,
  TurnCommand,
  TurnCommandResult,
} from "@ohmygame/game-sdk/protocol";

export interface StoredMember {
  playerId: string;
  userId: string;
  banned?: boolean;
}
export interface StoredRoom {
  config: MultiplayerManifestConfig;
  snapshot: MultiplayerSnapshot;
  members: StoredMember[];
  inviteCodeHash: string;
  creationKeyHash: string;
  updatedAt: number;
  /** 每个座位可能看到的游戏，从主机玩家的规则；""代表一个观众。 */
  views?: Record<string, Record<string, unknown>>;
}

/** 抓图和命令结果一起进行；重试幸存进程重新启动。 */
export class RoomStore {
  private readonly db: DatabaseSync;
  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS commands (room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE, player_id TEXT NOT NULL, command_id TEXT NOT NULL, command TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY (room_id, player_id, command_id));
      CREATE TABLE IF NOT EXISTS deployments (room_type TEXT PRIMARY KEY, game_id TEXT NOT NULL, config TEXT NOT NULL);`);
  }
  save(
    room: StoredRoom,
    command?: {
      playerId: string;
      value: TurnCommand;
      result: TurnCommandResult;
    },
  ): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "INSERT INTO rooms VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
        )
        .run(room.snapshot.roomId, JSON.stringify(room));
      if (command)
        this.db
          .prepare("INSERT INTO commands VALUES (?, ?, ?, ?, ?)")
          .run(
            room.snapshot.roomId,
            command.playerId,
            command.value.commandId,
            JSON.stringify(command.value),
            JSON.stringify(command.result),
          );
      this.db.exec("COMMIT");
    } catch (cause) {
      this.db.exec("ROLLBACK");
      throw cause;
    }
  }
  result(
    roomId: string,
    playerId: string,
    commandId: string,
  ): TurnCommandResult | undefined {
    const row = this.db
      .prepare(
        "SELECT result FROM commands WHERE room_id=? AND player_id=? AND command_id=?",
      )
      .get(roomId, playerId, commandId);
    return row
      ? (JSON.parse(String(row.result)) as TurnCommandResult)
      : undefined;
  }
  rooms(): StoredRoom[] {
    return this.db
      .prepare("SELECT data FROM rooms")
      .all()
      .map((row) => JSON.parse(String(row.data)) as StoredRoom);
  }
  prune(before: number): void {
    for (const room of this.rooms())
      if (room.updatedAt < before)
        this.db
          .prepare("DELETE FROM rooms WHERE id=?")
          .run(room.snapshot.roomId);
  }
  /** 注册的出版商和房间一样都比起新版。 */
  saveDeployment(roomType: string, config: MultiplayerManifestConfig): void {
    this.db.prepare("INSERT INTO deployments VALUES (?, ?, ?) ON CONFLICT(room_type) DO NOTHING").run(roomType, config.gameId, JSON.stringify(config));
  }
  deployments(): MultiplayerManifestConfig[] {
    return this.db.prepare("SELECT config FROM deployments").all().map((row) => JSON.parse(String(row.config)) as MultiplayerManifestConfig);
  }
  deploymentCount(gameId: string): number {
    return Number(this.db.prepare("SELECT count(*) AS n FROM deployments WHERE game_id = ?").get(gameId)?.n ?? 0);
  }
  close(): void {
    this.db.close();
    // Bun 的节点：sqlite 保存一个已关闭的数据库文件打开，直到其准备的语句被收集， Windows 不能删除打开的文件。节点立即关闭它们。
    (globalThis as { Bun?: { gc(sync: boolean): void } }).Bun?.gc(true);
  }
}
