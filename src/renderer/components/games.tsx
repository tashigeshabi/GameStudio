import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { GameIcon } from "./game-icon.js";
import { Check, Copy, Gamepad2, Spinner, Maximize, Play, Search, Share2 } from "@/renderer/icons.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CommunityGame } from "@/shared/contracts/contracts.js";
import { gameShareUrl, readableUrl, type CommunityGameStats } from "@/shared/contracts/publish-v1.js";
import { CreatorLink, GameGrid, GameGridSkeleton, GameStats, publishedDay } from "@/renderer/pages/community/community-game-card.js";
import { CommunityGameActions } from "@/renderer/pages/community/community-game-actions.js";
import { GameComments } from "@/renderer/pages/community/community-comments.js";
import { CommunitySearch, CommunityToolbar, DEFAULT_COMMUNITY_FILTERS, filterCommunityGames, type CommunityFilters } from "@/renderer/pages/community/community-filters.js";
import { CommunityPage, CommunityState } from "@/renderer/pages/community/community-page.js";
import { GameLoader } from "@/renderer/pages/community/community-game-loader.js";
import {
  cachedGame,
  cachedGames,
  COMMUNITY_REFRESH_AFTER_MS,
  cachedListFilters,
  cachedRelatedGames,
  communityViewer,
  forgetCachedGame,
  keepGame,
  keepGames,
  keepListFilters,
  updateCachedGame,
} from "@/renderer/pages/community/community-cache.js";
import { useAuth } from "@/renderer/features/auth/auth.js";
import { ApiError, getExploreGame, listExploreGames, waitForRuntime } from "@/renderer/api/api.js";
import { communityProfileHash, type AppNavigationTarget } from "@/renderer/app/routes.js";
import { Button, Dialog, IconButton, Input, Skeleton } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";

const RELATED_GAMES_LIMIT = 10;
/** 列表在窗口返回前可能要多久重新加载。 */
export { COMMUNITY_REFRESH_AFTER_MS };

function withoutLike(game: CommunityGame): CommunityGame {
  return game.stats ? { ...game, stats: { ...game.stats, liked: undefined } } : game;
}

/** 在玩家计算这次访问之前开始的读数，决不能降低其计数。 */
function keepLaterViews(next: CommunityGame, previous: CommunityGame | undefined): CommunityGame {
  return previous?.id === next.id && previous.stats && next.stats && previous.stats.viewCount > next.stats.viewCount
    ? { ...next, stats: { ...next.stats, viewCount: previous.stats.viewCount } }
    : next;
}

export function GamesPage({
  onNavigate,
  onOhMyGame,
}: {
  onNavigate: (page: AppNavigationTarget) => void;
  onOhMyGame: (gameId: string) => void;
}) {
  const auth = useAuth();
  const serviceGeneration = useReadyRuntimeGeneration();
  const viewer = communityViewer(auth.state);
  const [filters, setFilters] = useState(cachedListFilters);
  const [openingProfile, setOpeningProfile] = useState(false);
  const loadVersion = useRef(0);
  const loadedAt = useRef<number | undefined>(undefined);
  const pendingStats = useRef<Map<string, CommunityGameStats> | undefined>(undefined);
  // 前面从这个窗口看到的列表立即显示，并在它后面刷新。
  const [cached] = useState(() => cachedGames(viewer));
  const [games, setGames] = useState<CommunityGame[]>(cached ?? []);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">(cached ? "ready" : "loading");
  const [error, setError] = useState<string>();
  const shownPhase = useRef(phase);
  shownPhase.current = phase;
  const shownViewer = useRef(viewer);

  // 背景负载保持网格的设置，并在失效时保持。
  async function load(background = false) {
    const version = ++loadVersion.current;
    const changes = new Map<string, CommunityGameStats>();
    pendingStats.current = changes;
    if (!background) {
      setPhase("loading");
      setError(undefined);
    }
    try {
      await waitForRuntime();
      const token = auth.state.status === "signed-in" ? await auth.requestAccessToken() : undefined;
      const loaded = await listExploreGames(token);
      if (version !== loadVersion.current) return;
      // 保持像在名单请求中飞行时做的一样。
      const merged = loaded.map(game => changes.has(game.id) ? { ...game, stats: changes.get(game.id) } : game);
      keepGames(viewer, merged);
      setGames(merged);
      setPhase("ready");
      setError(undefined);
      loadedAt.current = Date.now();
    } catch (cause) {
      if (version !== loadVersion.current || background) return;
      setError(cause instanceof Error ? cause.message : String(cause));
      setPhase("error");
    } finally {
      if (pendingStats.current === changes) pendingStats.current = undefined;
    }
  }
  const loadRef = useRef(load);
  loadRef.current = load;

  // 新的游戏和计数在一段时间后窗口回来时到达。
  useEffect(() => {
    const refreshIfStale = () => {
      // pendingStats 在飞行中负载时被设定；该负载带来新鲜的游戏。
      if (document.visibilityState === "visible" && !pendingStats.current && loadedAt.current !== undefined && Date.now() - loadedAt.current >= COMMUNITY_REFRESH_AFTER_MS) {
        loadedAt.current = Date.now();
        void loadRef.current(true);
      }
    };
    window.addEventListener("focus", refreshIfStale);
    document.addEventListener("visibilitychange", refreshIfStale);
    return () => {
      window.removeEventListener("focus", refreshIfStale);
      document.removeEventListener("visibilitychange", refreshIfStale);
    };
  }, []);

  useEffect(() => {
    if (shownViewer.current !== viewer) {
      shownViewer.current = viewer;
      setGames(previous => previous.map(withoutLike));
    }
    // 显示列表在重新加载时会保留，包括签入或重新连接后。
    void load(shownPhase.current === "ready");
    return () => { loadVersion.current += 1; };
  }, [serviceGeneration, viewer]);
  const visibleGames = filterCommunityGames(games, filters);
  useEffect(() => {
    if (openingProfile && auth.state.status === "signed-in") {
      setOpeningProfile(false);
      window.location.hash = communityProfileHash(auth.state.user.id);
    }
  }, [openingProfile, auth.state]);

  function changeFilters(next: CommunityFilters) {
    keepListFilters(next);
    setFilters(next);
  }

  return (
    <CommunityPage onNavigate={onNavigate} scrollKey="games" wide>
      <section className="community-section community-list" aria-labelledby="community-heading">
        {/* 边栏命名页面；过滤器启动它。 */}
        <h1 id="community-heading" className="visually-hidden">{t("community.title")}</h1>
        <div className="community-section-head is-sticky">
          <CommunityToolbar value={filters} onChange={changeFilters} count={phase === "ready" ? visibleGames.length : undefined}>
            <CommunitySearch value={filters} onChange={changeFilters} />
            <Button icon={<Gamepad2 size="sm" />} disabled={openingProfile || auth.state.status === "loading"} onClick={() => {
              if (auth.state.status === "signed-in") window.location.hash = communityProfileHash(auth.state.user.id);
              else {
                setOpeningProfile(true);
                void auth.requestAccessToken().then(token => { if (!token) setOpeningProfile(false); });
              }
            }}>{t("community.myGames")}</Button>
          </CommunityToolbar>
        </div>
        {phase === "loading" && !games.length ? <GameGridSkeleton label={t("community.loading")} /> : null}
        {phase === "error" ? <CommunityState tone="error" action={<Button onClick={() => void load()}>{t("common.retry")}</Button>}>{error}</CommunityState> : null}
        {phase === "ready" && games.length === 0 ? <CommunityState art={<GameIcon name="ghost" tone="neutral" size={40} />}
          action={<Button size="sm" onClick={() => onNavigate("projects")}>{t("community.publishFromProjects")}</Button>}>{t("community.none")}</CommunityState> : null}
        {phase === "ready" && games.length > 0 && visibleGames.length === 0 ? <CommunityState icon={<Search size="md" />}
          action={<Button size="sm" onClick={() => changeFilters({ ...DEFAULT_COMMUNITY_FILTERS, sort: filters.sort })}>{t("community.clearFilters")}</Button>}>{t("community.noMatches")}</CommunityState> : null}
        {phase !== "error" && visibleGames.length > 0 ? <GameGrid games={visibleGames} keepPageAs="community-games" onOpen={game => onOhMyGame(game.id)} onStatsChange={(gameId, stats) => {
          pendingStats.current?.set(gameId, stats);
          updateCachedGame(viewer, gameId, { stats });
          setGames(previous => previous.map(game => game.id === gameId ? { ...game, stats } : game));
        }} /> : null}
      </section>
    </CommunityPage>
  );
}

export function GamePlayer({ gameId, onBack, backTo, onNavigate, onOhMyGame }: {
  gameId: string;
  onBack: () => void;
  /** 回归时不社区的地方：从家园开启的游戏。 */
  backTo?: "home";
  onNavigate: (page: AppNavigationTarget) => void;
  onOhMyGame: (gameId: string) => void;
}) {
  const auth = useAuth();
  const serviceGeneration = useReadyRuntimeGeneration();
  const viewer = communityViewer(auth.state);
  // 从一张卡片打开的游戏会显示其细节，并立即开始播放；该页自己读的只带它们更新。
  const [game, setGame] = useState(() => cachedGame(viewer, gameId));
  const [accessToken, setAccessToken] = useState<string>();
  const [relatedGames, setRelatedGames] = useState(() => cachedRelatedGames(viewer, gameId, RELATED_GAMES_LIMIT));
  const [error, setError] = useState<string>();
  const loadVersion = useRef(0);
  const shown = useRef({ gameId, serviceGeneration, viewer });
  const tokenRead = useRef<Promise<string | undefined>>(undefined);
  const pendingChanges = useRef<Map<string, Partial<CommunityGame>> | undefined>(undefined);
  const pendingStats = useRef<{ gameId: string; stats?: CommunityGameStats } | undefined>(undefined);

  async function load() {
    const version = ++loadVersion.current;
    const changes = new Map<string, Partial<CommunityGame>>();
    pendingChanges.current = changes;
    setError(undefined);
    const signedIn = auth.state.status === "signed-in";
    // 玩家可能先完成加载；其度量符读取等待此令牌。
    const tokenReady = (async () => {
      await waitForRuntime();
      return signedIn ? await auth.requestAccessToken() : undefined;
    })();
    tokenRead.current = tokenReady;
    try {
      const token = await tokenReady;
      const related = listExploreGames(token, { limit: RELATED_GAMES_LIMIT, excludeGameId: gameId }).catch(() => undefined);
      const currentGame = await getExploreGame(gameId, token);
      if (version !== loadVersion.current) return;
      const next = keepLaterViews({ ...currentGame, ...changes.get(gameId) }, cachedGame(viewer, gameId));
      keepGame(viewer, next);
      setAccessToken(token);
      setGame(previous => keepLaterViews(next, previous));
      const games = await related;
      if (version !== loadVersion.current || !games) return;
      const nextRelated = games.map(game => ({ ...game, ...changes.get(game.id) }));
      keepGame(viewer, ...nextRelated);
      setRelatedGames(nextRelated);
    } catch (cause) {
      if (version !== loadVersion.current) return;
      // 游戏已经消失，不能继续从这个窗口看到的东西上玩下去。
      if (cause instanceof ApiError && cause.status === 404) {
        forgetCachedGame(gameId);
        setGame(undefined);
      }
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (pendingChanges.current === changes) pendingChanges.current = undefined;
    }
  }

  useEffect(() => {
    const previous = shown.current;
    shown.current = { gameId, serviceGeneration, viewer };
    if (previous.gameId !== gameId || previous.serviceGeneration !== serviceGeneration) {
      setGame(cachedGame(viewer, gameId));
      setAccessToken(undefined);
      setRelatedGames(cachedRelatedGames(viewer, gameId, RELATED_GAMES_LIMIT));
    } else if (previous.viewer !== viewer) {
      setGame(previous => previous && withoutLike(previous));
      setRelatedGames(previous => previous.map(withoutLike));
    }
    void load();
    return () => { loadVersion.current += 1; };
  }, [gameId, serviceGeneration, viewer]);

  async function refreshStats(deploymentId: string) {
    const version = loadVersion.current;
    const refresh: { gameId: string; stats?: CommunityGameStats } = { gameId };
    pendingStats.current = refresh;
    try {
      // 播放服务器计算条目；此读取只刷新其结果。
      const current = await getExploreGame(gameId, await tokenRead.current);
      if (version !== loadVersion.current || pendingStats.current !== refresh || current.deploymentId !== deploymentId) return;
      const stats = current.stats;
      if (!stats) return;
      const merge = (previous?: CommunityGameStats) => ({ ...stats, ...refresh.stats, viewCount: Math.max(stats.viewCount, previous?.viewCount ?? 0) });
      updateCachedGame(viewer, gameId, { stats: merge(cachedGame(viewer, gameId)?.stats) });
      setGame(previous => previous?.id === gameId && previous.deploymentId === deploymentId
        ? { ...previous, stats: merge(previous.stats) } : previous);
    } catch { /* 量子不能打断玩家。 */ }
    finally { if (pendingStats.current === refresh) pendingStats.current = undefined; }
  }

  function updateGame(id: string, change: Partial<CommunityGame>) {
    const pending = pendingChanges.current;
    pending?.set(id, { ...pending.get(id), ...change });
    if (change.stats && pendingStats.current?.gameId === id) pendingStats.current.stats = change.stats;
    updateCachedGame(viewer, id, change);
    setGame(previous => previous?.id === id ? { ...previous, ...change } : previous);
    setRelatedGames(previous => previous.map(item => item.id === id ? { ...item, ...change } : item));
  }

  const owner = auth.state.status === "signed-in" && auth.state.user.id === game?.author.id;
  return (
    <CommunityPage onNavigate={onNavigate} onBack={onBack} backTo={backTo} scrollKey={`game:${gameId}`} wide>
      {error ? <CommunityState tone="error" action={<Button onClick={() => void load()}>{t("common.retry")}</Button>}>{error}</CommunityState> : null}
      {game || !error ? (
        <GameDetail
          key={gameId}
          gameId={gameId}
          game={game}
          relatedGames={relatedGames}
          onOhMyGame={onOhMyGame}
          onPlayerLoad={deploymentId => void refreshStats(deploymentId)}
          onStatsChange={(id, stats) => updateGame(id, { stats })}
          actions={game && owner ? (
            <CommunityGameActions key={`${game.id}:${serviceGeneration}`} game={game} accessToken={accessToken} onChange={change => updateGame(game.id, change)} onUnpublished={() => {
              loadVersion.current += 1;
              forgetCachedGame(game.id);
              setGame(undefined);
              window.location.hash = communityProfileHash(game.author.id);
            }} />
          ) : undefined}
        />
      ) : null}
    </CommunityPage>
  );
}

/**
 * 玩家，然后是标题，创造者和动作。
 * 打开页面开始游戏；直到知道玩家显示其加载屏幕及其形状的细节，加载屏幕一直停留到游戏加载为止。
 * 分享，新窗口和全屏与游戏的STAT坐在一起；重新加载app(QQR)再次开始游戏。
 */
function GameDetail({ gameId, game, relatedGames, actions, onOhMyGame, onPlayerLoad, onStatsChange }: {
  gameId: string;
  game?: CommunityGame;
  relatedGames: CommunityGame[];
  actions?: ReactNode;
  onOhMyGame: (gameId: string) => void;
  onPlayerLoad: (deploymentId: string) => void;
  onStatsChange: (gameId: string, stats: CommunityGameStats) => void;
}) {
  const playerRef = useRef<HTMLDivElement>(null);
  const [sharing, setSharing] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  // 桌面应用可以在自己的窗口中玩游戏；然后页面停止复制。
  const gameWindow = window.ohMyGameDesktop?.communityGameWindow;
  const [isAway, setAway] = useState<boolean | undefined>(gameWindow ? undefined : false);
  const [windowError, setWindowError] = useState<string>();
  // 新的部署再次启动游戏；主人公对话框保持开放。
  const frameKey = game ? `${game.id}:${game.deploymentId}` : undefined;
  const [loadedFrame, setLoadedFrame] = useState<string>();
  const loaded = frameKey !== undefined && loadedFrame === frameKey;

  useEffect(() => {
    const change = () => setFullscreen(document.fullscreenElement === playerRef.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  // F切换全屏，而页面，而不是游戏或文本框，则有键。
  useEffect(() => {
    if (!game || isAway !== false) return;
    const key = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "f" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='dialog']")) return;
      event.preventDefault();
      void toggleFullscreen();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [game, isAway]);

  // 在读取前订阅，延迟的快照无法取消更新窗口事件。
  useEffect(() => {
    if (!gameWindow) return;
    let awaitingSnapshot = true;
    const unsubscribe = gameWindow.onChange((id, open) => {
      if (id !== gameId) return;
      awaitingSnapshot = false;
      setAway(open);
      setWindowError(undefined);
      if (open) setLoadedFrame(undefined);
    });
    void gameWindow.isOpen(gameId).then(
      (open) => { if (awaitingSnapshot) setAway(open); },
      (error: Error) => { if (awaitingSnapshot) setWindowError(error.message); },
    );
    return () => { awaitingSnapshot = false; unsubscribe(); };
  }, [gameId, gameWindow]);

  async function popOut() {
    if (!game || !gameWindow) return;
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    await gameWindow.open(game.id, game.playUrl, game.title).catch((error: Error) => setWindowError(error.message));
  }

  async function toggleFullscreen() {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await playerRef.current?.requestFullscreen().catch(() => {});
  }

  function share() {
    // 对话框显示在页面上，将隐藏全屏。
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    setSharing(true);
  }

  return (
    <div className="community-game">
      <div className={`community-player${fullscreen ? " is-fullscreen" : ""}`} ref={playerRef}>
        <div className="community-player-stage" aria-busy={!loaded && !isAway && !windowError}>
          {game && isAway ? (
            <div className="community-player-away" data-appearance="dark" role="status">
              <strong>{t("community.poppedOut")}</strong>
              <div className="community-player-away-actions">
                <Button onClick={() => void gameWindow?.close(game.id).catch((error: Error) => setWindowError(error.message))}>{t("community.playHere")}</Button>
                <Button variant="ghost" onClick={() => void popOut()}>{t("community.showWindow")}</Button>
              </div>
            </div>
          ) : game && isAway === false ? (
            <iframe
              key={frameKey}
              src={game.playUrl}
              onLoad={() => {
                setLoadedFrame(frameKey);
                onPlayerLoad(game.deploymentId);
              }}
              title={game.title}
              // 已发布的游戏可能打开 OhMyGame 的签名弹出；桌面应用只允许该页面。它也可能保存和复制玩家制作的，因为它可以在自己的地址上保存和复制。
              sandbox="allow-downloads allow-forms allow-modals allow-pointer-lock allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-scripts"
              allow="autoplay; fullscreen; clipboard-write"
            />
          ) : null}
          <GameLoader loading={!loaded && !isAway && !windowError} />
        </div>
      </div>
      {game ? (
        <div className="community-game-info">
          <div className="community-game-title">
            <h1>{game.title}</h1>
            <div className="community-game-byline">
              <CreatorLink author={game.author} size="md" />
              <span>{publishedDay(game.publishedAt)}</span>
            </div>
          </div>
          <span className="community-spacer" />
          <div className="community-game-actions">
            <GameStats variant="page" game={game} onChange={stats => onStatsChange(game.id, stats)} />
            <IconButton label={t("community.shareButton")} aria-haspopup="dialog" onClick={share}><Share2 size="sm" /></IconButton>
            {gameWindow && !isAway ? <IconButton label={t("community.openWindow")} onClick={() => void popOut()}><Play size="sm" /></IconButton> : null}
            <IconButton label={`${t("common.fullscreen")} (F)`} disabled={isAway !== false} onClick={() => void toggleFullscreen()}><Maximize size="sm" /></IconButton>
            {actions}
          </div>
        </div>
      ) : (
        <div className="community-game-info" aria-busy="true" aria-label={t("community.loadingGame")}>
          <div className="community-game-title">
            <Skeleton width={240} height={22} />
            <Skeleton width={150} height={14} />
          </div>
        </div>
      )}
      {windowError ? <p role="alert">{windowError}</p> : null}
      {game?.description ? <p className="community-game-description">{game.description}</p> : null}

      {game ? <GameShareDialog game={game} open={sharing} onClose={() => setSharing(false)} /> : null}

      {/* 只有上市游戏才接受评论；看隐藏游戏的主人公看不到任何评论。 */}
      {game && game.listingStatus !== "unlisted" ? (
        <GameComments
          game={game}
          onCountChange={commentCount => game.stats && onStatsChange(game.id, { ...game.stats, commentCount })}
        />
      ) : null}

      {relatedGames.length ? (
        <section className="community-section" aria-label={t("community.moreGames")}>
          <h2>{t("community.moreGames")}</h2>
          <GameGrid
            games={relatedGames}
            onOpen={relatedGame => onOhMyGame(relatedGame.id)}
            onStatsChange={onStatsChange}
          />
        </section>
      ) : null}
    </div>
  );
}

function GameShareDialog({ game, open, onClose }: { game: CommunityGame; open: boolean; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const shareRef = useRef<HTMLDivElement>(null);
  const url = gameShareUrl(game);
  const data = { title: game.title, text: game.description, url };
  const canShare = !window.ohMyGameDesktop && typeof navigator.share === "function"
    && (!navigator.canShare || navigator.canShare(data));

  useEffect(() => {
    if (!open) return;
    setCopied(false);
    setError(undefined);
  }, [open]);

  async function copyLink() {
    setBusy(true);
    setCopied(false);
    setError(undefined);
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setError(t("community.copyFailed"));
      const link = shareRef.current?.querySelector("input");
      link?.focus();
      link?.select();
    } finally {
      setBusy(false);
    }
  }

  async function shareGame() {
    setBusy(true);
    setError(undefined);
    try {
      await navigator.share(data);
      onClose();
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === "AbortError")) {
        setError(t("community.shareUnavailable"));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title={t("community.share")} description={game.title} size="sm">
      <div className="community-share" ref={shareRef}>
        <Input
          readOnly
          value={readableUrl(url)}
          aria-label={t("community.link")}
          onFocus={(event) => event.currentTarget.select()}
          suffix={(
            <IconButton size="sm" label={copied ? t("common.copied") : t("community.copyLink")} onClick={() => void copyLink()} disabled={busy}>
              {busy ? <Spinner size="sm" /> : copied ? <Check size="sm" /> : <Copy size="sm" />}
            </IconButton>
          )}
        />
        {error ? <p className="community-share-error" role="alert">{error}</p> : null}
        {canShare ? <Button icon={<Share2 size="sm" />} onClick={() => void shareGame()} disabled={busy}>{t("community.moreSharing")}</Button> : null}
      </div>
    </Dialog>
  );
}
