import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnedPlaytestDriver } from "../src/daemon/modules/preview/owned-playtest.js";
import { PluginGameRuntime, type PluginGameHooks } from "../src/daemon/modules/plugin/plugin-game-runtime.js";
import type { GameUseHookInput } from "../src/shared/contracts/extension-host-protocol.js";
import { PluginGameBridge } from "../src/daemon/modules/plugin/plugin-game-bridge.js";
import { WEB_GAME_USE_CAPABILITIES, type GameRuntimeAdapter, type PlaytestRequest, type PluginGameUseSpec } from "../src/shared/preview/playtest.js";

const PROVIDER = "ohmygame/maker:maker";
const TARGET = { runtime: "plugin", provider: PROVIDER, projectPath: "/game" } as const;

let folder: string;
let temporary: string;
let image: Buffer;
beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "omg-plugin-game-"));
  temporary = path.join(folder, "captures");
  await mkdir(temporary);
  // 上面有东西的框比模型读得大。
  image = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#204080" } })
    .composite([{ input: await sharp({ create: { width: 600, height: 300, channels: 3, background: "#f0c020" } }).png().toBuffer(), left: 200, top: 200 }])
    .png()
    .toBuffer();
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

/** 运行时看到插件的本地代码，记录了它被问到什么。 */
function plugin(spec: PluginGameUseSpec = { operations: ["captureFrame"], maxFrame: 600 }) {
  const state = {
    calls: [] as GameUseHookInput[],
    generation: 1 as number | undefined,
    holds: 0,
    spec: spec as PluginGameUseSpec | undefined,
    write: async (output: string) => writeFile(output, image),
    /** 插件上说它抓住了什么。 */
    captured: (frame: number): unknown => ({ frame }),
    opened: 0,
    open: async (_signal?: AbortSignal): Promise<unknown> => ({ session: `plugin-session-${state.opened++}` }),
  };
  const hooks: PluginGameHooks = {
    call: async (input, signal) => {
      state.calls.push(input);
      if (input.operation === "open") return state.open(signal);
      if (input.operation === "captureFrame" || input.operation === "capture") {
        await state.write(input.output);
        return input.operation === "captureFrame" ? state.captured(input.frame) : {};
      }
      return {};
    },
    generation: async () => state.generation,
    hold: async () => {
      state.holds += 1;
      return () => { state.holds -= 1; };
    },
    current: async () => state.spec,
  };
  const runtime = new PluginGameRuntime({ provider: PROVIDER, version: "1.0.0", spec, hooks, temporaryDirectory: temporary });
  return { state, runtime };
}

async function open(runtime: PluginGameRuntime | OwnedPlaytestDriver) {
  const result = await runtime.request({ operation: "open", target: TARGET });
  if (result.operation !== "open") throw new Error("not opened");
  return result.snapshot.sessionId;
}

describe("plugin game runtime", () => {
  it("captures a frame of a fresh run, scaled to fit a model, and leaves no files behind", async () => {
    const { state, runtime } = plugin();
    const sessionId = await open(runtime);
    expect(sessionId).not.toBe("plugin-session-0");
    const result = await runtime.request({ operation: "captureFrame", sessionId, frame: 240 });
    if (result.operation !== "captureFrame") throw new Error("no capture");
    expect(result.capture).toMatchObject({
      sessionId,
      mediaType: "image/jpeg",
      width: 1568,
      height: 784,
      sourceWidth: 2000,
      sourceHeight: 1000,
      source: "fresh-run",
      frame: 240,
      analysis: { likelyBlank: false },
    });
    expect((await sharp(Buffer.from(result.capture.data, "base64")).metadata()).format).toBe("jpeg");
    // 插件被请求为自己的会话，并写到应用选择的地方。
    expect(state.calls[1]).toMatchObject({ operation: "captureFrame", session: "plugin-session-0", frame: 240 });
    expect(path.dirname((state.calls[1] as { output: string }).output)).toMatch(/ohmygame-capture-/);
    expect(await readdir(temporary)).toEqual([]);
  });

  it("reports a blank frame and passes on what the plugin said about it, cut short", async () => {
    const { state, runtime } = plugin();
    image = await sharp({ create: { width: 320, height: 240, channels: 3, background: "#000" } }).png().toBuffer();
    state.captured = () => ({ frame: 420, notes: `  Still loading. ${"x".repeat(3_000)}` });
    const sessionId = await open(runtime);
    const result = await runtime.request({ operation: "captureFrame", sessionId, frame: 240 });
    if (result.operation !== "captureFrame") throw new Error("no capture");
    expect(result.capture.analysis.likelyBlank).toBe(true);
    expect(result.capture).not.toHaveProperty("sourceWidth");
    // 插件在游戏加载时可能已经移动到后置框。
    expect(result.capture.frame).toBe(420);
    expect(result.capture.notes).toMatch(/^Still loading\./);
    expect(result.capture.notes).toHaveLength(2_000);
  });

  it("refuses what the type doesn't declare and frames past its limit, without asking the plugin", async () => {
    const { state, runtime } = plugin();
    const sessionId = await open(runtime);
    for (const request of [
      { operation: "capture", sessionId },
      { operation: "inspect", sessionId },
      { operation: "act", sessionId, actions: [{ type: "wait", milliseconds: 10 }] },
      { operation: "recordStart", sessionId, projectId: "p" },
    ] satisfies PlaytestRequest[])
      await expect(runtime.request(request)).rejects.toThrow("does not support");
    await expect(runtime.request({ operation: "captureFrame", sessionId, frame: 601 })).rejects.toThrow("from 1 to 600");
    await expect(runtime.request({ operation: "captureFrame", sessionId, frame: 1.5 })).rejects.toThrow("whole number");
    await expect(runtime.request({ operation: "open", target: { ...TARGET, provider: "someone/else:type" } })).rejects.toThrow(`opens ${PROVIDER}`);
    expect(state.calls).toHaveLength(1);
  });

  it("stops offering an operation the project's version no longer declares", async () => {
    const { state, runtime } = plugin();
    const sessionId = await open(runtime);
    state.spec = { operations: ["capture"] };
    await expect(runtime.request({ operation: "captureFrame", sessionId, frame: 10 })).rejects.toThrow("no longer supports captureFrame");
    state.spec = undefined;
    await expect(runtime.request({ operation: "open", target: TARGET })).rejects.toThrow("no longer supports open");
    expect(state.calls).toHaveLength(1);
  });

  it("keeps the plugin's host running while a session is open", async () => {
    const { state, runtime } = plugin();
    const sessionId = await open(runtime);
    expect(state.holds).toBe(1);
    await runtime.request({ operation: "close", sessionId });
    expect(state.holds).toBe(0);
    expect(state.calls.at(-1)).toEqual({ operation: "close", session: "plugin-session-0" });
    await expect(runtime.request({ operation: "captureFrame", sessionId, frame: 1 })).rejects.toThrow("not found");
  });

  it("ends the sessions of a host that restarted, without asking the new one about them", async () => {
    const { state, runtime } = plugin();
    const sessionId = await open(runtime);
    state.generation = 2;
    await expect(runtime.request({ operation: "captureFrame", sessionId, frame: 1 })).rejects.toThrow("restarted");
    expect(state.holds).toBe(0);
    await expect(runtime.request({ operation: "captureFrame", sessionId, frame: 1 })).rejects.toThrow("not found");
    // 关闭另一个乏味的会话也没有到达新的主机。
    state.generation = 3;
    const stale = await open(runtime);
    state.generation = 4;
    const calls = state.calls.length;
    await runtime.request({ operation: "close", sessionId: stale });
    expect(state.calls).toHaveLength(calls);
    expect(state.holds).toBe(0);
  });

  it("closes a session the plugin opened after the call was cancelled", async () => {
    const { state, runtime } = plugin();
    let finish!: () => void;
    state.open = () => new Promise((resolve) => { finish = () => resolve({ session: "late" }); });
    const controller = new AbortController();
    const opening = runtime.request({ operation: "open", target: TARGET }, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    // 尽管插件打开了，但马上放弃。
    await expect(opening).rejects.toThrow();
    finish();
    await vi.waitFor(() => expect(state.calls.at(-1)).toEqual({ operation: "close", session: "late" }));
    expect(state.holds).toBe(0);
  });

  it("closes a session that finishes opening after the runtime closed", async () => {
    const { state, runtime } = plugin();
    let finish!: () => void;
    state.open = () => new Promise((resolve) => { finish = () => resolve({ session: "late" }); });
    const opening = runtime.request({ operation: "open", target: TARGET });
    await new Promise((resolve) => setTimeout(resolve, 10));
    runtime.close();
    finish();
    await expect(opening).rejects.toThrow("closed");
    expect(state.calls.at(-1)).toEqual({ operation: "close", session: "late" });
    expect(state.holds).toBe(0);
  });

  it("refuses a capture that isn't an image, is a link, or is missing, and cleans up after each", async () => {
    const { state, runtime } = plugin();
    const sessionId = await open(runtime);
    state.write = (output) => writeFile(output, "not an image");
    await expect(runtime.request({ operation: "captureFrame", sessionId, frame: 1 })).rejects.toThrow();
    state.write = async () => {};
    await expect(runtime.request({ operation: "captureFrame", sessionId, frame: 1 })).rejects.toThrow();
    if (process.platform !== "win32") {
      const elsewhere = path.join(folder, "elsewhere.png");
      await writeFile(elsewhere, image);
      state.write = (output) => symlink(elsewhere, output);
      await expect(runtime.request({ operation: "captureFrame", sessionId, frame: 1 })).rejects.toThrow();
    }
    expect(await readdir(temporary)).toEqual([]);
  });

  it("says which plugin failed when its hook throws", async () => {
    const { state, runtime } = plugin();
    state.open = async () => { throw new Error("Prepare TapTap Maker first"); };
    await expect(runtime.request({ operation: "open", target: TARGET })).rejects.toThrow(`${PROVIDER} could not open the game: Prepare TapTap Maker first`);
    state.open = async () => ({});
    await expect(runtime.request({ operation: "open", target: TARGET })).rejects.toThrow("without naming its session");
    expect(state.holds).toBe(0);
  });

  it("limits the sessions open in a project", async () => {
    const { runtime } = plugin();
    for (let index = 0; index < 4; index++) await open(runtime);
    await expect(open(runtime)).rejects.toThrow("At most 4");
  });

  it("counts opens under way towards the limit", async () => {
    const { runtime } = plugin();
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => open(runtime)));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(4);
  });

  it("closes a session left unused", async () => {
    const { state } = plugin();
    const spec: PluginGameUseSpec = { operations: ["captureFrame"], maxFrame: 600 };
    const runtime = new PluginGameRuntime({
      provider: PROVIDER,
      version: "1.0.0",
      spec,
      idleMs: 20,
      temporaryDirectory: temporary,
      hooks: {
        call: async (input) => {
          state.calls.push(input);
          return input.operation === "open" ? { session: "idle" } : {};
        },
        generation: async () => 1,
        hold: async () => { state.holds += 1; return () => { state.holds -= 1; }; },
        current: async () => spec,
      },
    });
    await open(runtime);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(state.calls.at(-1)).toEqual({ operation: "close", session: "idle" });
    expect(state.holds).toBe(0);
  });

  it("keeps each conversation to the sessions it opened", async () => {
    const { runtime } = plugin();
    const mine = new OwnedPlaytestDriver(runtime);
    const theirs = new OwnedPlaytestDriver(runtime);
    const sessionId = await open(mine);
    await expect(theirs.request({ operation: "captureFrame", sessionId, frame: 1 })).rejects.toThrow("does not belong");
    await theirs.cleanup();
    expect((await mine.request({ operation: "captureFrame", sessionId, frame: 1 })).operation).toBe("captureFrame");
  });

  it("lets a conversation close a session that already ended", async () => {
    const { state, runtime } = plugin();
    const mine = new OwnedPlaytestDriver(runtime);
    const sessionId = await open(mine);
    state.generation = 2;
    await expect(mine.request({ operation: "captureFrame", sessionId, frame: 1 })).rejects.toThrow("restarted");
    expect(await mine.request({ operation: "close", sessionId })).toEqual({ operation: "close" });
    await expect(mine.request({ operation: "close", sessionId })).rejects.toThrow("does not belong");
  });
});

describe("plugin game bridge", () => {
  /** 这个项目的网页游戏，记录了它要问什么。 */
  function webGame() {
    const requests: PlaytestRequest[] = [];
    let opened = 0;
    const runtime: GameRuntimeAdapter = {
      available: true,
      capabilities: { ...WEB_GAME_USE_CAPABILITIES, input: ["pointer"] },
      close: () => {},
      request: async (request) => {
        requests.push(request);
        if (request.operation === "open") return { operation: "open", snapshot: { sessionId: `web-${++opened}`, runtime: "web", capabilities: WEB_GAME_USE_CAPABILITIES } };
        if (request.operation === "recordStart") return { operation: "recordStart", sessionId: request.sessionId, maxSeconds: 60 };
        const snapshot = (sessionId: string) => ({ sessionId, runtime: "web" as const, capabilities: WEB_GAME_USE_CAPABILITIES });
        if (request.operation === "reload" || request.operation === "network") return { operation: request.operation, snapshot: snapshot(request.sessionId) };
        if (request.operation === "actTogether")
          return { operation: "actTogether", snapshots: request.players.map((player) => snapshot(player.sessionId)), timing: { elapsedMs: 1, players: [] } };
        if (request.operation === "close" || request.operation === "closeAll") return { operation: request.operation };
        throw new Error(`unexpected ${request.operation}`);
      },
    };
    return { requests, runtime };
  }
  const caller = (plugin = "acme/tester", generation = 1) => ({ folder: "/game", plugin, generation });
  const signal = () => new AbortController().signal;

  it("plays the project's game for a plugin, within what the runtime takes", async () => {
    const { requests, runtime } = webGame();
    const bridge = new PluginGameBridge(async () => ({ projectId: "p", runtime, target: async () => ({ runtime: "web", url: "http://127.0.0.1:43123/" }) }));
    const snapshot = await bridge.handle(caller(), { operation: "open" }, signal()) as { sessionId: string };
    expect(requests[0]).toEqual({ operation: "open", target: { runtime: "web", url: "http://127.0.0.1:43123/" }, viewport: { width: 1280, height: 720 } });
    // 录音说是哪个插件做的。
    expect(await bridge.handle(caller(), { operation: "recordStart", session: snapshot.sessionId }, signal())).toEqual({ maxSeconds: 60 });
    expect(requests[1]).toEqual({ operation: "recordStart", sessionId: snapshot.sessionId, projectId: "p", title: "acme/tester playtest" });
    await expect(bridge.handle(caller(), { operation: "act", session: snapshot.sessionId, actions: [{ type: "press", key: "Space" }] }, signal())).rejects.toThrow("keyboard");
    await expect(bridge.handle(caller(), { operation: "act", session: snapshot.sessionId, actions: [] }, signal())).rejects.toThrow("1 to 20 actions");
    await expect(bridge.handle(caller(), { operation: "captureFrame", session: snapshot.sessionId, frame: 1 }, signal())).rejects.toThrow("can't captureFrame");
    expect(requests).toHaveLength(2);
  });

  it("reloads a web game, takes it off line and back, and plays several of the plugin's sessions at once", async () => {
    const { requests, runtime } = webGame();
    const bridge = new PluginGameBridge(async () => ({ projectId: "p", runtime, target: async () => ({ runtime: "web", url: "http://127.0.0.1:43123/" }) }));
    const first = await bridge.handle(caller(), { operation: "open", networkControl: true }, signal()) as { sessionId: string };
    expect(requests[0]).toMatchObject({ operation: "open", networkControl: true });
    const second = await bridge.handle(caller(), { operation: "open", path: "/?room=2" }, signal()) as { sessionId: string };
    expect(requests[1]).toMatchObject({ target: { runtime: "web", url: "http://127.0.0.1:43123/?room=2" } });
    expect(requests[1]).not.toHaveProperty("networkControl");
    await expect(bridge.handle(caller(), { operation: "open", path: "https://example.com/" }, signal())).rejects.toThrow("inside the current project preview");

    expect(await bridge.handle(caller(), { operation: "reload", session: first.sessionId }, signal())).toMatchObject({ sessionId: first.sessionId });
    expect(await bridge.handle(caller(), { operation: "network", session: first.sessionId, online: false }, signal())).toMatchObject({ sessionId: first.sessionId });
    expect(requests.slice(2)).toEqual([{ operation: "reload", sessionId: first.sessionId }, { operation: "network", sessionId: first.sessionId, online: false }]);
    await expect(bridge.handle(caller(), { operation: "network", session: first.sessionId } as never, signal())).rejects.toThrow("online must be");

    const click = { type: "click", target: { x: 1, y: 1 } } as const;
    const snapshots = await bridge.handle(caller(), { operation: "actTogether", players: [{ session: first.sessionId, actions: [click] }, { session: second.sessionId, actions: [click] }] }, signal());
    expect(snapshots).toMatchObject([{ sessionId: first.sessionId }, { sessionId: second.sessionId }]);
    expect(requests.at(-1)).toEqual({ operation: "actTogether", players: [{ sessionId: first.sessionId, actions: [click] }, { sessionId: second.sessionId, actions: [click] }] });
    // 只有不同的会话，游戏会采取什么行动。
    await expect(bridge.handle(caller(), { operation: "actTogether", players: [{ session: first.sessionId, actions: [click] }, { session: first.sessionId, actions: [click] }] }, signal())).rejects.toThrow("different sessions");
    await expect(bridge.handle(caller(), { operation: "actTogether", players: [{ session: first.sessionId, actions: [{ type: "press", key: "Space" }] }, { session: second.sessionId, actions: [click] }] }, signal())).rejects.toThrow("keyboard");
    await expect(bridge.handle(caller("acme/other"), { operation: "actTogether", players: [{ session: first.sessionId, actions: [click] }, { session: second.sessionId, actions: [click] }] }, signal())).rejects.toThrow("does not belong");
  });

  it("reloads and controls the network of web games only", async () => {
    const { runtime } = plugin();
    const bridge = new PluginGameBridge(async () => ({ projectId: "p", runtime, provider: PROVIDER, target: async () => TARGET }));
    await expect(bridge.handle(caller(), { operation: "open", networkControl: true }, signal())).rejects.toThrow("can't control the network");
    await expect(bridge.handle(caller(), { operation: "open", path: "/level-2" }, signal())).rejects.toThrow("can't open a path");
    await expect(bridge.handle(caller(), { operation: "reload", session: "s" }, signal())).rejects.toThrow("can't reload");
    await expect(bridge.handle(caller(), { operation: "network", session: "s", online: false }, signal())).rejects.toThrow("can't control the network");
  });

  it("keeps each plugin, and each start of its host, to the sessions it opened", async () => {
    const { requests, runtime } = webGame();
    const bridge = new PluginGameBridge(async () => ({ projectId: "p", runtime, target: async () => ({ runtime: "web", url: "http://127.0.0.1:43123/" }) }));
    const { sessionId } = await bridge.handle(caller(), { operation: "open" }, signal()) as { sessionId: string };
    await expect(bridge.handle(caller("acme/other"), { operation: "close", session: sessionId }, signal())).rejects.toThrow("does not belong");
    await expect(bridge.handle(caller("acme/tester", 2), { operation: "close", session: sessionId }, signal())).rejects.toThrow("does not belong");
    // 另一个卸载插件的插件会让它打开；它自己的主机会停止关闭它。
    bridge.release({ folder: "/game", generation: 1, plugin: "acme/other" });
    bridge.release({ folder: "/game", generation: 1 });
    await vi.waitFor(() => expect(requests.at(-1)).toEqual({ operation: "close", sessionId }));
    await expect(bridge.handle(caller(), { operation: "close", session: sessionId }, signal())).rejects.toThrow("does not belong");
  });

  it("won't let a plugin play the game it runs itself", async () => {
    const { runtime } = plugin();
    const bridge = new PluginGameBridge(async () => ({ projectId: "p", runtime, provider: PROVIDER, target: async () => TARGET }));
    await expect(bridge.handle(caller("ohmygame/maker"), { operation: "open" }, signal())).rejects.toThrow("runs this project's game itself");
    expect(await bridge.handle(caller("acme/tester"), { operation: "open" }, signal())).toMatchObject({ runtime: "plugin" });
  });

  it("says when the project has no game to play", async () => {
    const bridge = new PluginGameBridge(async () => undefined);
    await expect(bridge.handle(caller(), { operation: "open" }, signal())).rejects.toThrow("no game");
  });
});
