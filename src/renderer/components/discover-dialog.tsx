import type { KeyboardEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "@/renderer/i18n.js";
import { ChevronLeft, ChevronRight, X } from "@/renderer/icons.js";
import { IconButton, useModal } from "@/renderer/ui/index.js";
import "./discover-dialog.css";

/** 箭头键属于什么有焦点，而不是在牌之间踩。 */
const OWN_ARROWS = "input, textarea, select, [contenteditable], [role='menu'], [role='listbox'], [role='tablist'], [role='slider'], [role='radiogroup']";

/**
 * 发现卡打开后，卡片上方会打开，所以它们会停留在原处：插件的页面，技能的或收藏的。QQ和 ~ 在卡片之前或之后踩到卡片；Esc 或点击外部关闭它。请见 docs/design.md.
 */
export function DiscoverDialog({ label, position, total, onStep, onClose, children }: {
  label: string;
  /** 公开卡在显示的其中，从0，以及有多少。 */
  position: number;
  total: number;
  onStep: (by: -1 | 1) => void;
  onClose: () => void;
  children: ReactNode;
}): ReactNode {
  const panel = useModal(true, onClose);
  const step = (by: -1 | 1) => {
    const next = position + by;
    if (position >= 0 && next >= 0 && next < total) onStep(by);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (event.target instanceof Element && event.target.closest(OWN_ARROWS)) return;
    event.preventDefault();
    step(event.key === "ArrowLeft" ? -1 : 1);
  };
  return createPortal(<div className="ui-backdrop discover-dialog-backdrop" onPointerDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <div ref={panel} className="discover-dialog" role="dialog" aria-modal="true" aria-label={label} onKeyDown={onKeyDown}>
      <div className="discover-dialog-controls">
        <IconButton size="sm" label={t("discoverDialog.previous")} disabled={position <= 0} onClick={() => step(-1)}><ChevronLeft size="sm" /></IconButton>
        <IconButton size="sm" label={t("discoverDialog.next")} disabled={position < 0 || position >= total - 1} onClick={() => step(1)}><ChevronRight size="sm" /></IconButton>
        <IconButton size="sm" label={t("common.close")} onClick={onClose}><X size="sm" /></IconButton>
      </div>
      {/* 先集中，所以箭头一脚踩，没有按钮显示一个戒指。 */}
      <div className="discover-dialog-body" tabIndex={-1} data-modal-initial-focus>{children}</div>
    </div>
  </div>, document.body);
}
