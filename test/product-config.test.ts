import {choices,gameDescriptor} from "../src/shared/project/creation.js";
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { appName, brand, creationInput, enabledTypes } from "../src/shared/config/index.js";

it("exposes just the enabled kinds, in file order, without changing general games", () => {
  const settings = { "web-game": true, "wechat-game": true, "asset-canvas": false, general: false };
  expect(enabledTypes(settings)).toEqual(["web-game", "wechat-game"]);
  expect(creationInput("general")).toEqual({ type: "general" });
  expect(creationInput("wechat-game")).toEqual({ type: "general", wechatGame: true });
  expect(() => enabledTypes({ ...settings, "web-game": false, "wechat-game": false })).toThrow();
});

it("ships the brand and project config with desktop builds", () => {
  const config = createRequire(import.meta.url)("../electron-builder.cjs");
  expect(config.productName).toBe(appName);
  expect(config.appId).toBe(brand.desktop.appId);
  expect(config.win.artifactName).toContain(brand.desktop.installerName || brand.name);
  expect(config.files).toEqual(expect.arrayContaining(["config/brand.json", "config/features.json", "config/project-types.json", "config/platforms/wechat.json"]));
  expect(readFileSync(new URL("../config/" + brand.logo.source, import.meta.url), "utf8")).toContain("<svg");
});

it("filters creation paths by engine and rejects incompatible templates",()=>{
 expect(choices("javascript")).toEqual(["wechat-game"]);
 expect(choices("unreal")).toEqual(["unreal-game"]);
 expect(choices("unity")).toEqual([]);
 expect(()=>gameDescriptor("unreal-game")).toThrow();
 expect(()=>gameDescriptor("wechat-game",{version:"5.8",projectName:"Game",projectFile:"Game.uproject",template:"third-person"})).toThrow();
});
