import { sceneRange } from "../src/shared/contracts/scene-flow.js";
import { expect, it, vi } from "vitest";
import {
  WorkflowEngine,
  type WorkflowEvent,
} from "../src/daemon/modules/workflow/engine.js";
import type { Adapter, Graph } from "../src/shared/workflow/graph.js";

const asset: Adapter = {
  id: "source",
  kind: "tool",
  nodes: [
    {
      type: "source.glb",
      title: "Geometry",
      version: 1,
      inputs: {},
      output: { type: "model3d", format: "glb" },
    },
  ],
};
const graph: Graph = {
  version: 1,
  steps: [
    { id: "place", type: "unreal.place", inputs: { models: ["convert"] } },
    { id: "convert", type: "blender.convert", inputs: { models: ["read"] } },
    { id: "read", type: "source.glb" },
  ],
};
const approved = ["blender.convert", "unreal.place"];
it("connects an additional adapter to Blender and UE in dependency order", async () => {
  const events: WorkflowEvent[] = [];
  const runtime = new WorkflowEngine((e) => events.push(e));
  runtime.register(asset);
  expect(() => runtime.register(asset)).toThrow(/duplicate/);
  const result = await runtime.run(
    "p",
    "build",
    graph,
    {
      "source.glb": async () => "rock",
      "blender.convert": async ({ inputs }) => inputs.models![0] + ".fbx",
      "unreal.place": async ({ inputs }) => inputs.models![0],
    },
    { approved },
  );
  expect(result.get("place")).toBe("rock.fbx");
  expect(
    events.filter((e) => e.status === "running").map((e) => e.step),
  ).toEqual([undefined, "read", "convert", "place"]);
  expect(runtime.isBusy("p")).toBe(false);
});
it("validates format, cycle, IDs and approvals before starting a side effect", async () => {
  const runtime = new WorkflowEngine();
  const hit = vi.fn(async () => true);
  const handlers = { "wechat.resolve": hit, "wechat.upload": hit };
  await expect(
    runtime.run(
      "p",
      "publish",
      {
        version: 1,
        steps: [
          { id: "game", type: "wechat.resolve" },
          { id: "publish", type: "wechat.upload", inputs: { game: ["game"] } },
        ],
      },
      handlers,
    ),
  ).rejects.toThrow(/approval/);
  await expect(
    runtime.run(
      "p",
      "bad",
      {
        version: 1,
        steps: [
          { id: "asset", type: "unreal.sources" },
          { id: "place", type: "unreal.place", inputs: { models: ["asset"] } },
        ],
      },
      {},
    ),
  ).rejects.toThrow(/Incompatible/);
  await expect(
    runtime.run(
      "p",
      "cycle",
      {
        version: 1,
        steps: [
          { id: "a", type: "canvas.image", inputs: { sources: ["b"] } },
          { id: "b", type: "canvas.plugin", inputs: { sources: ["a"] } },
        ],
      },
      {},
    ),
  ).rejects.toThrow(/cycle/);
  await expect(
    runtime.run(
      "p",
      "duplicate",
      {
        version: 1,
        steps: [
          { id: "a", type: "canvas.image" },
          { id: "a", type: "canvas.image" },
        ],
      },
      {},
    ),
  ).rejects.toThrow(/Duplicate/);
  expect(hit).not.toHaveBeenCalled();
});
it("stops on failure and records the skipped dependency", async () => {
  const events: WorkflowEvent[] = [];
  const runtime = new WorkflowEngine((e) => events.push(e));
  runtime.register(asset);
  const place = vi.fn(async () => true);
  await expect(
    runtime.run(
      "p",
      "build",
      graph,
      {
        "source.glb": async () => true,
        "blender.convert": async () => {
          throw Error("bad model");
        },
        "unreal.place": place,
      },
      { approved },
    ),
  ).rejects.toThrow("bad model");
  expect(place).not.toHaveBeenCalled();
  expect(events.at(-2)).toMatchObject({ step: "place", status: "skipped" });
  expect(events.at(-1)?.status).toBe("failed");
  expect(runtime.isBusy("p")).toBe(false);
});
it("joins parallel branches and respects cancellation between stages", async () => {
  const runtime = new WorkflowEngine();
  const controller = new AbortController();
  const calls: string[] = [];
  const steps = [
    { id: "a", type: "canvas.image" },
    { id: "b", type: "canvas.image" },
    { id: "out", type: "canvas.plugin", inputs: { sources: ["b", "a"] } },
  ];
  const options = {
    concurrency: 2,
    approved: ["canvas.image", "canvas.plugin"],
    signal: controller.signal,
  };
  const result = await runtime.run(
    "p",
    "join",
    { version: 1, steps },
    {
      "canvas.image": async ({ step }) => {
        calls.push(step.id);
        await Promise.resolve();
        expect(calls).toHaveLength(2);
        return step.id;
      },
      "canvas.plugin": async ({ inputs }) => inputs.sources,
    },
    options,
  );
  expect(result.get("out")).toEqual(["b", "a"]);
  controller.abort();
  await expect(
    runtime.run(
      "p",
      "cancel",
      { version: 1, steps },
      { "canvas.image": async () => true, "canvas.plugin": async () => true },
      options,
    ),
  ).rejects.toThrow();
  expect(runtime.isBusy("p")).toBe(false);
});

it("rejects invalid checkpoints and stops at a selected scene stage", async () => {
  expect(() => sceneRange("unknown", 0)).toThrow();
  expect(() => sceneRange("import", 3)).toThrow();
  expect(() => sceneRange("play", -1)).toThrow();
  const events: WorkflowEvent[] = [];
  const runtime = new WorkflowEngine((e) => events.push(e));
  const cached = new Map([
    ["sources", "oak.glb"],
    ["blender", "oak.fbx"],
  ]);
  const convert = vi.fn(async () => null);
  const output = await runtime.run(
    "p",
    "scene.build",
    { version: 1, steps: sceneRange("import", 2) },
    {
      "unreal.sources": convert,
      "blender.convert": convert,
      "unreal.place": async ({ inputs }) => inputs.models![0],
    },
    { cached, approved },
  );
  expect(output.get("import")).toBe("oak.fbx");
  expect(convert).not.toHaveBeenCalled();
  expect(
    events.filter((e) => e.status === "reused").map((e) => e.step),
  ).toEqual(["sources", "blender"]);
  expect(output.has("verify")).toBe(false);
});
