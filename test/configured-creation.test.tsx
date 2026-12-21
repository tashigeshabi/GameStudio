// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ProjectCreateDialog } from "../src/renderer/features/project/project-create-dialog.js";

vi.mock("../config/project-types.json", () => ({
  default: { "wechat-game": true, "web-game": true, general: false, "asset-canvas": false },
}));
const createProject = vi.fn(async (_input: unknown) => ({ id: "web", type: "web-game" }));
vi.mock("../src/renderer/api/api.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/renderer/api/api.js")>(),
  createProject: (input: unknown) => createProject(input),
  getHomeComposerCapabilities: async () => ({ plugins: [], skills: [] }),
  getProjectLocation: async () => ({ location: "/games" }),
}));

const host = document.createElement("div");
document.body.appendChild(host);
const root = createRoot(host);
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("shows only enabled choices and creates Web games without a WeChat flag", async () => {
  await act(async () => root.render(<ProjectCreateDialog onClose={() => {}} onCreated={() => {}} />));
  const select = document.querySelector<HTMLButtonElement>('[role="dialog"] [aria-label="Game engine"]')!;
  await act(async () => select.click());
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map(o => o.textContent)).toEqual(["Native JavaScript", "Web Game"]);
  await act(async () => options[1].click());
  const create = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(b => b.textContent === "Create")!;
  await act(async () => create.click());
  expect(createProject).toHaveBeenCalledWith({ type: "web-game" });
});
