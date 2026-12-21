// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FloatingChat } from "../src/renderer/features/chat/floating-chat.js";

let root: ReturnType<typeof createRoot>, container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const thread = (since: number) => <p className="since">{since}</p>;
const button = (label: string) => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;

it("shows the turns that arrive after it opens, the latest three at most, and folds to a pill", async () => {
  const onExpand = vi.fn();
  const input = document.createElement("div");
  const prompt = document.createElement("textarea");
  input.append(prompt);
  const render = (turnCount: number, props: { running?: boolean; attention?: boolean } = {}) => act(async () => root.render(
    <FloatingChat turnCount={turnCount} thread={thread} running={props.running ?? false} attention={props.attention ?? false} onExpand={onExpand} input={input} />,
  ));
  await render(5);
  expect(container.querySelector(".floating-chat-input")!.contains(prompt)).toBe(true);
  // 休息时它会告诉这个区域它漂浮在它需要多少房间。
  expect(container.style.getPropertyValue("--floating-chat-clearance")).toMatch(/^\d+px$/);
  // 打开前的轮次留在聊天板上。
  expect(container.querySelector(".since")).toBeNull();
  await render(6);
  expect(container.querySelector(".since")?.textContent).toBe("5");
  await render(10);
  expect(container.querySelector(".since")?.textContent).toBe("7");
  // 恢复到较早的轮次，线程从那里重新开始。
  await render(2);
  expect(container.querySelector(".since")).toBeNull();
  await render(3);
  expect(container.querySelector(".since")?.textContent).toBe("2");

  await act(async () => button("Open in the chat panel").click());
  expect(onExpand).toHaveBeenCalledOnce();

  // 折叠，输入保留在栏内，隐藏，所以所打的字被保存。
  prompt.value = "half a thought";
  await act(async () => button("Fold").click());
  expect(container.querySelector<HTMLElement>(".floating-chat-input")!.hidden).toBe(true);
  expect(input.isConnected && prompt.value).toBe("half a thought");
  await render(3, { running: true });
  expect(container.querySelector(".floating-chat-pill")?.textContent).toBe("Working…");
  // 等待答案的东西会把它呈现出来。
  await render(3, { running: true, attention: true });
  expect(container.querySelector<HTMLElement>(".floating-chat-input")!.hidden).toBe(false);

  // 已经消失，让聊天板回不来。
  await act(async () => root.render(null));
  expect(container.contains(input)).toBe(false);
  expect(input.closest(".dock-parking")).not.toBeNull();
  expect(container.style.getPropertyValue("--floating-chat-clearance")).toBe("");
});
