import type { ReactNode } from "react";
import { ChevronLeft } from "@/renderer/icons.js";
import { IconButton, useContextMenu, type MenuEntry } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";

/** 一个设定：左边是什么，右边是控制。 */
export function SettingsRow({
  title,
  description,
  icon,
  onClick,
  menu,
  className,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  /**
   * 使整行打开一些东西（细节页）。列的控制器仍然需要键盘的按钮；点击它们不能到达行。
   */
  onClick?: () => void;
  /** 右键点击菜单。 */
  menu?: readonly MenuEntry[];
  className?: string;
  children?: ReactNode;
}) {
  const context = useContextMenu(menu ?? [], { disabled: !menu });
  // 菜单坐在排旁边，所以点击它不会打开排。
  return (
    <><div
      className={`settings-row${onClick ? " is-link" : ""}${className ? ` ${className}` : ""}`}
      onClick={onClick}
      onContextMenu={menu ? context.onContextMenu : undefined}
    >
      {icon ? <span className="settings-row-icon">{icon}</span> : null}
      <div className="settings-row-text">
        <strong>{title}</strong>
        {description ? <span>{description}</span> : null}
      </div>
      {children ? (
        <div
          className="settings-row-control"
          onClick={(event) => event.stopPropagation()}
        >
          {children}
        </div>
      ) : null}
    </div>{context.menu}</>
  );
}

/** 一张标题的行牌。 `actions` 坐标题的右边。 */
export function SettingsGroup({
  title,
  description,
  actions,
  bare = false,
  label,
  className,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** 无牌：用于自定的内容（主题牌，注）。 */
  bare?: boolean;
  /** 当标题不是纯文本时，给屏幕阅读器命名。 */
  label?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={`settings-group${className ? ` ${className}` : ""}`}
      aria-label={label ?? (typeof title === "string" ? title : undefined)}
    >
      {title || actions ? (
        <header>
          <div>
            {title ? <h2>{title}</h2> : null}
            {description ? <p>{description}</p> : null}
          </div>
          {actions ? (
            <div className="settings-group-actions">{actions}</div>
          ) : null}
        </header>
      ) : null}
      {bare ? children : <div className="settings-card">{children}</div>}
    </section>
  );
}

/**
 * 一页的首级一步步进入一节（智能体，提供商）：回到列表，其标记，名称和是什么，然后是自己的控制。
 */
export function SettingsDetailHead({
  mark,
  title,
  description,
  onBack,
  backLabel = t("common.back"),
  children,
}: {
  mark?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  onBack: () => void;
  backLabel?: string;
  children?: ReactNode;
}) {
  return (
    <header className="settings-detail-head">
      <IconButton label={backLabel} onClick={onBack}>
        <ChevronLeft size="md" />
      </IconButton>
      {mark ? <span className="settings-detail-mark">{mark}</span> : null}
      <div className="settings-detail-title">
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {children ? (
        <div className="settings-detail-actions">{children}</div>
      ) : null}
    </header>
  );
}

/** 需要注意的行：错误，结果，或等待状态。 */
export function SettingsNote({
  tone = "neutral",
  role,
  children,
}: {
  tone?: "neutral" | "success" | "danger";
  role?: "alert" | "status";
  children: ReactNode;
}) {
  return (
    <div
      className={`settings-note is-${tone}`}
      role={role ?? (tone === "danger" ? "alert" : undefined)}
    >
      {children}
    </div>
  );
}
