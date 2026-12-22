import { useEffect, useState } from "react";
import type { CommunityGame } from "@/shared/contracts/contracts.js";
import { listExploreGames, waitForRuntime } from "@/renderer/api/api.js";
import { useAuth } from "@/renderer/features/auth/auth.js";
import { cachedGames, communityViewer, gamesFresh, keepGames, updateCachedGame } from "@/renderer/pages/community/community-cache.js";
import { filterCommunityGames } from "@/renderer/pages/community/community-filters.js";
import { GameTile } from "@/renderer/pages/community/community-game-card.js";
import { t } from "@/renderer/i18n.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { Button } from "@/renderer/ui/index.js";
import "@/renderer/pages/community/community.css";

/**
 * 社区游戏按本周浏览量排序，再按历史浏览量补足。
 */
export function popularGames(games: CommunityGame[], count: number, now = Date.now()): CommunityGame[] {
  const week = filterCommunityGames(games, { search: "", sort: "views", period: "week" }, now);
  const ever = filterCommunityGames(games, { search: "", sort: "views", period: "all" }, now);
  return [...new Set([...week, ...ever])].slice(0, count);
}

/**
 * 首页末尾展示两行社区热门游戏，并提供进入社区的入口。
 */
export function HomeCommunity({ columns, onCommunity, onOpenGame }: {
  columns: number;
  onCommunity: () => void;
  onOpenGame: (gameId: string) => void;
}) {
  const auth = useAuth();
  const viewer = communityViewer(auth.state);
  const serviceGeneration = useReadyRuntimeGeneration();
  const [games, setGames] = useState<CommunityGame[]>(() => cachedGames(viewer) ?? []);

  useEffect(() => {
    // 一分钟内在首页或社区读取过的数据可直接复用。
    if (gamesFresh(viewer)) return;
    let current = true;
    void (async () => {
      try {
        await waitForRuntime();
        const token = auth.state.status === "signed-in" ? await auth.requestAccessToken() : undefined;
        const loaded = await listExploreGames(token);
        if (!current) return;
        keepGames(viewer, loaded);
        setGames(loaded);
      } catch {
        // 离线或未登录时，首页仅显示到模板区。
      }
    })();
    return () => { current = false; };
  }, [serviceGeneration, viewer]);

  const shown = popularGames(games, columns * 2);
  if (!shown.length) return null;
  return (
    <section className="home-section home-community" aria-labelledby="home-community-heading">
      <header className="home-section-head">
        <h2 id="home-community-heading">{t("home.communityPopular")}</h2>
        <Button size="sm" variant="ghost" onClick={onCommunity}>{t("home.toCommunity")}</Button>
      </header>
      <div className="community-grid">
        {shown.map((game) => (
          <GameTile
            key={game.id}
            game={game}
            onOpen={() => onOpenGame(game.id)}
            onStatsChange={(gameId, stats) => {
              updateCachedGame(viewer, gameId, { stats });
              setGames((previous) => previous.map((item) => item.id === gameId ? { ...item, stats } : item));
            }}
          />
        ))}
      </div>
    </section>
  );
}
