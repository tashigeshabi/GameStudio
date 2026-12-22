import path from "node:path";
import { mkdir, realpath } from "node:fs/promises";
export async function createFolder(parent: string, name: unknown) {
  if (
    typeof parent !== "string" ||
    typeof name !== "string" ||
    !name.trim() ||
    /[<>:"/\\|?*]/.test(name) ||
    [...name].some((c) => c.charCodeAt(0) < 32) ||
    /[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)
  ) {
    return { error: "invalid" };
  }
  try {
    const target = path.join(parent, name);
    if (path.dirname(target) !== parent || (await realpath(parent)) !== parent)
      return { error: "invalid" };
    await mkdir(target);
    return { path: target };
  } catch (error) {
    return {
      error:
        (error as NodeJS.ErrnoException).code === "EEXIST"
          ? "exists"
          : "invalid",
    };
  }
}
