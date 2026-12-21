import { act } from "react";
import { $createParagraphNode, $getRoot, $isElementNode, $isTextNode, type LexicalEditor } from "lexical";

/** PromptBox 的即时域，一个Lexical编辑器，以及如何作为一个人使用它。 */
export function promptField(scope: ParentNode = document): HTMLElement {
  return scope.querySelector<HTMLElement>(".prompt-editor")!;
}

function editorOf(scope: ParentNode): LexicalEditor {
  return (promptField(scope) as HTMLElement & { __lexicalEditor: LexicalEditor }).__lexicalEditor;
}

/** 字段的文字，每个芯片作为它的代号。 */
export function promptText(scope: ParentNode = document): string {
  return editorOf(scope).getEditorState().read(() => $getRoot().getTextContent());
}

/** 现场显示的芯片，由他们明显的名字。 */
export function promptChips(scope: ParentNode = document): string[] {
  return [...promptField(scope).querySelectorAll(".prompt-mention")].map((chip) => chip.textContent ?? "");
}

/** 将字段文字按打字方式替换为尾部的护目符。 */
export async function typePrompt(value: string, scope: ParentNode = document): Promise<void> {
  const editor = editorOf(scope);
  await act(async () => {
    editor.update(() => {
      const root = $getRoot();
      root.clear();
      const paragraph = $createParagraphNode();
      root.append(paragraph);
      paragraph.select().insertRawText(value);
    }, { discrete: true });
  });
}

/** 将护身符置于字段文字的位置，芯片计数作为它的符号。 */
export async function placeCaret(offset: number, scope: ParentNode = document): Promise<void> {
  const editor = editorOf(scope);
  await act(async () => {
    editor.update(() => {
      let remaining = offset;
      const paragraph = $getRoot().getFirstChild();
      if (!$isElementNode(paragraph)) return;
      const children = paragraph.getChildren();
      for (const [index, child] of children.entries()) {
        const length = child.getTextContentSize();
        if ($isTextNode(child) && remaining <= length) {
          child.select(remaining, remaining);
          return;
        }
        if (remaining === 0) {
          paragraph.select(index, index);
          return;
        }
        remaining -= length;
      }
      paragraph.select(children.length, children.length);
    }, { discrete: true });
  });
}

/** 按田间钥。 */
export async function pressKey(key: string, init: KeyboardEventInit = {}, scope: ParentNode = document): Promise<KeyboardEvent> {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => { promptField(scope).dispatchEvent(event); });
  return event;
}
