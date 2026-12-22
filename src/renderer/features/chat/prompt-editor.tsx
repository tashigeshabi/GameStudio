import { createContext, useContext, useEffect, useImperativeHandle, useRef, type AriaAttributes, type ReactNode, type Ref } from "react";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import {
  $createLineBreakNode,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  DecoratorNode,
  KEY_DOWN_COMMAND,
  type LexicalNode,
  type NodeKey,
  type PointType,
  type SerializedLexicalNode,
  type Spread,
} from "lexical";
import type { ConversationCapabilities, PluginMention } from "@/shared/contracts/contracts.js";
import { pluginMentionRanges } from "@/shared/plugins/plugins.js";
import { skillMentionRanges } from "@/shared/agent/skill-mentions.js";
import { skillDisplayName } from "./composer-mentions.js";
import { WandSparkles } from "@/renderer/icons.js";
import { PluginMentionGlyph } from "@/renderer/features/plugin/plugin-icons.js";

/** 父方能对字段做什么，以文本的位置进行。 */
export interface PromptInput {
  /** 专注田野，给与 `cursor` 时的护身符。 */
  focus(cursor?: number): void;
  /** 节点是球场还是球场内部。 */
  contains(node: Node | null): boolean;
}

export interface PromptSelection {
  start: number;
  end: number;
}

type Mention =
  | { kind: "plugin"; token: string; mention: PluginMention }
  | { kind: "skill"; token: string; name: string };

type SerializedMentionNode = Spread<{ mention: Mention }, SerializedLexicalNode>;

const PluginsContext = createContext<ConversationCapabilities["plugins"]>([]);

/**
 * 一个插件或 Skill 的提示名称，以本身显示并编辑为一体。它的文本是提示的提示符（`@Name` 或 `$name`），因此字段的文本是发送的提示。
 */
class MentionNode extends DecoratorNode<ReactNode> {
  __mention: Mention;

  static getType(): string {
    return "prompt-mention";
  }

  static clone(node: MentionNode): MentionNode {
    return new MentionNode(node.__mention, node.__key);
  }

  static importJSON(serialized: SerializedMentionNode): MentionNode {
    return new MentionNode(serialized.mention);
  }

  constructor(mention: Mention, key?: NodeKey) {
    super(key);
    this.__mention = mention;
  }

  exportJSON(): SerializedMentionNode {
    return { ...super.exportJSON(), mention: this.__mention };
  }

  createDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = "prompt-mention-node";
    return element;
  }

  updateDOM(): false {
    return false;
  }

  getTextContent(): string {
    return this.__mention.token;
  }

  isInline(): true {
    return true;
  }

  // 护身符踩过一个芯片，后空格将其整体移除，而不用先选择。
  isKeyboardSelectable(): false {
    return false;
  }

  decorate(): ReactNode {
    return <MentionChip mention={this.__mention} />;
  }
}

function MentionChip({ mention }: { mention: Mention }) {
  const plugins = useContext(PluginsContext);
  return <span className="prompt-mention" data-mention={mention.kind} title={mention.token}>
    {mention.kind === "plugin"
      ? <PluginMentionGlyph mention={mention.mention} plugins={plugins} size={13} />
      : <WandSparkles size="sm" aria-hidden="true" />}
    <span>{mention.kind === "plugin" ? mention.mention.displayName : skillDisplayName(mention.name)}</span>
  </span>;
}

/**
 * 将插件和技能命名为芯片的纯文本提示字段。其值会保留提示字符串；芯片是字段如何显示其中的符号，所以调用者会像以前一样编辑和发送文本。
 */
export function PromptEditor({ value, onChange, onSelectionChange, onKeyDown, mentions = [], plugins = [], skills = [], placeholder, disabled = false, readOnly = false, inputRef, className, aria }: {
  value: string;
  onChange: (value: string) => void;
  onSelectionChange?: (cursor: number) => void;
  /** 在字段处理键之前运行； true 当键被使用时运行。 */
  onKeyDown?: (event: KeyboardEvent, selection: PromptSelection) => boolean;
  /** 插入文本提及，以芯片形式显示。 */
  mentions?: readonly PluginMention[];
  /** 已安装的插件，用于上述的图标。 */
  plugins?: ConversationCapabilities["plugins"];
  /** 智能体技能；其中 `$name` 显示为芯片。 */
  skills?: readonly string[];
  placeholder: string;
  disabled?: boolean;
  /** 保持字段的焦点，而不能编辑，与 `disabled` 不同。 */
  readOnly?: boolean;
  inputRef?: Ref<PromptInput>;
  className?: string;
  aria?: AriaAttributes;
}) {
  return (
    <LexicalComposer initialConfig={{
      namespace: "prompt",
      nodes: [MentionNode],
      editable: !disabled,
      onError: (error) => { throw error; },
      editorState: () => setText(value, tokenRanges(value, mentions, skills)),
    }}>
      <PluginsContext.Provider value={plugins}>
        <PlainTextPlugin
          contentEditable={<ContentEditable
            className={`prompt-editor nokey${className ? ` ${className}` : ""}`}
            aria-placeholder={placeholder}
            placeholder={<div className="prompt-editor-placeholder" aria-hidden="true">{placeholder}</div>}
            aria-disabled={disabled || undefined}
            aria-readonly={readOnly || undefined}
            aria-multiline
            role="textbox"
            spellCheck
            {...aria}
          />}
          ErrorBoundary={LexicalErrorBoundary}
        />
      </PluginsContext.Provider>
      <HistoryPlugin />
      <PromptBridge value={value} onChange={onChange} onSelectionChange={onSelectionChange} onKeyDown={onKeyDown}
        mentions={mentions} skills={skills} disabled={disabled} readOnly={readOnly} inputRef={inputRef} />
    </LexicalComposer>
  );
}

/** 使编辑器和及时文本步调一致，双向，并回答字段。 */
function PromptBridge({ value, onChange, onSelectionChange, onKeyDown, mentions, skills, disabled, readOnly, inputRef }: {
  value: string;
  onChange: (value: string) => void;
  onSelectionChange?: (cursor: number) => void;
  onKeyDown?: (event: KeyboardEvent, selection: PromptSelection) => boolean;
  mentions: readonly PluginMention[];
  skills: readonly string[];
  disabled: boolean;
  readOnly: boolean;
  inputRef?: Ref<PromptInput>;
}) {
  const [editor] = useLexicalComposerContext();
  const latest = useRef({ onChange, onSelectionChange, onKeyDown, readOnly });
  latest.current = { onChange, onSelectionChange, onKeyDown, readOnly };
  // 编辑持有的东西：它的文本和里面的芯片，所以可以分辨出一个与外界的改变。
  const shown = useRef({ text: value, chips: chipKey(tokenRanges(value, mentions, skills)) });

  useImperativeHandle(inputRef, () => ({
    focus(cursor) {
      editor.focus();
      if (cursor !== undefined) editor.update(() => selectOffset(cursor));
    },
    contains: (node) => Boolean(node && editor.getRootElement()?.contains(node)),
  }), [editor]);

  useEffect(() => editor.setEditable(!disabled), [editor, disabled]);

  // 当文字在外侧更改时，或者当插件和技能已知的更改其哪些符号是芯片时，重新显示文字。打一个符号会留下文字，因此打字时的名字永远不会变成护身符下的芯片。
  const known = `${mentions.map((mention) => `${mention.marketplaceId}/${mention.name}/${mention.displayName}`).join("|")}\n${skills.join("|")}`;
  const shownKnown = useRef(known);
  useEffect(() => {
    if (editor.isComposing()) return;
    const ranges = tokenRanges(value, mentions, skills);
    const chips = chipKey(ranges);
    const knownChanged = shownKnown.current !== known;
    shownKnown.current = known;
    if (shown.current.text === value && (!knownChanged || shown.current.chips === chips)) return;
    const textChanged = shown.current.text !== value;
    shown.current = { text: value, chips };
    editor.update(() => {
      const selection = $getSelection();
      const cursor = $isRangeSelection(selection) ? Math.min(pointOffset(selection.focus), value.length) : undefined;
      setText(value, ranges);
      if (cursor !== undefined) selectOffset(cursor);
    }, { tag: textChanged ? "history-push" : "history-merge" });
  }, [editor, value, known]);

  useEffect(() => editor.registerUpdateListener(({ editorState }) => {
    editorState.read(() => {
      const text = textOf();
      const changed = text !== shown.current.text;
      shown.current = { text, chips: shownChips() };
      if (changed) latest.current.onChange(text);
      const selection = $getSelection();
      if ($isRangeSelection(selection)) latest.current.onSelectionChange?.(pointOffset(selection.focus));
    });
  }), [editor]);

  useEffect(() => editor.registerCommand(KEY_DOWN_COMMAND, (event) => {
    if (event.isComposing || event.keyCode === 229) return false;
    if (latest.current.readOnly) {
      if (!["Backspace", "Delete", "Enter", "Tab"].includes(event.key)) return false;
      event.preventDefault();
      return true;
    }
    const selection = editor.getEditorState().read(() => {
      const current = $getSelection();
      if (!$isRangeSelection(current)) return { start: 0, end: 0 };
      const [anchor, focus] = [pointOffset(current.anchor), pointOffset(current.focus)];
      return { start: Math.min(anchor, focus), end: Math.max(anchor, focus) };
    });
    return latest.current.onKeyDown?.(event, selection) ?? false;
  }, COMMAND_PRIORITY_CRITICAL), [editor]);

  // 仅读字段保持焦点，因此键不进入页面快捷键，但不会输入。Field一生的1 `block`：每通电话都新鲜出炉，它从未与听众匹配删除，每个字段的编辑都保留了自己的根部。
  useEffect(() => {
    const block = (event: Event) => {
      if (!latest.current.readOnly) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const events = ["beforeinput", "paste", "cut", "drop"] as const;
    const forget = editor.registerRootListener((root, previous) => {
      for (const type of events) previous?.removeEventListener(type, block, true);
      for (const type of events) root?.addEventListener(type, block, true);
    });
    return () => {
      forget();
      for (const type of events) editor.getRootElement()?.removeEventListener(type, block, true);
    };
  }, [editor]);

  return null;
}

type TokenRange = { start: number; end: number; mention: Mention };

function tokenRanges(value: string, mentions: readonly PluginMention[], skills: readonly string[]): TokenRange[] {
  const ranges: TokenRange[] = [
    ...pluginMentionRanges(value, mentions).map(({ start, end, mention }): TokenRange => ({
      start, end, mention: { kind: "plugin", token: value.slice(start, end), mention },
    })),
    ...skillMentionRanges(value, skills).map(({ start, end, name }): TokenRange => ({
      start, end, mention: { kind: "skill", token: value.slice(start, end), name },
    })),
  ].sort((left, right) => left.start - right.start);
  return ranges.filter((range, index) => index === 0 || range.start >= ranges[index - 1]!.end);
}

function chipKey(ranges: readonly { start: number; mention: Mention }[]): string {
  return ranges.map((range) => `${range.start}:${range.mention.kind}:${range.mention.token}`).join("|");
}

/** 编辑器显示的芯片，如 `chipKey` 所写的。 */
function shownChips(): string {
  const chips: { start: number; mention: Mention }[] = [];
  let offset = 0;
  for (const [index, block] of $getRoot().getChildren().entries()) {
    if (index > 0) offset += 1;
    for (const child of $isElementNode(block) ? block.getChildren() : []) {
      if (child instanceof MentionNode) chips.push({ start: offset, mention: child.__mention });
      offset += child.getTextContentSize();
    }
  }
  return chipKey(chips);
}

/** 将文本、其符号作为芯片填充编辑器，在一段中以整行换行符填充。 */
function setText(value: string, ranges: readonly TokenRange[]): void {
  const root = $getRoot();
  root.clear();
  const paragraph = $createParagraphNode();
  const appendText = (text: string) => text.split("\n").forEach((line, index) => {
    if (index > 0) paragraph.append($createLineBreakNode());
    if (line) paragraph.append($createTextNode(line));
  });
  let end = 0;
  for (const range of ranges) {
    appendText(value.slice(end, range.start));
    paragraph.append(new MentionNode(range.mention));
    end = range.end;
  }
  appendText(value.slice(end));
  root.append(paragraph);
}

function textOf(): string {
  return $getRoot().getChildren().map((block) => block.getTextContent()).join("\n");
}

/** 文字中一个点的位置，把每个芯片计为它的代号。 */
function pointOffset(point: PointType): number {
  const node = point.getNode();
  let offset = point.type === "text" ? point.offset : 0;
  if (point.type === "element" && $isElementNode(node)) {
    const children = node.getChildren().slice(0, point.offset);
    offset += children.reduce((total, child) => total + child.getTextContentSize(), 0);
    // 根下块各有一条线断。
    if (node === $getRoot()) offset += children.length;
  }
  for (let current: LexicalNode | null = node; current && current !== $getRoot(); current = current.getParent()) {
    const separator = current.getParent() === $getRoot() ? 1 : 0;
    for (let sibling = current.getPreviousSibling(); sibling; sibling = sibling.getPreviousSibling()) {
      offset += sibling.getTextContentSize() + separator;
    }
  }
  return offset;
}

/** 将护身符置于文本的位置；芯片内的一个会追随它。 */
function selectOffset(cursor: number): void {
  let remaining = Math.max(0, cursor);
  const blocks = $getRoot().getChildren();
  for (const [blockIndex, block] of blocks.entries()) {
    if (!$isElementNode(block)) continue;
    const size = block.getTextContentSize();
    if (remaining > size && blockIndex < blocks.length - 1) {
      remaining -= size + 1;
      continue;
    }
    const children = block.getChildren();
    for (const [index, child] of children.entries()) {
      const length = child.getTextContentSize();
      if ($isTextNode(child) && remaining <= length) {
        child.select(remaining, remaining);
        return;
      }
      if (remaining === 0) {
        block.select(index, index);
        return;
      }
      if (remaining < length) {
        block.select(index + 1, index + 1);
        return;
      }
      remaining -= length;
    }
    block.select(children.length, children.length);
    return;
  }
}
