const MENU_GAP = 4;
const VIEWPORT_MARGIN = 8;

/**
 * 将弹出点放在扳机旁边，当首选的一侧没有空间时进行翻转，并保留在视图中。 `align` 选择触发它与之连接的边缘。
 */
export function menuPlacement(
  anchor: Pick<DOMRect, "top" | "bottom" | "right"> & Partial<Pick<DOMRect, "left">>,
  popup: Pick<DOMRect, "width" | "height">,
  viewport: { width: number; height: number },
  align: "start" | "end" = "end",
  side: "above" | "below" = "below",
): { top: number; left: number } {
  const below = anchor.bottom + MENU_GAP;
  const above = anchor.top - MENU_GAP - popup.height;
  const fitsBelow = below + popup.height <= viewport.height - VIEWPORT_MARGIN;
  const top = above >= VIEWPORT_MARGIN && (side === "above" || !fitsBelow) ? above
    : Math.max(VIEWPORT_MARGIN, Math.min(below, viewport.height - VIEWPORT_MARGIN - popup.height));
  const preferredLeft = align === "start" ? anchor.left ?? anchor.right - popup.width : anchor.right - popup.width;
  const left = Math.max(VIEWPORT_MARGIN, Math.min(preferredLeft, viewport.width - VIEWPORT_MARGIN - popup.width));
  return { top, left };
}
