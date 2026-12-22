import {
  useId,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Copy,
  InfoCircle,
  Spinner as SpinnerIcon,
  TriangleAlert,
} from "@/renderer/icons.js";
import { IconButton } from "./button.js";
import { t } from "@/renderer/i18n.js";
import "./display.css";

/** tokens.css 中的类别色调；一个类别色调总是指同一类事物。 */
export type Category =
  "document" | "text" | "image" | "video" | "audio" | "model" | "code" | "data";

export function Badge({
  tone = "neutral",
  category,
  children,
}: {
  tone?: "neutral" | "success" | "danger" | "ink" | "outline";
  category?: Category;
  children: ReactNode;
}) {
  return (
    <span
      className={`ui-badge ui-badge-${tone}`}
      style={
        category
          ? ({
              "--ui-badge-color": `var(--category-${category})`,
            } as CSSProperties)
          : undefined
      }
    >
      {children}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="ui-kbd">{children}</kbd>;
}

/** 缩写在名称或图像产生的颜色上。 */
export function Avatar({
  name,
  src,
  size = 28,
}: {
  name: string;
  src?: string;
  size?: number;
}) {
  const hue =
    [...name].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 360;
  return (
    <span
      className="ui-avatar"
      title={name}
      style={{
        width: size,
        height: size,
        fontSize: size * 0.4,
        background: src ? undefined : `oklch(0.62 0.09 ${hue})`,
      }}
    >
      {src ? <img src={src} alt="" /> : name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function AvatarStack({
  names,
  max = 3,
}: {
  names: readonly string[];
  max?: number;
}) {
  return (
    <span className="ui-avatar-stack">
      {names.slice(0, max).map((name) => (
        <Avatar key={name} name={name} size={22} />
      ))}
      {names.length > max ? (
        <span
          className="ui-avatar ui-avatar-more"
          style={{ width: 22, height: 22 }}
        >
          +{names.length - max}
        </span>
      ) : null}
    </span>
  );
}

export function Card({
  interactive = false,
  className = "",
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return (
    <div
      className={`ui-card${interactive ? " is-interactive" : ""} ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

/** 一行：主视线，标题有描述，以及线索内容。 */
export function Item({
  leading,
  title,
  description,
  trailing,
  onClick,
  selected = false,
}: {
  leading?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
  selected?: boolean;
}) {
  const content = (
    <>
      {leading ? <span className="ui-item-leading">{leading}</span> : null}
      <span className="ui-item-text">
        <span className="ui-item-title">{title}</span>
        {description ? (
          <span className="ui-item-description">{description}</span>
        ) : null}
      </span>
      {trailing ? <span className="ui-item-trailing">{trailing}</span> : null}
    </>
  );
  return onClick ? (
    <button
      type="button"
      className={`ui-item is-interactive${selected ? " is-selected" : ""}`}
      aria-current={selected || undefined}
      onClick={onClick}
    >
      {content}
    </button>
  ) : (
    <div className="ui-item">{content}</div>
  );
}

export function Progress({
  value,
  label,
  tone = "ink",
}: {
  value: number;
  label?: string;
  tone?: "ink" | "image" | "success";
}) {
  return (
    <span
      className={`ui-progress ui-progress-${tone}`}
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(value * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <span
        style={{
          width: `${Math.round(Math.min(1, Math.max(0, value)) * 100)}%`,
        }}
      />
    </span>
  );
}

export function Spinner({
  size = 16,
  label,
}: {
  size?: number;
  label?: string;
}) {
  return <SpinnerIcon className="ui-spinner" size={size} role="status" aria-label={label ?? t("ui.loading")} />;
}

export function Skeleton({
  width = "100%",
  height = 12,
  radius = 6,
}: {
  width?: number | string;
  height?: number | string;
  radius?: number;
}) {
  return (
    <span
      className="ui-skeleton"
      aria-hidden="true"
      style={{ width, height, borderRadius: radius }}
    />
  );
}

/**
 * 面板或页面在无任何内容时显示什么，正在加载，或失败：一个瓦片，标题，线条，以及其一行中的动作。 `art` 是自己的瓦片，游戏图标，但还没有制成； `icon` 是空状态在中性瓦片中设置的普通图标，用于加载等状态。
 */
export function Empty({
  icon,
  art,
  title,
  description,
  action,
  details,
  fill = false,
  tone,
}: {
  icon?: ReactNode;
  art?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  /** 错误的全文，在动作下折叠。 */
  details?: string;
  /** 取其容器所给之室，坐于其间。 */
  fill?: boolean;
  tone?: "error";
}) {
  return (
    <div className={`ui-empty${fill ? " is-fill" : ""}${tone ? ` is-${tone}` : ""}`} role={tone === "error" ? "alert" : undefined}>
      {art ?? (icon ? <span className="ui-empty-icon" aria-hidden="true">{icon}</span> : null)}
      <strong className="ui-empty-title">{title}</strong>
      {description ? <div className="ui-empty-description">{description}</div> : null}
      {action ? <div className="ui-empty-actions">{action}</div> : null}
      {details ? <ErrorDetails text={details} /> : null}
    </div>
  );
}

/**
 * 面板加载：与空或失败的状态相同，其瓦片中的旋转器和加载的是什么。它只在加载需要时间时才会淡出，所以快速加载不会闪出。
 */
export function Loading({ label }: { label?: string }) {
  return (
    <div className="ui-loading" role="status">
      <Empty fill icon={<Spinner />} title={label ?? t("common.loading")} />
    </div>
  );
}

/**
 * 错误的全文，折叠，最后一个在状态动作下：打开，文字挂在下面，所以上面没有移动。
 */
export function ErrorDetails({ text }: { text: string }) {
  return (
    <Disclosure className="ui-empty-details" summary={t("common.errorDetails")}>
      <pre>{text}</pre>
    </Disclosure>
  );
}

export function Alert({
  tone = "info",
  title,
  children,
  action,
}: {
  tone?: "info" | "success" | "danger";
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const Icon =
    tone === "success"
      ? CircleCheck
      : tone === "danger"
        ? TriangleAlert
        : InfoCircle;
  return (
    <div
      className={`ui-alert ui-alert-${tone}`}
      role={tone === "danger" ? "alert" : "status"}
    >
      <Icon size={16} className="ui-alert-icon" />
      <div className="ui-alert-text">
        <strong>{title}</strong>
        {children ? <span>{children}</span> : null}
      </div>
      {action ? <span className="ui-alert-action">{action}</span> : null}
    </div>
  );
}

export function Separator({ label }: { label?: ReactNode }) {
  return label ? (
    <div className="ui-separator ui-separator-label" role="separator">
      <span>{label}</span>
    </div>
  ) : (
    <hr className="ui-separator" />
  );
}

/** 标签，下划线或作为药丸（用于分类过滤器）；面板是呼叫者的。 */
export function Tabs<T extends string>({
  label,
  value,
  tabs,
  onChange,
  variant = "underline",
}: {
  label: string;
  value: T;
  tabs: readonly {
    value: T;
    label: ReactNode;
    icon?: ReactNode;
    count?: number;
    /** 某事等待在那里，比如更新：一个点，这个是给屏幕阅读器的。 */
    attention?: string;
  }[];
  onChange: (value: T) => void;
  variant?: "underline" | "pills";
}) {
  return (
    <div
      className={`ui-tabs ui-tabs-${variant}`}
      role="tablist"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        const index = tabs.findIndex((tab) => tab.value === value);
        const next =
          tabs[
            (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) %
              tabs.length
          ];
        if (!next) return;
        onChange(next.value);
        const buttons =
          event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]");
        buttons[tabs.indexOf(next)]?.focus();
      }}
    >
      {tabs.map((tab) => (
        <button
          key={tab.value}
          type="button"
          role="tab"
          aria-selected={tab.value === value}
          tabIndex={tab.value === value ? 0 : -1}
          className={`ui-tab${tab.value === value ? " is-selected" : ""}`}
          onClick={() => onChange(tab.value)}
        >
          {tab.icon ? (
            <span className="ui-tab-icon" aria-hidden="true">
              {tab.icon}
            </span>
          ) : null}
          {tab.label}
          {tab.count !== undefined ? (
            <span className="ui-tab-count">{tab.count}</span>
          ) : null}
          {tab.attention ? (
            <span className="ui-tab-dot"><span className="visually-hidden">{tab.attention}</span></span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

export function Breadcrumb({
  items,
}: {
  items: readonly { label: ReactNode; onClick?: () => void }[];
}) {
  return (
    <nav className="ui-breadcrumb" aria-label={t("ui.breadcrumb")}>
      {items.map((item, index) => (
        <span key={index} className="ui-breadcrumb-item">
          {index ? (
            <ChevronRight size="xs" className="ui-breadcrumb-separator" />
          ) : null}
          {item.onClick && index < items.length - 1 ? (
            <button type="button" onClick={item.onClick}>
              {item.label}
            </button>
          ) : (
            <span
              aria-current={index === items.length - 1 ? "page" : undefined}
            >
              {item.label}
            </span>
          )}
        </span>
      ))}
    </nav>
  );
}

/** 一个折叠开的区段；数个可以同时打开。 */
export function Collapsible({
  title,
  meta,
  defaultOpen = false,
  children,
}: {
  title: ReactNode;
  meta?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={`ui-collapsible${open ? " is-open" : ""}`}>
      <button
        type="button"
        className="ui-collapsible-trigger"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <ChevronDown size="sm" className="ui-collapsible-caret" />
        <span className="ui-collapsible-title">{title}</span>
        {meta ? <span className="ui-collapsible-meta">{meta}</span> : null}
      </button>
      {open ? (
        <div id={id} className="ui-collapsible-body">
          {children}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 请求时显示的东西，属于本地细节元素，因此它从键盘打开并可以在页面中查找：一个小文本切换（`inline`），如错误的细节或高级选项，或者一个形式（`section`） 的一部分标题。 `lazy` 只在打开时才使内容。
 */
export function Disclosure({
  summary,
  icon,
  variant = "inline",
  open,
  defaultOpen,
  onOpenChange,
  lazy = false,
  className,
  children,
}: {
  summary: ReactNode;
  /** 显示于一节标题之前。 */
  icon?: ReactNode;
  variant?: "inline" | "section";
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  lazy?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(open ?? defaultOpen ?? false);
  return (
    <details
      className={["ui-disclosure", `is-${variant}`, className].filter(Boolean).join(" ")}
      open={open ?? defaultOpen}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        setShown(next);
        if (next !== open) onOpenChange?.(next);
      }}
    >
      <summary className="ui-disclosure-summary">
        {variant === "inline" ? <ChevronRight size="xs" className="ui-disclosure-chevron" aria-hidden="true" /> : icon}
        <span className="ui-disclosure-label">{summary}</span>
        {variant === "section" ? <ChevronDown size="sm" className="ui-disclosure-chevron" aria-hidden="true" /> : null}
      </summary>
      {lazy && !shown ? null : children}
    </details>
  );
}

export interface Column<Row> {
  key: string;
  header: ReactNode;
  cell: (row: Row) => ReactNode;
  width?: string;
  align?: "left" | "right";
}

export function Table<Row>({
  columns,
  rows,
  rowKey,
  onRowClick,
  label,
}: {
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  onRowClick?: (row: Row) => void;
  label: string;
}) {
  return (
    <div className="ui-table-wrap">
      <table className="ui-table" aria-label={label}>
        <colgroup>
          {columns.map((column) => (
            <col key={column.key} style={{ width: column.width }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column.key} style={{ textAlign: column.align }}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              className={onRowClick ? "is-interactive" : undefined}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
            >
              {columns.map((column) => (
                <td key={column.key} style={{ textAlign: column.align }}>
                  {column.cell(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 带有可选更改的标签值，用于摘要行。 */
export function Stat({
  label,
  value,
  note,
}: {
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="ui-stat">
      <span className="ui-stat-label">{label}</span>
      <span className="ui-stat-value">{value}</span>
      {note ? <span className="ui-stat-note">{note}</span> : null}
    </div>
  );
}

/** 要读取和复制的代码。没有标题（当上面的标题已经命名时） 只有复制按钮显示，在角落中。 */
export function CodeBlock({ code, title }: { code: string; title?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = <IconButton size="sm" className={title ? undefined : "ui-code-block-copy"} label={copied ? t("common.copied") : t("common.copy")} onClick={() => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    }).catch(() => undefined);
  }}>{copied ? <Check size="sm" /> : <Copy size="sm" />}</IconButton>;
  return (
    <div className={`ui-code-block${title ? "" : " ui-code-block-bare"}`}>
      {title ? <div className="ui-code-block-head"><span>{title}</span>{copy}</div> : copy}
      <pre><code>{code}</code></pre>
    </div>
  );
}
