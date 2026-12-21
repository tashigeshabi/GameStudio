import { useLayoutEffect, useRef, useState } from "react";

/** 读取共享的 CSS 列数，这样项目和示例限制会跟随网格。 */
export function useProjectShelfLayout() {
  const sectionRef = useRef<HTMLElement>(null);
  const [columns, setColumns] = useState(4);

  useLayoutEffect(() => {
    const section = sectionRef.current;
    const heading = section?.querySelector(".home-section-head");
    if (!section || !heading) return;
    const update = () => {
      const count = Number.parseInt(getComputedStyle(heading).getPropertyValue("--project-shelf-columns"), 10);
      if (count >= 2 && count <= 5) setColumns(count);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(section);
    return () => observer.disconnect();
  }, []);

  return { sectionRef, columns };
}
