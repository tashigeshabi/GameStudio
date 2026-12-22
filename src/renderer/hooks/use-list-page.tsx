import { useCallback, useState } from "react";
import { t } from "@/renderer/i18n.js";
import { Button } from "@/renderer/ui/index.js";

const PAGE_SIZE = 48;

/** 保存它的清单显示多远，所以再次显示的列表可以滚动回原位。 */
const keptLimits = new Map<string, number>();

/** 将过滤器和选择保留在完整列表上。当页面结束查看时，挂载另一个页面。 */
export function useListPage(total: number, keepAs?: string) {
  const [limit, setShownLimit] = useState(() => (keepAs && keptLimits.get(keepAs)) || PAGE_SIZE);
  const setLimit = useCallback((next: number) => {
    if (keepAs) keptLimits.set(keepAs, next);
    setShownLimit(next);
  }, [keepAs]);
  const more = limit < total;
  const end = useCallback((node: HTMLDivElement | null) => {
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          observer.disconnect();
          setLimit(limit + PAGE_SIZE);
        }
      },
      { rootMargin: "160px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [limit, setLimit]);
  return {
    limit,
    next: more ? (
      <div ref={end}>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setLimit(limit + PAGE_SIZE)}
        >
          {t("common.showMore")}
        </Button>
      </div>
    ) : null,
  };
}
