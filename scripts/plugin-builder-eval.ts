// 运行插件构建器的智能体，运行针对运行中的守护进程的一系列固定请求，并使用它所设定的模型，检查每个工作区草稿的最终结果。
// 它测量了构建者的即时和插件-生成器Skill：在修改其中之一之后前后运行，并进行比较。
// 它需要真正的模型，所以它不是 `bun run test` 或 CI 的一部分。
//
//   bun run eval:plugin-builder                 运行全部用例
//   bun run eval:plugin-builder panel tool      只运行指定用例
//   --keep                                      保留工作区以供检查
//   --out results.json                          将结果写入 JSON 文件
//
// OHMYGAME_DAEMON_URL (默认 http://127.0.0.1:43110) 和，对于一个想要一个守护进程， OHMYGAME_DAEMON_TOKEN 表示要使用哪个守护进程)。

import { writeFile } from "node:fs/promises";

interface Draft {
  path?: string;
  errors: string[];
  plugin?: {
    id: string;
    icon?: unknown;
    examples: string[];
    adds: Record<string, unknown>;
    native?: { tools: unknown[]; commands: unknown[]; hooks: unknown[] };
  };
}

interface Case {
  id: string;
  prompt: string;
  /** 草稿的好样的，除了通过检查。 */
  expect: (draft: Draft) => string[];
}

const adds = (draft: Draft, kind: string): number => {
  const value = draft.plugin?.adds[kind];
  return Array.isArray(value) ? value.length : typeof value === "number" ? value : 0;
};
const has = (condition: boolean, problem: string): string[] => condition ? [] : [problem];

const CASES: Case[] = [
  {
    id: "skill",
    prompt: "Make a Skill that teaches the agent to write a short changelog entry for each gameplay change it makes.",
    expect: (draft) => has(adds(draft, "skills") > 0, "adds no Skill"),
  },
  {
    // 725号请求被拒绝。
    id: "panel",
    prompt: "Make a panel in the project workspace that shows a daily quote.",
    expect: (draft) => [...has(adds(draft, "panels") > 0, "adds no panel"), ...has(Boolean(draft.plugin?.icon), "has no icon, which a panel's tab needs")],
  },
  {
    id: "tool",
    prompt: "Make a tool the agent can call to count the lines of every .ts file in the project.",
    expect: (draft) => has(Boolean(draft.plugin?.native?.tools.length), "has no native tool"),
  },
  {
    id: "hook",
    prompt: "Make a hook that shows a notice with how many files changed whenever an agent turn ends.",
    expect: (draft) => has(Boolean(draft.plugin?.native?.hooks.length), "hears no hook"),
  },
  {
    id: "panel-files",
    prompt: "Make a panel that lists the project's image files with their sizes and lets me open one.",
    expect: (draft) => has(adds(draft, "panels") > 0, "adds no panel"),
  },
];

const base = (process.env.OHMYGAME_DAEMON_URL ?? "http://127.0.0.1:43110").replace(/\/$/, "");
const token = process.env.OHMYGAME_DAEMON_TOKEN;
/** 最长的案件可能要处理，包括智能体的整个回合。 */
const CASE_TIMEOUT_MS = 15 * 60_000;

async function call<T>(method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

interface Result {
  id: string;
  ok: boolean;
  seconds: number;
  problems: string[];
  plugin?: string;
  workspace: string;
}

async function runCase(item: Case, keep: boolean): Promise<Result> {
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 1000);
  let workspace: { id: string; projectId: string };
  try {
    workspace = await call("POST", "/plugins/setup-sessions", {});
  } catch (cause) {
    return { id: item.id, ok: false, seconds: seconds(), problems: [cause instanceof Error ? cause.message : String(cause)], workspace: "" };
  }
  let turn: { conversation: string; id: string } | undefined;
  try {
    const conversation = await call<{ id: string }>("POST", `/projects/${workspace.projectId}/conversations`, {});
    const sent = await call<{ turnId: string }>("POST", `/projects/${workspace.projectId}/conversations/${conversation.id}/turns`, { prompt: item.prompt });
    turn = { conversation: conversation.id, id: sent.turnId };
    // 工作区在工作的同时，它的项目智能体是。
    for (;;) {
      if (Date.now() - started > CASE_TIMEOUT_MS) throw new Error("timed out");
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const summary = await call<{ status: string }>("GET", `/plugins/setup-sessions/${workspace.id}`);
      if (summary.status !== "working") break;
    }
    const draft = await call<Draft>("GET", `/plugins/setup-sessions/${workspace.id}/draft`);
    const problems = [
      ...has(Boolean(draft.path), "never prepared a draft"),
      ...draft.errors.map((error) => `check: ${error}`),
      ...has(Boolean(draft.plugin?.id.startsWith("personal/")), "is not a personal plugin"),
      ...has(Boolean(draft.plugin?.examples.length), "gives no examples to try it with"),
      ...(draft.plugin ? item.expect(draft) : []),
    ];
    return { id: item.id, ok: !problems.length, seconds: seconds(), problems, plugin: draft.plugin?.id, workspace: workspace.id };
  } catch (cause) {
    // 仍在运行的轮次会不断使用该模型，其工作区无法删除，因此它会先停止。
    if (turn) await stopTurn(workspace, turn);
    return { id: item.id, ok: false, seconds: seconds(), problems: [cause instanceof Error ? cause.message : String(cause)], workspace: workspace.id };
  } finally {
    if (!keep) await call("DELETE", `/plugins/setup-sessions/${workspace.id}`).catch((cause: unknown) =>
      console.warn(`Couldn't delete workspace ${workspace.id}: ${cause instanceof Error ? cause.message : String(cause)}`));
  }
}

/** 取消轮次，并短暂等待其工作区停止工作。 */
async function stopTurn(workspace: { id: string; projectId: string }, turn: { conversation: string; id: string }): Promise<void> {
  await call("POST", `/projects/${workspace.projectId}/conversations/${turn.conversation}/turns/${turn.id}/cancel`).catch(() => {});
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const summary = await call<{ status: string }>("GET", `/plugins/setup-sessions/${workspace.id}`).catch(() => undefined);
    if (summary?.status !== "working") return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const keep = args.includes("--keep");
  const outIndex = args.indexOf("--out");
  const out = outIndex >= 0 ? args[outIndex + 1] : undefined;
  if (outIndex >= 0 && !out) throw new Error("--out needs a file");
  const names = args.filter((arg, index) => !arg.startsWith("--") && (outIndex < 0 || index !== outIndex + 1));
  const unknown = names.filter((name) => !CASES.some((item) => item.id === name));
  if (unknown.length) throw new Error(`No such case: ${unknown.join(", ")}. Cases: ${CASES.map((item) => item.id).join(", ")}`);
  const cases = names.length ? CASES.filter((item) => names.includes(item.id)) : CASES;
  const results: Result[] = [];
  // 一次一个：他们分享模型的速率极限，一个慢案不应该让另一个饿死。
  for (const item of cases) {
    process.stdout.write(`${item.id} … `);
    const result = await runCase(item, keep);
    results.push(result);
    console.log(`${result.ok ? "pass" : "FAIL"} (${result.seconds}s)${result.problems.length ? `\n  - ${result.problems.join("\n  - ")}` : ""}`);
  }
  const passed = results.filter((result) => result.ok).length;
  console.log(`\n${passed}/${results.length} passed`);
  if (out) await writeFile(out, `${JSON.stringify({ at: new Date().toISOString(), results }, null, 2)}\n`);
  if (passed !== results.length) process.exitCode = 1;
}

await main();
