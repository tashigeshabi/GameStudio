import assert from "node:assert/strict";
import path from "node:path";
import { stat } from "node:fs/promises";
import checkPackagedDesktop from "./check-packaged-desktop.mjs";

// 在检查外安装实际的文物后重新使用包检查。丢失的安装器有效载荷在发布任何信息前必须失败。
const installed = path.resolve(process.argv[2] ?? "");
assert(process.argv[2], "Pass the installed application directory");
assert(["darwin", "win32"].includes(process.platform), "Run on the target OS");
assert((await stat(installed)).isDirectory(), "Installed app is missing");
await checkPackagedDesktop({
  electronPlatformName: process.platform,
  appOutDir: installed,
  packager: {
    info: { appDir: process.cwd() },
    appInfo: { productFilename: "OhMyGame" },
    getResourcesDir: () =>
      path.join(
        installed,
        ...(process.platform === "darwin"
          ? ["Contents", "Resources"]
          : ["resources"]),
      ),
  },
});
