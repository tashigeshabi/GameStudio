(async () => {
  const { acquireProfileOwnership } =
    await import("../../src/daemon/database/profile-ownership.js");
  const { DatabaseSync } = await import("node:sqlite");
  const { stopWhenParentLeaves } =
    await import("../../src/daemon/utils/process-lifecycle.ts");
  const directories = process.argv.slice(2);
  // 站立守护进程：挂断状态在截止日期前仍然结束。
  const parentMode = directories[0]?.startsWith("--parent-") ? directories.shift() : undefined;
  let release;
  try {
    if (directories[0] === "--reader") {
      const database = new DatabaseSync(directories[1]);
      database.exec("BEGIN; SELECT * FROM sqlite_master");
      release = () => { if (database.isOpen) database.close(); };
    } else {
      const exec = DatabaseSync.prototype.exec;
      DatabaseSync.prototype.exec = function (sql) {
        if (sql === "BEGIN EXCLUSIVE") process.send({ status: "attempting" });
        return exec.call(this, sql);
      };
      release = acquireProfileOwnership(directories);
    }
    // 和守护进程服务器一样，在频道关闭后继续运行。
    if (parentMode) setInterval(() => {}, 60_000);
    if (parentMode === "--parent-closes")
      stopWhenParentLeaves(() => process.exit(0));
    if (parentMode === "--parent-hangs")
      stopWhenParentLeaves(() => new Promise(() => {}), { deadlineMs: 200 });
    // 频道在守护进程开始听之前关闭。
    if (parentMode === "--parent-gone")
      return process.send({ status: "owned" }, () => {
        process.disconnect();
        stopWhenParentLeaves(() => process.exit(0), { expected: true });
      });
    process.send({ status: "owned" });
  } catch (error) {
    process.send({ status: "rejected", message: error.message }, () =>
      process.exit(1),
    );
    return;
  }
  process.on("message", (message) => {
    if (message === "close") {
      release();
      release(); // 释是义。
      process.exit(0);
    }
  });
})().catch((error) => {
  process.send?.({ status: "failed", message: error.message }, () =>
    process.exit(1),
  );
});
