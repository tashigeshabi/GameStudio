import {
  CLOUD_NAME_PATTERN,
  GUEST_TOKEN_REFUSED,
  LEADERBOARD_PAGE_MAX,
  SAVE_MAX_BYTES,
  type CloudConfig,
  type LeaderboardEntry,
  type LeaderboardOrder,
  type PlayerScore,
  type SaveRecord,
  type SaveSummary,
  type ScoreResult,
} from "./cloud-protocol.js";
import { isOhMyGameError, OhMyGameError } from "./errors.js";
import { GuestIdentity, serviceRequest, type IdentityProvider } from "./identity.js";
import { isRecord } from "./multiplayer-protocol.js";

/**
 * 保存跟随玩家的功能。当游戏有一个（manifest.json 中的“ 云”） 时，每个游戏先在浏览器中写登陆，再在游戏服务上写：当服务可以再次到达时，发送了离线保存。没有服务，或者在本地的构建中，则保存在浏览器中。
 */
export interface GameStorage {
  /** 是否保存到游戏服务； false 当它们停留在这个浏览器中时。 */
  readonly cloud: boolean;
  /**
   * 键下保存，或 undefined。当服务可以到达时读取其副本，否则就读取此浏览器的副本。保存此浏览器尚未发送到服务之上。
   */
  get<T = unknown>(key: string): Promise<T | undefined>;
  /**
   * 将值，最多为 SAVE_MAX_BYTES 的 plain JSON 保存在键下。一旦它保存在本浏览器中，并且当它能够到达时，就会在服务上解析；离线后发送。当玩家保存过多的保存或太大时，拒绝使用 quota_exceeded。
   */
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  /** 玩家所持的钥匙。 */
  keys(): Promise<string[]>;
  /** 在服务无法到达时发送保存。 SDK 也可以在浏览器返回在线时这样做。 */
  sync(): Promise<void>;
}

/**
 * 游戏服务中的领队板。只有报名的玩家公开出现；客人的分数会为他们保留，我告诉他们会放在哪里。
 */
export interface GameLeaderboard {
  /** 游戏是否拥有游戏服务；没有使用 not_configured 的每个呼叫拒绝一个。 */
  readonly available: boolean;
  /**
   * 提交分数，并用玩家在棋盘上的最好成绩解决。
   * 董事会保持其第一分的顺序："desc"(默认)排名较高，"asc"排名较低，如是一段时间。
   * 后期的分数可能留下顺序；命名另一个顺序与冲突相悖。
   * 以 rate_limited 拒绝，在一分钟内得分10分后。
   */
  submit(board: string, score: number, options?: { order?: LeaderboardOrder }): Promise<ScoreResult>;
  /** 公开条目，最好先：默认为10个，最多为 LEADERBOARD_PAGE_MAX。 */
  top(board: string, options?: { limit?: number; offset?: number }): Promise<LeaderboardEntry[]>;
  /** 玩家的最好成绩和级别，或在其首发分数前的 undefined。 */
  me(board: string): Promise<PlayerScore | undefined>;
}

/** 一个保存，因为它是浏览器保存的。脏：尚未在服务上。已删除的保存会保留为删除，直到服务听到。 */
interface LocalSave {
  value?: unknown;
  deleted?: true;
  dirty?: true;
}

/** @internal 云模块如何学习玩家是谁。 */
export interface CloudPlayer {
  /** 保存此浏览器的是谁为当前玩家保存的；没有网络就已知。 */
  owner(): string;
  /** 供奉的标志。 */
  token(): Promise<string>;
  /** 以嘉宾身份在此浏览器中制作的保存的拥有者。 */
  readonly guestOwner: string;
}

/**
 * @internal 云请求的玩家：签名的账户，否则就是服务中的客人。 OhMyGame 登录后的第一个请求是作为客人玩的浏览器中给客人的储蓄和分数；客人一无所有就被遗忘了。
 */
export function cloudPlayer(
  config: CloudConfig,
  identity: IdentityProvider | undefined,
  account: { readonly player?: { id: string } },
  storage: Storage | undefined,
): CloudPlayer {
  const guest = new GuestIdentity({ serverUrl: config.serverUrl, storage });
  const custom = identity !== undefined && identity !== account;
  let merging: Promise<void> | undefined;
  // 一次问一页：一个无法合并的服务，如旧的，不再问，离开客人的，也不再保存已经有或没有空间的账户。
  let unmergeable = false;
  const merge = async (token: string, guestToken: string) => {
    let response: Response;
    try {
      response = await serviceRequest(config.serverUrl, `/v1/games/${encodeURIComponent(config.gameId)}/merge-guest`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ guestToken }),
      }, [401]);
    } catch (cause) {
      // 无法到达，下一个请求再次尝试；被拒绝，账户在没有客人数据的情况下继续运行。
      if (!unreachable(cause)) unmergeable = true;
      return;
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      // 客人年事已高，不能带任何物品。一个被拒绝的记帐符，不是客人的错，他们将逗留在不远的处所。
      if (isRecord(body) && body.code === GUEST_TOKEN_REFUSED) guest.forget();
      else unmergeable = true;
      return;
    }
    const kept = isRecord(body) && Array.isArray(body.kept) ? body.kept.filter((key): key is string => typeof key === "string") : undefined;
    if (!kept) {
      unmergeable = true;
      return;
    }
    forgetCopies(storage, savePrefix(config.gameId, "guest"), new Set(kept));
    // 省得帐上已经或没有地方，留与客人；签出再到他们，所以客人只待一无所有，就被遗忘了。
    if (kept.length) unmergeable = true;
    else guest.forget();
  };
  return {
    guestOwner: "guest",
    owner: () => (account.player ? `account:${account.player.id}` : custom ? "player" : "guest"),
    async token() {
      const token = await identity?.getToken();
      if (token === undefined) return guest.getToken();
      const guestToken = !custom && !unmergeable ? guest.saved() : undefined;
      if (guestToken) {
        merging ??= merge(token, guestToken).finally(() => {
          merging = undefined;
        });
        await merging;
      }
      return token;
    },
  };
}

/** 浏览器保存一个所有者保存的游戏的保存位置。 */
function savePrefix(gameKey: string, owner: string): string {
  return `ohmygame:save:${gameKey}:${owner}:`;
}
/**
 * 将浏览器中从客人移动到账户的保存副本丢弃。保存保存的客人，保存尚未发送的，请留下：读取账户中缺少的保存副本仍会带过来。
 */
function forgetCopies(storage: Storage | undefined, prefix: string, kept: ReadonlySet<string>): void {
  try {
    const names: string[] = [];
    for (let index = 0; index < (storage?.length ?? 0); index++) {
      const name = storage!.key(index);
      if (name?.startsWith(prefix) && !kept.has(name.slice(prefix.length))) names.push(name);
    }
    for (const name of names) {
      const save: unknown = JSON.parse(storage!.getItem(name) ?? "null");
      if (!isRecord(save) || !save.dirty) storage!.removeItem(name);
    }
  } catch {
    /* 留守的复印件只有在账户缺少保存时才被读取。 */
  }
}

function checkName(value: string, what: string): string {
  if (typeof value !== "string" || !CLOUD_NAME_PATTERN.test(value))
    throw new OhMyGameError("invalid_option", `A ${what} is 1 to 64 letters, digits, dots, dashes or underscores.`);
  return value;
}
/** 服务无法达到：继续使用这个浏览器工作。 */
function unreachable(cause: unknown): boolean {
  return isOhMyGameError(cause, "offline") || isOhMyGameError(cause, "timeout");
}

/** @internal */
export class CloudStorage implements GameStorage {
  readonly cloud: boolean;
  private syncing?: Promise<void>;

  constructor(
    private readonly config: CloudConfig | undefined,
    private readonly player: CloudPlayer | undefined,
    private readonly storage: Storage | undefined,
    private readonly gameKey: string,
  ) {
    this.cloud = !!config && !!player;
    if (this.cloud && typeof window !== "undefined") window.addEventListener("online", () => void this.sync().catch(() => {}));
  }

  async get<T = unknown>(key: string): Promise<T | undefined> {
    checkName(key, "save key");
    if (!this.cloud) return this.local("local", key)?.value as T | undefined;
    const owner = this.player!.owner();
    const mine = this.local(owner, key);
    if (mine?.dirty) {
      await this.send(owner, key, mine).catch((cause: unknown) => {
        if (!unreachable(cause)) throw cause;
      });
      return mine.value as T | undefined;
    }
    let remote: SaveRecord | undefined;
    try {
      const response = await this.request(`/saves/${key}`, {}, [404]);
      remote = response.status === 404 ? undefined : ((await response.json()) as SaveRecord);
    } catch (cause) {
      if (unreachable(cause)) return mine?.value as T | undefined;
      throw cause;
    }
    if (remote) {
      this.keep(owner, key, { value: remote.value });
      return remote.value as T;
    }
    // 签到的玩家会带回他们作为客人的存款当账户里没有客户。
    if (owner !== this.player!.guestOwner) {
      const guest = this.local(this.player!.guestOwner, key);
      if (guest && !guest.deleted) {
        await this.set(key, guest.value);
        this.forget(this.player!.guestOwner, key);
        return guest.value as T;
      }
    }
    this.forget(owner, key);
    return undefined;
  }

  async set(key: string, value: unknown): Promise<void> {
    checkName(key, "save key");
    let json: string | undefined;
    try {
      json = JSON.stringify(value);
    } catch {
      json = undefined;
    }
    if (json === undefined) throw new OhMyGameError("invalid_option", "A save must be JSON data.");
    if (new TextEncoder().encode(json).length > SAVE_MAX_BYTES)
      throw new OhMyGameError("quota_exceeded", `A save holds at most ${SAVE_MAX_BYTES / 1024} KB of JSON.`);
    const copy = JSON.parse(json) as unknown;
    if (!this.cloud) return this.keep("local", key, { value: copy });
    await this.write(key, { value: copy, dirty: true });
  }

  async remove(key: string): Promise<void> {
    checkName(key, "save key");
    if (!this.cloud) return this.forget("local", key);
    await this.write(key, { deleted: true, dirty: true });
  }

  async keys(): Promise<string[]> {
    if (!this.cloud) return this.localKeys("local");
    const owner = this.player!.owner();
    try {
      await this.sync();
      const response = await this.request("/saves");
      const remote = ((await response.json()) as SaveSummary[]).map((save) => save.key);
      return [...new Set([...remote, ...this.localKeys(owner)])].sort();
    } catch (cause) {
      if (!unreachable(cause)) throw cause;
      return this.localKeys(owner);
    }
  }

  sync(): Promise<void> {
    if (!this.cloud) return Promise.resolve();
    this.syncing ??= (async () => {
      try {
        const owner = this.player!.owner();
        for (const key of this.dirtyKeys(owner)) await this.send(owner, key, this.local(owner, key)!);
      } finally {
        this.syncing = undefined;
      }
    })();
    return this.syncing;
  }

  /** 将更改保留在这里，然后告诉服务；无法到达，它等待同步。 */
  private async write(key: string, save: LocalSave): Promise<void> {
    const owner = this.player!.owner();
    this.keep(owner, key, save);
    try {
      await this.send(owner, key, save);
    } catch (cause) {
      if (!unreachable(cause)) {
        // 服务拒绝了，保留了自己的副本，接下来的阅读带回了；游戏听到了原因。
        this.forget(owner, key);
        throw cause;
      }
    }
  }
  private async send(owner: string, key: string, save: LocalSave): Promise<void> {
    if (save.deleted) {
      await this.request(`/saves/${key}`, { method: "DELETE" });
      this.forget(owner, key);
    } else {
      await this.request(`/saves/${key}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: save.value }),
      });
      // 一份新来的书写却不放过脏话。
      if (JSON.stringify(this.local(owner, key)) === JSON.stringify(save)) this.keep(owner, key, { value: save.value });
    }
  }
  private async request(path: string, init: RequestInit = {}, accept: number[] = []): Promise<Response> {
    const token = await this.player!.token();
    return serviceRequest(
      this.config!.serverUrl,
      `/v1/games/${encodeURIComponent(this.config!.gameId)}${path}`,
      { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } },
      accept,
    );
  }

  private prefix(owner: string): string {
    return savePrefix(this.gameKey, owner);
  }
  private local(owner: string, key: string): LocalSave | undefined {
    try {
      const value: unknown = JSON.parse(this.storage?.getItem(this.prefix(owner) + key) ?? "null");
      return isRecord(value) ? (value as LocalSave) : undefined;
    } catch {
      return undefined;
    }
  }
  private keep(owner: string, key: string, save: LocalSave): void {
    try {
      this.storage?.setItem(this.prefix(owner) + key, JSON.stringify(save));
    } catch {
      /* 完整或残废的存储器只留下服务副本。 */
    }
  }
  private forget(owner: string, key: string): void {
    try {
      this.storage?.removeItem(this.prefix(owner) + key);
    } catch {
      /* 没有什么可以删除的。 */
    }
  }
  private entries(owner: string): [string, LocalSave][] {
    const prefix = this.prefix(owner);
    const found: [string, LocalSave][] = [];
    for (let index = 0; index < (this.storage?.length ?? 0); index++) {
      const name = this.storage!.key(index);
      if (!name?.startsWith(prefix)) continue;
      const save = this.local(owner, name.slice(prefix.length));
      if (save) found.push([name.slice(prefix.length), save]);
    }
    return found;
  }
  private localKeys(owner: string): string[] {
    return this.entries(owner).filter(([, save]) => !save.deleted).map(([key]) => key).sort();
  }
  private dirtyKeys(owner: string): string[] {
    return this.entries(owner).filter(([, save]) => save.dirty).map(([key]) => key);
  }
}

/** @internal */
export class CloudLeaderboard implements GameLeaderboard {
  readonly available: boolean;

  constructor(
    private readonly config: CloudConfig | undefined,
    private readonly player: CloudPlayer | undefined,
  ) {
    this.available = !!config && !!player;
  }

  async submit(board: string, score: number, options: { order?: LeaderboardOrder } = {}): Promise<ScoreResult> {
    checkName(board, "leaderboard name");
    if (typeof score !== "number" || !Number.isFinite(score)) throw new OhMyGameError("invalid_option", "A score is a finite number.");
    if (options.order !== undefined && options.order !== "desc" && options.order !== "asc")
      throw new OhMyGameError("invalid_option", 'order is "desc" or "asc".');
    const response = await this.request(`/leaderboards/${board}/scores`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ score, ...(options.order ? { order: options.order } : {}) }),
    });
    return (await response.json()) as ScoreResult;
  }

  async top(board: string, options: { limit?: number; offset?: number } = {}): Promise<LeaderboardEntry[]> {
    checkName(board, "leaderboard name");
    const limit = options.limit ?? 10;
    const offset = options.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > LEADERBOARD_PAGE_MAX || !Number.isInteger(offset) || offset < 0)
      throw new OhMyGameError("invalid_option", `limit is 1 to ${LEADERBOARD_PAGE_MAX}, and offset a whole number.`);
    const response = await this.request(`/leaderboards/${board}?limit=${limit}&offset=${offset}`);
    return (await response.json()) as LeaderboardEntry[];
  }

  async me(board: string): Promise<PlayerScore | undefined> {
    checkName(board, "leaderboard name");
    const response = await this.request(`/leaderboards/${board}/me`, {}, [404]);
    return response.status === 404 ? undefined : ((await response.json()) as PlayerScore);
  }

  private async request(path: string, init: RequestInit = {}, accept: number[] = []): Promise<Response> {
    if (!this.available)
      throw new OhMyGameError("not_configured", "This game has no game service for leaderboards. Publish it to OhMyGame, or add \"cloud\" to manifest.json.");
    const token = await this.player!.token();
    return serviceRequest(
      this.config!.serverUrl,
      `/v1/games/${encodeURIComponent(this.config!.gameId)}${path}`,
      { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } },
      accept,
    );
  }
}
