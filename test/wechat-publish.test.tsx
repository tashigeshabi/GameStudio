// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProjectPublishMenu } from "../src/renderer/features/project/project-publish-menu.js";
import { getWeChatStatus } from "@/renderer/api/platforms/wechat.js";
import * as api from "@/renderer/api/core/request.js";

it("keeps upload separate from the offline check and requires an AppID", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const post = vi.spyOn(api, "request").mockResolvedValue({ ok: true });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    const original = vi.fn();
    const render = (enabled: boolean) =>
      act(async () =>
        root.render(
          <ProjectPublishMenu
            items={[
              { label: "Community", onSelect: original },
              "separator",
              { label: "Export Web" },
              { label: "Plugin" },
            ]}
            wechat={
              enabled ? { id: "demo", folder: "D:/My Game/build/wechatgame", busy: false, tools: true } : undefined
            }
            trigger={(props) => <button {...props}>Publish</button>}
          />,
        ),
      );
    const menu = () =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      );
    await render(false);
    await act(async () => host.querySelector("button")!.click());
    expect(menu().map((item) => item.textContent)).toEqual([
      "Community",
      "Export Web",
      "Plugin",
    ]);
    await act(async () => menu()[0]!.click());
    expect(original).toHaveBeenCalledOnce();
    await render(true);
    expect(host.querySelectorAll("button")).toHaveLength(1);
    await act(async () => host.querySelector("button")!.click());
    expect(menu().map((item) => item.textContent)).toEqual([
      "Community",
      "Export Web",
      "Plugin",
      "WeChat release",
    ]);
    await act(async () => menu()[3]!.click());
    expect(menu()).toHaveLength(0);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("D:/My Game/build/wechatgame");
    const btn = (name: string) =>
      Array.from(dialog.querySelectorAll("button")).find(
        (b) => b.textContent === name,
      )!;
    expect(btn("Upload dev build").disabled).toBe(true);
    await act(async () => btn("Check files").click());
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe("/projects/demo/wechat-game");
    expect(JSON.parse(String(post.mock.calls[0][1]?.body)).action).toBe(
      "check",
    );
    const input = dialog.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "wx0123456789abcdef");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(btn("Upload dev build").disabled).toBe(false);
    await act(async () => btn("Upload dev build").click());
    expect(JSON.parse(String(post.mock.calls[1][1]?.body))).toEqual({
      action: "upload",
      appid: "wx0123456789abcdef",
      version: "0.1.0",
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("encodes the project ID when reading WeChat status", async () => {
  const read = vi.spyOn(api, "request").mockResolvedValue({ enabled: false });
  try {
    await expect(getWeChatStatus("A/B 1")).resolves.toEqual({ enabled: false });
    expect(read).toHaveBeenCalledWith("/projects/A%2FB%201/wechat-game");
  } finally {
    read.mockRestore();
  }
});
