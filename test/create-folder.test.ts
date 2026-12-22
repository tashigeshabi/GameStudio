import { it, expect } from "vitest";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFolder } from "../src/desktop/create-folder.js";
it("creates one child without replacing existing directories", async () => {
  const parent = await realpath(await mkdtemp(path.join(tmpdir(), "gs-menu-")));
  try {
    for (const name of ["..", "../escape", "x/y", "CON", "bad.", ""])
      expect((await createFolder(parent, name)).error).toBe("invalid");
    expect((await createFolder(parent, "测试")).path).toBe(
      path.join(parent, "测试"),
    );
    expect((await createFolder(parent, "测试")).error).toBe("exists");
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
