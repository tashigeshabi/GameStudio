import { expect, it } from "vitest";
import { PLUGIN_LOG_MAX_CHARS, PLUGIN_LOG_MAX_ENTRIES, PluginLogs, redactCredentials } from "../src/daemon/modules/plugin/plugin-logs.js";

it("keeps each plugin's latest lines, cut to length", () => {
  const logs = new PluginLogs();
  for (let line = 0; line < PLUGIN_LOG_MAX_ENTRIES + 5; line += 1) logs.add("acme/maker", { level: "info", source: "native", text: `line ${line}` });
  logs.add("acme/other", { level: "error", source: "call", text: "x".repeat(PLUGIN_LOG_MAX_CHARS + 10) });
  const maker = logs.read("acme/maker");
  expect(maker).toHaveLength(PLUGIN_LOG_MAX_ENTRIES);
  expect(maker[0]!.text).toBe("line 5");
  expect(maker[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(logs.read("acme/other")[0]!.text).toHaveLength(PLUGIN_LOG_MAX_CHARS);
  logs.forget("acme/maker");
  expect(logs.read("acme/maker")).toEqual([]);
});

it("finds the lines after a point, though older ones were dropped", () => {
  const logs = new PluginLogs();
  for (let line = 0; line < PLUGIN_LOG_MAX_ENTRIES; line += 1) logs.add("acme/maker", { level: "info", source: "native", text: `old ${line}` });
  const before = logs.added("acme/maker");
  logs.add("acme/maker", { level: "error", source: "call", text: "new 1" });
  logs.add("acme/maker", { level: "error", source: "call", text: "new 2" });
  expect(logs.since("acme/maker", before).map((entry) => entry.text)).toEqual(["new 1", "new 2"]);
  expect(logs.since("acme/maker", logs.added("acme/maker"))).toEqual([]);
  logs.forget("acme/maker");
  expect(logs.added("acme/maker")).toBe(0);
});

it("redacts saved secrets and what looks like a credential before anyone reads the log", () => {
  let saved = ["s3cr3t-value"];
  const logs = new PluginLogs(() => saved);
  logs.add("acme/maker", { level: "error", source: "call", text: "Login with s3cr3t-value failed" });
  // 事后改变秘密不会把旧的带回来。
  saved = ["n3w-value"];
  logs.add("acme/maker", { level: "error", source: "call", text: "Then n3w-value failed" });
  expect(logs.read("acme/maker").map((entry) => entry.text)).toEqual(["Login with [redacted] failed", "Then [redacted] failed"]);
  // 切口处的秘密在切线前被修改，所以其中没有一部分留下。
  saved = ["abcdefgh"];
  logs.add("acme/cut", { level: "info", source: "native", text: `${"x".repeat(PLUGIN_LOG_MAX_CHARS - 4)}abcdefgh` });
  expect(logs.read("acme/cut")[0]!.text).not.toContain("abcd");
  // 扩展主机已经切了，在此之前它已经切了。
  expect(redactCredentials(`Failed with abc…`, ["abcdefgh"])).toBe("Failed with [redacted]…");
  expect(redactCredentials(`Built 3 levels…`, ["abcdefgh"])).toBe("Built 3 levels…");
  // 互相重叠或相互内涵的秘密，一起走，完整或切开。
  expect(redactCredentials("Failed with abcd…", ["abcdefgh", "cdefghijkl"])).toBe("Failed with [redacted]…");
  expect(redactCredentials("Failed with abcdefgh12345…", ["abcdefgh", "abcdefgh1234567890"])).toBe("Failed with [redacted]…");
  expect(redactCredentials("a zzzzabcd…", ["zzzzab", "abcdefgh"])).toBe("a [redacted]…");
  expect(redactCredentials("keys abcdefgh and abcdefgh", ["abcdefgh"])).toBe("keys [redacted] and [redacted]");
  expect(redactCredentials("Authorization: Bearer abcdefghijklmnop")).not.toContain("abcdefghijklmnop");
  expect(redactCredentials("sent Bearer abcdefghijklmnop")).toBe("sent Bearer [redacted]");
  expect(redactCredentials("GET https://user:hunter22@example.com/x?token=abc123&page=2")).toBe("GET https://user:[redacted]@example.com/x?token=[redacted]&page=2");
  expect(redactCredentials('{"api_key": "k-123456", "name": "ok"}')).toBe('{"api_key": "[redacted]", "name": "ok"}');
  expect(redactCredentials("key sk-abcdefghijklmnopqrstuv and ghp_abcdefghijklmnopqrstuvwxyz0123")).toBe("key [redacted] and [redacted]");
  expect(redactCredentials("AKIAABCDEFGHIJKLMNOP eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4f")).toBe("[redacted] [redacted]");
  // 文字不变，秘密太短，不能成为秘密是不会被追寻的。
  expect(redactCredentials("Built 3 levels in 2s", ["ab"])).toBe("Built 3 levels in 2s");
});
