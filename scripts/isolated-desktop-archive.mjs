import { cp } from "node:fs/promises";
import path from "node:path";

/** 保存模块分辨率，避免在构建检查中找到依赖性。 */
export async function isolateDesktopArchive(archive, directory) {
  const isolated = path.join(directory, "app.asar");
  await cp(archive, isolated);
  try {
    await cp(`${archive}.unpacked`, `${isolated}.unpacked`, {
      recursive: true,
      verbatimSymlinks: true,
    });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return isolated;
}
