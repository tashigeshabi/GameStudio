import type { AssistantMessage } from "@earendil-works/pi-ai";

const THINKING_OPEN = "<thinking>";
const THINKING_CLOSE = "</thinking>";

type ScanResult = {
  visible: string;
  pending: boolean;
};

/**
 * 删除不慎嵌入助理文本块的思维。
 * 文本开头的块只被视为泄露思维，不完整块被逐字记录，因此部分提供者的反应不能默默丢失用户可见的文本。
 */
export function normalizeAssistantText(text: string): string {
  const scanned = scanAssistantText(text);
  return scanned.pending ? text : scanned.visible;
}

export function normalizeAssistantMessage(
  message: AssistantMessage,
): AssistantMessage {
  let changed = false;
  const content = message.content.map((block) => {
    if (block.type !== "text") return block;
    const text = normalizeAssistantText(block.text);
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  return changed ? { ...message, content } : message;
}

/**
 * 渐进地将一个文本块正常化，同时保留 UI 中不完整的打开或关闭对。
 * 呼叫者只发出返回的三角洲。
 * 如果以后的扫描取代了已经可见的文本，调用者应该使用 `text` 来更新当前项目，而不是将替换作为附件处理。
 */
export class AssistantTextStreamNormalizer {
  #raw = "";
  #visible = "";

  push(delta: string): string {
    this.#raw += delta;
    return this.#update(scanAssistantText(this.#raw));
  }

  finish(text = this.#raw): string {
    this.#raw = text;
    return this.#update({
      visible: normalizeAssistantText(text),
      pending: false,
    });
  }

  get text(): string {
    return this.#visible;
  }

  #update(next: ScanResult): string {
    // 扫描只能作为提供方附件显示更多文本到块。如果适配器替换部分内容，则不报告附件三角洲。调用者可以用 `text` 替换其当前项目。
    if (!next.visible.startsWith(this.#visible)) {
      this.#visible = next.visible;
      return "";
    }
    const delta = next.visible.slice(this.#visible.length);
    this.#visible = next.visible;
    return delta;
  }
}

function scanAssistantText(text: string): ScanResult {
  let rest = text;
  let visible = "";
  let removedThinking = false;

  while (true) {
    const opening = rest.match(/^(\s*)<thinking>/);
    if (!opening) {
      const trimmed = rest.replace(/^\s*/, "");
      if (trimmed.length > 0 && THINKING_OPEN.startsWith(trimmed))
        return { visible, pending: true };
      if (rest.length === 0) return { visible, pending: false };
      if (trimmed.length === 0)
        return { visible: `${visible}${rest}`, pending: !removedThinking };
      return { visible: `${visible}${rest}`, pending: false };
    }

    const close = rest.indexOf(THINKING_CLOSE, opening[0].length);
    if (close < 0) return { visible, pending: true };
    removedThinking = true;
    rest = rest.slice(close + THINKING_CLOSE.length);
  }
}
