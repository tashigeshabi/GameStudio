import { access } from "node:fs/promises";
import path from "node:path";

export async function findBlender() {
  for (const file of [
    process.env.BLENDER_EXECUTABLE,
    "D:/Steam/steamapps/common/Blender/blender.exe",
    "C:/Program Files (x86)/Steam/steamapps/common/Blender/blender.exe",
    ...["5.3", "5.2", "5.1", "5.0", "4.5"].map(v => "C:/Program Files/Blender Foundation/Blender " + v + "/blender.exe"),
  ]) {
    if (file && path.isAbsolute(file) && await access(file).then(() => true, () => false)) return file;
  }
}
