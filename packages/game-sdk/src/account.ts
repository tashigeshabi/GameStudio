// 使用他们的 OhMyGame 账户签名玩家。账户服务只为本游戏发行了短寿命的代号，通过 OAuth 的授权代码流与 PKCE；游戏从未看到玩家的 OhMyGame 会话。 docs/game-sign-in.md 描述了服务侧面。
import {
  isOhMyGamePlayer,
  type GameAccountConfig,
  type OhMyGamePlayer,
} from "./account-protocol.js";
import { OhMyGameError } from "./errors.js";
import type { IdentityProvider } from "./identity.js";
import { isRecord } from "./multiplayer-protocol.js";

/** 本游戏中玩家的 OhMyGame 账户： game.auth 来自init。 */
export interface GameAuth extends IdentityProvider {
  /** 玩家是否可以在： true 中签名，发布到 OhMyGame 的游戏中， false 在当地架构中。 */
  readonly available: boolean;
  /** 签入的玩家，或作为嘉宾玩时的 undefined。 */
  readonly player: OhMyGamePlayer | undefined;
  /**
   * 将玩家签入并与其解决。
   * 在已有玩家的 OhMyGame 页内，此功能不需要窗口。
   * 否则它会在弹出中打开 OhMyGame 的登录；弹出被封堵的地方，如在许多电话上，页面会去登录并返回，init()完成签名。
   * 将不支持的投放到本地建筑中，当玩家关闭窗口时取消。
   */
  signIn(): Promise<OhMyGamePlayer>;
  /** 游戏服务的一个当前游戏代号，在即将到期时续订； undefined 给客人。 */
  getToken(): Promise<string | undefined>;
  /**
   * 将玩家从游戏中签出在这个浏览器中，在每一个标签中，他们都会再次作为客人玩。嵌入的 OhMyGame 页面不再将游戏交给它的玩家，直到玩家再次签名。它不会把它们签出 OhMyGame。
   */
  signOut(): Promise<void>;
  /**
   * 玩家登录、退出、改名、会话过期或在其他标签页改变登录状态时，调用 listener 并传入当前玩家。返回可取消监听的函数。
   */
  onAuthChange(listener: (player: OhMyGamePlayer | undefined) => void): () => void;
}

interface MessageTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}
interface Popup extends MessageTarget {
  readonly closed: boolean;
}
interface SignInMessage {
  data: unknown;
  origin: string;
  source: unknown;
}

/** @internal 浏览器的特性是登录使用；测试通过站台。 */
export interface AccountEnvironment {
  fetch: typeof fetch;
  storage?: Storage;
  location: { href: string; origin: string; assign(url: string): void };
  /** 替换地址而不加载，以删除登录响应。 */
  replaceUrl(url: string): void;
  /** 在弹出时打开签名；当浏览器屏蔽时打开 null。 */
  openPopup(url: string): Popup | null;
  /** 当此页面是登录弹出时，打开此页面的页面。 */
  opener: MessageTarget | null;
  /** 嵌入页，当游戏在一个框架运行时。 */
  parent: MessageTarget | null;
  close(): void;
  listen(listener: (message: SignInMessage) => void): () => void;
  /** 调用此来源的另一标签的收听器在存储中更改； null 清除后。 */
  watchStorage?(listener: (key: string | null) => void): () => void;
  crypto: Crypto;
  now(): number;
  /**
   * 一次通过此浏览器的标签运行一个任务，如 navigator.locks 那样。没有它，更新将在此标签中运行。
   */
  exclusive?<T>(name: string, task: () => Promise<T>): Promise<T>;
}

/** @internal */
export function browserAccountEnvironment(): AccountEnvironment | undefined {
  if (typeof window === "undefined" || typeof window.crypto?.subtle === "undefined") return undefined;
  let storage: Storage | undefined;
  try {
    storage = window.localStorage;
  } catch {
    storage = undefined;
  }
  return {
    fetch: (...args) => fetch(...args),
    storage,
    location: window.location,
    replaceUrl: (url) => window.history.replaceState(window.history.state, "", url),
    openPopup: (url) => window.open(url, "ohmygame-sign-in", "popup,width=480,height=680"),
    opener: window.opener as MessageTarget | null,
    parent: window.parent !== window ? window.parent : null,
    close: () => window.close(),
    listen(listener) {
      const receive = (event: MessageEvent) => listener(event);
      window.addEventListener("message", receive);
      return () => window.removeEventListener("message", receive);
    },
    watchStorage(listener) {
      const changed = (event: StorageEvent) => listener(event.key);
      window.addEventListener("storage", changed);
      return () => window.removeEventListener("storage", changed);
    },
    crypto: window.crypto,
    now: () => Date.now(),
    ...(typeof navigator !== "undefined" && navigator.locks
      ? { exclusive: <T>(name: string, task: () => Promise<T>) => navigator.locks.request(name, task) as Promise<T> }
      : {}),
  };
}

interface Session {
  accessToken: string;
  /** 无法进行一个交接的 OhMyGame 页；当此页到期时再次被询问。 */
  refreshToken?: string;
  expiresAt: number;
  player: OhMyGamePlayer;
}
interface Pending {
  state: string;
  verifier: string;
  redirectUri: string;
  popup: boolean;
  createdAt: number;
}

const SIGN_IN_MESSAGE = "ohmygame:sign-in";
const HOST_REQUEST = "ohmygame:account-request";
const HOST_RESPONSE = "ohmygame:account";
/** 使用前将更新一个接近到期的标志。 */
const RENEW_BEFORE_MS = 30_000;
/** 签到后，需要多长时间才能忽略其答复。 */
const PENDING_MS = 10 * 60_000;
/** 游戏等待嵌入 OhMyGame 页面的回答时间有多长。 */
const HOST_WAIT_MS = 1500;

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 符号端点的答案，或者不是一个时的 undefined。 */
function readSession(value: unknown, now: number): Session | undefined {
  if (
    !isRecord(value) ||
    typeof value.access_token !== "string" ||
    !value.access_token ||
    typeof value.expires_in !== "number" ||
    !(value.expires_in > 0) ||
    (value.refresh_token !== undefined && typeof value.refresh_token !== "string") ||
    !isOhMyGamePlayer(value.player)
  )
    return undefined;
  return {
    accessToken: value.access_token,
    refreshToken: value.refresh_token as string | undefined,
    expiresAt: now + value.expires_in * 1000,
    player: { id: value.player.id, name: value.player.name },
  };
}

function isStoredSession(value: unknown): value is Session {
  return (
    isRecord(value) &&
    typeof value.accessToken === "string" &&
    (value.refreshToken === undefined || typeof value.refreshToken === "string") &&
    typeof value.expiresAt === "number" &&
    isOhMyGamePlayer(value.player)
  );
}

/** @internal game.auth：在已发布的游戏中登記的账号可以提供玩家。 */
export class OhMyGameAccount implements GameAuth {
  private session?: Session;
  private renewing?: Promise<Session | undefined>;
  private signingIn?: Promise<OhMyGamePlayer>;
  private hostAnswer?: Promise<Session | undefined>;
  private readonly key: string;
  private readonly hostOrigins: string[];
  private readonly listeners = new Set<(player: OhMyGamePlayer | undefined) => void>();
  /** 数出退出，所以在投放前开始更新或嵌入页面的答案。 */
  private epoch = 0;
  private locallySignedOut = false;

  constructor(
    private readonly config: GameAccountConfig | undefined,
    private readonly env: AccountEnvironment | undefined,
  ) {
    const issuer = config?.issuer.replace(/\/+$/, "");
    this.key = `ohmygame:account:${issuer ?? ""}`;
    this.hostOrigins = config ? config.hostOrigins ?? [new URL(config.issuer).origin] : [];
    this.session = this.load();
    // 一个浏览器是玩家：在另一个标签中一个登录、退出或续签在此适用。
    env?.watchStorage?.((key) => {
      if (key === null || key === this.key || key === `${this.key}:signed-out`) {
        if (this.signedOut() || !this.load() || this.load()?.player.id !== this.session?.player.id) {
          this.epoch++;
          this.hostAnswer = undefined;
        }
        this.reload();
      }
    });
  }

  get available(): boolean {
    return this.config !== undefined && this.env !== undefined;
  }
  get player(): OhMyGamePlayer | undefined {
    return this.session?.player;
  }

  /**
   * 完成离开此页面的签名，并请求为它的玩家嵌入 OhMyGame 页面。当此页面是签名的弹出返回结果时返回“ 弹出 ”；弹出后关闭，游戏不应在其中启动。
   */
  async start(): Promise<"popup" | undefined> {
    if (!this.available) return undefined;
    const handed = await this.finishRedirect();
    if (handed) return handed;
    if (!this.session && this.env!.parent && !this.signedOut()) this.hostAnswer = this.askHost();
    return undefined;
  }

  async getToken(): Promise<string | undefined> {
    if (!this.available) return undefined;
    if (!this.session && this.hostAnswer) await this.hostAnswer;
    const session = this.session;
    if (!session) return undefined;
    if (session.expiresAt - this.env!.now() > RENEW_BEFORE_MS) return session.accessToken;
    // 有两个标签，加上一个刷新符牌，看起来像一个被偷的符牌，并结束登录，所以标签一次更新一个；第二个则找到第一个会话。
    const epoch = this.epoch;
    const renew = () => this.renew(session, epoch);
    this.renewing ??= (this.env!.exclusive ? this.env!.exclusive(`${this.key}:renew`, renew) : renew()).finally(() => {
      this.renewing = undefined;
    });
    return (await this.renewing)?.accessToken;
  }

  signIn(): Promise<OhMyGamePlayer> {
    if (!this.available)
      return Promise.reject(
        new OhMyGameError(
          "unsupported",
          "OhMyGame sign-in is available once the game is published to OhMyGame. Local builds play as guests.",
        ),
      );
    this.signingIn ??= this.interactiveSignIn().finally(() => {
      this.signingIn = undefined;
    });
    return this.signingIn;
  }

  async signOut(): Promise<void> {
    if (!this.available) return;
    this.epoch++;
    this.hostAnswer = undefined;
    this.savePending(undefined);
    this.setSignedOut(true);
    this.save(undefined);
  }

  onAuthChange(listener: (player: OhMyGamePlayer | undefined) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private async interactiveSignIn(): Promise<OhMyGamePlayer> {
    const env = this.env!;
    this.setSignedOut(false);
    const epoch = this.epoch;
    if (env.parent) {
      const handed = await (this.hostAnswer ?? (this.hostAnswer = this.askHost()));
      this.checkSignIn(epoch);
      if (handed) return handed.player;
    }
    const verifier = base64url(env.crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64url(new Uint8Array(await env.crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    this.checkSignIn(epoch);
    const current = new URL(env.location.href);
    const pending: Pending = {
      state: base64url(env.crypto.getRandomValues(new Uint8Array(16))),
      verifier,
      redirectUri: `${current.origin}${current.pathname}`,
      popup: true,
      createdAt: env.now(),
    };
    const authorize = new URL(`${this.issuer}/v1/game-auth/authorize`);
    for (const [name, value] of Object.entries({
      response_type: "code",
      redirect_uri: pending.redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: pending.state,
    }))
      authorize.searchParams.set(name, value);
    this.savePending(pending);
    const popup = env.openPopup(authorize.href);
    if (!popup) {
      // 框中的一页无法在位签名：登录页拒绝被设定框，框会留在那里，玩家允许弹出并再次尝试。
      if (env.parent) {
        this.savePending(undefined);
        throw new OhMyGameError("cancelled", "The sign-in window was blocked. Allow pop-ups for this game and try again.");
      }
      // 页面中被屏蔽的弹出标记代替；init () 返回时完成。
      this.savePending({ ...pending, popup: false });
      env.location.assign(authorize.href);
      return new Promise<OhMyGamePlayer>(() => {});
    }
    const before = this.load()?.accessToken;
    const code = await new Promise<string | undefined>((resolve, reject) => {
      const timer = setInterval(() => {
        if (!popup.closed) return;
        finish();
        // 将弹出从此页面中剪掉的登录页面完成该页面并保存玩家。
        const saved = this.load();
        if (saved && saved.accessToken !== before) resolve(undefined);
        else reject(new OhMyGameError("cancelled", "Sign-in was closed before it finished."));
      }, 500);
      const stop = env.listen(({ data, origin, source }) => {
        // 只有本游戏自己的页面，通过这个调用打开，才能回答。
        if (origin !== env.location.origin || source !== popup || !isRecord(data) || data.type !== SIGN_IN_MESSAGE || data.state !== pending.state)
          return;
        finish();
        if (typeof data.code === "string" && data.code) resolve(data.code);
        else reject(new OhMyGameError("cancelled", "Sign-in did not complete."));
      });
      const finish = () => {
        clearInterval(timer);
        stop();
      };
    }).finally(() => this.savePending(undefined));
    this.checkSignIn(epoch);
    if (code === undefined) {
      this.reload();
      return this.session!.player;
    }
    return (await this.exchange(code, pending, epoch)).player;
  }

  /** 处理账户服务回到本页，当这个登录开始在这里。 */
  private async finishRedirect(): Promise<"popup" | undefined> {
    const env = this.env!;
    const url = new URL(env.location.href);
    const state = url.searchParams.get("state");
    const code = url.searchParams.get("code") ?? undefined;
    const pending = this.loadPending();
    // 框中的游戏，如其网页中，将其存储器与弹出器分开，因此弹出器没有找到自己的登录符，也没有找到一个废弃的，它将结果交给打开的游戏，游戏检查状态并持有验证符。
    if (state && pending?.state !== state && env.opener && (code || url.searchParams.has("error"))) {
      env.opener.postMessage({ type: SIGN_IN_MESSAGE, state, code }, env.location.origin);
      env.close();
      return "popup";
    }
    if (!state || !pending || pending.state !== state) return undefined;
    if (pending.popup) {
      if (env.opener) env.opener.postMessage({ type: SIGN_IN_MESSAGE, state, code }, env.location.origin);
      // 没有打开器，弹出符号本身；游戏发现玩家关闭时保存。
      else if (code) await this.exchange(code, pending).catch(() => undefined);
      env.close();
      return "popup";
    }
    for (const name of ["code", "state", "error", "error_description"]) url.searchParams.delete(name);
    env.replaceUrl(url.href);
    this.savePending(undefined);
    if (code) await this.exchange(code, pending).catch(() => undefined);
    return undefined;
  }

  private checkSignIn(epoch: number): void {
    if (epoch !== this.epoch || this.signedOut())
      throw new OhMyGameError("cancelled", "Sign-in was cancelled by signing out.");
  }

  private async exchange(code: string, pending: Pending, epoch = this.epoch): Promise<Session> {
    this.checkSignIn(epoch);
    const session = await this.token({
      grant_type: "authorization_code",
      code,
      code_verifier: pending.verifier,
      redirect_uri: pending.redirectUri,
    });
    this.checkSignIn(epoch);
    if (!session) throw new OhMyGameError("request_failed", "OhMyGame did not accept the sign-in. Try again.");
    this.save(session);
    return session;
  }

  private async renew(session: Session, epoch: number): Promise<Session | undefined> {
    // 排队的锁服务员在签出后不得花费一个符号。
    if (epoch !== this.epoch || this.signedOut()) return undefined;
    // 此游戏的另一标签可能已经更新；它旋转的符号取代了我们的符牌。
    const stored = this.load();
    if (stored && stored.expiresAt - this.env!.now() > RENEW_BEFORE_MS) {
      this.reload();
      return stored;
    }
    // 另一个旋转的符号是活的；我们的是用光的。
    const latest = stored ?? session;
    if (!latest.refreshToken) {
      this.save(undefined);
      return (this.hostAnswer = this.askHost());
    }
    const renewed = await this.token({ grant_type: "refresh_token", refresh_token: latest.refreshToken });
    // 续约在途中的签出就赢了。
    if (epoch !== this.epoch || this.signedOut()) return undefined;
    this.save(renewed);
    return renewed;
  }

  /** 符號终点的会话； undefined 当它拒绝给予时，所以玩家被签出。 */
  private async token(body: Record<string, string>): Promise<Session | undefined> {
    let response: Response;
    try {
      response = await this.env!.fetch(`${this.issuer}/v1/game-auth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (cause) {
      throw new OhMyGameError("request_failed", "OhMyGame sign-in could not be reached.", { cause });
    }
    if (response.status === 400 || response.status === 401) return undefined;
    if (!response.ok) throw new OhMyGameError("request_failed", `OhMyGame sign-in failed (${response.status}).`);
    const session = readSession(await response.json().catch(() => undefined), this.env!.now());
    if (!session) throw new OhMyGameError("invalid_response", "OhMyGame sign-in answered with an invalid session.");
    return session;
  }

  /** 询问嵌入页面的签名玩家；仅相信 OhMyGame 的自有页面。 */
  private askHost(): Promise<Session | undefined> {
    const env = this.env!;
    const parent = env.parent;
    if (!parent) return Promise.resolve(undefined);
    const epoch = this.epoch;
    return new Promise((resolve) => {
      const timer = setTimeout(() => done(undefined), HOST_WAIT_MS);
      const stop = env.listen(({ data, origin, source }) => {
        if (source !== parent || !this.hostOrigins.includes(origin) || !isRecord(data) || data.type !== HOST_RESPONSE) return;
        const session = epoch === this.epoch && !this.signedOut() ? readSession(data.session, env.now()) : undefined;
        if (session) this.save(session);
        done(session);
      });
      const done = (session: Session | undefined) => {
        clearTimeout(timer);
        stop();
        resolve(session);
      };
      for (const origin of this.hostOrigins) parent.postMessage({ type: HOST_REQUEST }, origin);
    });
  }

  private get issuer(): string {
    return this.config!.issuer.replace(/\/+$/, "");
  }

  private load(): Session | undefined {
    try {
      const value: unknown = JSON.parse(this.env?.storage?.getItem(this.key) ?? "null");
      return isStoredSession(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }
  private save(session: Session | undefined): void {
    const before = this.session?.player;
    this.session = session;
    try {
      if (session) this.env?.storage?.setItem(this.key, JSON.stringify(session));
      else this.env?.storage?.removeItem(this.key);
    } catch {
      /* 不存储玩家在页面关闭前会一直保留签名。 */
    }
    this.changed(before);
  }
  /** 使用已保存的会话标签或弹出。 */
  private reload(): void {
    const before = this.session?.player;
    this.session = this.load();
    if (this.session) this.locallySignedOut = false;
    this.changed(before);
  }
  private changed(before: OhMyGamePlayer | undefined): void {
    const after = this.session?.player;
    if (before?.id === after?.id && before?.name === after?.name) return;
    for (const listener of [...this.listeners]) {
      try {
        listener(after);
      } catch (cause) {
        // 一者听者误，不得使别者不闻。
        console.error(cause);
      }
    }
  }
  /** 玩家是否在这里签名，因此不要求嵌入页面。 */
  private signedOut(): boolean {
    try {
      return this.locallySignedOut || this.env?.storage?.getItem(`${this.key}:signed-out`) === "1";
    } catch {
      return this.locallySignedOut;
    }
  }
  private setSignedOut(value: boolean): void {
    this.locallySignedOut = value;
    try {
      if (value) this.env?.storage?.setItem(`${this.key}:signed-out`, "1");
      else this.env?.storage?.removeItem(`${this.key}:signed-out`);
    } catch {
      /* 不存储则重装再次询问嵌入页面。 */
    }
  }
  private loadPending(): Pending | undefined {
    try {
      const value: unknown = JSON.parse(this.env?.storage?.getItem(`${this.key}:pending`) ?? "null");
      if (
        isRecord(value) &&
        typeof value.state === "string" &&
        typeof value.verifier === "string" &&
        typeof value.redirectUri === "string" &&
        typeof value.popup === "boolean" &&
        typeof value.createdAt === "number" &&
        this.env!.now() - value.createdAt < PENDING_MS
      )
        return value as unknown as Pending;
    } catch {
      /* 破纪录不是在进行中。 */
    }
    return undefined;
  }
  private savePending(pending: Pending | undefined): void {
    try {
      if (pending) this.env?.storage?.setItem(`${this.key}:pending`, JSON.stringify(pending));
      else this.env?.storage?.removeItem(`${this.key}:pending`);
    } catch {
      /* 在弹出中签名仍然有效；页面重定向无法完成，无法不存储。 */
    }
  }
}
