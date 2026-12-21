import { MATCH_BOARD_PREFIX, type LeaderboardEntry, type LeaderboardOrder, type PlayerScore, type SaveRecord, type SaveSummary } from "@ohmygame/game-sdk/cloud-protocol";

/**
 * 游戏服务保存云存储和领导板的地方，玩家 IDs 是服务自己的，"账号：<id>或"客人：<id>"。 MemoryGameDataStore 服务于本地开发， PostgresGameDataStore 服务于主机服务；自办服务可能提供自己的服务。
 */
export interface ServerStore {
  getSave(gameId: string, playerId: string, key: string): Promise<SaveRecord | undefined>;
  listSaves(gameId: string, playerId: string): Promise<SaveSummary[]>;
  /**
   * 写入保存.值是它的 JSON。当玩家已经保留了 maxKeys 其他键时，丢掉 QuotaError，当 ifVersion 不是当前版本时，丢掉 ConflictError。
   */
  putSave(
    gameId: string,
    playerId: string,
    key: string,
    value: string,
    options: { maxKeys: number; ifVersion?: number; now: number },
  ): Promise<SaveRecord>;
  deleteSave(gameId: string, playerId: string, key: string): Promise<boolean>;
  /**
   * 将玩家的最佳分数保留在棋盘上。棋盘在命名无时按其第一个分数“desc”的顺序进行；后一个分数则命名另一个顺序，投出 ConflictError。
   */
  submitScore(
    gameId: string,
    board: string,
    score: { playerId: string; name: string; value: number; public: boolean; order?: LeaderboardOrder; now: number },
  ): Promise<{ improved: boolean }>;
  /**
   * 在计算得分的棋盘上将三角洲加到玩家的分数中，比如胜负，服务为它所信任的规则而保留，棋盘将更高的分数排在首位。
   */
  addScore(
    gameId: string,
    board: string,
    score: { playerId: string; name: string; delta: number; public: boolean; now: number },
  ): Promise<void>;
  /** 排名中公开的参赛者为+1，最好先；领带则会比分提前。 */
  topScores(gameId: string, board: string, limit: number, offset: number): Promise<LeaderboardEntry[]>;
  /** 玩家最优秀，排名在公开条目中。 */
  playerScore(gameId: string, board: string, playerId: string): Promise<PlayerScore | undefined>;
  /** 记录玩家使用游戏，用于打压。 */
  touch(gameId: string, playerId: string, now: number): Promise<void>;
  /**
   * 将嘉宾的储蓄和得分分分一局交给一个账户，当嘉宾签入。
   * 存账已经保留了账户的，并保存过去 maxKeys 的留守者，仍可看；在一张板上，账户保存的分数更好，或者在匹配结果的板上的总和，现在以它的名义公开。
   * 惟动之物留客。
   */
  mergeGuest(
    gameId: string,
    guestId: string,
    account: { playerId: string; name: string },
    options: { maxKeys: number; now: number },
  ): Promise<GuestMerge>;
  /** 在每个游戏中移除玩家的每个保存和分数。 */
  deletePlayer(playerId: string): Promise<void>;
  /** 删除自此以后没有使用过游戏的来宾和账户数据。 */
  prune(before: { guest: number; account: number }): Promise<void>;
  close(): Promise<void>;
}

/**
 * mergeGuest 给出的账户：保存它接管了它并从它那里取一个分数的板，和留在客人身边的保存键，排序。
 */
export interface GuestMerge {
  saves: number;
  scores: number;
  kept: string[];
}

export class QuotaError extends Error {}
export class ConflictError extends Error {}

const ORDERS: Record<LeaderboardOrder, string> = { desc: "higher scores first", asc: "lower scores first" };
export function orderConflict(order: LeaderboardOrder): ConflictError {
  return new ConflictError(`This leaderboard ranks ${ORDERS[order]}.`);
}

interface MemoryScore {
  playerId: string;
  name: string;
  score: number;
  at: number;
  public: boolean;
}

/** 坚持进取：为地方发展和试验。 */
export class MemoryGameDataStore implements ServerStore {
  private readonly saves = new Map<string, Map<string, SaveRecord & { bytes: number }>>();
  private readonly boards = new Map<string, { order: LeaderboardOrder; scores: Map<string, MemoryScore> }>();
  private readonly seen = new Map<string, number>();

  async getSave(gameId: string, playerId: string, key: string) {
    const record = this.saves.get(slot(gameId, playerId))?.get(key);
    if (!record) return undefined;
    const { bytes: _bytes, ...save } = record;
    return structuredClone(save);
  }
  async listSaves(gameId: string, playerId: string) {
    return [...(this.saves.get(slot(gameId, playerId))?.values() ?? [])]
      .map(({ key, version, updatedAt, bytes }) => ({ key, version, updatedAt, bytes }))
      .sort((left, right) => left.key.localeCompare(right.key));
  }
  async putSave(gameId: string, playerId: string, key: string, value: string, options: { maxKeys: number; ifVersion?: number; now: number }) {
    const saves = this.saves.get(slot(gameId, playerId)) ?? new Map<string, SaveRecord & { bytes: number }>();
    const current = saves.get(key);
    if (options.ifVersion !== undefined && options.ifVersion !== (current?.version ?? 0))
      throw new ConflictError("The save changed since it was read.");
    if (!current && saves.size >= options.maxKeys) throw new QuotaError(`A player keeps at most ${options.maxKeys} saves in a game.`);
    const record = { key, value: JSON.parse(value) as unknown, version: (current?.version ?? 0) + 1, updatedAt: options.now, bytes: Buffer.byteLength(value) };
    saves.set(key, record);
    this.saves.set(slot(gameId, playerId), saves);
    const { bytes: _bytes, ...save } = record;
    return structuredClone(save);
  }
  async deleteSave(gameId: string, playerId: string, key: string) {
    return this.saves.get(slot(gameId, playerId))?.delete(key) ?? false;
  }
  async submitScore(gameId: string, board: string, score: { playerId: string; name: string; value: number; public: boolean; order?: LeaderboardOrder; now: number }) {
    const entry = this.boards.get(slot(gameId, board)) ?? { order: score.order ?? "desc", scores: new Map<string, MemoryScore>() };
    if (score.order && entry.order !== score.order) throw orderConflict(entry.order);
    this.boards.set(slot(gameId, board), entry);
    const previous = entry.scores.get(score.playerId);
    const improved = !previous || better(entry.order, score.value, previous.score);
    entry.scores.set(score.playerId, {
      playerId: score.playerId,
      name: score.name,
      public: score.public,
      score: improved ? score.value : previous!.score,
      at: improved ? score.now : previous!.at,
    });
    return { improved };
  }
  async addScore(gameId: string, board: string, score: { playerId: string; name: string; delta: number; public: boolean; now: number }) {
    const entry = this.boards.get(slot(gameId, board)) ?? { order: "desc" as const, scores: new Map<string, MemoryScore>() };
    if (entry.order !== "desc") throw orderConflict(entry.order);
    this.boards.set(slot(gameId, board), entry);
    const previous = entry.scores.get(score.playerId);
    entry.scores.set(score.playerId, {
      playerId: score.playerId,
      name: score.name,
      public: score.public,
      score: (previous?.score ?? 0) + score.delta,
      at: score.now,
    });
  }
  async topScores(gameId: string, board: string, limit: number, offset: number) {
    const entry = this.boards.get(slot(gameId, board));
    if (!entry) return [];
    return [...entry.scores.values()]
      .filter((score) => score.public)
      .sort((left, right) => compare(entry.order, left, right))
      .slice(offset, offset + limit)
      .map((score, index) => ({ rank: offset + index + 1, playerId: publicPlayerId(score.playerId), name: score.name, score: score.score, at: score.at }));
  }
  async playerScore(gameId: string, board: string, playerId: string) {
    const entry = this.boards.get(slot(gameId, board));
    const own = entry?.scores.get(playerId);
    if (!entry || !own) return undefined;
    const ahead = [...entry.scores.values()].filter((score) => score.public && score.playerId !== playerId && compare(entry.order, score, own) < 0);
    return { score: own.score, at: own.at, rank: ahead.length + 1, public: own.public };
  }
  async touch(gameId: string, playerId: string, now: number) {
    this.seen.set(slot(gameId, playerId), now);
  }
  async mergeGuest(gameId: string, guestId: string, account: { playerId: string; name: string }, options: { maxKeys: number; now: number }) {
    const merged: GuestMerge = { saves: 0, scores: 0, kept: [] };
    const from = this.saves.get(slot(gameId, guestId));
    if (from) {
      const to = this.saves.get(slot(gameId, account.playerId)) ?? new Map<string, SaveRecord & { bytes: number }>();
      for (const [key, save] of [...from].sort(([left], [right]) => compareKeys(left, right))) {
        if (to.has(key) || to.size >= options.maxKeys) {
          merged.kept.push(key);
          continue;
        }
        to.set(key, { ...save, version: 1 });
        from.delete(key);
        merged.saves++;
      }
      if (to.size) this.saves.set(slot(gameId, account.playerId), to);
      if (!from.size) this.saves.delete(slot(gameId, guestId));
    }
    for (const [boardKey, { order, scores }] of this.boards) {
      if (!boardKey.startsWith(`${gameId}\u0000`)) continue;
      const guest = scores.get(guestId);
      if (!guest) continue;
      const own = scores.get(account.playerId);
      const kept =
        !own ? guest
        : boardKey.slice(gameId.length + 1).startsWith(MATCH_BOARD_PREFIX) ? { score: own.score + guest.score, at: Math.max(own.at, guest.at) }
        : better(order, guest.score, own.score) ? guest
        : own;
      scores.set(account.playerId, { playerId: account.playerId, name: account.name, public: true, score: kept.score, at: kept.at });
      scores.delete(guestId);
      merged.scores++;
    }
    // 保持保存的客人在最后一次演奏时仍然被挤压。
    if (!merged.kept.length) this.seen.delete(slot(gameId, guestId));
    return merged;
  }
  async deletePlayer(playerId: string) {
    for (const [key] of this.saves) if (key.endsWith(`\u0000${playerId}`)) this.saves.delete(key);
    for (const { scores } of this.boards.values()) scores.delete(playerId);
    for (const [key] of this.seen) if (key.endsWith(`\u0000${playerId}`)) this.seen.delete(key);
  }
  async prune(before: { guest: number; account: number }) {
    for (const [key, at] of this.seen) {
      const [gameId, playerId] = key.split("\u0000") as [string, string];
      if (at >= (playerId.startsWith("guest:") ? before.guest : before.account)) continue;
      this.seen.delete(key);
      this.saves.delete(key);
      for (const [boardKey, { scores }] of this.boards) if (boardKey.startsWith(`${gameId}\u0000`)) scores.delete(playerId);
    }
  }
  async close() {}

  /** 万物保存于游戏，为当地观众：板子最好先，谁有省。 */
  describe(gameId: string): {
    boards: { board: string; order: LeaderboardOrder; entries: { playerId: string; name: string; score: number; public: boolean }[] }[];
    saves: { playerId: string; keys: string[] }[];
  } {
    const prefix = `${gameId}\u0000`;
    const boards = [...this.boards]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, { order, scores }]) => ({
        board: key.slice(prefix.length),
        order,
        entries: [...scores.values()]
          .sort((left, right) => compare(order, left, right))
          .map(({ playerId, name, score, public: shown }) => ({ playerId: publicPlayerId(playerId), name, score, public: shown })),
      }));
    const saves = [...this.saves]
      .filter(([key, kept]) => key.startsWith(prefix) && kept.size)
      .map(([key, kept]) => ({ playerId: publicPlayerId(key.slice(prefix.length)), keys: [...kept.keys()].sort() }));
    return { boards, saves };
  }
}

/** 以代码单元顺序保存键，因为Postgres将其与 COLLATE "C"排序，所以两个存储器都会移动相同的键。 */
function compareKeys(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
function slot(gameId: string, name: string): string {
  return `${gameId}\u0000${name}`;
}
export function better(order: LeaderboardOrder, score: number, than: number): boolean {
  return order === "desc" ? score > than : score < than;
}
function compare(order: LeaderboardOrder, left: { score: number; at: number }, right: { score: number; at: number }): number {
  if (left.score !== right.score) return better(order, left.score, right.score) ? -1 : 1;
  return left.at - right.at;
}
/** 游戏通过他们的 OhMyGame 账户 ID 看到玩家。 */
export function publicPlayerId(playerId: string): string {
  return playerId.startsWith("account:") ? playerId.slice("account:".length) : playerId;
}
