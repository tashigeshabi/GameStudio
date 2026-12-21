import { useEffect, useState } from "react";

/**
 * `element` 是否出现在屏幕的 `margin` 中，至于只应该被看到才下载的媒体。从那时起它就保持 true。隐藏面板下的元素不在屏幕上。
 */
export function useSeenOnScreen(element: Element | null, margin = "200px"): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    }, { rootMargin: margin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [seen, element, margin]);
  return seen;
}
