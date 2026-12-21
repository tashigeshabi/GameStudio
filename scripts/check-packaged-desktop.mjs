import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { access, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { extractFile } from "@electron/asar";
import { inventory } from "./desktop-dependency-maps.mjs";
import { startDaemon } from "../dist/desktop/ipc/daemon-process.js";
import { isPreparedExampleCatalog } from "../dist/shared/types/examples.js";
import { isolateDesktopArchive } from "./isolated-desktop-archive.mjs";

// 运行与组装的应用相对应，然后创建安装器或发布。
export default async function checkPackagedDesktop(context) {
  const { packager, appOutDir, electronPlatformName } = context;
  const resources = packager.getResourcesDir(appOutDir);
  const archive = path.join(resources, "app.asar");
  const { mapCount } = inventory(archive);
  assert.equal(mapCount, 0, "Dependency source maps must stay outside the app, including unpacked modules");
  const appDirectory = packager.info.appDir;
  const metadata = JSON.parse(await readFile(path.join(appDirectory, "package.json"), "utf8"));
  const piVersion = metadata.dependencies["@earendil-works/pi-ai"];
  const patch = await readFile(path.join(appDirectory, metadata.patchedDependencies[`@earendil-works/pi-ai@${piVersion}`]), "utf8");
  const patchedFiles = [...patch.matchAll(/^diff --git .* b\/(\S+\.js)$/gm)].map(match => match[1]);
  assert(patchedFiles.includes("dist/utils/provider-failure.js"), "Pi patch must include the provider failure helper");
  for (const file of patchedFiles) {
    const entry = path.join("node_modules", "@earendil-works", "pi-ai", file);
    const expected = await readFile(path.join(appDirectory, entry));
    assert(extractFile(archive, entry).equals(expected), `Packaged Pi patch differs from the installed dependency: ${file}`);
  }
  const examplesDirectory = path.join(resources, "examples");
  const examples = JSON.parse(await readFile(path.join(examplesDirectory, "catalog.json"), "utf8"));
  assert(isPreparedExampleCatalog(examples) && examples.version === 2 && examples.examples.length, "Packaged example catalog is missing");
  const expectedFiles = ["catalog.json", ...examples.examples.map((example) => path.normalize(example.cover))].sort();
  const packagedFiles = (await readdir(examplesDirectory, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(examplesDirectory, path.join(entry.parentPath, entry.name))).sort();
  assert.deepEqual(packagedFiles, expectedFiles, "Package only the Explore catalog and covers");

  if (electronPlatformName !== process.platform) {
    console.log("Packaged Pi patch verified; daemon startup requires the target platform.");
    return;
  }
  const ffmpegDirectory = path.join(resources, "app.asar.unpacked", "node_modules", "ffmpeg-static");
  const ffmpegName = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  assert((await stat(path.join(ffmpegDirectory, ffmpegName))).isFile(), "Packaged FFmpeg executable is missing");
  // FFmpeg 以自己的执照进行分配，执照必须放在旁边。ffmpeg- static names it after the excutionable，所以它是 ffmpeg.exe.LICENSE 上的 Windows。
  assert((await stat(path.join(ffmpegDirectory, `${ffmpegName}.LICENSE`))).isFile(), "Packaged FFmpeg license is missing");
  const name = packager.appInfo.productFilename;
  const executable = electronPlatformName === "darwin"
    ? path.join(resources, "..", "MacOS", name)
    : path.join(appOutDir, electronPlatformName === "win32" ? `${name}.exe` : packager.executableName);
  const directory = await mkdtemp(path.join(tmpdir(), "ohmygame-packaged-runtime-"));
  // 保留开发者证书和本地应用数据从软件包检查中退出。
  const environment = Object.fromEntries(
    ["PATH", "HOME", "USERPROFILE", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR"]
      .filter(key => process.env[key] !== undefined)
      .map(key => [key, process.env[key]]),
  );
  let daemon;
  try {
    // 从发布开始/ 可以默默地从退出的 node_modules 中加载缺失的制作依赖。解决退出外部副本中的所有应用模块，包括保存在存档旁的本地文件。
    const isolatedArchive = await isolateDesktopArchive(archive, directory);
    daemon = await startDaemon({
      executable,
      daemonEntry: path.join(isolatedArchive, "dist", "daemon", "server.js"),
      dataDirectory: path.join(directory, "data"),
      piAgentDirectory: path.join(directory, "pi-agent"),
      token: "packaged-runtime-check",
      allowedOrigins: [],
      environment,
      runtimeBin: path.join(resources, "runtime", "node", ...(electronPlatformName === "win32" ? [] : ["bin"])),
      preinstalledPluginsDirectory: path.join(resources, "preinstalled-plugins"),
      examplesDirectory,
      healthTimeoutMs: 30_000,
    });
    const unauthorized = await fetch(`${daemon.runtime.url}/projects`, { signal: AbortSignal.timeout(5_000) });
    assert.equal(unauthorized.status, 401, "Packaged daemon must require authentication");
    const response = await fetch(`${daemon.runtime.url}/projects`, {
      headers: { authorization: `Bearer ${daemon.runtime.token}` },
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 200, "Packaged daemon must serve the projects API");
    assert.deepEqual(await response.json(), [], "Package check must use an empty isolated workspace");
    await access(path.join(resources, "integrations", "skills", "ohmygame-studio", "SKILL.md"));
    const handshake = await externalMcpHandshake(executable, path.join(isolatedArchive, "dist", "desktop", "external-mcp-main.js"), path.join(directory, "data"), environment);
    assert.equal(handshake.result?.serverInfo?.name, "ohmygame-studio", "Packaged MCP launcher must answer from the app archive");
    console.log("Packaged Pi patch, daemon startup, authenticated API and MCP launcher passed.");
  } finally {
    await daemon?.stop();
    // Windows 可以在进程关闭后短暂保留可执行图像锁。电子构建器在 afterPack 返回后立即编辑此可执行文件，因此给加载器时间先发布。
    if (electronPlatformName === "win32") {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    await rm(directory, { recursive: true, force: true });
  }
}

/** 运行发射机，就像 Claude 代码和 Codex 所做的一样，并读取其对 `initialize` 的答案。 */
function externalMcpHandshake(executable, entry, dataDirectory, environment) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [entry, "--data-dir", dataDirectory], {
      env: { ...environment, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const timer = setTimeout(() => { child.kill(); reject(new Error("The MCP launcher did not answer")); }, 15_000);
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const line = output.split("\n").find((item) => item.trim());
      if (!line || !output.includes("\n")) return;
      clearTimeout(timer);
      child.stdin.end();
      try { resolve(JSON.parse(line)); } catch (error) { reject(error); }
    });
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } })}\n`);
  });
}
