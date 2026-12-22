import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { AgentUsageLimit, ConversationCapabilities } from "@/shared/contracts/contracts.js";
import { AgentUsageInline } from "@/renderer/features/agent/agent-usage.js";
import { ClipboardList, Clock, FileText, Paperclip, Plug, Plus, Share2, Skill, Sparkles, WandSparkles } from "@/renderer/icons.js";
import { attachmentFiles, type ComposerAttachment } from "./composer-attachments.js";
import { isEngineMention, matchingMentions, offersMention, mentionQuery, slashCommandQuery, skillDisplayName, type ComposerMention, type ComposerMentionQuery } from "./composer-mentions.js";
import { t } from "@/renderer/i18n.js";
import { PluginGlyph } from "@/renderer/features/plugin/plugin-icons.js";
import { DropdownMenu, Kbd, type MenuEntry } from "@/renderer/ui/index.js";
import type { ProjectPluginCommand } from "@/shared/plugins/plugins.js";
import type { PromptInput } from "./prompt-editor.js";

type ContextAction = "plan" | "compact" | "publish" | "later" | "skill";
interface ContextMenuItem {
  id: string;
  section: "Commands" | "Project" | "Engines" | "Tools" | "Skills";
  label: string;
  description: string;
  source?: string;
  /** 什么样的"/"类型它。 */
  command?: string;
  action?: ContextAction;
  mention?: ComposerMention;
  pluginCommand?: ProjectPluginCommand;
}

/** 插件命令作曲家显示：在"/"列表和+菜单中。 */
export interface ComposerPluginCommands {
  slash: ProjectPluginCommand[];
  add: ProjectPluginCommand[];
}

/** 插件命令的"/"名称：它的 `slash`，或它自己的id。 */
const slashName = (command: ProjectPluginCommand) => command.slash ?? command.id.slice(command.id.indexOf(":") + 1);

/**
 * 输入“ /” 、 “ ” 或 “ $” 的“ /” 命令和技能，“ ” 插件和技能，“ $” 技能。没有查询，则“ /” 列表，如 + 菜单打开。附加文件和模式会活在 + 菜单中。
 */
export function composerContextItems({ capabilities, query, planning, canTogglePlanning, showCompact = false, showLater = false, showSaveSkill = false, contextPercent, canPublish = false, pluginCommands = [] }: {
  capabilities: ConversationCapabilities;
  query?: ComposerMentionQuery;
  planning: boolean;
  canTogglePlanning: boolean;
  showCompact?: boolean;
  showLater?: boolean;
  showSaveSkill?: boolean;
  contextPercent?: number;
  canPublish?: boolean;
  pluginCommands?: ProjectPluginCommand[];
}): ContextMenuItem[] {
  const trigger = query?.trigger ?? "/";
  const actions: ContextMenuItem[] = trigger !== "/" ? [] : [
    ...(canTogglePlanning ? [{ id: "plan", command: "plan" as const, section: "Commands" as const, label: t("planMode.mode"), description: planning ? t("planMode.turnOff") : t("planMode.turnOn"), action: "plan" as const }] : []),
    ...(showCompact ? [{ id: "compact", command: "compact" as const, section: "Commands" as const, label: t("planMode.compact"), description: `${t("planMode.compactHint")}${contextPercent === undefined ? "" : t("planMode.full", { percent: contextPercent })}`, action: "compact" as const }] : []),
    ...(showLater ? [{ id: "later", command: "later" as const, section: "Commands" as const, label: t("later.command"), description: t("later.command"), action: "later" as const }] : []),
    ...(showSaveSkill ? [{ id: "skill", command: "skill" as const, section: "Commands" as const, label: t("skillRequest.command"), description: t("skillRequest.commandHint"), action: "skill" as const }] : []),
    ...(canPublish ? [{ id: "publish", command: "publish" as const, section: "Commands" as const, label: t("contextMenu.publish"), description: t("contextMenu.publishHint"), action: "publish" as const }] : []),
    ...pluginCommands.map((command): ContextMenuItem => ({ id: `command:${command.id}`, command: slashName(command), section: "Commands", label: command.title, description: command.title, source: command.plugin, pluginCommand: command })),
  ];
  const search = query?.query ?? "";
  const mentions = matchingMentions(planning ? { plugins: capabilities.plugins, skills: [] } : capabilities, query ?? { start: 0, end: 0, trigger: "/", query: "" });
  const fromProject = (mention: ComposerMention) => mention.type === "skill" && Boolean(mention.value.fromProject);
  return [
    ...actions.filter((item) => item.command!.startsWith(search) || (item.command === "compact" && search.startsWith("compact ")) || (item.command === "later" && search.startsWith("later "))),
    // 该项目本身的技能是第一：它与那些技术一起建立的。
    ...[...mentions.filter(fromProject), ...mentions.filter((mention) => !fromProject(mention))].map((mention): ContextMenuItem => {
      const skillName = mention.type === "skill" ? mention.value.displayName ?? skillDisplayName(mention.value.name) : undefined;
      return {
        id: mention.type === "plugin" ? `plugin:${mention.value.id}` : `skill:${mention.value.name}`,
        section: mention.type === "plugin" ? isEngineMention(mention.value) ? "Engines" : "Tools" : fromProject(mention) ? "Project" : "Skills",
        label: mention.type === "plugin" ? mention.value.displayName : mention.value.pluginDisplayName ? `${mention.value.pluginDisplayName}: ${skillName}` : skillName!,
        // 被摘掉的就打开了。
        description: mention.value.description,
        source: mention.value.marketplaceDisplayName,
        mention,
      };
    }),
  ];
}

export function useComposerContextMenu({ prompt, cursor, input, disabled, capabilities, planning, canTogglePlanning, onFiles, onDesignReference, onTogglePlanning, onCompact, onLater, onSaveSkill, onPublish, onMention, onChange, onSelectionChange, contextPercent, canPublish, usageLimits, pluginCommands, onPluginCommand }: {
  prompt: string;
  cursor: number;
  input: RefObject<PromptInput | null>;
  disabled: boolean;
  capabilities: ConversationCapabilities;
  planning: boolean;
  canTogglePlanning: boolean;
  onFiles: (files: ComposerAttachment[]) => void;
  onDesignReference?: () => void;
  onTogglePlanning: () => void;
  onCompact?: () => void;
  onLater?: () => void;
  /** 要求智能体员用下一条消息保存一个技能。 */
  onSaveSkill?: () => void;
  onPublish?: () => void;
  onMention: (mention: ComposerMention, query?: ComposerMentionQuery) => void;
  onChange: (value: string) => void;
  onSelectionChange: (cursor: number) => void;
  contextPercent?: number;
  canPublish?: boolean;
  /** 编码智能体账户配额，在以"/"打开时，在命令下显示。 */
  usageLimits?: AgentUsageLimit[];
  pluginCommands?: ComposerPluginCommands;
  onPluginCommand?: (command: ProjectPluginCommand) => void;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  // +菜单打开"/"或"@"列表，不打字。
  const [openedWith, setOpenedWith] = useState<"/" | "@">();
  const [dismissed, setDismissed] = useState<string>();
  const [selected, setSelected] = useState(0);
  const candidate = mentionQuery(prompt, cursor) ?? slashCommandQuery(prompt, cursor);
  const mentionKey = candidate ? `${candidate.start}:${candidate.trigger}:${candidate.query}` : undefined;
  const typed = mentionKey === dismissed ? undefined : candidate;
  const query: ComposerMentionQuery | undefined = typed ?? (openedWith ? { start: cursor, end: cursor, trigger: openedWith, query: "" } : undefined);
  const open = !disabled && Boolean(query);
  const items = composerContextItems({ capabilities, query, planning, canTogglePlanning, showCompact: Boolean(onCompact), showLater: Boolean(onLater) && !planning, showSaveSkill: Boolean(onSaveSkill) && !planning, contextPercent, canPublish, pluginCommands: onPluginCommand ? pluginCommands?.slash : undefined });
  const selectedIndex = Math.min(selected, Math.max(0, items.length - 1));

  useEffect(() => setSelected(0), [query?.start, query?.trigger, query?.query]);
  useEffect(() => {
    if (!mentionKey) setDismissed(undefined);
    else setOpenedWith(undefined);
  }, [mentionKey]);
  useEffect(() => {
    if (disabled) {
      setOpenedWith(undefined);
      setDismissed(mentionKey);
    }
  }, [disabled]);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: Event) => {
      const target = event.target as Node;
      if (input.current?.contains(target) || menu.current?.contains(target)) return;
      close();
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
    };
  }, [open, mentionKey]);

  function close(): void {
    setOpenedWith(undefined);
    setDismissed(mentionKey);
  }

  function openList(trigger: "/" | "@"): void {
    setDismissed(undefined);
    setSelected(0);
    setOpenedWith(trigger);
    // 菜单手在关闭时将焦点放回其按钮；列表属于字段。
    requestAnimationFrame(() => input.current?.focus());
  }

  function select(item: ContextMenuItem): void {
    close();
    if (item.mention) {
      onMention(item.mention, query);
      return;
    }
    if (item.action === "compact") {
      onCompact?.();
      input.current?.focus();
      return;
    }
    if (item.action === "later") {
      onLater?.();
      return;
    }
    // 动作会消耗搜索符，使消息草稿完整无损。
    if (query && query.end > query.start) {
      onChange(`${prompt.slice(0, query.start)}${prompt.slice(query.end).replace(/^\s+/, "")}`);
      onSelectionChange(query.start);
      requestAnimationFrame(() => input.current?.focus(query.start));
    }
    if (item.action === "plan") onTogglePlanning();
    else if (item.action === "publish") onPublish?.();
    else if (item.action === "skill") onSaveSkill?.();
    else if (item.pluginCommand) onPluginCommand?.(item.pluginCommand);
    input.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent): boolean {
    if (!open) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (items.length) setSelected((selectedIndex + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
      return true;
    }
    if (event.key === "Tab" && (event.shiftKey || !items.length)) {
      close();
      return false;
    }
    if (!items.length && query?.trigger === "/" && event.key === "Enter" && !event.shiftKey) {
      close();
      return false;
    }
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      // 当搜索没有结果时，不要发送半写提及。
      event.preventDefault();
      if (items[selectedIndex]) select(items[selectedIndex]);
      return true;
    }
    if (event.key !== "Escape") return false;
    event.preventDefault();
    event.stopPropagation();
    close();
    input.current?.focus();
    return true;
  }

  const addItems: MenuEntry[] = [
    { label: t("contextMenu.attachFiles"), icon: <Paperclip size="sm" />, onSelect: () => filesInput.current?.click() },
    ...(onDesignReference ? [{ label: t("contextMenu.design"), icon: <FileText size="sm" />, onSelect: onDesignReference }] : []),
    ...(onPluginCommand && pluginCommands?.add.length ? pluginCommands.add.map((command): MenuEntry => ({ label: command.title, icon: <Plug size="sm" />, onSelect: () => onPluginCommand(command) })) : []),
    // 一行：在上面添加什么，下面的计划模式和命令。
    "separator",
    ...(canTogglePlanning ? [{ label: t("planMode.mode"), icon: <ClipboardList size="sm" />, checked: planning, onSelect: onTogglePlanning }] : []),
    { label: t("contextMenu.commandsAndSkills"), icon: <Sparkles size="sm" />, shortcut: "/", onSelect: () => openList("/") },
    ...(capabilities.plugins.some(offersMention) ? [{ label: t("contextMenu.mentionPlugin"), icon: <Plug size="sm" />, shortcut: "@", onSelect: () => openList("@") }] : []),
  ];

  return {
    open,
    handleKeyDown,
    button: <>
      <DropdownMenu placement="top-start" items={addItems} trigger={(props) => (
        <button
          {...props}
          className="icon-button composer-attach-button"
          type="button"
          disabled={disabled}
          aria-label={t("contextMenu.trigger")}
          title={t("contextMenu.trigger")}
        ><Plus size="md" /></button>
      )} />
      <input ref={filesInput} className="visually-hidden" type="file" multiple tabIndex={-1} aria-hidden="true" onChange={(event) => {
        const files = attachmentFiles([...(event.target.files ?? [])]);
        if (files.length) onFiles(files);
        event.target.value = "";
        input.current?.focus();
      }} />
    </>,
    overlay: open ? <ComposerContextMenu id={id} menuRef={menu} trigger={query?.trigger ?? "/"} items={items} selected={selectedIndex} onSelect={select} onHover={setSelected} usageLimits={query?.trigger === "/" ? usageLimits : undefined} /> : null,
    suggestions: open ? { id, activeId: items[selectedIndex] ? `${id}-${items[selectedIndex].id}` : undefined } : undefined,
  };
}

function ComposerContextMenu({ id, menuRef, trigger, items, selected, onSelect, onHover, usageLimits }: {
  id: string;
  trigger: "/" | "@" | "$";
  usageLimits?: AgentUsageLimit[];
  menuRef: RefObject<HTMLDivElement | null>;
  items: ContextMenuItem[];
  selected: number;
  onSelect: (item: ContextMenuItem) => void;
  onHover: (index: number) => void;
}) {
  const selectedItem = useRef<HTMLButtonElement>(null);
  // 菜单属于何处：其提示框。在对话框中，其身体滚动并剪辑它，菜单会翻过页面，在框旁。
  const place = useRef<HTMLSpanElement>(null);
  const [floating, setFloating] = useState(false);
  useLayoutEffect(() => {
    setFloating(Boolean(place.current?.closest(".prompt-box")?.closest(".ui-dialog")));
  }, []);
  useLayoutEffect(() => {
    const element = menuRef.current;
    const anchor = place.current?.closest(".prompt-box");
    if (!element || !anchor) return;
    // 浮吧的作曲者以它漂浮的区域为界。
    const pane = floating ? null : anchor.closest(".agent-body, .home-page, .dock-body");
    const content = floating ? null : anchor.closest(".desktop-window-content");
    const updateHeight = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const paneRect = pane?.getBoundingClientRect();
      const contentRect = content?.getBoundingClientRect();
      const top = Math.max(0, paneRect?.top ?? 0, contentRect?.top ?? 0);
      const bottom = Math.min(
        window.innerHeight,
        paneRect?.bottom ?? window.innerHeight,
        contentRect?.bottom ?? window.innerHeight,
      );
      const above = Math.max(0, anchorRect.top - top - 12);
      const below = Math.max(0, bottom - anchorRect.bottom - 12);
      // 包含一节标题、第一个选项和菜单编目。
      const minimumMenuHeight = 84;
      // 家庭作曲家坐在页面上，所以菜单会从下方掉下来；聊天者坐在下方，所以菜单会上升。无论哪种方式，菜单都取另一面，但两者不相适应。
      const wanted = Math.min(400, Math.max(minimumMenuHeight, element.scrollHeight));
      const preferBelow = anchor.classList.contains("prompt-box-home");
      const [first, second] = preferBelow ? [below, above] : [above, below];
      const firstSide = first >= wanted || (second < wanted && first >= second);
      const openInside = above < minimumMenuHeight && below < minimumMenuHeight;
      const openBelow = !openInside && (preferBelow ? firstSide : !firstSide);
      element.classList.toggle("is-below", openBelow);
      element.classList.toggle("is-inside", openInside);
      element.style.top = openInside ? `${Math.max(0, top - anchorRect.top + 6)}px` : "";
      element.style.maxHeight = `${Math.min(400, openInside
        ? Math.max(0, bottom - Math.max(top, anchorRect.top) - 12)
        : openBelow ? below : above)}px`;
      if (floating) {
        element.style.left = `${anchorRect.left}px`;
        element.style.width = `${anchorRect.width}px`;
        element.style.top = openInside ? `${Math.max(top, anchorRect.top) + 6}px` : openBelow ? `${anchorRect.bottom + 6}px` : "auto";
        element.style.bottom = openInside || openBelow ? "auto" : `${window.innerHeight - anchorRect.top + 6}px`;
      }
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(anchor);
    if (pane) observer.observe(pane);
    if (content) observer.observe(content);
    window.addEventListener("resize", updateHeight);
    window.addEventListener("scroll", updateHeight, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateHeight);
      window.removeEventListener("scroll", updateHeight, true);
    };
  }, [menuRef, items.length, floating]);
  useEffect(() => {
    const element = menuRef.current;
    const item = selectedItem.current;
    if (!element || !item) return;
    if (selected === 0) {
      element.scrollTop = 0;
      return;
    }
    const boundary = element.getBoundingClientRect();
    const row = item.getBoundingClientRect();
    if (row.top < boundary.top + 6) element.scrollTop -= boundary.top + 6 - row.top;
    else if (row.bottom > boundary.bottom - 6) element.scrollTop += row.bottom - boundary.bottom + 6;
  }, [selected, items[selected]?.id, menuRef]);

  const menu = <div ref={menuRef} id={id} className={`composer-command-menu composer-context-menu${floating ? " is-floating" : ""}`} role="listbox" aria-label={t(`contextMenu.list.${trigger === "/" ? "commands" : trigger === "@" ? "mentions" : "skills"}`)} onMouseDown={(event) => event.preventDefault()}>
    {items.length ? items.map((item, index) => <Fragment key={item.id}>
      {item.section !== items[index - 1]?.section ? <div className="composer-context-menu-section" role="presentation">{t(`contextMenu.section.${item.section}`)}</div> : null}
      <button
        ref={selected === index ? selectedItem : undefined}
        id={`${id}-${item.id}`}
        type="button"
        tabIndex={-1}
        role="option"
        aria-selected={selected === index}
        className={selected === index ? "is-selected" : undefined}
        title={[item.label, item.description, item.source].filter(Boolean).join(" · ")}
        onMouseEnter={() => onHover(index)}
        onClick={() => onSelect(item)}
      >
        <span className="composer-context-menu-icon">{item.action === "plan" ? <ClipboardList size="sm" /> : item.action === "compact" ? <FileText size="sm" /> : item.action === "later" ? <Clock size="sm" /> : item.action === "publish" ? <Share2 size="sm" /> : item.action === "skill" ? <Skill size="sm" /> : item.mention?.type === "plugin" ? <PluginGlyph plugin={item.mention.value} size={14} /> : item.pluginCommand ? <Plug size="sm" /> : <WandSparkles size="sm" />}</span>
        <span className={item.command ? "composer-context-menu-command" : undefined}>{item.command ? `/${item.command}` : item.label}</span>
        <small>{item.command ? item.label : item.description}</small>
      </button>
    </Fragment>) : <div className="composer-context-menu-empty" role="status">{t("contextMenu.noMatch")}</div>}
    {usageLimits?.length ? <div className="composer-context-menu-usage" role="status" aria-label={t("agentUsage.title")}><AgentUsageInline limits={usageLimits} compact /></div> : null}
    <div className="composer-context-menu-foot" aria-hidden="true"><Kbd>↑↓</Kbd>{t("contextMenu.keys.select")}<Kbd>↵</Kbd>{t("contextMenu.keys.use")}<Kbd>Esc</Kbd>{t("contextMenu.keys.close")}</div>
  </div>;
  return <>
    <span ref={place} hidden />
    {floating ? createPortal(menu, document.body) : menu}
  </>;
}
