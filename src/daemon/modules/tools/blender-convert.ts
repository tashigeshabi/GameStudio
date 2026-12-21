import { lstat } from "node:fs/promises";
import path from "node:path";
import { meshName, type Model } from "../../../shared/contracts/scene.js";
import { buildModels } from "./blender-models.js";

export async function convertModels(
  blender: string,
  types: Model[],
  job: string,
  temp: string,
  script: (name: string, source: string) => Promise<string>,
  execute: (
    exe: string,
    args: string[],
    cwd: string,
    timeout: number,
    job: string,
  ) => Promise<void>,
) {
  await execute(
    blender,
    [
      "--background",
      "--factory-startup",
      "--disable-autoexec",
      "--python-exit-code",
      "1",
      "--python",
      await script("models", buildModels(types, true)),
      "--",
      job,
    ],
    temp,
    120000,
    job,
  );
  for (const k of types)
    if (!(await lstat(path.join(job, meshName(k) + ".fbx"))).isFile())
      throw Error("Missing FBX");
  return types.map((k) => path.join(job, meshName(k) + ".fbx"));
}
