// 停止在文件系统实际边界上；恢复前由父程序杀死此进程。
const fs = require("node:fs/promises");
const path = require("node:path");
const { realpathSync } = require("node:fs");
const { syncBuiltinESMExports } = require("node:module");
const [directory, action, boundary, vendor = "minimax"] = process.argv.slice(2);
let lastCheckpoint = "starting";
const rename = fs.rename,
  rm = fs.rm;
async function checkpointFor(target) {
  let checkpoint = path
    .relative(
      // 激活使用 fs.promises.realpath (原生)。匹配为 Windows 8.3临时指令化名以及 macOS /var化名。
      realpathSync.native(directory),
      path.join(
        realpathSync.native(path.dirname(target)),
        path.basename(target),
      ),
    )
    .split(path.sep)
    .join("/");
  if (checkpoint === `.${vendor}-settings-transaction.json`) {
    try {
      checkpoint = JSON.parse(await fs.readFile(target, "utf8")).phase;
    } catch (error) {
      if (error.code === "ENOENT") checkpoint = "forgotten";
      else throw error;
    }
  }
  lastCheckpoint = checkpoint;
  if (boundary === "revoke-grants" && checkpoint === "applied") {
    const file = path.join(directory, "plugin-store/grants.json");
    const grants = JSON.parse(await fs.readFile(file, "utf8"));
    grants.plugins[`ohmygame/${vendor === "doubao" ? "doubao-voice" : vendor}`].allowed = [];
    await fs.writeFile(file, JSON.stringify(grants));
  }
  if (checkpoint === boundary) {
    setInterval(() => {}, 1000);
    process.send({ checkpoint });
    await new Promise(() => {});
  }
}
fs.rename = async (...args) => {
  await rename(...args);
  await checkpointFor(String(args[1]));
};
fs.rm = async (...args) => {
  await rm(...args);
  await checkpointFor(String(args[0]));
};
syncBuiltinESMExports();
(async () => {
  const native3d = ["meshy", "tripo", "hyper3d"].includes(vendor);
  const migration = native3d
    ? (await import("../../src/daemon/modules/model3d/model3d-settings-transaction.ts")).model3DSettingsTransaction(vendor)
    : vendor === "doubao"
      ? await import("../../src/daemon/providers/doubao/doubao-settings-transaction.ts")
      : vendor === "elevenlabs"
      ? await import("../../src/daemon/providers/elevenlabs/elevenlabs-settings-transaction.ts")
      : vendor === "seedance"
      ? await import("../../src/daemon/providers/volcengine/seedance-settings-transaction.ts")
      : await import("../../src/daemon/providers/minimax/minimax-settings-transaction.ts");
  if (action === "activate") {
    const { acquireProfileOwnership } =
      await import("../../src/daemon/database/profile-ownership.js");
    process.once("exit", acquireProfileOwnership([directory]));
    const activate = vendor === "doubao"
      ? (await import("../../src/daemon/providers/doubao/doubao-settings-migration.ts")).migrateDoubaoSettings
      : vendor === "elevenlabs"
      ? (await import("../../src/daemon/providers/elevenlabs/elevenlabs-settings-migration.ts")).migrateElevenLabsSettings
      : native3d
      ? (directory) => import("../../src/daemon/modules/model3d/model3d-settings-migration.ts").then(({ migrateModel3DSettings }) => migrateModel3DSettings(directory, vendor))
      : vendor === "seedance"
      ? (await import("../../src/daemon/providers/volcengine/seedance-settings-migration.ts")).migrateSeedanceSettings
      : (await import("../../src/daemon/providers/minimax/minimax-settings-migration.ts")).migrateMinimaxSettings;
    const result = await activate(directory);
    if (result.status !== "migrated" && result.status !== "committed")
      throw new Error(
        `Activation ${result.status}: ${result.reasons.join(", ")}`,
      );
  } else if (action === "startup")
    await (
      native3d ? migration.recoverInterruptedSettings
      : vendor === "doubao" ? migration.recoverInterruptedDoubaoSettings
      : vendor === "elevenlabs" ? migration.recoverInterruptedElevenLabsSettings
      : vendor === "seedance"
        ? migration.recoverInterruptedSeedanceSettings
        : migration.recoverInterruptedMinimaxSettings
    )(directory);
  else if (action === "commit")
    await migration.commitSettingsTransaction(directory);
  else if (action === "rollback")
    await migration.rollbackSettingsTransaction(directory);
  else await migration.resumeSettingsTransaction(directory);
  if (boundary !== "none")
    throw new Error(
      `Completed without checkpoint ${boundary}; last: ${lastCheckpoint}`,
    );
})().then(
  () => process.exit(0),
  (error) => {
    const failure = error instanceof Error ? error.stack : String(error);
    if (process.send) process.send({ failure }, () => process.exit(1));
    else {
      console.error(failure);
      process.exit(1);
    }
  },
);
